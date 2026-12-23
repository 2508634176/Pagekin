import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { ipcMain } from 'electron'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  listeners: new Map<string, Set<() => void>>(),
  locale: 'zh-CN',
}))
const samples = vi.hoisted((): Promise<unknown>[] => [])
vi.mock('electron', () => ({
  app: {
    isPackaged: false, getLocale: () => electron.locale, getVersion: () => '1.5.6',
    commandLine: { hasSwitch: () => true },
    on: (name: string, listener: () => void) => {
      const group = electron.listeners.get(name) ?? new Set<() => void>()
      group.add(listener)
      electron.listeners.set(name, group)
    },
    off: (name: string, listener: () => void) => {
      electron.listeners.get(name)?.delete(listener)
    },
  },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      if (electron.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
      electron.handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      electron.handlers.delete(channel)
    },
  },
}))

vi.mock('../../services/usage-stats/samples', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/usage-stats/samples')>()
  return { ...actual, sampleWorkCustomization: (projectRoot: string) => {
    const sample = actual.sampleWorkCustomization(projectRoot)
    samples.push(sample)
    return sample
  } }
})

import { acceptUsageReport } from '../../../src/shared/usage-report'
import type { UsageStatsView } from '../../../src/shared/usage-stats'
import { openCanonicalProjectFixture } from '../../../test/helpers/canonical-project-fixture'
import { listTemporaryDirectory } from '../../../test/helpers/temporary-directory'
import { closeProjectDatabase, getProjectDb } from '../../database'
import { installGlobalDataLocator } from '../../services/app-data-locator'
import { projectAccess } from '../../services/project-access'
import { registerConfigController } from '../config-controller'
import { registerDatabaseController } from '../db-controller'
import { registerFinalizationController } from '../finalization-controller'
import { registerLLMController } from '../llm-controller'
import { registerUsageStatsController } from '../usage-stats-controller'

const SECRET = '青铜门后的女孩'
const SECRET_KEY = 'sk-bronze-door'
const globalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-stats-global-'))
const configPath = path.join(globalRoot, 'config.json')
const statePath = path.join(globalRoot, 'usage-stats.json')
const inFlightRequests = new Set<Promise<void>>()
let server: Server
let bodies: string[]
let acceptBodies = false
let workspace: string
let session: { projectId: string; leaseId: string; projectPath: string }
let disposeUsageStats: (() => void) | null = null

const call = <T = { success: boolean }>(channel: string, ...args: unknown[]) => electron.handlers.get(channel)!({}, ...args) as Promise<T>
const inWork = <T = { success: boolean }>(channel: string, ...args: unknown[]) => call<T>(channel, ...args, session.projectPath, session)
const settled = () => new Promise(resolve => { setTimeout(resolve, 700) })
const emitAppEvent = (name: string) => {
  for (const listener of [...(electron.listeners.get(name) ?? [])]) listener()
}

