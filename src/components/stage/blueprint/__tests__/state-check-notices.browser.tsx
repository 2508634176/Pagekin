import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import type { StateFinding } from '../../../../shared/blueprint-state-check'
import { continuityCheckChapter, continuityCheckNode } from '../../../../shared/blueprint-continuity-check'
import type { ContinuityNode } from '../../../../shared/character-continuity'
import type { ConsistencyExemption } from '../../../../shared/consistency-preflight'
import type { ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { globalEventBus } from '../../../../shared/event-bus'
import type { ChapterBlueprint } from '../../../../services/workflows/directory-workflow'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import StageBlueprint from '../StageBlueprint'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROJECT_PATH = 'C:\\novels\\state-check-ui'
const SESSION = { projectId: 'state-check-ui', leaseId: 'state-check-lease', projectPath: PROJECT_PATH }
const originalEditor = useEditorStore.getState()
const originalProject = useProjectStore.getState()
const originalStage = useStageStore.getState()
const originalLLM = useLLMStore.getState()

let root: Root | undefined
let container: HTMLDivElement | undefined
let stored: ChapterBlueprint[]
let exemptions: ConsistencyExemption[]
let stateFindings: StateFinding[]
let continuityNodes: ContinuityNode[]
let latestContinuity: Record<string, unknown> | null
let failExemptionRead = false
let pendingStateFindings: Promise<StateFinding[]> | null = null
let invoke: ReturnType<typeof vi.fn>

function blueprint(chapterNumber: number, title: string, keyEvents: string): ChapterBlueprint {
  return {
    chapterNumber,
    title,
    role: '发展',
    purpose: '推进剧情',
    keyEvents,
    characters: ['温若', '陆昭'],
    suspenseHook: '',
    userGuidance: '',
    notes: '',
    notesUpdatedAt: '',
  }
}

const ITEM_NODE: ContinuityNode = {
  eventId: 'ev-item-1',
  subjectId: 'wenruo',
  subjectName: '温若',
  aspect: 'keyItems',
  value: '残纸已被陆昭取走',
  effectiveChapter: 1,
  provenance: { kind: 'derived', source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'a'.repeat(64) } },
  draftId: 1,
  seq: 1,
  quote: { start: 0, end: 11, text: '陆昭从温若袖中抽走残纸。' },
}

const OTHER_NODE: ContinuityNode = {
  eventId: 'ev-power-1',
  subjectId: 'luzhao',
  subjectName: '陆昭',
  aspect: 'powerLevel',
  value: '内力全失',
  effectiveChapter: 1,
  provenance: { kind: 'derived', source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'a'.repeat(64) } },
  draftId: 1,
  seq: 2,
  quote: { start: 0, end: 9, text: '陆昭经脉尽断，内力全失。' },
}

const ITEM_FINDING_CH2: StateFinding = {
  chapterNumber: 2,
  eventIds: ['ev-item-1'],
  subjects: [{ subjectId: 'wenruo', aspect: 'keyItems' }],
  sourceChapter: 1,
  issue: '温若在第 1 章已失去残纸，第 2 章蓝图仍写她取出残纸核对账目。',
  stableFactKeys: ['state:wenruo:keyItems'],
}

const ITEM_FINDING_CH3: StateFinding = {
  ...ITEM_FINDING_CH2,
  chapterNumber: 3,
  issue: '温若在第 1 章已失去残纸，第 3 章蓝图仍写她烧掉残纸。',
}

function project(): ProjectData {
  return {
    id: SESSION.projectId,
    sessionLease: SESSION.leaseId,
    name: '渡河',
    path: PROJECT_PATH,
    novelConfig: {
      genre: '悬疑',
      subGenre: '',
      targetAudience: '成人',
      totalChapters: 12,
      wordsPerChapter: 3000,
      plotStructure: 'three_act',
      narrativePOV: 'third_limited',
      coreOutline: '渡河',
      worldSetting: '',
      goldenFinger: '',
      protagonistProfile: '',
      globalGuidance: '',
    },
    characterStates: '',
    createdAt: '',
    updatedAt: '',
  }
}

