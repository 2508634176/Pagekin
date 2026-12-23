import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../stage.css'
import type { DraftSourceDependency } from '../../../../shared/draft-source-dependency'
import type { ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import { toast } from '../../../ui/Toast'
import StageHistory from '../StageHistory'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const session = { projectId: '雨夜列车', projectPath: 'C:/novels/night-train', leaseId: '本次打开' }

interface Draft {
  id: number
  chapterNumber: number
  version: number
  status: string
  content: string
  sourceDependencies?: DraftSourceDependency[]
  stale?: boolean
}

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}

const restores = [useProjectStore, useLocaleStore, useEditorStore, useDraftStore].map(store => snapshot(store as StoreApi<unknown>))

let root: Root | undefined
let host: HTMLDivElement | undefined
let drafts: Draft[]
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

const reopenDep = (finalId: number, chapterNumber = 3): DraftSourceDependency[] => [
  { kind: 'finalized', draftId: finalId, chapterNumber, finalizationId: `fin-${finalId}`, contentHash: 'c'.repeat(64) },
]

const meta = (draft: Draft) => ({
  id: draft.id,
  chapterNumber: draft.chapterNumber,
  version: draft.version,
  status: draft.status,
  source: 'write',
  wordCount: draft.content.length,
  createdAt: `2026-10-0${draft.version} 21:05:00`,
  updatedAt: `2026-10-0${draft.version} 21:05:00`,
  sourceDependencies: draft.sourceDependencies ?? [],
  dependenciesStale: draft.stale ?? false,
})

