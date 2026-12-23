import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorView } from '@codemirror/view'

import { countDraftUnits } from '../../../shared/draft-units'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useDraftStore } from '../../../stores/draft-store'
import { useEditorStore, type EditorTab } from '../../../stores/editor-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useThemeStore } from '../../../stores/theme-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import ChapterActions from '../../stage/chapter/ChapterActions'
import { chapterProject, createChapterBackend, PROJECT_PATH, SESSION } from '../../stage/chapter/__tests__/chapter-fixture'
import CodeMirrorEditor from '../CodeMirrorEditor'

vi.mock('../../../shared/draft-units', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../shared/draft-units')>()
  return { ...actual, countDraftUnits: vi.fn(actual.countDraftUnits) }
})

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement

function editorViewIn(host: HTMLElement): EditorView {
  const dom = host.querySelector('.cm-editor')
  if (!dom) throw new Error('CodeMirror editor not mounted')
  const view = EditorView.findFromDOM(dom as HTMLElement)
  if (!view) throw new Error('CodeMirror EditorView unavailable')
  return view
}

function resolvedColor(host: HTMLElement, token: string): string {
  const probe = document.createElement('div')
  probe.style.backgroundColor = `var(${token})`
  host.append(probe)
  const color = getComputedStyle(probe).backgroundColor
  probe.remove()
  return color
}

beforeEach(() => {
  container = document.createElement('div')
  container.className = 'paper-ink'
  container.dataset.theme = 'light'
  container.style.cssText = 'width: 900px; height: 600px;'
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  vi.useRealTimers()
  await act(async () => root.unmount())
  container.remove()
  setActiveProjectSessionContext(null)
  useProjectStore.setState({ currentProject: null })
  useEditorStore.setState({ tabs: [], activeTabId: null })
  useDraftStore.setState({ draftsByChapter: {}, dataProjectSession: null })
  useStageStore.setState({ sheet: null, proseFind: null, focus: false })
  useWorkflowStore.setState({ activeRuns: [] })
  useThemeStore.setState({ resolvedTheme: 'light' })
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  vi.restoreAllMocks()
})

describe('CodeMirror large-document char count scheduling (#1409)', () => {
  it('updates char count synchronously for short drafts (<= 20,000 chars)', async () => {
    const onCharCountChange = vi.fn()
    await act(async () => root.render(
      <CodeMirrorEditor
        content="短章正文。"
        filePath="ai-novel://draft/1"
        chapterNumber={1}
        mode="prose"
        onCharCountChange={onCharCountChange}
      />,
    ))

    expect(onCharCountChange).toHaveBeenCalledTimes(1)
    expect(onCharCountChange).toHaveBeenLastCalledWith(4)

    const view = editorViewIn(container)
    await act(async () => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: '续写两字' } })
    })

    expect(onCharCountChange).toHaveBeenLastCalledWith(8)
  })

  it('debounces char count by 150ms for drafts over 20,000 chars and emits only the final revision', async () => {
    vi.useFakeTimers()
    const baseText = '书'.repeat(20_500)
    const onCharCountChange = vi.fn()

    await act(async () => root.render(
      <CodeMirrorEditor
        content={baseText}
        filePath="ai-novel://draft/2"
        chapterNumber={2}
        mode="prose"
        onCharCountChange={onCharCountChange}
      />,
    ))

    expect(onCharCountChange).not.toHaveBeenCalled()

    const view = editorViewIn(container)
    await act(async () => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: '甲' } })
    })
    await act(async () => { vi.advanceTimersByTime(80) })
    expect(onCharCountChange).not.toHaveBeenCalled()

    await act(async () => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: '乙丙' } })
    })
    await act(async () => { vi.advanceTimersByTime(140) })
    expect(onCharCountChange).not.toHaveBeenCalled()

    await act(async () => { vi.advanceTimersByTime(20) })
    expect(onCharCountChange).toHaveBeenCalledTimes(1)
    expect(onCharCountChange).toHaveBeenLastCalledWith(20_503)
  })

  it('cancels pending large-doc char count on chapter switch and on unmount', async () => {
    vi.useFakeTimers()
    const largeText = '墨'.repeat(21_000)
    const onCharCountChange = vi.fn()

    await act(async () => root.render(
      <CodeMirrorEditor
        content={largeText}
        filePath="ai-novel://draft/3"
        chapterNumber={3}
        mode="prose"
        onCharCountChange={onCharCountChange}
      />,
    ))

    const view = editorViewIn(container)
    await act(async () => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: '新增' } })
    })
    expect(onCharCountChange).not.toHaveBeenCalled()

    await act(async () => root.render(
      <CodeMirrorEditor
        content="新章节短文"
        filePath="ai-novel://draft/4"
        chapterNumber={4}
        mode="prose"
        onCharCountChange={onCharCountChange}
      />,
    ))

    expect(onCharCountChange).toHaveBeenCalledTimes(1)
    expect(onCharCountChange).toHaveBeenLastCalledWith(5)

    await act(async () => { vi.advanceTimersByTime(300) })
    expect(onCharCountChange).toHaveBeenCalledTimes(1)

    await act(async () => root.render(
      <CodeMirrorEditor
        content={'纸'.repeat(21_500)}
        filePath="ai-novel://draft/5"
        chapterNumber={5}
        mode="prose"
        onCharCountChange={onCharCountChange}
      />,
    ))
    expect(onCharCountChange).toHaveBeenCalledTimes(1)

    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(onCharCountChange).toHaveBeenCalledTimes(1)
  })
})

