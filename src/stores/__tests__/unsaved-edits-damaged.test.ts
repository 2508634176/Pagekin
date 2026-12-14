import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProjectData } from '../../shared/ipc-channels'
import { installGlobalDataLocator } from '../../../electron/services/app-data-locator'
import { writeJsonFile } from '../../../electron/utils/config-utils'
import { registerUnsavedEditsController } from '../../../electron/controllers/unsaved-edits-controller'
import { listTemporaryDirectory } from '../../../test/helpers/temporary-directory'
import { useEditorStore } from '../editor-store'
import { useLocaleStore } from '../locale-store'
import { useProjectStore } from '../project-store'
import { flushUnsavedEdits, stopUnsavedEditsMirror } from '../unsaved-edits-mirror'
import { useWorkflowStore } from '../workflow-store'

type Handler = (event: { sender: object }, ...args: unknown[]) => Promise<unknown>
const mocks = vi.hoisted(() => ({ handlers: new Map<string, unknown>(), invoke: vi.fn(), alertError: vi.fn() }))

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: unknown) => { mocks.handlers.set(channel, handler) } } }))
vi.mock('../../services/ipc-client', () => ({
  ipc: { invoke: mocks.invoke, invokeWithProjectSession: (_session: unknown, channel: string, ...args: unknown[]) => mocks.invoke(channel, ...args) },
}))
vi.mock('../../components/ui/AlertDialog', () => ({ alertError: mocks.alertError }))
vi.mock('../../services/project-service', () => ({
  disableProjectBindingsPreservingDrafts: vi.fn(), onProjectOpening: vi.fn(), onProjectOpened: vi.fn(), onProjectClosed: vi.fn(),
}))

const BOOK = {
  id: '0d4ad7a6-6f0c-4a53-9d8b-0a4f4b8c1e11', name: '灯塔', path: 'C:\\novels\\灯塔', sessionLease: 'lease',
  novelConfig: { genre: '玄幻', coreOutline: '' }, characterStates: '', createdAt: '', updatedAt: '',
} as unknown as ProjectData
const DRAFT = 'ai-novel://draft/3'
const KEPT = `${BOOK.id}.json`
const DAMAGED = '上次没保存的内容已损坏，没能恢复。之后的修改会照常留底。'
const UNREADABLE = '上次没保存的内容暂时取不回。请随时保存，重新打开会再试。'
const NEWER = '上次没保存的内容来自新版书童。请随时保存，更新后再打开。'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-damaged-edits-'))
const storage = path.join(root, 'unsaved-edits')
const keptPath = path.join(storage, KEPT)
installGlobalDataLocator(root, 'test', path.join(root, 'legacy'))

const prose = { kind: 'resource', uri: DRAFT, name: '第 3 章', content: '原文加一段', savedContent: '原文' }
const withLedger = (ledger: object) => JSON.stringify({ version: 1, tabs: [prose], ledgers: [ledger] })
const blueprints = (savedBlueprints: unknown) => withLedger({
  key: 'chapter-card-editor', entry: { blueprints: [{ chapterNumber: 2, title: '我的题' }], dirtyChapterNumbers: [2], savedBlueprints },
})

let saved: Record<string, unknown>
let renderer: object