beforeAll(async () => {
  server = createServer((request, response) => {
    const targetBodies = acceptBodies ? bodies : null
    const handling = (async () => {
      try {
        const body = await text(request)
        if (acceptBodies && targetBodies === bodies && body) targetBodies.push(body)
      } catch {
        return
      } finally {
        if (!response.writableEnded) response.writeHead(204).end()
      }
    })()
    inFlightRequests.add(handling)
    void handling.finally(() => { inFlightRequests.delete(handling) })
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  vi.stubEnv('AI_NOVEL_USAGE_STATS_TEST_ENDPOINT', `http://127.0.0.1:${(server.address() as AddressInfo).port}/report`)
  installGlobalDataLocator(globalRoot, 'test-generation', path.join(globalRoot, 'legacy'))
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await new Promise(resolve => { server.close(resolve) })
  fs.rmSync(globalRoot, { recursive: true, force: true })
})

const { handle } = ipcMain
function launch() {
  for (const channel of [...electron.handlers.keys()]) {
    if (!channel.startsWith('usage-stats:')) electron.handlers.delete(channel)
  }
  disposeUsageStats = registerUsageStatsController()
  registerConfigController()
  registerLLMController()
  registerDatabaseController()
  registerFinalizationController()
  return disposeUsageStats
}

beforeEach(() => {
  bodies = []
  acceptBodies = true
  electron.locale = 'zh-CN'
  for (const { name } of listTemporaryDirectory(globalRoot)) fs.rmSync(path.join(globalRoot, name), { recursive: true, force: true })
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 16, 10) })
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-stats-work-'))
  const lease = projectAccess.beginSession(projectAccess.createProject(workspace, SECRET))
  session = { projectId: lease.projectId, leaseId: lease.leaseId, projectPath: lease.rootPath }
  openCanonicalProjectFixture(lease.rootPath)
})
afterEach(async () => {
  acceptBodies = false
  disposeUsageStats?.()
  disposeUsageStats = null
  ipcMain.handle = handle
  electron.handlers.clear()
  await Promise.allSettled(samples.splice(0))
  await Promise.allSettled(inFlightRequests)
  closeProjectDatabase()
  vi.useRealTimers()
  projectAccess.invalidateCurrentSession()
  fs.rmSync(workspace, { recursive: true, force: true })
})

it('写满特征词的作品从配模型写到定稿，发出的内容里一个特征词也没有', async () => {
  launch()
  expect(await call('usage-stats:choose', true)).toEqual({ success: true })

  const model = { id: SECRET, name: SECRET, provider: 'custom', protocol: 'openai', modelName: SECRET, apiKey: SECRET_KEY,
    baseUrl: 'http://127.0.0.1:59999/v1', temperature: 0.7, maxTokens: 4096, purposes: ['generation'] }
  await call('llm:save-model', model)
  expect(await call('llm:test-connection', model)).toMatchObject({ success: false })
  getProjectDb()!.prepare("INSERT OR REPLACE INTO project_core (id, project_name, genre, premise, worldbuilding, synopsis) VALUES ('main', ?, ?, ?, ?, ?)").run(...Array(5).fill(SECRET))
  const prompts = path.join(session.projectPath, '.ai-novel', 'prompts')
  fs.mkdirSync(prompts, { recursive: true })
  fs.writeFileSync(path.join(prompts, `${SECRET}.json`), JSON.stringify({ content: SECRET }))
  await inWork('db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: Array.from({ length: 12 }, (_, index) => (
    { chapterNumber: index + 1, title: SECRET, content: SECRET, wordCount: 7 })) })
  const { id: draftId } = await inWork<{ id: number }>('db:draft-create', { chapterNumber: 13, version: 1, source: 'write', content: SECRET, wordCount: 7 })
  await call('finalization:commit', { tabId: SECRET, projectPath: session.projectPath, projectSession: session, draftId, chapterNumber: 13,
    chapterTitle: SECRET, content: SECRET, contentRevision: 0 }, session)
  await call('usage-stats:mark-used', SECRET)
  await call('usage-stats:mark-used', 'usedExport')
  const preview = await vi.waitFor(async () => {
    const view = await call<Extract<UsageStatsView, { upcoming: unknown }>>('usage-stats:read')
    expect(view).toMatchObject({ state: 'on', upcoming: [{ fields: { hasCustomPrompts: true } }] })
    return view
  }, 10_000)

  vi.setSystemTime(new Date(2026, 11, 22, 10))
  launch()
  await vi.waitFor(() => expect(bodies.map(body => JSON.parse(body).kind)).toEqual([
    'newcomer_step', 'newcomer_step', 'first_connection_failure', 'newcomer_step', 'newcomer_step', 'weekly']), 10_000)
  for (const body of bodies) {
    expect(body).not.toContain(SECRET_KEY)
    for (const character of SECRET) expect(body).not.toContain(character)
    expect(acceptUsageReport(JSON.parse(body))).toEqual(JSON.parse(body))
  }
  expect(fs.readFileSync(statePath, 'utf8')).not.toContain(SECRET)
  expect(JSON.parse(bodies[2]!).fields.failure).toBe('unreachable')
  expect(JSON.parse(bodies[5]!)).toEqual(preview.upcoming.at(-1))
  expect(JSON.parse(bodies[5]!).fields).toMatchObject({
    week: '2026-W51', longestWorkChapters: '1-9', modelEndpoint: 'local', usedExport: true, usedKnowledgeSearch: false,
    hasArchitecture: true, hasImportedManuscript: true, hasImitation: false, hasBlueprint: false, hasCustomPrompts: true, hasWritingSkills: false,
  })
})

