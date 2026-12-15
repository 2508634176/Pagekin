import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>
const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>() }))

vi.mock('electron', () => ({
  app: { on: vi.fn(), off: vi.fn(), quit: vi.fn() },
  ipcMain: { handle: (channel: string, handler: IpcHandler) => { handlers.set(channel, handler) } },
  BrowserWindow: { fromWebContents: (sender: { window: unknown }) => sender.window },
}))
vi.mock('../../services/session-end-hold', () => ({ holdSessionEnd: vi.fn() }))

import { installGlobalDataLocator } from '../../services/app-data-locator'
import { registerUnsavedEditsController } from '../unsaved-edits-controller'
import { installWindowCloseGuard, registerWindowController } from '../window-controller'
import type { UnsavedEdits } from '../../../src/shared/unsaved-edits'
import { listTemporaryDirectory } from '../../../test/helpers/temporary-directory'

const BOOK = '0d4ad7a6-6f0c-4a53-9d8b-0a4f4b8c1e11'
const OTHER_BOOK = '7c1be7a5-3f52-4a0e-8d4b-5f0f6f2b9c22'
const edits = (content: string): UnsavedEdits => ({
  version: 1, tabs: [{ kind: 'resource', uri: 'ai-novel://draft/3', name: '第 3 章', content, savedContent: '原文' }], ledgers: [],
})

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-unsaved-edits-'))
const storage = path.join(root, 'unsaved-edits')
const storedPath = (projectId: string) => path.join(storage, `${projectId}.json`)
installGlobalDataLocator(root, 'test', path.join(root, 'legacy'))

function openWindow() {
  const contentsListeners = new Map<string, () => void>()
  const listeners = new Map<string, (event: { preventDefault(): void }) => void>()
  const sent: Array<{ requestId: string }> = []
  const window = {
    id: 1,
    on: (event: string, listener: (event: { preventDefault(): void }) => void) => { listeners.set(event, listener) },
    close: () => listeners.get('close')?.({ preventDefault: () => undefined }),
    webContents: {
      isDestroyed: () => false,
      isCrashed: () => false,
      isLoadingMainFrame: () => false,
      send: (_channel: string, payload: { requestId: string }) => { sent.push(payload) },
      on: (event: string, listener: () => void) => { contentsListeners.set(event, listener) },
      window: undefined as unknown,
    },
  }
  window.webContents.window = window
  installWindowCloseGuard(window as never)
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender: window.webContents }, ...args)
  return {
    read: (projectId: string) => call('unsaved-edits:read', projectId),
    setAside: (projectId: string) => call('unsaved-edits:set-aside', projectId),
    write: (projectId: string, value: UnsavedEdits | null) => call('unsaved-edits:write', projectId, value),
    lose: (event: 'did-navigate' | 'render-process-gone') => contentsListeners.get(event)!(),
    answerClose: (decision: 'proceed' | 'cancel') => {
      window.close()
      return call('window:resolve-close', sent.at(-1)!.requestId, decision)
    },
  }
}

beforeEach(() => {
  handlers.clear()
  registerWindowController()
  registerUnsavedEditsController()
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(storage, { recursive: true, force: true })
})
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('未保存内容的本机留存', () => {
  it('写下的内容在下次启动的窗口里读得回，各作品分开', async () => {
    const crashed = openWindow()
    await crashed.write(BOOK, edits('灯塔的新段落'))
    await crashed.write(OTHER_BOOK, edits('另一本的新段落'))

    const reopened = openWindow()
    expect(await reopened.read(BOOK)).toEqual(edits('灯塔的新段落'))
    expect(await reopened.read(OTHER_BOOK)).toEqual(edits('另一本的新段落'))
  })

  it('没有未保存内容时不留文件', async () => {
    const window = openWindow()
    await window.write(BOOK, edits('一段'))
    await window.write(BOOK, null)
    expect(listTemporaryDirectory(storage).map(entry => entry.name)).toEqual([])
    expect(await openWindow().read(BOOK)).toBeNull()
  })

  it('这个窗口已经接管的作品不再读文件，重载或页面崩溃后才重新读', async () => {
    const window = openWindow()
    await window.write(BOOK, edits('一段'))
    expect(await window.read(BOOK)).toBeNull()
    for (const event of ['did-navigate', 'render-process-gone'] as const) {
      window.lose(event)
      expect(await window.read(BOOK)).toEqual(edits('一段'))
      await window.write(BOOK, edits('一段'))
    }
  })

  it('关窗放行时删掉已接管的，没接管的不动，之后的写入不再收', async () => {
    const crashed = openWindow()
    await crashed.write(BOOK, edits('一段'))
    await crashed.write(OTHER_BOOK, edits('还没打开过的书'))

    const window = openWindow()
    await window.write(BOOK, edits('作者要放弃的'))
    await window.answerClose('proceed')
    expect(await window.write(BOOK, edits('作者要放弃的'))).toEqual({ success: false })
    expect(listTemporaryDirectory(storage).map(entry => entry.name)).toEqual([`${OTHER_BOOK}.json`])
  })

  it('作者取消关窗时留存不动，还能接着写', async () => {
    const window = openWindow()
    await window.write(BOOK, edits('一段'))
    await window.answerClose('cancel')
    expect(await window.write(BOOK, edits('一段又一段'))).toEqual({ success: true })
    expect(await openWindow().read(BOOK)).toEqual(edits('一段又一段'))
  })

  it('重载后没再打开作品就关窗，留存还在', async () => {
    const window = openWindow()
    await window.write(BOOK, edits('一段'))
    window.lose('did-navigate')
    await window.answerClose('proceed')
    expect(await openWindow().read(BOOK)).toEqual(edits('一段'))
  })

  it.each(['../config', 'C:\\x', ''])('作品编号 %j 不是 UUID 时拒绝读写', async projectId => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(openWindow().read(projectId)).rejects.toThrow()
    await expect(openWindow().write(projectId, edits('一段'))).rejects.toThrow()
    await expect(openWindow().setAside(projectId)).rejects.toThrow()
    expect(fs.existsSync(storage)).toBe(false)
  })

  it.each([
    ['写坏的文件', '{"version":1,"tabs":[{"content":"秘密', 'damaged'],
    ['新版本写的文件', '{"version":2}', 'newer'],
  ])('%s只说明情况，读取不动文件，日志里不带内容', async (_name, stored, problem) => {
    const logged = (['log', 'warn', 'error'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined))
    fs.mkdirSync(storage, { recursive: true })
    fs.writeFileSync(storedPath(BOOK), stored)
    expect(await openWindow().read(BOOK)).toBe(problem)
    expect(fs.readFileSync(storedPath(BOOK), 'utf8')).toBe(stored)
    expect(logged.flatMap(spy => spy.mock.calls.map(String)).join()).not.toContain('秘密')
  })

  it('文件读不了时报错，不当成没有', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    fs.mkdirSync(storedPath(BOOK), { recursive: true })
    await expect(openWindow().read(BOOK)).rejects.toThrow()
  })
})
