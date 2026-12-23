import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import type { ProjectSessionContext } from '../../../../shared/ipc-channels'
import { draftResourceUri } from '../../../../shared/project-paths'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore, type EditorTab } from '../../../../stores/editor-store'
import { toast } from '../../../ui/Toast'
import { installChapterTabRouting, swapChapterTab } from '../chapter-tab-routing'

const PROJECT_PATH = 'C:\\novels\\tab-routing-dirty'
const SESSION: ProjectSessionContext = {
  projectId: 'tab-routing-dirty',
  leaseId: 'lease-1',
  projectPath: PROJECT_PATH,
}

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}

const restores = [
  snapshot(useEditorStore as StoreApi<unknown>),
  snapshot(useDraftStore as StoreApi<unknown>),
]

let disposeRouting: (() => void) | null = null

function openChapterTab(tab: Omit<EditorTab, 'id' | 'type' | 'projectKey' | 'projectSessionLease'> & { id?: string }): void {
  const filePath = tab.filePath ?? (tab.draftId !== undefined ? draftResourceUri(tab.draftId) : undefined)
  useEditorStore.getState().openFile({
    id: tab.id ?? filePath ?? `chapter-plan:${tab.chapterNumber}`,
    type: 'chapter',
    projectKey: PROJECT_PATH,
    projectSessionLease: SESSION.leaseId,
    filePath,
    ...tab,
  })
}

beforeEach(() => {
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useDraftStore.setState({ draftsByChapter: {}, dataProjectSession: SESSION, loading: false })
  disposeRouting = installChapterTabRouting()
})

afterEach(() => {
  disposeRouting?.()
  disposeRouting = null
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  vi.restoreAllMocks()
})

