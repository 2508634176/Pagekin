import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BeginGenerationRequest, GenerationOwnerChannels } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile, ProjectSessionContext } from '../../../src/shared/ipc-channels'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  globalRoot: '',
  appListeners: new Map<string, Set<() => void>>(),
}))

vi.mock('electron', () => ({
  app: {
    on: vi.fn((event: string, listener: () => void) => {
      const set = mocks.appListeners.get(event) ?? new Set<() => void>()
      set.add(listener)
      mocks.appListeners.set(event, set)
    }),
    off: vi.fn((event: string, listener: () => void) => {
      mocks.appListeners.get(event)?.delete(listener)
    }),
    quit: vi.fn(),
  },
  BrowserWindow: {
    fromWebContents: vi.fn(),
  },
  ipcMain: {
    handle: (channel: string, handler: Handler) => mocks.handlers.set(channel, handler),
  },
}))
vi.mock('../../services/app-data-locator', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/app-data-locator')>(),
  getGlobalDataRoot: () => mocks.globalRoot,
}))
vi.mock('../kb-controller', () => ({
  getEmbeddingConfig: () => null,
  getRerankConfig: () => ({ kind: 'none', reason: 'not-configured' }),
}))

import { registerGenerationController } from '../generation-controller'
import { installWindowCloseGuard } from '../window-controller'
import { ModelExecutionLeaseRegistry } from '../../services/model-execution-lease'
import { projectAccess } from '../../services/project-access'
import { createProjectDatabase, initProjectDatabase, closeProjectDatabase, getProjectDb } from '../../database'

class FakeWebContents extends EventEmitter {
  destroyed = false
  mainFrameDestroyed = false
  readonly send = vi.fn()
  readonly mainFrame = {
    isDestroyed: () => this.mainFrameDestroyed,
  }
  isDestroyed() {
    return this.destroyed
  }
  isCrashed() {
    return this.destroyed
  }
  isLoadingMainFrame() {
    return false
  }
}

const model: ModelProfile = {
  id: 'fixture',
  name: '合成模型',
  provider: 'openai',
  protocol: 'openai',
  modelName: 'gpt-4.1',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'synthetic-only',
  maxTokens: 1024,
  temperature: 0.7,
  purposes: ['generation'],
}

let root: string
let session: ProjectSessionContext

beforeAll(() => {
  registerGenerationController({
    modelExecutionLeases: new ModelExecutionLeaseRegistry({ loadModel: () => model }),
    loadModel: () => model,
    rememberContextWindow: () => {},
  })
})

beforeEach(() => {
  const cache = path.resolve('.runtime/.cache/b17-pr08/subscriber-disposal')
  fs.mkdirSync(cache, { recursive: true })
  root = fs.mkdtempSync(path.join(cache, 'sub-'))
  mocks.globalRoot = path.join(root, 'global')
  fs.mkdirSync(mocks.globalRoot, { recursive: true })
  const project = projectAccess.createProject(root, '合成小说')
  createProjectDatabase(project.rootPath)
  initProjectDatabase(project.rootPath)
  getProjectDb()!.exec("INSERT INTO project_core(id,project_name,global_guidance) VALUES('main','合成小说','保留作者事实')")
  const lease = projectAccess.beginSession(project)
  session = { projectId: project.projectId, projectPath: project.rootPath, leaseId: lease.leaseId }
})

