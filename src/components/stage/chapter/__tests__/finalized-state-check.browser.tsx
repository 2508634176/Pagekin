import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import type { StateFinding } from '../../../../shared/blueprint-state-check'
import type { ContinuityNode } from '../../../../shared/character-continuity'
import type { ConsistencyExemption } from '../../../../shared/consistency-preflight'
import { globalEventBus } from '../../../../shared/event-bus'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import type { ChapterBlueprint } from '../../../../services/workflows/directory-workflow'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import StageWorkspace from '../../StageWorkspace'
import { BLUEPRINT, SESSION, chapterProject, createChapterBackend, generationModel } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const original = {
  editor: useEditorStore.getState(),
  project: useProjectStore.getState(),
  drafts: useDraftStore.getState(),
  stage: useStageStore.getState(),
  llm: useLLMStore.getState(),
  workflow: useWorkflowStore.getState(),
  locale: useLocaleStore.getState(),
}

const KEY_NODE: ContinuityNode = {
  eventId: 'ev-key-3',
  subjectId: 'linzhou',
  subjectName: '林舟',
  aspect: 'keyItems',
  value: '车票已在站台烧毁',
  effectiveChapter: 3,
  provenance: { kind: 'derived', source: { draftId: 101, finalizationId: 'fin-3', chapterNumber: 3, contentHash: 'a'.repeat(64) } },
  draftId: 101,
  seq: 1,
  quote: { start: 0, end: 11, text: '林舟将车票投入火盆烧成灰烬。' },
}

const INJURY_NODE: ContinuityNode = {
  eventId: 'ev-inj-2',
  subjectId: 'laozhou',
  subjectName: '老周',
  aspect: 'physicalState',
  value: '右臂骨折无法持械',
  effectiveChapter: 2,
  provenance: { kind: 'derived', source: { draftId: 100, finalizationId: 'fin-2', chapterNumber: 2, contentHash: 'b'.repeat(64) } },
  draftId: 100,
  seq: 2,
  quote: { start: 0, end: 10, text: '老周右臂折断，垂在身侧。' },
}

const FINDING_CH4_KEY: StateFinding = {
  chapterNumber: 4,
  eventIds: ['ev-key-3'],
  subjects: [{ subjectId: 'linzhou', aspect: 'keyItems' }],
  sourceChapter: 3,
  issue: '林舟在第 3 章已烧毁车票，第 4 章蓝图仍写他出示车票检票。',
  stableFactKeys: ['state:linzhou:keyItems'],
}

const FINDING_CH4_INJURY: StateFinding = {
  chapterNumber: 4,
  eventIds: ['ev-inj-2'],
  subjects: [{ subjectId: 'laozhou', aspect: 'physicalState' }],
  sourceChapter: 2,
  issue: '老周在第 2 章右臂骨折，第 4 章蓝图仍写他单手挥棍。',
  stableFactKeys: ['state:laozhou:physicalState'],
}

const FINDING_CH6_KEY: StateFinding = {
  chapterNumber: 6,
  eventIds: ['ev-key-3'],
  subjects: [{ subjectId: 'linzhou', aspect: 'keyItems' }],
  sourceChapter: 3,
  issue: '林舟在第 3 章已烧毁车票，第 6 章蓝图仍写他将车票交给站长。',
  stableFactKeys: ['state:linzhou:keyItems'],
}

function blueprint(chapterNumber: number, title: string, keyEvents: string): ChapterBlueprint {
  return {
    ...BLUEPRINT,
    chapterNumber,
    title,
    keyEvents,
  }
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>
let stateFindings: unknown
let exemptions: unknown
let preflightNodes: unknown
let rejectStateFindings = false

async function mountWorkspace() {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'display:flex;flex-direction:column;height:900px;width:1280px'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageWorkspace library={false} focus={false} />))
}

async function openDraft(draftId: number) {
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const draft = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draftId)!
  await act(async () => { await openDraftTab(draft, `第 ${draft.chapterNumber} 章`, SESSION) })
}

beforeEach(async () => {
  await page.viewport(1280, 900)
  stateFindings = [FINDING_CH4_KEY, FINDING_CH4_INJURY, FINDING_CH6_KEY]
  exemptions = [] as ConsistencyExemption[]
  preflightNodes = [KEY_NODE, INJURY_NODE]
  rejectStateFindings = false

  backend = createChapterBackend()
  backend.state.laterBlueprints = [
    blueprint(4, '检票口', '林舟在检票口出示车票，老周单手挥棍挡住来人。'),
    blueprint(5, '站台灯', '两人静候黎明。'),
    blueprint(6, '站长室', '林舟将车票交给站长核验。'),
  ]
  const baseInvoke = backend.invoke
  const wrappedInvoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'graph-generation:state-findings') {
      if (rejectStateFindings) throw new Error('STATE_FINDINGS_UNAVAILABLE')
      return stateFindings
    }
    if (channel === 'db:consistency-exemption-list') return exemptions
    if (channel === 'db:character-continuity-preflight-nodes') return preflightNodes
    if (channel === 'db:blueprint-relationship-hints') return {}
    if (channel === 'finalized-character:list-relation-candidates') return []
    if (channel === 'graph-generation:latest-continuity') return null
    if (channel === 'generation:find-blueprint-recovery') return null
    if (channel === 'chapter:trash-list') return { success: true, entries: [], damaged: [] }
    if (channel === 'config:get') return { blueprintTargetUnits: 800 }
    if (channel === 'db:project-core-get') return { premise: '雨夜列车', synopsis: '雨夜列车' }
    if (channel === 'db:narrative-thread-list' || channel === 'thread:list') return []
    if (channel === 'db:blueprint-character-sync-list-pending') return []
    if (channel === 'generation:list-directory-progress') return { progress: [], diagnostics: [] }
    if (channel === 'db:post-process-read') return null
    if (channel === 'skills:list-user') return []
    if (channel === 'fs:check-exists') return false
    return baseInvoke(channel, ...args)
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke: wrappedInvoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })

  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useStageStore.setState({ sheet: null, focus: false, writeRequest: null, chapterRequest: null, postProcessRequest: null, selectionRequest: null })
  useLLMStore.setState({ models: [generationModel('m1')], defaultModelId: 'm1', stageModelIds: {}, loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({ currentProject: chapterProject() })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  useEditorStore.setState(original.editor)
  useProjectStore.setState(original.project)
  useDraftStore.setState(original.drafts)
  useStageStore.setState(original.stage)
  useLLMStore.setState(original.llm)
  useWorkflowStore.setState(original.workflow)
  useLocaleStore.setState(original.locale)
})

