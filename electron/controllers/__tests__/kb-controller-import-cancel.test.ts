import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>(), projectPath: '', openProject: '', apiKey: '', afterShelfRead: async () => {} }))

vi.mock('electron', () => ({
  app: { getLocale: vi.fn(() => 'zh-CN') },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: { handle: vi.fn((channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) }) },
}))
vi.mock('../../database', async importOriginal => ({
  ...await importOriginal<typeof import('../../database')>(),
  getCurrentProjectPath: () => mocks.openProject,
}))
vi.mock('../../vector-store', async importOriginal => {
  const actual = await importOriginal<typeof import('../../vector-store')>()
  return {
    ...actual,
    readDocuments: async (projectPath: string) => {
      const documents = await actual.readDocuments(projectPath)
      await mocks.afterShelfRead()
      return documents
    },
  }
})
vi.mock('../../services/project-access', () => ({
  projectAccess: { assertCurrentProjectContext: vi.fn(() => ({ rootPath: mocks.projectPath })) },
}))
vi.mock('../../utils/config-utils', async importOriginal => {
  const actual = await importOriginal<typeof import('../../utils/config-utils')>()
  return {
    ...actual,
    readJsonFile: vi.fn((file: string, fallback: unknown) => file === actual.GLOBAL_CONFIG_PATH
      ? { defaultEmbeddingModelId: 'embedding' }
      : file === actual.MODELS_CONFIG_PATH
        ? [{ id: 'embedding', name: '检索', provider: 'custom', protocol: 'openai', baseUrl: 'https://embedding.example/v1', apiKey: mocks.apiKey, modelName: 'model-a', purposes: ['embedding'] }]
        : fallback),
  }
})
vi.mock('../../repositories/finalization-repository', () => ({
  FinalizationRepository: { knowledgeDocumentChapters: () => new Map() },
}))

import type { PlanningReplacement } from '../../../src/shared/planning-import'
import { prepareCanonicalStorageFixture } from '../../../test/helpers/canonical-project-fixture'
import { removeDirectoryWithWindowsRetry } from '../../utils/remove-directory'
import { withKnowledgeSourceGate } from '../../services/knowledge-source-gate'
import { closeConnection, listDocuments } from '../../vector-store'
import { getProjectDataRoot } from '../../services/project-data-locator'
import { registerKBController } from '../kb-controller'

const call = (channel: string, ...args: unknown[]) => mocks.handlers.get(channel)!({ sender: { id: 1, once: vi.fn() } }, ...args,
  { projectId: 'project', leaseId: 'lease', projectPath: mocks.projectPath }) as Promise<{ success: boolean }>
const importMaterial = (importId = 'places', text = '海岬上有一座灯塔。', fileName = '地点.txt', replaces: readonly PlanningReplacement[] = []) => call('kb:import-planning-text', text, fileName, mocks.projectPath, replaces, importId)
const importChapter = () => call('kb:import-text', '第一章写到灯塔。', '第1章 灯塔.txt', mocks.projectPath)
const cancelImport = (importId = 'places') => call('kb:cancel-planning-import', mocks.projectPath, importId)
const imported = async () => (await listDocuments(mocks.projectPath)).map(({ fileName }) => fileName)

function deferred<T = void>() {
  let resolve!: (value: T) => void
  return { promise: new Promise<T>(done => { resolve = done }), resolve }
}

let answer: ReturnType<typeof deferred<void>>
let requests: number

beforeEach(() => {
  mocks.handlers.clear()
  fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
  mocks.projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache/import-cancel-'))
  mocks.openProject = mocks.projectPath
  mocks.apiKey = 'test-key'
  mocks.afterShelfRead = async () => {}
  prepareCanonicalStorageFixture(mocks.projectPath)
  registerKBController()
  answer = deferred<void>()
  requests = 0
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (_url: string, { signal }: RequestInit) => {
    requests += 1
    await Promise.race([answer.promise, new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))])
    return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }))
  }))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  closeConnection(mocks.projectPath)
  await removeDirectoryWithWindowsRetry(mocks.projectPath)
})