describe('ChapterActions on-demand unit counting (#1409)', () => {
  it('skips countDraftUnits during ordinary renders and computes units only when the finalize dialog opens', async () => {
    const backend = createChapterBackend()
    backend.install()
    const draft = backend.addDraft({ status: 'draft', content: '风'.repeat(25_000) })
    useProjectStore.setState({ currentProject: chapterProject() })
    setActiveProjectSessionContext(SESSION)

    const countSpy = vi.mocked(countDraftUnits)
    countSpy.mockClear()
    const makeTab = (content: string): EditorTab => ({
      id: `draft:${draft.id}`,
      name: '第 3 章',
      type: 'chapter',
      filePath: `ai-novel://draft/${draft.id}`,
      projectKey: PROJECT_PATH,
      projectSessionLease: SESSION.leaseId,
      chapterNumber: 3,
      draftId: draft.id,
      draftStatus: 'draft',
      content,
      savedContent: content,
      dirty: false,
    })
    const draftActions = {
      meta: {
        id: draft.id,
        chapterNumber: 3,
        version: 1,
        status: 'draft' as const,
        source: 'write' as const,
        wordCount: 25_000,
        createdAt: draft.createdAt,
        updatedAt: draft.updatedAt,
      },
      pendingRevisions: [],
      reviews: [],
      loaded: true,
      mergeData: null,
      saving: false,
      saveOutcome: 'idle' as const,
      status: 'draft' as const,
      isReadonly: false,
      isChapterBusy: false,
      isDirty: false,
      canFinalize: true,
      finalizationPublication: undefined,
      finalizationConflict: undefined,
      currentBodyRef: { current: draft.content },
      onBodyChange: vi.fn(),
      save: vi.fn(async () => {}),
      commitAnnotations: vi.fn(async () => {}),
      refine: vi.fn(async () => {}),
      review: vi.fn(async () => {}),
      requestFinalize: vi.fn((openConfirm: () => void) => openConfirm()),
      finalize: vi.fn(async () => undefined),
      retryManuscriptPublication: vi.fn(async () => {}),
      repairFinalize: vi.fn(async () => {}),
      openPendingRevision: vi.fn(async () => {}),
      completeMerge: vi.fn(async () => true),
      closeMerge: vi.fn(),
      discardRevisions: vi.fn(async () => {}),
      freezeDraftSourceForAI: vi.fn(async () => null),
      reload: vi.fn(),
    }

    const renderActions = async (content: string) => {
      const tab = makeTab(content)
      useEditorStore.setState({ tabs: [tab], activeTabId: tab.id })
      await act(async () => root.render(
        <ChapterActions
          sheetSlot={null}
          tab={tab}
          stage="draft"
          chapterNumber={3}
          title="雨夜车站"
          blueprintTitle="雨夜车站"
          draft={draftActions as never}
          facts={undefined}
          review={null}
          focus={false}
          annotation={null}
          onLocateQuote={undefined}
          switching={false}
          whileSwitching={async run => { await run() }}
        />,
      ))
    }

    await renderActions('风'.repeat(25_000))
    await renderActions('风'.repeat(25_001))
    await renderActions('风'.repeat(25_002))
    expect(countSpy).not.toHaveBeenCalled()

    const moreButton = container.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]')
    expect(moreButton).toBeTruthy()
    await act(async () => { moreButton!.click() })
    const finalizeItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.includes('定稿…'))
    expect(finalizeItem).toBeTruthy()
    await act(async () => { finalizeItem!.click() })

    expect(countSpy).toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('25,002 字')
  })
})

describe('CodeMirror selection paper-ink tokens (#1398-4a)', () => {
  it.each(['light', 'dark'] as const)('uses --accent-track when focused and --accent-soft when blurred in %s theme', async (theme) => {
    container.dataset.theme = theme
    useThemeStore.setState({ resolvedTheme: theme })

    await act(async () => root.render(
      <CodeMirrorEditor
        content={'第一行用于验证编辑器选区可见性。\n\n第二行用于验证多行选区背景色。'}
        filePath={`ai-novel://draft/theme-${theme}`}
        chapterNumber={1}
        mode="prose"
      />,
    ))

    const view = editorViewIn(container)
    await act(async () => {
      view.focus()
      view.dispatch({ selection: { anchor: 0, head: 18 } })
    })

    const selectionBg = async () => {
      const node = await vi.waitFor(() => {
        const mark = container.querySelector<HTMLElement>('.cm-selectionBackground')
        expect(mark).toBeTruthy()
        return mark!
      })
      return getComputedStyle(node).backgroundColor
    }

    const accentTrack = resolvedColor(container, '--accent-track')
    const accentSoft = resolvedColor(container, '--accent-soft')
    const sunken = resolvedColor(container, '--sunken')

    expect(await selectionBg()).toBe(accentTrack)
    expect(await selectionBg()).not.toBe(sunken)

    await act(async () => {
      view.contentDOM.blur()
    })
    await vi.waitFor(() => {
      expect(container.querySelector('.cm-editor')?.classList.contains('cm-focused')).toBe(false)
    })

    expect(await selectionBg()).toBe(accentSoft)
    expect(await selectionBg()).not.toBe(sunken)
  })
})