function crash() {
  stopUnsavedEditsMirror()
  renderer = {}
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useProjectStore.setState({ currentProject: null, loading: false, projectSessionEpoch: 0 })
}
async function open(): Promise<string[]> {
  mocks.alertError.mockClear()
  expect(await useProjectStore.getState().openProject(BOOK.path)).toBe(true)
  return mocks.alertError.mock.calls.map(([message]) => message as string)
}
async function write(content: string) {
  useEditorStore.getState().openFile({ id: DRAFT, name: '第 3 章', type: 'chapter', filePath: DRAFT, content, savedContent: '原文', dirty: true, projectKey: BOOK.path })
  await flushUnsavedEdits()
}
const openProse = () => useEditorStore.getState().tabs.map(tab => tab.content)
const files = () => listTemporaryDirectory(storage).map(entry => entry.name)
const setAside = () => files().filter(name => name !== KEPT).map(name => fs.readFileSync(path.join(storage, name), 'utf8'))
function store(content: string) {
  fs.mkdirSync(storage, { recursive: true })
  fs.writeFileSync(keptPath, content)
}
function failOnKept(method: 'readFileSync' | 'renameSync', code: string) {
  const real = fs[method] as (...args: unknown[]) => unknown
  return vi.spyOn(fs, method).mockImplementation(((...args: unknown[]) => {
    if (args[0] === keptPath) throw Object.assign(new Error(code), { code })
    return real(...args)
  }) as never)
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  mocks.handlers.clear()
  registerUnsavedEditsController()
  saved = {
    'project:recent-list': [],
    'db:draft-get-full': { id: 3, chapterNumber: 3, status: 'draft', content: '原文' },
    'db:blueprint-get-all': [{ chapterNumber: 2, title: '旧题' }],
  }
  mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    if (channel === 'project:open') return { success: true, project: BOOK, requestToken: args[1], activeProjectPath: BOOK.path, databaseRestored: true, dbReady: true }
    const handler = mocks.handlers.get(channel) as Handler | undefined
    if (handler) return handler({ sender: renderer }, ...args)
    if (!(channel in saved)) throw new Error(`Unexpected channel ${channel}`)
    if (saved[channel] instanceof Error) throw saved[channel]
    return saved[channel]
  })
  useLocaleStore.setState({ locale: 'zh-CN' })
  useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
  crash()
})
afterEach(() => {
  vi.restoreAllMocks()
  stopUnsavedEditsMirror()
  fs.rmSync(storage, { recursive: true, force: true })
})
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('留存文件坏了以后，崩溃保护照常', () => {
  it.each([
    ['写了一半', '{"version":1,"tabs":[{"content":"秘密'],
    ['空文件', ''],
    ['全是零字节', '\0'.repeat(64)],
    ['不是留存的内容', 'null'],
    ['没有版本号', JSON.stringify({ tabs: [prose], ledgers: [] })],
    ['缺少内容', '{"version":1}'],
    ['设定的内容是空的', withLedger({ key: 'config', entry: { baseValue: null, draftValue: null } })],
    ['不认识的一类内容', withLedger({ key: 'other', entry: {} })],
    ['不认识的一类内容，里面是空的', withLedger({ key: 'other', entry: { dirtyChapterNumbers: [], savedBlueprints: [], blueprints: [] } })],
    ['标签没有名字', JSON.stringify({ version: 1, tabs: [{ kind: 'copy', content: '一段' }], ledgers: [] })],
    ['原来的蓝图是对象', blueprints({})],
    ['原来的蓝图是字符串', blueprints('x')],
    ['原来的蓝图是空串', blueprints('')],
    ['原来的蓝图是数字', blueprints(5)],
    ['原来的蓝图里有空值', blueprints([null])],
    ['没写改过哪几章', withLedger({ key: 'chapter-card-editor', entry: { blueprints: [{ chapterNumber: 2, title: '我的题' }], savedBlueprints: [] } })],
    ['改过的章号是文字', withLedger({ key: 'chapter-card-editor', entry: { blueprints: [{ chapterNumber: 2, title: '我的题' }], dirtyChapterNumbers: ['2'], savedBlueprints: [] } })],
  ])('%s：坏文件原样改名留下，提示一次，新写的在再次崩溃后接回', async (_name, damaged) => {
    store(damaged)
    expect(await open()).toEqual([DAMAGED])
    await write('坏了以后新写的')
    expect(setAside()).toEqual([damaged])

    crash()
    expect(await open()).toEqual([])
    expect(openProse()).toEqual(['坏了以后新写的'])
    expect(setAside()).toEqual([damaged])
    expect(vi.mocked(console.warn).mock.calls.concat(vi.mocked(console.error).mock.calls).join()).not.toContain('秘密')
  })

  it('蓝图读不出时，原来的蓝图坏了也一样', async () => {
    saved['db:blueprint-get-all'] = new Error('database is locked')
    store(blueprints({}))
    expect(await open()).toEqual([DAMAGED])
    expect(setAside()).toEqual([blueprints({})])
  })

  it('坏两次各留一份，后一份不盖掉前一份', async () => {
    for (const damaged of ['第一份', '第二份']) {
      store(damaged)
      expect(await open()).toEqual([DAMAGED])
      crash()
    }
    expect(setAside().sort()).toEqual(['第一份', '第二份'])
  })

  it('改名失败时不接管，文件不动，下次再试', async () => {
    store('坏的')
    const rename = failOnKept('renameSync', 'EPERM')
    expect(await open()).toEqual([UNREADABLE])
    await write('新写的')
    expect(files()).toEqual([KEPT])
    expect(fs.readFileSync(keptPath, 'utf8')).toBe('坏的')

    rename.mockRestore()
    crash()
    expect(await open()).toEqual([DAMAGED])
    expect(setAside()).toEqual(['坏的'])
  })
})

