import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { discardChangesThenRequestInstall } from '../../components/updates/update-install-discard'
import type { UnsavedEdits } from '../../shared/unsaved-edits'
import { useCharacterStore } from '../character-store'
import { useEditorStore } from '../editor-store'
import { useProjectStore } from '../project-store'
import { claimUnsavedEdits, stopUnsavedEditsMirror } from '../unsaved-edits-mirror'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../services/ipc-client', () => ({ ipc: { invoke, invokeWithProjectSession: vi.fn() } }))

const BOOK = { projectId: 'book', projectPath: 'C:\\novels\\灯塔', leaseId: 'lease' }
const COPY = { projectId: 'book', projectPath: 'D:\\备份\\灯塔', leaseId: 'lease-copy' }
const OTHER = { projectId: 'other', projectPath: 'C:\\novels\\雾港', leaseId: 'lease-other' }

let stored: Record<string, UnsavedEdits | null>
const writes = () => invoke.mock.calls.filter(([channel]) => channel === 'unsaved-edits:write').length
const contents = (projectId = 'book') => stored[projectId]?.tabs.map(tab => tab.content) ?? null

function openDraft(session = BOOK, id = 3) {
  const filePath = `ai-novel://draft/${id}`
  useEditorStore.getState().openFile({ id: filePath, name: `第 ${id} 章`, type: 'chapter', filePath, content: '原文', savedContent: '原文', projectKey: session.projectPath })
  return useEditorStore.getState().activeTabId!
}

async function claim(session = BOOK) {
  claimUnsavedEdits(session)
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  stored = {}
  invoke.mockReset()
  invoke.mockImplementation(async (_channel: string, projectId: string, edits: UnsavedEdits | null) => {
    stored[projectId] = edits
    return { success: true }
  })
  useProjectStore.setState({ currentProject: null })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
})
afterEach(() => {
  stopUnsavedEditsMirror()
  vi.useRealTimers()
})