beforeEach(() => {
  drafts = []
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'db:blueprint-get-all') return [{ chapterNumber: 3, title: '雨夜车站' }]
    if (channel === 'db:draft-list') return drafts.filter(draft => draft.chapterNumber === args[0]).map(meta)
    if (channel === 'db:draft-list-all') return drafts.map(meta)
    if (channel === 'db:draft-get-full') {
      const found = drafts.find(draft => draft.id === args[0])
      return found ? { ...meta(found), content: found.content } : null
    }
    if (channel === 'db:draft-get-latest') {
      const own = drafts.filter(draft => draft.chapterNumber === args[0]).sort((a, b) => b.version - a.version)
      return own[0] ? meta(own[0]) : null
    }
    if (channel === 'chapter:reopen') return { success: false, failure: { code: 'CHAPTER_REOPEN_ALREADY_OPEN' } }
    throw new Error(`unexpected IPC ${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => {} } })
  useProjectStore.setState({
    currentProject: {
      id: session.projectId,
      path: session.projectPath,
      sessionLease: session.leaseId,
      name: '雨夜列车',
      novelConfig: {},
    } as unknown as ProjectData,
  })
  setActiveProjectSessionContext(session)
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useEditorStore.setState({ tabs: [], activeTabId: null })
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'width: 1200px; height: 800px; display: flex'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  vi.restoreAllMocks()
})

const button = (name: string | RegExp) => [...document.querySelectorAll('button')]
  .find(candidate => typeof name === 'string' ? candidate.textContent?.trim() === name : name.test(candidate.textContent ?? ''))
const click = async (name: string | RegExp) => {
  const target = button(name)
  expect(target, String(name)).toBeTruthy()
  await act(async () => target!.click())
}

async function openChapterThree() {
  await act(async () => root!.render(<StageHistory projectKey={session.projectPath} />))
  await vi.waitFor(() => expect(button(/雨夜车站/)).toBeTruthy())
  await click(/雨夜车站/)
  await vi.waitFor(() => expect(document.querySelector('.stage-hist-timeline')).toBeTruthy())
}

describe('版本历史回退重开稿预检与冲突关框（#1411）', () => {
  it('已有不同内容的重开稿时：禁用「回退到此版本…」、展示说明并可点「打开当前重开稿」跳转', async () => {
    drafts = [
      { id: 11, chapterNumber: 3, version: 1, status: 'finalized', content: '原定稿正文。' },
      { id: 12, chapterNumber: 3, version: 2, status: 'draft', content: '重开后修改过的正文。', sourceDependencies: reopenDep(11) },
    ]
    await openChapterThree()
    await click(/定稿 v1/)

    await vi.waitFor(() => expect(button('打开当前重开稿')).toBeTruthy())
    expect(button('回退到此版本…')?.disabled).toBe(true)
    expect(host!.textContent).toContain('已有正在修改的重开稿')
    expect(host!.textContent).toContain('请先定稿或放弃草稿 v2')

    await click('打开当前重开稿')
    await vi.waitFor(() => expect(useEditorStore.getState().tabs.some(tab => tab.draftId === 12)).toBe(true))
    const active = useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)
    expect(active?.draftId).toBe(12)
  })

  it('openReopenDraft.id !== latest.id 时显式读取重开稿正文比对，不被 latest 正文误导，且跳转打开重开稿本身', async () => {
    drafts = [
      { id: 11, chapterNumber: 3, version: 1, status: 'superseded', content: '旧定稿正文。' },
      { id: 12, chapterNumber: 3, version: 2, status: 'finalized', content: '现定稿正文。' },
      { id: 13, chapterNumber: 3, version: 3, status: 'draft', content: '正在修改的重开稿正文。', sourceDependencies: reopenDep(12) },
      { id: 14, chapterNumber: 3, version: 4, status: 'draft', content: '旧定稿正文。' },
    ]
    await openChapterThree()
    await click(/已被替换的定稿 v1/)

    await vi.waitFor(() => expect(button('打开当前重开稿')).toBeTruthy())
    expect(invoke.mock.calls.filter(([channel, id]) => channel === 'db:draft-get-full' && id === 13)).toHaveLength(1)
    expect(button('回退到此版本…')?.disabled).toBe(true)
    expect(host!.textContent).toContain('草稿 v3')

    await click('打开当前重开稿')
    await vi.waitFor(() => expect(useEditorStore.getState().tabs.some(tab => tab.draftId === 13)).toBe(true))
    const active = useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)
    expect(active?.draftId).toBe(13)
  })

  it('重开稿正文与所选历史版本相同时不拦截，允许继续回退确认', async () => {
    drafts = [
      { id: 11, chapterNumber: 3, version: 1, status: 'finalized', content: '原定稿正文。' },
      { id: 12, chapterNumber: 3, version: 2, status: 'draft', content: '原定稿正文。', sourceDependencies: reopenDep(11) },
    ]
    await openChapterThree()
    await click(/定稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())

    expect(button('回退到此版本…')?.disabled).toBe(false)
    expect(button('打开当前重开稿')).toBeUndefined()
  })

  it('确认框打开后遭遇并发 CHAPTER_REOPEN_ALREADY_OPEN 时关闭对话框并刷新预检态，不卡死在弹窗', async () => {
    drafts = [
      { id: 11, chapterNumber: 3, version: 1, status: 'superseded', content: '旧定稿正文。' },
      { id: 12, chapterNumber: 3, version: 2, status: 'finalized', content: '现定稿正文。' },
    ]
    const errors = vi.spyOn(toast, 'error').mockImplementation(() => undefined)
    await openChapterThree()
    await click(/已被替换的定稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    await click('回退到此版本…')
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()

    drafts.push({
      id: 13,
      chapterNumber: 3,
      version: 3,
      status: 'draft',
      content: '另一处并发创建的重开稿。',
      sourceDependencies: reopenDep(12),
    })

    await click('新建回滚草稿')
    await vi.waitFor(() => expect(errors).toHaveBeenCalledWith(expect.stringContaining('这一章已有重开稿')))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
    await vi.waitFor(() => expect(button('打开当前重开稿')).toBeTruthy())
    expect(button('回退到此版本…')?.disabled).toBe(true)
  })

  it('取消 A 章回退并切到 B 章后，A 章延迟返回 CHAPTER_REOPEN_ALREADY_OPEN 时不关闭 B 章弹窗也不让 B 章卡在正在读取', async () => {
    drafts = [
      { id: 11, chapterNumber: 3, version: 1, status: 'superseded', content: 'A 章旧定稿。' },
      { id: 12, chapterNumber: 3, version: 2, status: 'finalized', content: 'A 章现定稿。' },
      { id: 21, chapterNumber: 4, version: 1, status: 'draft', content: 'B 章初稿。' },
      { id: 22, chapterNumber: 4, version: 2, status: 'draft', content: 'B 章现稿。' },
    ]
    let rejectReopen!: () => void
    const reopenGate = new Promise<void>(resolve => { rejectReopen = resolve })
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'db:blueprint-get-all') {
        return [
          { chapterNumber: 3, title: '雨夜车站' },
          { chapterNumber: 4, title: '第三节车厢' },
        ]
      }
      if (channel === 'chapter:reopen') {
        await reopenGate
        return { success: false, failure: { code: 'CHAPTER_REOPEN_ALREADY_OPEN' } }
      }
      return base(channel, ...args)
    })
    vi.spyOn(toast, 'error').mockImplementation(() => undefined)

    await openChapterThree()
    await click(/已被替换的定稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    await click('回退到此版本…')
    await click('新建回滚草稿')

    await click('取消')
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await click(/第三节车厢/)
    await vi.waitFor(() => expect(button(/草稿 v1/)).toBeTruthy())
    await click(/草稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    await click('回退到此版本…')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('第 4 章')

    drafts.push({
      id: 13,
      chapterNumber: 3,
      version: 3,
      status: 'draft',
      content: 'A 章并发重开稿。',
      sourceDependencies: reopenDep(12, 3),
    })

    await act(async () => {
      rejectReopen()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('第 4 章')
    expect(host!.querySelector('.stage-hist-versions')?.textContent).toContain('草稿 v2')
    expect(host!.querySelector('.stage-hist-versions')?.textContent).not.toContain('正在读取…')
    expect(host!.querySelector('.stage-hist-diff')?.textContent).not.toContain('正在读取…')
    expect(host!.querySelector('article[aria-readonly="true"]')?.textContent).toContain('B 章')
  })

  it('A 章 CHAPTER_REOPEN_ALREADY_OPEN 刷新版本列表期间切到 B 章时，A 章旧响应不覆盖 B 章且 B 章不卡在正在读取', async () => {
    drafts = [
      { id: 11, chapterNumber: 3, version: 1, status: 'superseded', content: 'A 章旧定稿。' },
      { id: 12, chapterNumber: 3, version: 2, status: 'finalized', content: 'A 章现定稿。' },
      { id: 21, chapterNumber: 4, version: 1, status: 'draft', content: 'B 章初稿。' },
      { id: 22, chapterNumber: 4, version: 2, status: 'draft', content: 'B 章现稿。' },
    ]
    let releaseChapterThreeReload!: () => void
    const chapterThreeReloadGate = new Promise<void>(resolve => { releaseChapterThreeReload = resolve })
    let chapterThreeListCalls = 0
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'db:blueprint-get-all') {
        return [
          { chapterNumber: 3, title: '雨夜车站' },
          { chapterNumber: 4, title: '第三节车厢' },
        ]
      }
      if (channel === 'db:draft-list' && args[0] === 3) {
        chapterThreeListCalls += 1
        if (chapterThreeListCalls === 2) await chapterThreeReloadGate
      }
      return base(channel, ...args)
    })
    vi.spyOn(toast, 'error').mockImplementation(() => undefined)

    await openChapterThree()
    await click(/已被替换的定稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    await click('回退到此版本…')

    drafts.push({
      id: 13,
      chapterNumber: 3,
      version: 3,
      status: 'draft',
      content: 'A 章并发重开稿。',
      sourceDependencies: reopenDep(12, 3),
    })

    await click('新建回滚草稿')
    await vi.waitFor(() => expect(chapterThreeListCalls).toBe(2))

    await click(/第三节车厢/)
    await vi.waitFor(() => expect(button(/草稿 v2/)).toBeTruthy())

    await act(async () => {
      releaseChapterThreeReload()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(host!.querySelector('.stage-hist-versions')?.textContent).toContain('草稿 v2')
    expect(host!.querySelector('.stage-hist-versions')?.textContent).not.toContain('正在读取…')
    expect(host!.querySelector('.stage-hist-diff')?.textContent).not.toContain('正在读取…')
  })

  it('同章同版本取消回退并重新打开弹窗后，旧回退成功返回时不清空选中、不刷新版本列表且不卸载新弹窗', async () => {
    drafts = [
      { id: 11, chapterNumber: 3, version: 1, status: 'superseded', content: '旧定稿正文。' },
      { id: 12, chapterNumber: 3, version: 2, status: 'finalized', content: '现定稿正文。' },
    ]
    let releaseReopen!: () => void
    const reopenGate = new Promise<void>(resolve => { releaseReopen = resolve })
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'chapter:reopen') {
        await reopenGate
        drafts.push({
          id: 13,
          chapterNumber: 3,
          version: 3,
          status: 'draft',
          content: '旧定稿正文。',
          sourceDependencies: reopenDep(12, 3),
        })
        return { success: true, created: true, draftId: 13, version: 3 }
      }
      return base(channel, ...args)
    })
    vi.spyOn(toast, 'success').mockImplementation(() => undefined)

    await openChapterThree()
    await click(/已被替换的定稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    const listCallsBefore = invoke.mock.calls.filter(([channel]) => channel === 'db:draft-list').length

    await click('回退到此版本…')
    await click('新建回滚草稿')
    await click('取消')
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await click('回退到此版本…')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('第 3 章')

    await act(async () => {
      releaseReopen()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('第 3 章')
    expect(button(/已被替换的定稿 v1/)?.getAttribute('aria-pressed')).toBe('true')
    expect(host!.querySelector('article[aria-readonly="true"]')).toBeTruthy()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:draft-list')).toHaveLength(listCallsBefore)
  })

  it('同章同版本取消回退并重新打开弹窗后，旧回退返回 CHAPTER_REOPEN_ALREADY_OPEN 时不触发 reloadVersions/pickVersion 且保持新弹窗打开', async () => {
    drafts = [
      { id: 11, chapterNumber: 3, version: 1, status: 'superseded', content: '旧定稿正文。' },
      { id: 12, chapterNumber: 3, version: 2, status: 'finalized', content: '现定稿正文。' },
    ]
    let releaseReopen!: () => void
    const reopenGate = new Promise<void>(resolve => { releaseReopen = resolve })
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'chapter:reopen') {
        await reopenGate
        return { success: false, failure: { code: 'CHAPTER_REOPEN_ALREADY_OPEN' } }
      }
      return base(channel, ...args)
    })
    vi.spyOn(toast, 'error').mockImplementation(() => undefined)

    await openChapterThree()
    await click(/已被替换的定稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    const listCallsBefore = invoke.mock.calls.filter(([channel]) => channel === 'db:draft-list').length
    const fullCallsBefore = invoke.mock.calls.filter(([channel]) => channel === 'db:draft-get-full').length

    await click('回退到此版本…')
    await click('新建回滚草稿')
    await click('取消')
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await click('回退到此版本…')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('第 3 章')

    drafts.push({
      id: 13,
      chapterNumber: 3,
      version: 3,
      status: 'draft',
      content: '并发重开稿。',
      sourceDependencies: reopenDep(12, 3),
    })

    await act(async () => {
      releaseReopen()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('第 3 章')
    expect(button(/已被替换的定稿 v1/)?.getAttribute('aria-pressed')).toBe('true')
    expect(host!.querySelector('article[aria-readonly="true"]')).toBeTruthy()
    expect(host!.querySelector('.stage-hist-versions')?.textContent).not.toContain('正在读取…')
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:draft-list')).toHaveLength(listCallsBefore)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:draft-get-full')).toHaveLength(fullCallsBefore)
  })

  it('未定稿章节同章同版本取消回退并重新打开弹窗后，旧回退成功返回时不刷新版本列表也不清空选中或卸载新弹窗', async () => {
    drafts = [
      { id: 11, chapterNumber: 3, version: 1, status: 'draft', content: '初稿正文。' },
      { id: 12, chapterNumber: 3, version: 2, status: 'draft', content: '现稿正文。' },
    ]
    let releaseCreate!: () => void
    const createGate = new Promise<void>(resolve => { releaseCreate = resolve })
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'db:draft-next-version') return 3
      if (channel === 'db:draft-create') {
        await createGate
        drafts.push({ id: 13, chapterNumber: 3, version: 3, status: 'draft', content: '初稿正文。' })
        return { success: true, id: 13 }
      }
      return base(channel, ...args)
    })
    vi.spyOn(toast, 'success').mockImplementation(() => undefined)

    await openChapterThree()
    await click(/草稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    const listCallsBefore = invoke.mock.calls.filter(([channel]) => channel === 'db:draft-list').length

    await click('回退到此版本…')
    await click('新建回滚草稿')
    await click('取消')
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await click('回退到此版本…')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('第 3 章')

    await act(async () => {
      releaseCreate()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('第 3 章')
    expect(button(/草稿 v1/)?.getAttribute('aria-pressed')).toBe('true')
    expect(host!.querySelector('article[aria-readonly="true"]')).toBeTruthy()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:draft-list')).toHaveLength(listCallsBefore)
  })
})
