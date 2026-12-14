import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Locale } from '../../i18n/types'
import { useLocaleStore } from '../locale-store'
import { useProjectStore } from '../project-store'

const { invoke, alertError } = vi.hoisted(() => ({ invoke: vi.fn(), alertError: vi.fn() }))

vi.mock('../../services/ipc-client', () => ({
  ipc: {
    invoke,
    invokeWithProjectSession: (_context: unknown, channel: string, ...args: unknown[]) => invoke(channel, ...args),
  },
}))

vi.mock('../../components/ui/AlertDialog', () => ({ alertError }))

vi.mock('../../services/project-service', () => ({
  onProjectOpening: vi.fn(),
  onProjectOpened: vi.fn(async () => undefined),
  onProjectClosed: vi.fn(),
}))

const originalLocale = useLocaleStore.getState().locale

function refusal(error: string, requestToken: string) {
  return {
    success: false,
    project: null,
    projectId: '',
    requestToken,
    activeProjectPath: null,
    databaseRestored: true,
    dbReady: true,
    error,
  }
}

async function shownError(locale: Locale, run: () => Promise<unknown>): Promise<string> {
  useLocaleStore.setState({ locale })
  alertError.mockClear()
  await run()
  expect(alertError).toHaveBeenCalledOnce()
  return alertError.mock.calls[0]![0] as string
}

beforeEach(() => {
  invoke.mockReset()
  useProjectStore.setState({ currentProject: null, loading: false })
})

afterEach(() => {
  useLocaleStore.setState({ locale: originalLocale })
})

describe('project open and create refusals from the main process (#474 B4)', () => {
  it('explains a missing project folder in the interface language', async () => {
    invoke.mockImplementation(async (channel: string, _target: unknown, requestToken: string) => (
      channel === 'project:open' ? refusal('Error: PROJECT_DIRECTORY_MISSING', requestToken) : undefined
    ))
    const open = () => useProjectStore.getState().openProject('C:\\novels\\moved')

    expect(await shownError('en-US', open)).toBe(
      'Can’t find the book folder. It may have been moved or renamed. Choose it again.',
    )
    expect(await shownError('zh-CN', open)).toBe('找不到作品文件夹，可能移走或改名了。请重新选择。')
  })

  it('explains that a new project would overwrite an existing folder', async () => {
    invoke.mockImplementation(async (channel: string, _config: unknown, requestToken: string) => (
      channel === 'project:create' ? refusal('Error: PROJECT_DIRECTORY_EXISTS', requestToken) : undefined
    ))
    const create = () => useProjectStore.getState().createProject({
      name: 'Rain', parentGrantId: 'grant-parent', genre: '', targetAudience: '',
    })

    expect(await shownError('en-US', create)).toBe(
      'A folder with this name already exists here and was not overwritten. Choose another name or location.',
    )
    expect(await shownError('zh-CN', create)).toBe('这里已有同名文件夹，没有覆盖。请换个名称或位置。')
  })

  it('explains a project session that went stale while the request was in flight', async () => {
    invoke.mockImplementation(async (channel: string, _target: unknown, requestToken: string) => (
      channel === 'project:open'
        ? refusal('ProjectSessionStaleError: PROJECT_SESSION_DATABASE_MISMATCH', requestToken)
        : undefined
    ))
    const open = () => useProjectStore.getState().openProject('C:\\novels\\A')

    expect(await shownError('en-US', open)).toBe(
      'Nothing was done: the book was switched or reopened. Try again in the current book.',
    )
    expect(await shownError('zh-CN', open)).toBe('没有执行，作品切换或重新打开过。请在当前作品里再试。')
  })
})