describe('未保存内容随编辑写到本机', () => {
  it('打字后 3 秒内写一次，一直打字也照写', async () => {
    await claim()
    const tab = openDraft()
    const before = writes()
    for (let second = 1; second <= 6; second += 1) {
      useEditorStore.getState().updateTabContent(tab, '字'.repeat(second))
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(contents()).toEqual(['字'.repeat(6)])
    expect(writes() - before).toBeLessThanOrEqual(3)
  })

  it.each([
    ['保存', (tab: string) => useEditorStore.getState().markTabSaved(tab, '新段落')],
    ['关掉标签', (tab: string) => useEditorStore.getState().closeTab(tab)],
    ['清掉作品的标签', () => useEditorStore.getState().clearProjectTabs(BOOK.projectPath)],
  ])('%s后马上移除，不等 3 秒', async (_name, settle) => {
    await claim()
    const tab = openDraft()
    useEditorStore.getState().updateTabContent(tab, '新段落')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(contents()).toEqual(['新段落'])
    settle(tab)
    await vi.advanceTimersByTimeAsync(0)
    expect(stored.book).toBeNull()
  })

  it('保存期间又打了字，马上换成新的已保存原文', async () => {
    await claim()
    const tab = openDraft()
    useEditorStore.getState().updateTabContent(tab, '第一段')
    useEditorStore.getState().updateTabContent(tab, '第一段第二段')
    useEditorStore.getState().settleTabSave(tab, { content: '第一段', contentRevision: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(stored.book?.tabs).toEqual([expect.objectContaining({ content: '第一段第二段', savedContent: '第一段' })])
  })

  it('账本里的修改放弃后马上移除', async () => {
    await claim()
    const ledger = (projects: object[]) => JSON.stringify({ version: 1, projects })
    useEditorStore.getState().setDraftLedger('config', ledger([{ projectKey: BOOK.projectPath, baseValue: { genre: '悬疑' }, draftValue: { genre: '奇幻' } }]))
    await vi.advanceTimersByTimeAsync(3_000)
    expect(stored.book?.ledgers).toHaveLength(1)
    const other = { projectKey: OTHER.projectPath, baseValue: { genre: '武侠' }, draftValue: { genre: '科幻' } }
    useEditorStore.getState().setDraftLedger('config', ledger([other]))
    await vi.advanceTimersByTimeAsync(3_000)
    useEditorStore.getState().setDraftLedger('config', ledger([other, { projectKey: BOOK.projectPath, baseValue: 1, draftValue: 2 }]))
    await vi.advanceTimersByTimeAsync(3_000)
    expect(stored.book?.ledgers).toHaveLength(1)
    useEditorStore.getState().setDraftLedger('config', ledger([other]))
    await vi.advanceTimersByTimeAsync(0)
    expect(stored.book).toBeNull()
  })

  it('没接管的作品不写也不删', async () => {
    await claim()
    const tab = openDraft(OTHER)
    useEditorStore.getState().updateTabContent(tab, '还没恢复完')
    await vi.advanceTimersByTimeAsync(3_000)
    useEditorStore.getState().closeTab(tab)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(stored).not.toHaveProperty('other')
  })

  it('原作品的未保存内容还在内存里时，打开同一编号的副本不会删掉它', async () => {
    await claim()
    useEditorStore.getState().updateTabContent(openDraft(), '原作品里没保存的')
    await vi.advanceTimersByTimeAsync(3_000)

    await claim(COPY)
    expect(contents()).toEqual(['原作品里没保存的'])
    useEditorStore.getState().updateTabContent(openDraft(COPY, 4), '副本里没保存的')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(contents()).toEqual(['原作品里没保存的', '副本里没保存的'])
  })

  it('作品离开界面后角色修改仍带着当时的名单修订号', async () => {
    await claim()
    useCharacterStore.setState({ dataProjectKey: BOOK.projectPath, rosterRevision: 7, identityRevision: 2 })
    useEditorStore.getState().setDraftLedger('character-editor-drafts', JSON.stringify({ version: 1, projects: [{ projectKey: BOOK.projectPath, baseValue: [], draftValue: [{ name: '林岚' }] }] }))
    await vi.advanceTimersByTimeAsync(3_000)
    useCharacterStore.getState().reset()
    useEditorStore.getState().updateTabContent(openDraft(), '又改了一段')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(stored.book?.ledgers[0]).toMatchObject({ revisions: { rosterRevision: 7, identityRevision: 2 } })
  })

  it('接回的角色修改在名单加载之前写出，仍带着留存里的修订号', async () => {
    useCharacterStore.getState().reset()
    useEditorStore.getState().setDraftLedger('character-editor-drafts', JSON.stringify({ version: 1, projects: [{ projectKey: BOOK.projectPath, baseValue: [], draftValue: [{ name: '林岚' }] }] }))
    claimUnsavedEdits(BOOK, { rosterRevision: 7, identityRevision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(stored.book?.ledgers[0]).toMatchObject({ revisions: { rosterRevision: 7, identityRevision: 2 } })
  })

  it('改完角色不到 3 秒就离开作品，留存的仍是改动时的名单修订号', async () => {
    await claim()
    const edit = (name: string) => useEditorStore.getState().setDraftLedger('character-editor-drafts', JSON.stringify({ version: 1, projects: [{ projectKey: BOOK.projectPath, baseValue: [], draftValue: [{ name }] }] }))
    useCharacterStore.setState({ dataProjectKey: BOOK.projectPath, rosterRevision: 7, identityRevision: 2 })
    edit('林岚')
    useCharacterStore.getState().reset()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(stored.book?.ledgers[0]).toMatchObject({ revisions: { rosterRevision: 7, identityRevision: 2 } })

    useCharacterStore.setState({ dataProjectKey: BOOK.projectPath, rosterRevision: 8, identityRevision: 2 })
    edit('沈砺')
    useCharacterStore.getState().reset()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(stored.book?.ledgers[0]).toMatchObject({ revisions: { rosterRevision: 8, identityRevision: 2 } })
  })

  it('写正文时不重复解析没变的账本', async () => {
    await claim()
    const tab = openDraft()
    useEditorStore.getState().setDraftLedger('chapter-card-editor', JSON.stringify({ version: 1, projects: [{ projectKey: BOOK.projectPath, blueprints: [], dirtyChapterNumbers: [1] }] }))
    await vi.advanceTimersByTimeAsync(3_000)
    const parse = vi.spyOn(JSON, 'parse')
    for (let typed = 1; typed <= 3; typed += 1) {
      useEditorStore.getState().updateTabContent(tab, '字'.repeat(typed))
      await vi.advanceTimersByTimeAsync(3_000)
      expect(contents()).toEqual(['字'.repeat(typed)])
    }
    expect(parse).not.toHaveBeenCalled()
    parse.mockRestore()
  })

  it('写失败不打扰作者，下次编辑再写', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await claim()
    const tab = openDraft()
    invoke.mockRejectedValueOnce(new Error('ENOSPC'))
    useEditorStore.getState().updateTabContent(tab, '磁盘满时写的')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(stored.book).toBeNull()
    useEditorStore.getState().syncTabContent(tab, '磁盘满时写的')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(contents()).toEqual(['磁盘满时写的'])
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
  })

  it('放弃修改并重启更新时，等留存删完才请求安装', async () => {
    await claim()
    useEditorStore.getState().updateTabContent(openDraft(), '要放弃的')
    await vi.advanceTimersByTimeAsync(3_000)
    let finishRemoval = () => {}
    invoke.mockImplementationOnce((_channel, projectId: string, edits: UnsavedEdits | null) => new Promise(resolve => {
      finishRemoval = () => { stored[projectId] = edits; resolve({ success: true }) }
    }))
    const requestInstall = vi.fn(async () => { expect(stored.book).toBeNull() })
    const installing = discardChangesThenRequestInstall(requestInstall)
    await vi.advanceTimersByTimeAsync(0)
    expect(requestInstall).not.toHaveBeenCalled()
    finishRemoval()
    await installing
    expect(requestInstall).toHaveBeenCalledOnce()
  })
})
