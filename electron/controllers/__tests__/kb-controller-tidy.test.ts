import type { Connection } from '@lancedb/lancedb'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const PROJECT = 'C:/projects/A'
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  beforeClose: [] as Array<(context: { projectPath: string }) => void>,
  sent: [] as unknown[],
}))

vi.mock('electron', () => ({
  app: { getLocale: () => 'zh-CN' },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (...message: unknown[]) => { mocks.sent.push(message) } } }] },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: { handle: (channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) } },
}))
vi.mock('../../database', () => ({
  getCurrentProjectPath: () => 'C:/projects/A',
  onProjectDatabaseBeforeClose: (listener: (context: { projectPath: string }) => void) => { mocks.beforeClose.push(listener) },
}))
vi.mock('../../services/project-access', () => ({ projectAccess: { assertCurrentProjectContext: () => ({ rootPath: 'C:/projects/A' }) } }))
vi.mock('../../services/project-storage-preflight', () => ({ assertKnowledgeBaseStoragePathSupported: vi.fn(), projectStoragePreflightFailure: vi.fn() }))
vi.mock('../../services/project-data-locator', () => ({ getProjectDataRoot: (projectPath: string) => `${projectPath}/.ai-novel` }))

import { registerKBController } from '../kb-controller'
import { knowledgeTidySettled, tidyKnowledgeTables } from '../../services/knowledge-tidy'

beforeAll(registerKBController)
beforeEach(() => { mocks.sent.length = 0 })

it.each([
  ['作者点停止', () => mocks.handlers.get('kb:tidy-stop')!({ sender: { id: 1 } }, PROJECT, { projectId: 'A', leaseId: 'lease', projectPath: PROJECT })],
  ['换到别的作品', async () => { for (const listener of mocks.beforeClose) listener({ projectPath: PROJECT }) }],
])('%s时做完这一步就停，界面先说正在停再收起', async (_name, stop) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  let finishStep!: () => void
  const optimized: string[] = []
  const library = {
    tableNames: async () => ['chunks', 'documents'],
    openTable: async (name: string) => ({
      stats: async () => ({ fragmentStats: { numFragments: 50 } }),
      version: async () => 1,
      close: () => {},
      optimize: () => {
        optimized.push(name)
        if (optimized.length <= 2) vi.advanceTimersByTime(1_000)
        return optimized.length === 3 ? new Promise<void>(resolve => { finishStep = resolve }) : Promise.resolve()
      },
    }),
  } as unknown as Connection
  try {
    await tidyKnowledgeTables(PROJECT, async () => library, () => ({ text: ['chunks', 'documents'], vectors: [] }))
    await vi.waitFor(() => expect(optimized).toEqual(['chunks', 'documents', 'chunks']))
    vi.advanceTimersByTime(3_000)
    await stop()
    finishStep()
    await knowledgeTidySettled(PROJECT)

    expect(optimized).toHaveLength(3)
    const progress = { projectPath: PROJECT, step: 2, total: 3 }
    expect(mocks.sent).toEqual([
      ['kb:tidy-progress', { ...progress, stopping: false }],
      ['kb:tidy-progress', { ...progress, stopping: true }],
      ['kb:tidy-progress', { projectPath: PROJECT, ended: true }],
    ])
  } finally { vi.useRealTimers() }
})
