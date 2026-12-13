import { beforeAll, beforeEach, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>(), setTitle: vi.fn() }))

vi.mock('electron', () => ({
  app: { getLocale: () => 'zh-CN' },
  ipcMain: { handle: (channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) } },
}))
vi.mock('../../database', () => ({ getCurrentProjectPath: () => 'C:/projects/A', getProjectDb: () => null }))
vi.mock('../../services/project-access', () => ({
  projectAccess: { assertCurrentProjectContext: () => ({ rootPath: 'C:/projects/A', projectId: 'project-A' }) },
}))
vi.mock('../../services/chapter-retitle-service', () => ({ setChapterTitle: mocks.setTitle }))

import { registerChapterLifecycleController } from '../chapter-lifecycle-controller'

const request = { chapterNumber: 3, expectedTitle: '雨夜车站', title: '末班车不停' }
const invoke = (projectPath: string) => mocks.handlers.get('db:blueprint-set-title')!({}, request, projectPath,
  { projectId: 'project-A', leaseId: 'lease-A', projectPath: 'C:/projects/A' })

beforeAll(() => registerChapterLifecycleController({} as never))
beforeEach(() => {
  mocks.setTitle.mockReset().mockReturnValue({ success: true, status: 'updated' })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

it('项目路径相符时按当前作品改章名', async () => {
  await expect(invoke('C:/projects/A')).resolves.toEqual({ success: true, status: 'updated' })
  expect(mocks.setTitle).toHaveBeenCalledWith('project-A', request)
})

it('项目路径不符时不改章名', async () => {
  await expect(invoke('C:/projects/B')).resolves.toMatchObject({ success: false })
  expect(mocks.setTitle).not.toHaveBeenCalled()
})