it('清空过的提示词不算，保存了新的才算', async () => {
  launch()
  await call('usage-stats:choose', true)
  const prompts = path.join(session.projectPath, '.ai-novel', 'prompts')
  fs.mkdirSync(prompts, { recursive: true })
  const customized = async (content: string) => {
    fs.writeFileSync(path.join(prompts, 'draft.zh-CN.json'), content)
    await call('usage-stats:mark-used', 'usedExport')
  }
  const reported = async () => (await call<Extract<UsageStatsView, { upcoming: unknown }>>('usage-stats:read')).upcoming.at(-1)!.fields
  await customized('')
  await Promise.all(samples)
  expect(await reported()).toMatchObject({ hasCustomPrompts: false })
  await customized('{}')
  await vi.waitFor(async () => expect(await reported()).toMatchObject({ hasCustomPrompts: true }), 10_000)
})

it('老版本升级上来没有这项配置就要问；点了关闭，重启后不再问也不发', async () => {
  fs.writeFileSync(configPath, JSON.stringify({ theme: 'light', defaultModelId: 'old' }))
  launch()
  expect(await call('usage-stats:read')).toMatchObject({ state: 'unasked' })
  expect(await call('usage-stats:choose', false)).toEqual({ success: true })
  expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toMatchObject({ theme: 'light', defaultModelId: 'old', usageStats: 'off' })
  launch()
  expect(await call('usage-stats:read')).toMatchObject({ state: 'off' })
  await settled()
  expect(bodies).toEqual([])
  expect(fs.existsSync(statePath)).toBe(false)
})

it('普通的配置保存改不动这项选择', async () => {
  launch()
  await call('config:set', { theme: 'light', usageStats: 'on' })
  expect(await call('usage-stats:read')).toMatchObject({ state: 'unasked' })
})

it('配置文件读不出时不问、不记、不发，也不覆盖它', async () => {
  fs.writeFileSync(configPath, '{ 坏了')
  launch()
  expect(await call('usage-stats:read')).toEqual({ state: 'unavailable' })
  expect(await call('usage-stats:choose', true)).toEqual({ success: false, failure: { code: 'CONFIG_FILE_DAMAGED' } })
  await call('usage-stats:mark-used', 'usedExport')
  await settled()
  expect(fs.readFileSync(configPath, 'utf8')).toBe('{ 坏了')
  expect(bodies).toEqual([])
  expect(fs.existsSync(statePath)).toBe(false)
})