describe('留存没有坏，不改名', () => {
  const good = JSON.stringify({ version: 1, tabs: [prose], ledgers: [] })

  it.each(['EACCES', 'EBUSY', 'EPERM', 'EIO', 'EMFILE'])('暂时读不出（%s）时文件不动，下次打开接回', async code => {
    store(good)
    vi.spyOn(fs, 'existsSync').mockImplementation(() => false)
    const reading = failOnKept('readFileSync', code)
    expect(await open()).toEqual([UNREADABLE])
    await write('这次写的')
    expect(files()).toEqual([KEPT])

    reading.mockRestore()
    expect(fs.readFileSync(keptPath, 'utf8')).toBe(good)
    crash()
    expect(await open()).toEqual([])
    expect(openProse()).toEqual(['原文加一段'])
  })

  it('新版书童写的文件不动，提示更新', async () => {
    const newer = JSON.stringify({ version: 2, 内容: '新版写的' })
    store(newer)
    expect(await open()).toEqual([NEWER])
    await write('这次写的')
    expect(files()).toEqual([KEPT])
    expect(fs.readFileSync(keptPath, 'utf8')).toBe(newer)
  })

  it('已保存的正文读不出时，留存给副本，不当成坏文件', async () => {
    saved['db:draft-get-full'] = new Error('database is locked')
    store(good)
    expect(await open()).toEqual([])
    expect(openProse()).toEqual(['原文加一段'])
    await flushUnsavedEdits()
    expect(files()).toEqual([KEPT])
  })

  it('已保存的角色名单不对时，文件不动，下次再试', async () => {
    const roster = withLedger({ key: 'character-editor-drafts', entry: { baseValue: [], draftValue: [{ name: '林岚' }] }, revisions: { rosterRevision: 7, identityRevision: 2 } })
    saved['db:character-roster-read'] = { revision: 7, identityRevision: 2, status: 'ready' }
    store(roster)
    expect(await open()).toEqual([UNREADABLE])
    await write('这次写的')
    expect(files()).toEqual([KEPT])
    expect(fs.readFileSync(keptPath, 'utf8')).toBe(roster)
  })
})

it('接管时清掉本作品写到一半的残留，别的文件不动', async () => {
  const uuid = '7c1be7a5-3f52-4a0e-8d4b-5f0f6f2b9c22'
  fs.mkdirSync(storage, { recursive: true })
  const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('强行结束') })
  const unlink = vi.spyOn(fs, 'unlinkSync').mockImplementation(() => undefined)
  expect(() => writeJsonFile(keptPath, { version: 1 })).toThrow('强行结束')
  rename.mockRestore()
  unlink.mockRestore()
  expect(files()).toEqual([expect.stringMatching(/\.tmp$/)])
  const others = [`.${uuid}.json.4321.${uuid}.tmp`, `.${KEPT}.说明.tmp`, `${KEPT}.tmp`]
  for (const name of others) fs.writeFileSync(path.join(storage, name), '一段正文')
  expect(await open()).toEqual([])
  await flushUnsavedEdits()
  expect(files().sort()).toEqual(others.sort())
})