function installIpc() {
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'db:blueprint-get-all') return stored
    if (channel === 'db:blueprint-get') return stored.find(item => item.chapterNumber === args[0]) ?? null
    if (channel === 'db:blueprint-upsert') {
      const updated = args[0] as ChapterBlueprint
      const previous = stored.find(item => item.chapterNumber === updated.chapterNumber)
      stored = stored.map(item => item.chapterNumber === updated.chapterNumber ? updated : item)
      if (!previous || previous.title !== updated.title || previous.keyEvents !== updated.keyEvents) {
        stateFindings = stateFindings.filter(item => item.chapterNumber !== updated.chapterNumber)
      }
      return { success: true }
    }
    if (channel === 'db:draft-authority-sequence') {
      return { status: 'continuous', lastChapterNumber: 1, nextChapterNumber: 2, gaps: [], duplicateChapterNumbers: [], authorityFingerprint: 'a'.repeat(64) }
    }
    if (channel === 'db:draft-list-all' || channel === 'db:draft-list') return []
    if (channel === 'db:draft-get-finalized') return { id: 1, chapterNumber: 1, version: 1, status: 'finalized', wordCount: 2000 }
    if (channel === 'db:narrative-thread-list') return []
    if (channel === 'db:post-process-get-latest-run') return null
    if (channel === 'db:post-process-get-steps') return []
    if (channel === 'generation:find-blueprint-recovery') return null
    if (channel === 'graph-generation:latest-continuity') return latestContinuity
    if (channel === 'graph-generation:begin' || channel === 'graph-generation:read') return latestContinuity
    if (channel === 'graph-generation:execute') {
      return { run: (latestContinuity as { view: unknown }).view }
    }
    if (channel === 'graph-generation:state-findings') return pendingStateFindings ?? stateFindings
    if (channel === 'db:consistency-exemption-list') {
      if (failExemptionRead) throw new Error('DB_BUSY')
      return exemptions
    }
    if (channel === 'db:consistency-exemption-save') {
      exemptions = [...exemptions, { stableFactKey: String(args[0]), reason: String(args[1]), revoked: false, chapterNumber: args[2] as number | null }]
      return { success: true }
    }
    if (channel === 'db:consistency-exemption-revoke') {
      exemptions = exemptions.map(item => item.stableFactKey === args[0] && item.chapterNumber === args[1] ? { ...item, revoked: true } : item)
      return { success: true }
    }
    if (channel === 'db:character-continuity-preflight-nodes') return continuityNodes
    if (channel === 'db:blueprint-relationship-hints') return {}
    if (channel === 'db:continuity-list-before') return []
    if (channel === 'finalized-character:list-relation-candidates') return []
    if (channel === 'chapter:trash-list') return { success: true, entries: [], damaged: [] }
    if (channel === 'config:get') return { blueprintTargetUnits: 800 }
    if (channel === 'db:project-core-get') return { premise: '渡河', synopsis: '渡河' }
    if (channel === 'db:character-get-all') return [{ id: 1 }]
    if (channel === 'db:blueprint-character-sync-list-pending') return []
    if (channel === 'generation:list-directory-progress') return { progress: [], diagnostics: [] }
    if (channel === 'thread:list') return []
    if (channel === 'db:post-process-read') return null
    if (channel === 'skills:list-user') return []
    if (channel === 'fs:check-exists') return false
    throw new Error(`unexpected IPC ${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
}

async function renderBlueprint(initialChapterNumber = 2) {
  await act(async () => root!.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} initialChapterNumber={initialChapterNumber} /></div>))
  await expect.element(page.getByRole('complementary', { name: '章节规划' })).toBeVisible()
}

beforeEach(async () => {
  await page.viewport(1280, 900)
  stored = [
    blueprint(1, '雨夜', '陆昭取走残纸'),
    blueprint(2, '渡口', '温若取出残纸核对账目'),
    blueprint(3, '驿站', '温若烧掉残纸'),
  ]
  exemptions = []
  stateFindings = [ITEM_FINDING_CH2, ITEM_FINDING_CH3]
  continuityNodes = [ITEM_NODE, OTHER_NODE]
  latestContinuity = null
  failExemptionRead = false
  pendingStateFindings = null
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useStageStore.setState({ writeRequest: null })
  useLLMStore.setState({
    models: [{ id: 'm1', name: '模型一', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1', apiKey: 'k', baseUrl: 'https://x.test/v1', temperature: 0.7, maxTokens: 4096, purposes: ['generation'] }] as never,
    defaultModelId: 'm1',
    stageModelIds: {},
    loaded: true,
  })
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({ currentProject: project() })
  installIpc()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  Reflect.deleteProperty(window, 'aiNovelAPI')
  useEditorStore.setState(originalEditor)
  useProjectStore.setState(originalProject)
  useStageStore.setState(originalStage)
  useLLMStore.setState(originalLLM)
})

describe('定稿后自动状态检查的蓝图与写章前界面', () => {
  it('蓝图页打开即显示状态提醒，展开可看依据与原文，支持本章豁免与撤销', async () => {
    await renderBlueprint(2)
    await expect.element(page.getByText('和第 1 章定稿后的状态对不上')).toBeVisible()
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()

    await act(async () => page.getByText('查看依据与原文').click())
    await expect.element(page.getByText('原文：「陆昭从温若袖中抽走残纸。」')).toBeVisible()

    await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
    expect(exemptions).toEqual([{
      stableFactKey: 'state:wenruo:keyItems',
      reason: '温若 · 关键物品',
      revoked: false,
      chapterNumber: 2,
    }])
    await expect.element(page.getByText('已记下，这一章不再提示。')).toBeVisible()
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()

    await act(async () => page.getByRole('button', { name: '撤销' }).click())
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()
    expect(exemptions).toEqual([{
      stableFactKey: 'state:wenruo:keyItems',
      reason: '温若 · 关键物品',
      revoked: true,
      chapterNumber: 2,
    }])
  })

  it('全书豁免隐藏所有后续章的同一人物同栏目提醒，撤销后恢复', async () => {
    await renderBlueprint(2)
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()

    await act(async () => page.getByRole('button', { name: '全书都不再提示' }).click())
    expect(exemptions).toEqual([{
      stableFactKey: 'state:wenruo:keyItems',
      reason: '温若 · 关键物品',
      revoked: false,
      chapterNumber: null,
    }])
    await expect.element(page.getByText('已记下，全书不再提示。')).toBeVisible()
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()

    await act(async () => page.getByRole('button', { name: '撤销' }).click())
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()
    expect(exemptions[0]?.revoked).toBe(true)

    await act(async () => page.getByRole('button', { name: '全书都不再提示' }).click())
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()

    await act(async () => page.getByRole('button', { name: /^3\D/ }).click())
    await expect.element(page.getByText(ITEM_FINDING_CH3.issue)).not.toBeInTheDocument()

    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await act(async () => page.getByText('已保存安排（1）').click())
    await act(async () => page.getByRole('button', { name: '撤销' }).click())
    await expect.element(page.getByText(ITEM_FINDING_CH3.issue)).toBeVisible()
  })

  it('改蓝图未保存即刻隐藏旧状态提醒，保存后也保持消失', async () => {
    await renderBlueprint(2)
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()

    await act(async () => page.getByRole('textbox', { name: '章节标题' }).fill('改写后的渡口'))
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()

    await act(async () => page.getByRole('button', { name: '保存此章', exact: true }).click())
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()
  })

  it('重载时若豁免列表读取失败，保留已有豁免不让已忽略的状态提醒重新冒出', async () => {
    await renderBlueprint(2)
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()
    await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()

    failExemptionRead = true
    await act(async () => {
      globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: SESSION })
      await Promise.resolve()
    })
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()
  })

  it('冷启动无提醒占位后新提醒到达但豁免读取失败时按 fail-closed 隐藏，不泄露已豁免提醒', async () => {
    stateFindings = []
    exemptions = [{
      stableFactKey: 'state:wenruo:keyItems',
      reason: '温若 · 关键物品',
      revoked: false,
      chapterNumber: 2,
    }]
    await renderBlueprint(2)
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()

    stateFindings = [ITEM_FINDING_CH2]
    failExemptionRead = true
    await act(async () => {
      globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: SESSION })
      await Promise.resolve()
    })
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()
  })

  it('项目重开换了 sessionLease 后，旧租约下的状态提醒立即隐藏不闪现', async () => {
    await renderBlueprint(2)
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()

    let releaseNextRead!: (findings: StateFinding[]) => void
    pendingStateFindings = new Promise<StateFinding[]>(resolve => { releaseNextRead = resolve })

    const nextSession = { ...SESSION, leaseId: 'state-check-lease-2' }
    await act(async () => {
      setActiveProjectSessionContext(nextSession)
      useProjectStore.setState({ currentProject: { ...project(), sessionLease: nextSession.leaseId } })
    })
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()

    await act(async () => { releaseNextRead([]) })
  })

  it('豁免期间若并发状态刷新被作废，豁免后会补发一次刷新把新到的状态提醒读回来', async () => {
    const NEW_FINDING: StateFinding = {
      chapterNumber: 2,
      eventIds: ['ev-power-1'],
      subjects: [{ subjectId: 'luzhao', aspect: 'powerLevel' }],
      sourceChapter: 1,
      issue: '陆昭在第 1 章已内力全失，第 2 章蓝图仍写他运功破门。',
      stableFactKeys: ['state:luzhao:powerLevel'],
    }
    await renderBlueprint(2)
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()

    let releaseConcurrent!: (findings: StateFinding[]) => void
    pendingStateFindings = new Promise<StateFinding[]>(resolve => { releaseConcurrent = resolve })
    globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: SESSION })
    stateFindings = [ITEM_FINDING_CH2, NEW_FINDING]
    pendingStateFindings = null

    await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
    await act(async () => { releaseConcurrent([ITEM_FINDING_CH2]) })
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()
    await expect.element(page.getByText(NEW_FINDING.issue)).toBeVisible()
  })

  it('未保存改动章节的状态提醒被隐藏后，不再在 AI 检查汇总里冒充已有状态覆盖', async () => {
    latestContinuity = {
      view: { handle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: 'r-manual', runId: 'ai-manual-1' }, status: 'completed', budgetDiagnostics: [], artifacts: [], candidates: [] },
      modelId: 'm1',
      attemptCount: 1,
      effects: [],
      sourceStatus: 'current',
      context: {
        projectId: SESSION.projectId,
        kind: 'continuity',
        input: { kind: 'continuity' },
        chapters: stored.slice(1).map(continuityCheckChapter),
        nodes: [continuityCheckNode(ITEM_NODE), continuityCheckNode(OTHER_NODE)],
      },
      result: {
        kind: 'continuity',
        checkedThroughChapter: 3,
        droppedFindings: 0,
        findings: [
          { chapterNumber: 2, eventIds: ['ev-item-1'], points: [{ issue: '手动查到的重复残纸矛盾。', suggestion: '删掉残纸。' }] },
        ],
      },
    }
    await renderBlueprint(2)
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()
    await act(async () => page.getByRole('button', { name: 'AI 检查' }).click())
    await expect.element(page.getByText('AI 检查到第 3 章，未发现新的时间线矛盾；已有矛盾已在对应章的状态提醒里显示。')).toBeVisible()

    const titleInput = page.getByRole('textbox', { name: '章节标题' })
    await act(async () => titleInput.fill('临时改写'))
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()
    await expect.element(page.getByText('AI 检查到第 3 章，未发现新的时间线矛盾；已有矛盾已在对应章的状态提醒里显示。')).not.toBeInTheDocument()

    await act(async () => titleInput.fill('渡口'))
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()
    await expect.element(page.getByText('手动查到的重复残纸矛盾。')).toBeVisible()
    await expect.element(page.getByText('AI 检查到第 3 章，未发现新的时间线矛盾；已有矛盾已在对应章的状态提醒里显示。')).not.toBeInTheDocument()
  })

  it('固定规则提醒盖住同章状态提醒但尚未豁免时，AI 检查汇总不误显没发现矛盾；豁免后才显示', async () => {
    const deadNode: ContinuityNode = {
      eventId: 'ev-dead-1',
      subjectId: 'wenruo',
      subjectName: '温若',
      aspect: 'physicalState',
      value: '已死',
      effectiveChapter: 1,
      provenance: { kind: 'derived', source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'a'.repeat(64) } },
      draftId: 1,
      seq: 3,
      quote: { start: 0, end: 8, text: '温若坠入寒潭身亡。' },
    }
    const deadStateFinding: StateFinding = {
      chapterNumber: 2,
      eventIds: ['ev-dead-1'],
      subjects: [{ subjectId: 'wenruo', aspect: 'physicalState' }],
      sourceChapter: 1,
      issue: '温若在第 1 章已身亡，第 2 章蓝图仍安排她现身渡口。',
      stableFactKeys: ['state:wenruo:physicalState'],
    }
    continuityNodes = [deadNode]
    stateFindings = [deadStateFinding]
    latestContinuity = {
      view: { handle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: 'r-dead', runId: 'ai-dead-1' }, status: 'completed', budgetDiagnostics: [], artifacts: [], candidates: [] },
      modelId: 'm1',
      attemptCount: 1,
      effects: [],
      sourceStatus: 'current',
      context: {
        projectId: SESSION.projectId,
        kind: 'continuity',
        input: { kind: 'continuity' },
        chapters: stored.slice(1).map(continuityCheckChapter),
        nodes: [continuityCheckNode(deadNode)],
      },
      result: {
        kind: 'continuity',
        checkedThroughChapter: 3,
        droppedFindings: 0,
        findings: [
          { chapterNumber: 2, eventIds: ['ev-dead-1'], points: [{ issue: '温若已死却在渡口现身。', suggestion: '删去温若出场。' }] },
        ],
      },
    }

    await renderBlueprint(2)
    await expect.element(page.getByText(deadStateFinding.issue)).toBeVisible()

    const titleInput = page.getByRole('textbox', { name: '章节标题' })
    await act(async () => titleInput.fill('临时改写'))
    await act(async () => titleInput.fill('渡口'))
    await act(async () => page.getByRole('button', { name: '保存此章', exact: true }).click())
    await expect.element(page.getByText('温若第 1 章已死，这一章仍安排其出场。')).toBeVisible()
    await expect.element(page.getByText(deadStateFinding.issue)).not.toBeInTheDocument()

    await act(async () => page.getByRole('button', { name: 'AI 检查' }).click())
    await expect.element(page.getByText('AI 检查到第 3 章，未发现新的时间线矛盾；已有矛盾已在对应章的状态提醒里显示。')).toBeVisible()
    await expect.element(page.getByText('没发现和时间线矛盾的地方。检查到第 3 章。')).not.toBeInTheDocument()

    await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
    await vi.waitFor(() => expect(exemptions.some(item => item.stableFactKey === 'death:1:wenruo' && !item.revoked)).toBe(true))
    await expect.element(page.getByText('没发现和时间线矛盾的地方。检查到第 3 章。')).toBeVisible()
  })

  it('豁免固定规则死亡提醒后，对应状态检查提醒不会反手弹出', async () => {
    const deadNode: ContinuityNode = {
      eventId: 'ev-dead-1',
      subjectId: 'wenruo',
      subjectName: '温若',
      aspect: 'physicalState',
      value: '已死',
      effectiveChapter: 1,
      provenance: { kind: 'derived', source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'a'.repeat(64) } },
      draftId: 1,
      seq: 3,
      quote: { start: 0, end: 8, text: '温若坠入寒潭身亡。' },
    }
    const deadStateFinding: StateFinding = {
      chapterNumber: 2,
      eventIds: ['ev-dead-1'],
      subjects: [{ subjectId: 'wenruo', aspect: 'physicalState' }],
      sourceChapter: 1,
      issue: '温若在第 1 章已身亡，第 2 章蓝图仍安排她现身渡口。',
      stableFactKeys: ['state:wenruo:physicalState'],
    }
    continuityNodes = [deadNode]
    stateFindings = [deadStateFinding]

    await renderBlueprint(2)
    await act(async () => page.getByRole('button', { name: '写第 2 章' }).click())
    const preflight = page.getByRole('region', { name: '一致性预检' })
    await expect.element(preflight.getByText('温若第 1 章已死，这一章仍安排其出场。')).toBeVisible()
    await expect.element(preflight.getByText(deadStateFinding.issue)).not.toBeInTheDocument()

    await act(async () => preflight.getByRole('button', { name: '这是有意安排' }).click())
    await vi.waitFor(() => expect(exemptions.some(item => item.stableFactKey === 'death:1:wenruo' && !item.revoked)).toBe(true))
    await expect.element(page.getByText(deadStateFinding.issue)).not.toBeInTheDocument()
  })

  it('蓝图页上已被状态提醒覆盖的手动 AI 检查发现自动隐藏，豁免状态提醒后不回弹；全被覆盖时 AI 检查仍有明确汇总', async () => {
    latestContinuity = {
      view: { handle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: 'r', runId: 'ai-1' }, status: 'completed', budgetDiagnostics: [], artifacts: [], candidates: [] },
      modelId: 'm1',
      attemptCount: 1,
      effects: [],
      sourceStatus: 'current',
      context: {
        projectId: SESSION.projectId,
        kind: 'continuity',
        input: { kind: 'continuity' },
        chapters: stored.slice(1).map(continuityCheckChapter),
        nodes: [continuityCheckNode(ITEM_NODE), continuityCheckNode(OTHER_NODE)],
      },
      result: {
        kind: 'continuity',
        checkedThroughChapter: 3,
        droppedFindings: 0,
        findings: [
          { chapterNumber: 2, eventIds: ['ev-item-1'], points: [{ issue: '手动查到的重复残纸矛盾。', suggestion: '删掉残纸。' }] },
          { chapterNumber: 2, eventIds: ['ev-power-1'], points: [{ issue: '手动查到的陆昭内力矛盾。', suggestion: '改写打斗。' }] },
        ],
      },
    }
    await renderBlueprint(2)
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()
    await expect.element(page.getByText('手动查到的陆昭内力矛盾。')).toBeVisible()
    await expect.element(page.getByText('手动查到的重复残纸矛盾。')).not.toBeInTheDocument()

    await act(async () => page.getByRole('button', { name: '这是有意安排' }).first().click())
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).not.toBeInTheDocument()
    await expect.element(page.getByText('手动查到的重复残纸矛盾。')).not.toBeInTheDocument()
  })

  it('手动 AI 检查的结果全部已被状态提醒覆盖时，点击 AI 检查仍给出明确汇总而非空白', async () => {
    latestContinuity = {
      view: { handle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: 'r-manual', runId: 'ai-manual-1' }, status: 'completed', budgetDiagnostics: [], artifacts: [], candidates: [] },
      modelId: 'm1',
      attemptCount: 1,
      effects: [],
      sourceStatus: 'current',
      context: {
        projectId: SESSION.projectId,
        kind: 'continuity',
        input: { kind: 'continuity' },
        chapters: stored.slice(1).map(continuityCheckChapter),
        nodes: [continuityCheckNode(ITEM_NODE), continuityCheckNode(OTHER_NODE)],
      },
      result: {
        kind: 'continuity',
        checkedThroughChapter: 3,
        droppedFindings: 0,
        findings: [
          { chapterNumber: 2, eventIds: ['ev-item-1'], points: [{ issue: '手动查到的重复残纸矛盾。', suggestion: '删掉残纸。' }] },
        ],
      },
    }
    await renderBlueprint(2)
    await expect.element(page.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()

    await act(async () => page.getByRole('button', { name: 'AI 检查' }).click())
    await expect.element(page.getByText('AI 检查到第 3 章，未发现新的时间线矛盾；已有矛盾已在对应章的状态提醒里显示。')).toBeVisible()
  })

  it('写章前弹层并入状态提醒，展示三按钮、可记为有意安排并在已保存安排里撤销', async () => {
    await renderBlueprint(2)
    await act(async () => page.getByRole('button', { name: '写第 2 章' }).click())

    const preflight = page.getByRole('region', { name: '一致性预检' })
    await expect.element(preflight).toBeVisible()
    await expect.element(preflight.getByText('和第 1 章定稿后的状态对不上')).toBeVisible()
    await expect.element(preflight.getByText(ITEM_FINDING_CH2.issue)).toBeVisible()
    await expect.element(preflight.getByRole('button', { name: '仅本次忽略' })).toBeVisible()
    await expect.element(preflight.getByRole('button', { name: '改蓝图后重检' })).toBeVisible()
    await expect.element(preflight.getByRole('button', { name: '这是有意安排' })).toBeVisible()

    await act(async () => preflight.getByText('查看依据与原文').click())
    await expect.element(preflight.getByText('原文：「陆昭从温若袖中抽走残纸。」')).toBeVisible()

    await act(async () => preflight.getByRole('button', { name: '这是有意安排' }).click())
    await vi.waitFor(() => expect(exemptions).toEqual([{
      stableFactKey: 'state:wenruo:keyItems',
      reason: '温若 · 关键物品',
      revoked: false,
      chapterNumber: 2,
    }]))

    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await expect.element(page.getByText('已保存安排（1）')).toBeVisible()
    await act(async () => page.getByText('已保存安排（1）').click())
    await expect.element(page.getByText('第 2 章 · 温若 · 关键物品')).toBeVisible()
    await act(async () => page.getByRole('button', { name: '撤销' }).click())
    await vi.waitFor(() => expect(exemptions[0]?.revoked).toBe(true))
  })
})