it('取消导入时不等服务商返回，这一份不写入，之后还能再导入', async () => {
  const importing = importMaterial()
  await vi.waitFor(() => expect(requests).toBe(1))

  expect(await cancelImport()).toEqual({ success: true })

  expect(await importing).toMatchObject({ success: false })
  expect(await imported()).toEqual([])
  answer.resolve()
  expect(await importMaterial()).toMatchObject({ success: true })
  expect(await imported()).toEqual(['地点.txt'])
})

it('同一部作品里同时有两次导入，取消一次不影响另一次', async () => {
  const cancelled = importMaterial()
  const kept = importMaterial('people', '渡口住着摆渡人。', '人物.txt')
  await vi.waitFor(() => expect(requests).toBe(2))

  await cancelImport()
  expect(await cancelled).toMatchObject({ success: false })
  answer.resolve()

  expect(await kept).toMatchObject({ success: true })
  expect(await imported()).toEqual(['人物.txt'])
})

async function whileWaitingForGate(start: () => Promise<{ success: boolean }>, interrupt: () => unknown) {
  const busy = deferred()
  const holding = withKnowledgeSourceGate(getProjectDataRoot(mocks.projectPath), () => busy.promise)
  const importing = start()
  answer.resolve()
  await new Promise(resolve => setTimeout(resolve, 50))
  await interrupt()
  busy.resolve()
  await holding
  return importing
}

it.each([['服务商已配好', 'test-key'], ['没有 Key，只存文本', '']])('%s，等知识库空出来时取消，这一份不写入', async (_name, apiKey) => {
  mocks.apiKey = apiKey

  expect(await whileWaitingForGate(importMaterial, cancelImport)).toMatchObject({ success: false })

  expect(await imported()).toEqual([])
})

async function storeOldPlaces(): Promise<PlanningReplacement[]> {
  await importMaterial('first', '旧的地名表。', '旧地点.txt')
  const [old] = await listDocuments(mocks.projectPath)
  return [{ id: old.id, contentHash: createHash('sha256').update('旧的地名表。').digest('hex') }]
}

function cancelOnSecondShelfRead() {
  let reads = 0
  mocks.afterShelfRead = async () => {
    reads += 1
    if (reads === 2) await cancelImport()
  }
}

it('拿到写锁后还在读已有资料时取消，这一份不写入', async () => {
  mocks.apiKey = ''
  cancelOnSecondShelfRead()

  expect(await importMaterial()).toMatchObject({ success: false })

  expect(await imported()).toEqual([])
})

it.each([
  ['新资料要替换旧的', false],
  ['资料已存过、只清理旧的', true],
])('%s，拿到写锁后还在读已有资料时取消，旧资料不动', async (_name, alreadyStored) => {
  mocks.apiKey = ''
  const replaces = await storeOldPlaces()
  if (alreadyStored) await importMaterial()
  const before = await imported()
  cancelOnSecondShelfRead()

  expect(await importMaterial('places', undefined, undefined, replaces)).toMatchObject({ success: false })

  expect(await imported()).toEqual(before)
})

it('资料已存过、要替换旧的时，等知识库空出来时取消，旧资料不清理', async () => {
  mocks.apiKey = ''
  const replaces = await storeOldPlaces()
  await importMaterial()

  expect(await whileWaitingForGate(() => importMaterial('places', undefined, undefined, replaces), cancelImport)).toMatchObject({ success: false })

  expect((await imported()).sort()).toEqual(['地点.txt', '旧地点.txt'])
})

it.each([
  ['创作资料', () => importMaterial()],
  ['定稿章节', () => importChapter()],
])('没有 Key，等知识库空出来时切走了作品，%s不写入', async (_name, start) => {
  mocks.apiKey = ''

  expect(await whileWaitingForGate(start, () => { mocks.openProject = 'C:\\novels\\another' })).toMatchObject({ success: false })

  expect(await imported()).toEqual([])
})

it.each([
  ['创作资料', () => importMaterial()],
  ['定稿章节', importChapter],
])('等服务商返回时切走了作品，%s不写入', async (_name, start) => {
  const importing = start()
  await vi.waitFor(() => expect(requests).toBe(1))
  mocks.openProject = 'C:\\novels\\another'
  answer.resolve()

  expect(await importing).toMatchObject({ success: false })
  expect(await imported()).toEqual([])
})
