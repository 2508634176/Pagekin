import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import '../../../../index.css'

import { globalEventBus } from '../../../../shared/event-bus'
import { draftResourceUri } from '../../../../shared/project-paths'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import StageWorkspace from '../../StageWorkspace'
import { BLUEPRINT, ORIGINAL, SESSION, chapterProject, createChapterBackend, generationModel } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const original = {
  editor: useEditorStore.getState(),
  project: useProjectStore.getState(),
  drafts: useDraftStore.getState(),
  stage: useStageStore.getState(),
  llm: useLLMStore.getState(),
  workflow: useWorkflowStore.getState(),
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>

async function mount() {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'display:flex;flex-direction:column;height:900px;width:1028px'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageWorkspace library={false} focus={false} />))
}

async function openDraft(draftId: number) {
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const draft = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draftId)!
  await act(async () => { await openDraftTab(draft, '第 3 章 · 雨夜车站', SESSION) })
}

const activeTab = () => useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)

beforeEach(async () => {
  await page.viewport(1280, 900)
  backend = createChapterBackend()
  backend.install()
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject() })
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useStageStore.setState({
    work: { session: SESSION, architecture: {}, blueprints: [{ chapterNumber: 3, title: BLUEPRINT.title }] },
    spineFacts: SESSION,
    chapterRequest: null,
    writeRequest: null,
    sheet: null,
  })
  useLLMStore.setState({ models: [generationModel('glm')], defaultModelId: 'glm', loaded: true })
  useWorkflowStore.setState({
    activeRuns: [],
    history: [],
    startWorkflow: vi.fn(async () => 'run-1') as never,
    addLog: vi.fn() as never,
    getResourceConflict: (() => null) as never,
  })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useEditorStore.setState(original.editor, true)
  useProjectStore.setState(original.project, true)
  useDraftStore.setState(original.drafts, true)
  useStageStore.setState(original.stage, true)
  useLLMStore.setState(original.llm, true)
  useWorkflowStore.setState(original.workflow, true)
  vi.restoreAllMocks()
})