describe('同章页签收敛与脏稿保护', () => {
  it('同章待写占位标签干净时，打开该章草稿后同步收敛占位标签并保留原槽位', () => {
    openChapterTab({
      name: '第 2 章 · 前置',
      chapterNumber: 2,
      draftId: 20,
      draftStatus: 'finalized',
      content: '第二章正文',
      savedContent: '第二章正文',
      dirty: false,
    })
    openChapterTab({
      name: '第 3 章 · 待写',
      chapterNumber: 3,
      dirty: false,
    })
    openChapterTab({
      name: '第 4 章 · 后置',
      chapterNumber: 4,
      draftId: 40,
      draftStatus: 'draft',
      content: '第四章草稿',
      savedContent: '第四章草稿',
      dirty: false,
    })

    openChapterTab({
      name: '第 3 章 · 首稿',
      chapterNumber: 3,
      draftId: 32,
      draftStatus: 'draft',
      content: '第三章首稿',
      savedContent: '第三章首稿',
      dirty: false,
    })

    expect(useEditorStore.getState().tabs.map(tab => tab.draftId)).toEqual([20, 32, 40])
    expect(useEditorStore.getState().activeTabId).toBe(useEditorStore.getState().tabs[1].id)
  })

  it('同章占位标签或草稿标签存在未保存修改（dirty=true）时，打开该章草稿绝不静默关闭脏标签', async () => {
    openChapterTab({
      name: '第 3 章 · 待写',
      chapterNumber: 3,
      content: '待写草记',
      dirty: true,
    })
    openChapterTab({
      name: '第 3 章 · 重开稿',
      chapterNumber: 3,
      draftId: 32,
      draftStatus: 'draft',
      content: '已保存正文',
      savedContent: '已保存正文',
      dirty: false,
    })
    const dirtyDraftTabId = useEditorStore.getState().activeTabId!
    useEditorStore.getState().updateTabContent(dirtyDraftTabId, '作者尚未保存的 500 字新内容')

    openChapterTab({
      name: '第 3 章 · 原定稿',
      chapterNumber: 3,
      draftId: 31,
      draftStatus: 'finalized',
      content: '原定稿正文',
      savedContent: '原定稿正文',
      dirty: false,
    })
    await Promise.resolve()

    const tabs = useEditorStore.getState().tabs
    expect(tabs.some(tab => tab.filePath === undefined && tab.chapterNumber === 3 && tab.dirty === true)).toBe(true)
    expect(tabs.find(tab => tab.draftId === 32)).toMatchObject({
      dirty: true,
      content: '作者尚未保存的 500 字新内容',
    })
    expect(tabs.some(tab => tab.draftId === 31)).toBe(true)
  })

  it('同章旧草稿标签存在 finalizationConflict 时，同样保留不关闭', () => {
    openChapterTab({
      name: '第 3 章 · 冲突稿',
      chapterNumber: 3,
      draftId: 31,
      draftStatus: 'draft',
      content: '冲突编辑正文',
      savedContent: '旧正文',
      dirty: false,
      finalizationConflict: { finalizationId: 'fin-31', publicationStatus: 'published' },
    })

    openChapterTab({
      name: '第 3 章 · 新稿',
      chapterNumber: 3,
      draftId: 32,
      draftStatus: 'draft',
      content: '新稿正文',
      savedContent: '新稿正文',
      dirty: false,
    })

    expect(useEditorStore.getState().tabs.map(tab => tab.draftId)).toEqual([31, 32])
  })

  it('swapChapterTab 默认自动替换时，若旧占位标签在切换前已脏且等待期间正文未变，也不得静默关闭该脏标签', async () => {
    openChapterTab({
      name: '第 3 章 · 待写',
      chapterNumber: 3,
      content: '已存在的未保存草记',
      dirty: true,
    })
    const planTabId = useEditorStore.getState().activeTabId!

    await swapChapterTab(planTabId, () => {
      openChapterTab({
        name: '第 3 章 · 首稿',
        chapterNumber: 3,
        draftId: 33,
        draftStatus: 'draft',
        content: '第三章首稿',
        savedContent: '第三章首稿',
        dirty: false,
      })
      return true
    })

    const tabs = useEditorStore.getState().tabs
    expect(tabs.some(tab => tab.id === planTabId && tab.dirty === true)).toBe(true)
    expect(tabs.some(tab => tab.draftId === 33)).toBe(true)
  })

  it('swapChapterTab 在调用方显式确认放弃脏修改（allowDiscardDirty=true）且切换途中未继续编辑时，正常关闭旧标签并保留原槽位', async () => {
    openChapterTab({
      name: '第 2 章 · 前置',
      chapterNumber: 2,
      draftId: 20,
      draftStatus: 'finalized',
      content: '第二章正文',
      savedContent: '第二章正文',
      dirty: false,
    })
    openChapterTab({
      name: '第 3 章 · 待放弃草稿',
      chapterNumber: 3,
      draftId: 31,
      draftStatus: 'draft',
      content: '准备放弃的修改',
      savedContent: '原始正文',
      dirty: true,
    })
    const discardedTabId = useEditorStore.getState().activeTabId!
    openChapterTab({
      name: '第 4 章 · 后置',
      chapterNumber: 4,
      draftId: 40,
      draftStatus: 'draft',
      content: '第四章草稿',
      savedContent: '第四章草稿',
      dirty: false,
    })

    await swapChapterTab(discardedTabId, () => {
      openChapterTab({
        name: '第 3 章 · 切到的版本',
        chapterNumber: 3,
        draftId: 32,
        draftStatus: 'draft',
        content: '第三章另一版本',
        savedContent: '第三章另一版本',
        dirty: false,
      })
      return true
    }, { allowDiscardDirty: true })

    expect(useEditorStore.getState().tabs.map(tab => tab.draftId)).toEqual([20, 32, 40])
  })

  it('swapChapterTab 即使传 allowDiscardDirty=true，若切换期间旧标签又产生新编辑，仍保留旧标签', async () => {
    const warn = vi.spyOn(toast, 'warning').mockImplementation(() => undefined)
    openChapterTab({
      name: '第 3 章 · 草稿',
      chapterNumber: 3,
      draftId: 31,
      draftStatus: 'draft',
      content: '切换前的修改',
      savedContent: '原始正文',
      dirty: true,
    })
    const oldTabId = useEditorStore.getState().activeTabId!

    await swapChapterTab(oldTabId, () => {
      useEditorStore.getState().updateTabContent(oldTabId, '切换途中新增的内容')
      openChapterTab({
        name: '第 3 章 · 另一稿',
        chapterNumber: 3,
        draftId: 32,
        draftStatus: 'draft',
        content: '第三章另一版本',
        savedContent: '第三章另一版本',
        dirty: false,
      })
      return true
    }, { allowDiscardDirty: true })

    expect(warn).toHaveBeenCalledTimes(1)
    expect(useEditorStore.getState().tabs.find(tab => tab.id === oldTabId)).toMatchObject({
      dirty: true,
      content: '切换途中新增的内容',
    })
  })
})