describe('定稿章状态检查汇总与跳蓝图', () => {
  it('定稿章按去重后续章数显示汇总，点击「看第 M 章」打开蓝图页并选中第 M 章', async () => {
    const final = backend.addDraft({ status: 'finalized', chapterNumber: 3, version: 1 })
    await mountWorkspace()
    await openDraft(final.id)

    await expect.element(page.getByText('后面 2 章还按旧状态写。')).toBeVisible()
    const jumpButton = page.getByRole('button', { name: '看第 4 章', exact: true })
    await expect.element(jumpButton).toBeVisible()

    await act(async () => jumpButton.click())
    await expect.element(page.getByRole('region', { name: '第 4 章蓝图' })).toBeVisible()
    await expect.element(page.getByText(FINDING_CH4_KEY.issue)).toBeVisible()
  })

  it('无有效发现、发现均已豁免或章节未定稿时隐藏汇总', async () => {
    exemptions = [
      { stableFactKey: 'state:linzhou:keyItems', reason: '林舟 · 关键物品', revoked: false, chapterNumber: null },
      { stableFactKey: 'state:laozhou:physicalState', reason: '老周 · 身体状态', revoked: false, chapterNumber: 4 },
    ]
    const final = backend.addDraft({ status: 'finalized', chapterNumber: 3, version: 1 })
    await mountWorkspace()
    await openDraft(final.id)
    await expect.element(page.getByText('已定稿，只读')).toBeVisible()
    await expect.element(page.getByText(/还按旧状态写/)).not.toBeInTheDocument()

    exemptions = []
    stateFindings = []
    await act(async () => {
      globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: SESSION })
      await Promise.resolve()
    })
    await expect.element(page.getByText(/还按旧状态写/)).not.toBeInTheDocument()

    stateFindings = [FINDING_CH6_KEY]
    const draft = backend.addDraft({ status: 'draft', chapterNumber: 3, version: 2 })
    await openDraft(draft.id)
    await expect.element(page.getByText(/还按旧状态写/)).not.toBeInTheDocument()
  })

  it('定稿后收到 STATE_CHECK_UPDATED 时即时刷出汇总，且三语切换文案正确', async () => {
    stateFindings = []
    const final = backend.addDraft({ status: 'finalized', chapterNumber: 3, version: 1 })
    await mountWorkspace()
    await openDraft(final.id)
    await expect.element(page.getByText('已定稿，只读')).toBeVisible()
    await expect.element(page.getByText(/还按旧状态写/)).not.toBeInTheDocument()

    stateFindings = [FINDING_CH6_KEY]
    await act(async () => {
      globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: SESSION })
      await Promise.resolve()
    })
    await expect.element(page.getByText('后面 1 章还按旧状态写。')).toBeVisible()
    await expect.element(page.getByRole('button', { name: '看第 6 章', exact: true })).toBeVisible()

    await act(async () => useLocaleStore.setState({ interfaceLocale: 'en-US', locale: 'en-US' }))
    await expect.element(page.getByText('1 later chapter still uses old character states.')).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Open chapter 6', exact: true })).toBeVisible()

    await act(async () => useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' }))
    await expect.element(page.getByText('この先の 1 章が古い状態のままです。')).toBeVisible()
    await expect.element(page.getByRole('button', { name: '第6章を見る', exact: true })).toBeVisible()
  })

  it('IPC 返回非数组或报错时安全隐藏，不抛未捕获异常', async () => {
    stateFindings = undefined
    exemptions = undefined
    preflightNodes = undefined
    const final = backend.addDraft({ status: 'finalized', chapterNumber: 3, version: 1 })
    await mountWorkspace()
    await openDraft(final.id)
    await expect.element(page.getByText('已定稿，只读')).toBeVisible()
    await expect.element(page.getByText(/还按旧状态写/)).not.toBeInTheDocument()

    rejectStateFindings = true
    await act(async () => {
      globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: SESSION })
      await Promise.resolve()
    })
    await expect.element(page.getByText(/还按旧状态写/)).not.toBeInTheDocument()
  })
})