afterEach(() => {
  closeProjectDatabase()
  projectAccess.invalidateCurrentSession()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

function invoke<C extends keyof GenerationOwnerChannels>(sender: FakeWebContents, channel: C, ...args: GenerationOwnerChannels[C]['args']) {
  return mocks.handlers.get(channel)!({ sender }, ...args, { ...session }) as Promise<GenerationOwnerChannels[C]['return']>
}

const baseSelection: BeginGenerationRequest = {
  operation: 'draft',
  uiActionNonce: 'subscriber-click',
  modelId: 'fixture',
  selectedDraftIds: [],
  selectedFinalizedDraftIds: [],
  promptKeys: ['first_chapter_draft'],
  skillStages: [],
  output: 'visible-text',
}

function stubStream(content = '生成的正文', reasoning = '思考过程') {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(
          `data: ${JSON.stringify({ choices: [{ delta: { content, reasoning_content: reasoning }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
        ))
        controller.close()
      },
    }),
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('失效帧订阅防泄漏与渲染崩溃诊断落盘（#1406）', () => {
  it('同一 sender 重复调用 IPC 只注册一次 destroyed 与 render-process-gone 监听器', async () => {
    const sender = new FakeWebContents()
    for (let i = 0; i < 15; i += 1) {
      await invoke(sender, 'generation:list', ['draft'])
    }
    expect(sender.listenerCount('destroyed')).toBe(1)
    expect(sender.listenerCount('render-process-gone')).toBe(1)
  })

  it('render-process-gone 触发后自动退订并移除监听器，不再推送 snapshot 与 reasoning', async () => {
    stubStream()
    const sender = new FakeWebContents()
    const run = await invoke(sender, 'generation:begin', baseSelection)
    sender.emit('render-process-gone', {}, { reason: 'crashed', exitCode: -1073741819 })

    expect(sender.listenerCount('destroyed')).toBe(0)
    expect(sender.listenerCount('render-process-gone')).toBe(0)

    const liveSender = new FakeWebContents()
    await invoke(liveSender, 'generation:execute', {
      handle: run.handle,
      invocationNonce: 'req-after-gone',
      task: { purpose: 'draft', output: 'visible-text', messages: [{ role: 'user', content: '继续写' }] },
    })
    expect(sender.send).not.toHaveBeenCalled()
    expect(liveSender.send).toHaveBeenCalledWith('generation:snapshot', expect.objectContaining({ runId: run.handle.runId }))
    expect(liveSender.send).toHaveBeenCalledWith('generation:reasoning', expect.objectContaining({ runId: run.handle.runId }))
  })

  it('mainFrame 已销毁但 webContents.isDestroyed() 仍为 false 时不调 send 并移除订阅', async () => {
    stubStream()
    const staleSender = new FakeWebContents()
    const run = await invoke(staleSender, 'generation:begin', baseSelection)
    staleSender.mainFrameDestroyed = true

    const liveSender = new FakeWebContents()
    await invoke(liveSender, 'generation:execute', {
      handle: run.handle,
      invocationNonce: 'req-disposed-frame',
      task: { purpose: 'draft', output: 'visible-text', messages: [{ role: 'user', content: '继续写' }] },
    })

    expect(staleSender.send).not.toHaveBeenCalled()
    expect(staleSender.listenerCount('destroyed')).toBe(0)
    expect(staleSender.listenerCount('render-process-gone')).toBe(0)
    expect(liveSender.send).toHaveBeenCalledWith('generation:snapshot', expect.objectContaining({ runId: run.handle.runId }))
  })

  it('window-controller 在 render-process-gone 与 unresponsive 时将 reason、exitCode 与活跃运行摘要持久化落盘', async () => {
    const sender = new FakeWebContents()
    const run = await invoke(sender, 'generation:begin', { ...baseSelection, uiActionNonce: 'crash-forensics' })

    const windowEmitter = new EventEmitter()
    const fakeWindow = Object.assign(windowEmitter, {
      id: 42,
      webContents: sender,
      isDestroyed: () => false,
    })
    installWindowCloseGuard(fakeWindow as never)

    sender.emit('render-process-gone', {}, { reason: 'crashed', exitCode: -1073741819 })
    windowEmitter.emit('unresponsive')

    const logPath = path.join(mocks.globalRoot, 'logs', 'renderer-diagnostics.jsonl')
    expect(fs.existsSync(logPath)).toBe(true)
    const records = fs.readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({
      event: 'render-process-gone',
      windowId: 42,
      reason: 'crashed',
      exitCode: -1073741819,
      activeRuns: [expect.objectContaining({
        projectId: session.projectId,
        runId: run.handle.runId,
        operation: 'draft',
      })],
    })
    expect(records[1]).toMatchObject({
      event: 'unresponsive',
      windowId: 42,
      reason: 'unresponsive',
      exitCode: null,
      activeRuns: [expect.objectContaining({
        projectId: session.projectId,
        runId: run.handle.runId,
      })],
    })
  })
})