describe('定稿后当前章页签终态同步（#1400）', () => {
  it('数据库已落盘定稿但页签残留 draftStatus=draft 时，收到 FINALIZE_COMPLETE 后自动收敛为定稿只读态，不再提示「这一稿不能直接定稿」', async () => {
    const draft = backend.addDraft({ status: 'draft', version: 1, content: ORIGINAL })
    backend.addReview(draft)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '整章重审', exact: true })).toBeVisible()

    draft.status = 'finalized'
    await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
    await act(async () => {
      globalEventBus.emit('FINALIZE_COMPLETE', {
        tabId: 'other-or-missed-tab',
        chapterNumber: 3,
        chapterTitle: BLUEPRINT.title,
        projectPath: SESSION.projectPath,
        projectSession: SESSION,
        draftId: draft.id,
        finalizationId: 'fin-3',
        contentHash: 'a'.repeat(64),
        contentRevision: 99,
        snapshotContent: ORIGINAL,
        publicationStatus: 'published',
        source: 'manual',
      })
    })

    await vi.waitFor(() => expect(activeTab()?.draftStatus).toBe('finalized'))
    await expect.element(page.getByRole('button', { name: '重新打开修改', exact: true })).toBeVisible()
    await expect.element(page.getByText('已定稿，只读')).toBeVisible()
    expect(document.body.textContent).not.toContain('这一稿不能直接定稿')
    expect(document.body.textContent).not.toContain('以这一稿重新打开')
  })

  it.each([
    { label: 'draftStatus 为 draft', tabDraftStatus: 'draft' as const },
    { label: 'draftStatus 为 undefined', tabDraftStatus: undefined },
  ])('定稿冲突窗口内页签已脏（dirty=true，未写入 finalizationConflict，且 $label）时，刷新元数据绝不锁成只读', async ({ tabDraftStatus }) => {
    const draft = backend.addDraft({ status: 'draft', version: 1, content: ORIGINAL })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: 'AI 审稿', exact: true })).toBeVisible()

    const currentId = activeTab()!.id
    await act(async () => {
      useEditorStore.setState(state => ({
        tabs: state.tabs.map(tab => tab.id === currentId
          ? { ...tab, draftStatus: tabDraftStatus, content: `${ORIGINAL}\n\n定稿途中新增的一段。`, dirty: true }
          : tab),
      }))
    })
    draft.status = 'finalized'
    await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
    await act(async () => {
      globalEventBus.emit('WORKFLOW_COMPLETE', {
        runId: 'run-fin',
        type: 'chapter_creation',
        projectPath: SESSION.projectPath,
        projectSession: SESSION,
      })
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })

    expect(activeTab()?.draftStatus).not.toBe('finalized')
    expect(activeTab()?.dirty).toBe(true)
    expect(document.body.textContent).not.toContain('已定稿，只读')
    expect(document.body.textContent).not.toContain('这一稿不能直接定稿')
  })

  it('异步加载元数据期间页签变脏或身份变化时，await 后重读实时 tabs，不用旧闭包覆盖为 finalized', async () => {
    const draft = backend.addDraft({ status: 'draft', version: 1, content: ORIGINAL })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: 'AI 审稿', exact: true })).toBeVisible()

    let releaseBlueprint!: () => void
    const blueprintGate = new Promise<void>(resolve => { releaseBlueprint = resolve })
    const baseInvoke = backend.invoke.getMockImplementation()!
    let gated = false
    backend.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'db:blueprint-get-all' && !gated) {
        gated = true
        await blueprintGate
      }
      return baseInvoke(channel, ...args)
    })

    draft.status = 'finalized'
    await act(async () => {
      globalEventBus.emit('FINALIZE_COMPLETE', {
        tabId: 'missed',
        chapterNumber: 3,
        chapterTitle: BLUEPRINT.title,
        projectPath: SESSION.projectPath,
        projectSession: SESSION,
        draftId: draft.id,
        finalizationId: 'fin-3',
        contentHash: 'a'.repeat(64),
        contentRevision: 99,
        snapshotContent: ORIGINAL,
        publicationStatus: 'published',
        source: 'manual',
      })
    })
    await vi.waitFor(() => expect(gated).toBe(true))

    const currentId = activeTab()!.id
    await act(async () => {
      useEditorStore.getState().updateTabContent(currentId, `${ORIGINAL}\n\n等待异步刷新期间键入的内容`)
    })

    await act(async () => {
      releaseBlueprint()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(activeTab()?.draftStatus).toBe('draft')
    expect(activeTab()?.dirty).toBe(true)
    expect(activeTab()?.filePath).toBe(draftResourceUri(draft.id))
  })

  it('AI 新写草稿页签缺少 draftId 和 projectSessionLease 且已脏（dirty=true）时，数据库定稿后绝不锁成只读', async () => {
    const draft = backend.addDraft({ status: 'finalized', version: 1, content: ORIGINAL })
    await mount()
    await act(async () => {
      useEditorStore.getState().openFile({
        id: `ai-generated-${draft.id}`,
        name: '第 3 章 · 雨夜车站',
        type: 'chapter',
        filePath: draftResourceUri(draft.id),
        projectKey: SESSION.projectPath,
        chapterNumber: 3,
        content: `${ORIGINAL}\n\n作者在未保存的 AI 草稿页签里续写了一段。`,
        savedContent: ORIGINAL,
        dirty: true,
      })
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })

    expect(activeTab()?.dirty).toBe(true)
    expect(activeTab()?.draftStatus).not.toBe('finalized')
    expect(document.body.textContent).not.toContain('已定稿，只读')
    expect(document.body.textContent).not.toContain('这一稿不能直接定稿')
  })

  it('旧定稿 v1 正在等待蓝图读取期间，新定稿替换它并触发 FINALIZE_COMPLETE 后，旧元数据不会把 superseded 盖回 finalized', async () => {
    const v1 = backend.addDraft({ status: 'finalized', version: 1, content: ORIGINAL })
    const v2 = backend.addDraft({ status: 'draft', version: 2, content: `${ORIGINAL}\n\n第二版定稿正文。` })
    await mount()
    await openDraft(v1.id)
    await expect.element(page.getByText('已定稿，只读')).toBeVisible()

    let releaseStaleBlueprint!: () => void
    const staleBlueprintGate = new Promise<void>(resolve => { releaseStaleBlueprint = resolve })
    let releaseFreshBlueprint!: () => void
    const freshBlueprintGate = new Promise<void>(resolve => { releaseFreshBlueprint = resolve })
    const baseInvoke = backend.invoke.getMockImplementation()!
    let reloadBlueprintCalls = 0
    backend.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'db:blueprint-get-all') {
        reloadBlueprintCalls += 1
        if (reloadBlueprintCalls === 1) await staleBlueprintGate
        if (reloadBlueprintCalls === 2) await freshBlueprintGate
      }
      return baseInvoke(channel, ...args)
    })

    await act(async () => {
      globalEventBus.emit('WORKFLOW_COMPLETE', {
        runId: 'stale-load-trigger',
        type: 'chapter_creation',
        projectPath: SESSION.projectPath,
        projectSession: SESSION,
      })
    })
    await vi.waitFor(() => expect(reloadBlueprintCalls).toBe(1))

    v1.status = 'superseded'
    v2.status = 'finalized'
    const v1TabId = activeTab()!.id
    await act(async () => {
      useEditorStore.setState(state => ({
        tabs: state.tabs.map(tab => tab.id === v1TabId ? { ...tab, draftStatus: 'superseded' } : tab),
      }))
      globalEventBus.emit('FINALIZE_COMPLETE', {
        tabId: 'v2-tab',
        chapterNumber: 3,
        chapterTitle: BLUEPRINT.title,
        projectPath: SESSION.projectPath,
        projectSession: SESSION,
        draftId: v2.id,
        finalizationId: 'fin-v2',
        contentHash: 'b'.repeat(64),
        contentRevision: 2,
        snapshotContent: v2.content,
        publicationStatus: 'published',
        source: 'manual',
      })
      releaseStaleBlueprint()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(activeTab()?.draftStatus).toBe('superseded')
    expect(document.body.textContent).toContain('已被替换的定稿')
    expect(document.body.textContent).not.toContain('已定稿，只读')

    await act(async () => {
      releaseFreshBlueprint()
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(activeTab()?.draftStatus).toBe('superseded')
    expect(document.body.textContent).toContain('已被替换的定稿')
  })
})
