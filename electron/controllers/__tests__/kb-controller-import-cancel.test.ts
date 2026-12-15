import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>(), projectPath: '', openProject: '' }))

vi.mock('electron', () => ({
  app: { getLocale: vi.fn(() => 'zh-CN') },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: { handle: vi.fn((channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) }) },
}))
vi.mock('../../database', async importOriginal => ({
  ...await importOriginal<typeof import('../../database')>(),
  getCurrentProjectPath: () => mocks.openProject,
}))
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
        ? [{ id: 'embedding', name: '检索', provider: 'custom', protocol: 'openai', baseUrl: 'https://embedding.example/v1', apiKey: 'test-key', modelName: 'model-a', purposes: ['embedding'] }]
        : fallback),
  }
})
vi.mock('../../repositories/finalization-repository', () => ({
  FinalizationRepository: { knowledgeDocumentChapters: () => new Map() },
}))

import { prepareCanonicalStorageFixture } from '../../../test/helpers/canonical-project-fixture'
import { removeDirectoryWithWindowsRetry } from '../../utils/remove-directory'
import { closeConnection, listDocuments } from '../../vector-store'
import { registerKBController } from '../kb-controller'

const call = (channel: string, ...args: unknown[]) => mocks.handlers.get(channel)!({ sender: { id: 1, once: vi.fn() } }, ...args,
  { projectId: 'project', leaseId: 'lease', projectPath: mocks.projectPath }) as Promise<{ success: boolean }>
const importMaterial = () => call('kb:import-planning-text', '海岬上有一座灯塔。', '地点.txt', mocks.projectPath)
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

  expect(await call('kb:cancel-planning-import', mocks.projectPath)).toEqual({ success: true })

  expect(await importing).toMatchObject({ success: false })
  expect(await imported()).toEqual([])
  answer.resolve()
  expect(await importMaterial()).toMatchObject({ success: true })
  expect(await imported()).toEqual(['地点.txt'])
})

it.each([
  ['创作资料', importMaterial],
  ['定稿章节', () => call('kb:import-text', '第一章写到灯塔。', '第1章 灯塔.txt', mocks.projectPath)],
])('等服务商返回时切走了作品，%s不写入', async (_name, start) => {
  const importing = start()
  await vi.waitFor(() => expect(requests).toBe(1))
  mocks.openProject = 'C:\\novels\\another'
  answer.resolve()

  expect(await importing).toMatchObject({ success: false })
  expect(await imported()).toEqual([])
})