it('换成英文界面后不问，已经开着的也停记停发', async () => {
  launch()
  await call('usage-stats:choose', true)
  await vi.waitFor(() => expect(JSON.parse(fs.readFileSync(statePath, 'utf8'))).toMatchObject({ outbox: [] }), 10_000)
  expect(bodies).toHaveLength(1)
  await call('config:set', { locale: 'en-US' })
  expect(await call('usage-stats:read')).toEqual({ state: 'unavailable' })
  const before = fs.readFileSync(statePath, 'utf8')
  await inWork('db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: '正文', wordCount: 2 })
  emitAppEvent('browser-window-focus')
  await settled()
  expect(bodies).toHaveLength(1)
  expect(fs.readFileSync(statePath, 'utf8')).toBe(before)
})

it('重新注册控制器后，跨周关闭数据库不会触发旧监听重复发周报', async () => {
  launch()
  expect(await call('usage-stats:choose', true)).toEqual({ success: true })
  await vi.waitFor(() => {
    expect(bodies).toHaveLength(1)
    expect(JSON.parse(fs.readFileSync(statePath, 'utf8'))).toMatchObject({ outbox: [] })
  }, 10_000)
  bodies = []
  await settled()
  launch()
  await settled()
  vi.setSystemTime(new Date(2026, 11, 22, 10))
  closeProjectDatabase()
  await vi.waitFor(() => expect(bodies).toHaveLength(1), 10_000)
  await settled()
  expect(bodies.map(body => JSON.parse(body).kind)).toEqual(['weekly'])
})

it('释放控制器后，跨周关闭数据库或焦点事件都不再触发上报', async () => {
  const dispose = launch()
  expect(await call('usage-stats:choose', true)).toEqual({ success: true })
  await vi.waitFor(() => expect(bodies).toHaveLength(1), 10_000)
  bodies = []
  dispose()
  expect(electron.handlers.has('usage-stats:read')).toBe(false)
  expect(electron.handlers.has('usage-stats:choose')).toBe(false)
  expect(electron.handlers.has('usage-stats:mark-used')).toBe(false)
  vi.setSystemTime(new Date(2026, 11, 22, 10))
  closeProjectDatabase()
  emitAppEvent('before-quit')
  emitAppEvent('browser-window-focus')
  await settled()
  expect(bodies).toEqual([])
  expect(fs.existsSync(statePath)).toBe(true)
})

it('不可用分支重复注册和释放也会先移除旧通道，不抛重复注册错误', async () => {
  const endpoint = process.env.AI_NOVEL_USAGE_STATS_TEST_ENDPOINT!
  vi.stubEnv('AI_NOVEL_USAGE_STATS_TEST_ENDPOINT', '')
  try {
    disposeUsageStats = registerUsageStatsController()
    expect(await call('usage-stats:read')).toEqual({ state: 'unavailable' })
    disposeUsageStats = registerUsageStatsController()
    expect(await call('usage-stats:read')).toEqual({ state: 'unavailable' })
    disposeUsageStats()
    disposeUsageStats = null
    expect(electron.handlers.has('usage-stats:read')).toBe(false)
    expect(electron.handlers.has('usage-stats:choose')).toBe(false)
    expect(electron.handlers.has('usage-stats:mark-used')).toBe(false)
  } finally {
    vi.stubEnv('AI_NOVEL_USAGE_STATS_TEST_ENDPOINT', endpoint)
  }
})

it('只重新注册使用统计控制器后，既有兄弟通道事件仍会送到新控制器', async () => {
  launch()
  expect(await call('usage-stats:choose', true)).toEqual({ success: true })
  await vi.waitFor(() => {
    expect(bodies).toHaveLength(1)
    expect(JSON.parse(fs.readFileSync(statePath, 'utf8'))).toMatchObject({ outbox: [] })
  }, 10_000)

  disposeUsageStats = registerUsageStatsController()

  await call('llm:save-model', {
    id: 'model-re-reg', name: 'Test Model', provider: 'custom', protocol: 'openai', modelName: 'test-model',
    apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:59999/v1', temperature: 0.7, maxTokens: 4096, purposes: ['generation'],
  })

  await vi.waitFor(async () => {
    const view = await call<Extract<UsageStatsView, { sentNewcomerReports: unknown }>>('usage-stats:read')
    expect(view.state).toBe('on')
    expect(view.sentNewcomerReports).toContainEqual(expect.objectContaining({
      fields: expect.objectContaining({ step: 'model_configured' }),
    }))
  }, 10_000)
})
