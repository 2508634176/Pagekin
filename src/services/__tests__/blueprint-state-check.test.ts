import { beforeEach, describe, expect, it, vi } from 'vitest'
import { localize } from '../../i18n/core'
import {
  filterStateFindingsForPreflight,
  isAiFindingCoveredByStateFindings,
  type StateFinding,
} from '../../shared/blueprint-state-check'
import type { ContinuityNode } from '../../shared/character-continuity'
import { globalEventBus } from '../../shared/event-bus'
import { useLLMStore } from '../../stores/llm-store'

const invoke = vi.hoisted(() => vi.fn())
const invokeWithProjectSession = vi.hoisted(() => vi.fn())
const toastError = vi.hoisted(() => vi.fn())
const toastWarning = vi.hoisted(() => vi.fn())

vi.mock('../ipc-client', () => ({
  ipc: {
    invoke,
    invokeWithProjectSession,
  },
}))

vi.mock('../../components/ui/Toast', () => ({
  toast: {
    error: toastError,
    warning: toastWarning,
    info: vi.fn(),
    success: vi.fn(),
  },
}))

import {
  BATCH_STATE_CHECK_FINALIZATION_ID_KEY,
  readBlueprintStateFindings,
  triggerBlueprintStateCheck,
} from '../blueprint-state-check'
import {
  readConsistencyPreflight,
  revokeFindingExemption,
  saveFindingExemption,
  stateExemptionReason,
  toPreflightStateFinding,
} from '../consistency-preflight'
import { RunFinalizePostProcessCommand } from '../workflows/commands/finalize-chapter.command'

const SESSION = { projectId: 'proj-1', leaseId: 'lease-1', projectPath: 'C:/projects/p1' }

const MODEL_DEFAULT = {
  id: 'default-model',
  name: '默认模型',
  provider: 'openai',
  protocol: 'openai',
  modelName: 'gpt-4.1',
  apiKey: 'k',
  baseUrl: 'https://api.example.com/v1',
  temperature: 0.7,
  maxTokens: 4096,
  purposes: ['generation'],
} as const

const MODEL_PLANNING = {
  ...MODEL_DEFAULT,
  id: 'planning-model',
  name: '规划模型',
} as const

const HANDLE = {
  projectId: SESSION.projectId,
  epoch: SESSION.leaseId,
  rootActionId: 'root-1',
  runId: 'run-1',
}

function makeRecovery(withResult: boolean) {
  return {
    view: { handle: HANDLE, status: 'completed', budgetDiagnostics: [], artifacts: [], candidates: [] },
    modelId: 'planning-model',
    attemptCount: withResult ? 1 : 0,
    effects: [],
    sourceStatus: 'current',
    context: {
      projectId: SESSION.projectId,
      originEpoch: SESSION.leaseId,
      key: 'k',
      createdAt: '2026-12-18T00:00:00.000Z',
      kind: 'state-check',
      input: { kind: 'state-check', finalizationId: 'fin-1' },
      writingLanguage: 'zh-CN',
      chapters: [],
      nodes: [],
    },
    ...(withResult
      ? { result: { kind: 'state-check', checkedThroughChapter: 2, droppedFindings: 0, findings: [] } }
      : {}),
  }
}

const DEAD_NODE: ContinuityNode = {
  eventId: 'ev-dead-1',
  subjectId: 'wenruo',
  subjectName: '温若',
  aspect: 'physicalState',
  value: '已死，被油布盖住。',
  effectiveChapter: 1,
  provenance: { kind: 'derived', source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'a'.repeat(64) } },
  draftId: 1,
  seq: 1,
  quote: { start: 0, end: 11, text: '第一支箭正中温若心口。' },
}

const ITEM_NODE: ContinuityNode = {
  eventId: 'ev-item-1',
  subjectId: 'wenruo',
  subjectName: '温若',
  aspect: 'keyItems',
  value: '无（残纸已被陆昭取走）',
  effectiveChapter: 1,
  provenance: { kind: 'derived', source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'a'.repeat(64) } },
  draftId: 1,
  seq: 2,
  quote: { start: 0, end: 10, text: '陆昭从她袖中抽出残纸。' },
}

const RELATION_NODE: ContinuityNode = {
  eventId: 'ev-rel-1',
  subjectId: 'linlan',
  subjectName: '林岚',
  targetId: 'keeper',
  targetName: '守塔人',
  relationshipId: 'rel-line-1',
  aspect: 'relation',
  value: '决裂',
  effectiveChapter: 1,
  provenance: { kind: 'derived', source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'a'.repeat(64) } },
  draftId: 1,
  seq: 3,
  quote: { start: 0, end: 10, text: '两人彻底决裂，不再往来。' },
}

const BLUEPRINT_CH2 = {
  chapterNumber: 2,
  title: '渡河',
  role: '发展',
  purpose: '探水',
  keyEvents: '温若在船头探水，拿出残纸查看。',
  characters: ['温若', '林岚', '守塔人'],
  suspenseHook: '',
  userGuidance: '',
  notes: '',
}

beforeEach(() => {
  invoke.mockReset()
  invokeWithProjectSession.mockReset()
  toastError.mockReset()
  toastWarning.mockReset()
  useLLMStore.setState({
    models: [MODEL_DEFAULT, MODEL_PLANNING] as never,
    defaultModelId: MODEL_DEFAULT.id,
    stageModelIds: { planning: MODEL_PLANNING.id },
    loaded: true,
  })
})

describe('triggerBlueprintStateCheck', () => {
  it('开关关闭时不发起图谱检查，也不报错', async () => {
    invoke.mockResolvedValue({ blueprintStateCheckAfterFinalize: false })
    await triggerBlueprintStateCheck(SESSION, 'fin-1')
    expect(invoke).toHaveBeenCalledWith('config:get')
    expect(invokeWithProjectSession).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
    expect(toastWarning).not.toHaveBeenCalled()
  })

  it('没配规划档也没默认模型时不发起也不报错，不调 IPC', async () => {
    useLLMStore.setState({ models: [], defaultModelId: null, stageModelIds: {}, loaded: true })
    await triggerBlueprintStateCheck(SESSION, 'fin-1')
    expect(invoke).not.toHaveBeenCalled()
    expect(invokeWithProjectSession).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('开关未设置时默认开启，使用规划档模型与幂等点击号 state-check:<finalizationId>', async () => {
    invoke.mockResolvedValue({})
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'graph-generation:begin') return makeRecovery(false)
      if (channel === 'graph-generation:execute') return { run: makeRecovery(true).view }
      if (channel === 'graph-generation:read') return makeRecovery(true)
      throw new Error(`unexpected ${channel}`)
    })
    const updated = vi.fn()
    const off = globalEventBus.on('STATE_CHECK_UPDATED', updated)
    try {
      await triggerBlueprintStateCheck(SESSION, 'fin-1')
    } finally {
      off()
    }
    expect(invokeWithProjectSession).toHaveBeenCalledWith(SESSION, 'graph-generation:begin', {
      input: { kind: 'state-check', finalizationId: 'fin-1' },
      modelId: 'planning-model',
      uiActionNonce: 'state-check:fin-1',
    })
    expect(updated).toHaveBeenCalledTimes(1)
  })

  it('规划档未配时回落到默认模型', async () => {
    useLLMStore.setState({
      models: [MODEL_DEFAULT] as never,
      defaultModelId: MODEL_DEFAULT.id,
      stageModelIds: {},
      loaded: true,
    })
    invoke.mockResolvedValue({ blueprintStateCheckAfterFinalize: true })
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'graph-generation:begin') return makeRecovery(false)
      if (channel === 'graph-generation:execute') return { run: makeRecovery(true).view }
      if (channel === 'graph-generation:read') return makeRecovery(true)
      throw new Error(`unexpected ${channel}`)
    })
    await triggerBlueprintStateCheck(SESSION, 'fin-2')
    expect(invokeWithProjectSession).toHaveBeenCalledWith(SESSION, 'graph-generation:begin', {
      input: { kind: 'state-check', finalizationId: 'fin-2' },
      modelId: 'default-model',
      uiActionNonce: 'state-check:fin-2',
    })
  })

  it.each([
    ['无新变化', new Error('GENERATION_GRAPH_STATE_CHECK_NOTHING_NEW')],
    ['断网', new Error('NETWORK_ERROR')],
    ['认证失败', new Error('GENERATION_PROVIDER_AUTH_FAILED')],
  ])('失败（%s）时完全静默，不弹错也不发更新事件', async (_label, failure) => {
    invoke.mockResolvedValue({ blueprintStateCheckAfterFinalize: true })
    invokeWithProjectSession.mockRejectedValue(failure)
    const updated = vi.fn()
    const off = globalEventBus.on('STATE_CHECK_UPDATED', updated)
    try {
      await expect(triggerBlueprintStateCheck(SESSION, 'fin-err')).resolves.toBeUndefined()
    } finally {
      off()
    }
    expect(updated).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
    expect(toastWarning).not.toHaveBeenCalled()
  })

  it('回包截断或读不出结果时静默结束，不发更新事件', async () => {
    invoke.mockResolvedValue({ blueprintStateCheckAfterFinalize: true })
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'graph-generation:begin') return makeRecovery(false)
      if (channel === 'graph-generation:execute') return { run: makeRecovery(false).view }
      if (channel === 'graph-generation:read') return { ...makeRecovery(false), attemptCount: 1 }
      throw new Error(`unexpected ${channel}`)
    })
    const updated = vi.fn()
    const off = globalEventBus.on('STATE_CHECK_UPDATED', updated)
    try {
      await triggerBlueprintStateCheck(SESSION, 'fin-trunc')
    } finally {
      off()
    }
    expect(updated).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })
})

describe('RunFinalizePostProcessCommand 自动触发行为', () => {
  function setupPostProcessIpc(options: { stateCheckGate?: Promise<void>; characterCardsFails?: boolean } = {}) {
    let characterCardsOk = false
    invoke.mockResolvedValue({ blueprintStateCheckAfterFinalize: true })
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:continuity-read-source') {
        return {
          status: 'valid',
          snapshot: {
            source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'h1' },
            content: '正文',
            chapterTitle: '第一章',
            projectionGeneration: 1,
          },
        }
      }
      if (channel === 'db:draft-list') return []
      if (channel === 'db:post-process-get-latest-run') return null
      if (channel === 'db:post-process-create-run') return { success: true, id: 1 }
      if (channel === 'db:post-process-get-steps') {
        return [{
          stepKey: 'character_cards',
          label: '更新角色状态',
          critical: false,
          ok: characterCardsOk,
          completedAt: characterCardsOk ? '2026-12-18T00:00:00.000Z' : null,
          errorMsg: characterCardsOk ? '' : 'failed',
          lastAttemptAt: '2026-12-18T00:00:00.000Z',
          attemptCount: 1,
        }]
      }
      if (channel === 'db:post-process-mark-step-ok') {
        characterCardsOk = true
        return { success: true }
      }
      if (channel === 'db:post-process-mark-step-failed') return { success: true }
      if (channel === 'db:post-process-mark-critical') return { success: true }
      if (channel === 'finalization-generation:read') {
        if (options.characterCardsFails) throw new Error('NETWORK_ERROR')
        return {
          view: { handle: HANDLE, status: 'completed', budgetDiagnostics: [], artifacts: [], candidates: [] },
          modelId: 'default-model',
          attemptCount: 1,
          sourceStatus: 'current',
          context: {
            slot: {
              stepKey: 'character_cards',
              source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'h1' },
            },
          },
          effect: { stepKey: 'character_cards' },
        }
      }
      if (channel === 'graph-generation:begin') {
        if (options.stateCheckGate) await options.stateCheckGate
        return makeRecovery(false)
      }
      if (channel === 'graph-generation:execute') return { run: makeRecovery(true).view }
      if (channel === 'graph-generation:read') return makeRecovery(true)
      throw new Error(`unexpected ${channel}`)
    })
  }

  it('单章后处理完成时不等待状态检查结束，后台照常发起', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    setupPostProcessIpc({ stateCheckGate: gate })

    const command = new RunFinalizePostProcessCommand({
      project: { path: SESSION.projectPath },
      chapterNumber: 1,
      chapterTitle: '雨夜',
      draftId: 1,
      sourceLabel: '第1章定稿',
      finalizedSource: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'h1' },
      stepKeys: ['character_cards'],
    })

    const status = await command.execute({
      step: {},
      context: {
        runId: 'wf-1',
        projectPath: SESSION.projectPath,
        projectSession: SESSION,
        uiLocale: 'zh-CN',
        interfaceLocale: 'zh-CN',
        writingLanguage: 'zh-CN',
        cancelled: false,
        data: {},
      } as never,
      callbacks: { log: vi.fn(), setProgress: vi.fn() } as never,
    })

    expect(status.steps.character_cards?.ok).toBe(true)
    await vi.waitFor(() => {
      expect(invokeWithProjectSession).toHaveBeenCalledWith(SESSION, 'graph-generation:begin', {
        input: { kind: 'state-check', finalizationId: 'fin-1' },
        modelId: 'planning-model',
        uiActionNonce: 'state-check:fin-1',
      })
    })
    release()
  })

  it('角色状态更新失败时不发起状态检查', async () => {
    setupPostProcessIpc({ characterCardsFails: true })

    const command = new RunFinalizePostProcessCommand({
      project: { path: SESSION.projectPath },
      chapterNumber: 1,
      chapterTitle: '雨夜',
      draftId: 1,
      sourceLabel: '第1章定稿',
      finalizedSource: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'h1' },
      stepKeys: ['character_cards'],
    })

    const contextData: Record<string, unknown> = {}
    const status = await command.execute({
      step: {},
      context: {
        runId: 'wf-fail',
        projectPath: SESSION.projectPath,
        projectSession: SESSION,
        uiLocale: 'zh-CN',
        interfaceLocale: 'zh-CN',
        writingLanguage: 'zh-CN',
        cancelled: false,
        data: contextData,
      } as never,
      callbacks: { log: vi.fn(), setProgress: vi.fn() } as never,
    })

    expect(status.steps.character_cards?.ok).toBe(false)
    expect(contextData[BATCH_STATE_CHECK_FINALIZATION_ID_KEY]).toBeUndefined()
    expect(invokeWithProjectSession.mock.calls.some(call => call[1] === 'graph-generation:begin')).toBe(false)
  })

  it('skipBlueprintStateCheck 为 true 时（批量与导入）不发起逐章状态检查，仅在角色状态成功后记录定稿编号', async () => {
    setupPostProcessIpc()

    const command = new RunFinalizePostProcessCommand({
      project: { path: SESSION.projectPath },
      chapterNumber: 1,
      chapterTitle: '雨夜',
      draftId: 1,
      sourceLabel: '第1章定稿',
      finalizedSource: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'h1' },
      stepKeys: ['character_cards'],
      skipBlueprintStateCheck: true,
    })

    const contextData: Record<string, unknown> = {}
    const status = await command.execute({
      step: {},
      context: {
        runId: 'wf-batch',
        projectPath: SESSION.projectPath,
        projectSession: SESSION,
        uiLocale: 'zh-CN',
        interfaceLocale: 'zh-CN',
        writingLanguage: 'zh-CN',
        cancelled: false,
        data: contextData,
      } as never,
      callbacks: { log: vi.fn(), setProgress: vi.fn() } as never,
    })

    expect(status.steps.character_cards?.ok).toBe(true)
    expect(contextData[BATCH_STATE_CHECK_FINALIZATION_ID_KEY]).toBe('fin-1')
    expect(invokeWithProjectSession.mock.calls.some(call => call[1] === 'graph-generation:begin')).toBe(false)
  })
})

describe('状态提醒去重、豁免与重定稿保留', () => {
  const deadStateFinding: StateFinding = {
    chapterNumber: 2,
    eventIds: ['ev-dead-1'],
    subjects: [{ subjectId: 'wenruo', aspect: 'physicalState' }],
    sourceChapter: 1,
    issue: '温若已死，这一章还让她探水。',
    stableFactKeys: ['state:wenruo:physicalState'],
  }

  const itemStateFinding: StateFinding = {
    chapterNumber: 2,
    eventIds: ['ev-item-1'],
    subjects: [{ subjectId: 'wenruo', aspect: 'keyItems' }],
    sourceChapter: 1,
    issue: '残纸已被取走，温若不能再拿出来。',
    stableFactKeys: ['state:wenruo:keyItems'],
  }

  const relationStateFinding: StateFinding = {
    chapterNumber: 2,
    eventIds: ['ev-rel-1'],
    subjects: [{ subjectId: 'linlan', aspect: 'relation', targetId: 'keeper' }],
    sourceChapter: 1,
    issue: '两人已决裂，这一章仍写成互相信任的同伴。',
    stableFactKeys: ['state:linlan:relation:keeper'],
  }

  it('固定规则已报死亡与关系反转时去重对应状态提醒，其他栏目照常保留', async () => {
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:consistency-exemption-list') return []
      if (channel === 'db:blueprint-relationship-hints') return { 2: [{ from: '林岚', to: '守塔人', relation: '亲密同伴' }] }
      if (channel === 'db:character-continuity-preflight-nodes') return [DEAD_NODE, ITEM_NODE, RELATION_NODE]
      if (channel === 'finalized-character:list-relation-candidates') return []
      if (channel === 'db:continuity-list-before') return []
      if (channel === 'graph-generation:state-findings') return [deadStateFinding, itemStateFinding, relationStateFinding]
      if (channel === 'db:blueprint-get') return BLUEPRINT_CH2
      throw new Error(`unexpected ${channel}`)
    })

    const result = await readConsistencyPreflight(SESSION, [BLUEPRINT_CH2])
    const keys = result.findings.map(finding => finding.stableFactKey)
    expect(keys).toContain('death:1:wenruo')
    expect(keys).toContain('relation:ev-rel-1')
    expect(keys).toContain('state:wenruo:keyItems')
    expect(keys).not.toContain('state:wenruo:physicalState')
    expect(keys).not.toContain('state:linlan:relation:keeper')
  })

  it('固定规则死亡或关系反转被豁免后，重复的状态检查提醒继续保持隐藏，不二次弹出', async () => {
    const fixedExemptions = [
      { stableFactKey: 'death:1:wenruo', reason: '作者确认是有意安排', revoked: false, chapterNumber: 2 },
      { stableFactKey: 'relation:ev-rel-1', reason: '作者确认是有意安排', revoked: false, chapterNumber: 2 },
    ]
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:consistency-exemption-list') return fixedExemptions
      if (channel === 'db:blueprint-relationship-hints') return { 2: [{ from: '林岚', to: '守塔人', relation: '亲密同伴' }] }
      if (channel === 'db:character-continuity-preflight-nodes') return [DEAD_NODE, ITEM_NODE, RELATION_NODE]
      if (channel === 'finalized-character:list-relation-candidates') return []
      if (channel === 'db:continuity-list-before') return []
      if (channel === 'graph-generation:state-findings') return [deadStateFinding, itemStateFinding, relationStateFinding]
      if (channel === 'db:blueprint-get') return BLUEPRINT_CH2
      throw new Error(`unexpected ${channel}`)
    })

    const result = await readConsistencyPreflight(SESSION, [BLUEPRINT_CH2])
    expect(result.findings.map(finding => finding.stableFactKey)).toEqual(['state:wenruo:keyItems'])

    expect(filterStateFindingsForPreflight(
      [deadStateFinding, relationStateFinding, itemStateFinding],
      [],
      fixedExemptions,
      { nodes: [DEAD_NODE, ITEM_NODE, RELATION_NODE] },
    )).toEqual([itemStateFinding])
  })

  it('复合状态提醒包含固定规则未覆盖的栏目时不被误去重；已豁免的旧键不污染后续未豁免复合提醒', () => {
    const mixedDeathAndItem: StateFinding = {
      chapterNumber: 2,
      eventIds: ['ev-dead-1', 'ev-item-1'],
      subjects: [
        { subjectId: 'wenruo', aspect: 'physicalState' },
        { subjectId: 'wenruo', aspect: 'keyItems' },
      ],
      sourceChapter: 1,
      issue: '温若既已身亡又失去残纸。',
      stableFactKeys: ['state:wenruo:keyItems', 'state:wenruo:physicalState'],
    }
    const mixedRelationAndItem: StateFinding = {
      chapterNumber: 2,
      eventIds: ['ev-rel-1', 'ev-item-1'],
      subjects: [
        { subjectId: 'linlan', aspect: 'relation', targetId: 'keeper' },
        { subjectId: 'wenruo', aspect: 'keyItems' },
      ],
      sourceChapter: 1,
      issue: '既决裂又无残纸。',
      stableFactKeys: ['state:linlan:relation:keeper', 'state:wenruo:keyItems'],
    }
    const fixed = [
      { chapterNumber: 2, stableFactKey: 'death:1:wenruo' },
      { chapterNumber: 2, stableFactKey: 'relation:ev-rel-1' },
    ]
    expect(filterStateFindingsForPreflight(
      [mixedDeathAndItem, mixedRelationAndItem],
      fixed,
      [],
      { nodes: [DEAD_NODE, ITEM_NODE, RELATION_NODE] },
    )).toEqual([mixedDeathAndItem, mixedRelationAndItem])

    const exemptedSingle: StateFinding = {
      chapterNumber: 2,
      eventIds: ['ev-dead-1'],
      subjects: [{ subjectId: 'wenruo', aspect: 'physicalState' }],
      sourceChapter: 1,
      issue: '身体状态提醒。',
      stableFactKeys: ['state:wenruo:physicalState'],
    }
    const keptSingle: StateFinding = {
      chapterNumber: 2,
      eventIds: ['ev-item-1'],
      subjects: [{ subjectId: 'wenruo', aspect: 'keyItems' }],
      sourceChapter: 1,
      issue: '物品提醒。',
      stableFactKeys: ['state:wenruo:keyItems'],
    }
    const exemptions = [
      { stableFactKey: 'state:wenruo:physicalState', reason: '温若 · 身体状态', revoked: false, chapterNumber: 2 },
    ]
    expect(filterStateFindingsForPreflight([exemptedSingle, mixedDeathAndItem], [], exemptions)).toEqual([mixedDeathAndItem])
    expect(filterStateFindingsForPreflight([exemptedSingle, keptSingle, mixedDeathAndItem], [], exemptions)).toEqual([keptSingle, mixedDeathAndItem])
  })

  it('同一章同一人物同一栏目只留最新一条运行里的发现', () => {
    const newer: StateFinding = { ...itemStateFinding, issue: '新版提醒' }
    const older: StateFinding = { ...itemStateFinding, eventIds: ['ev-item-old'], issue: '旧版提醒' }
    const kept = filterStateFindingsForPreflight([newer, older], [], [])
    expect(kept).toEqual([newer])
  })

  it('豁免键按人物加栏目保存三语说明，重新定稿换了节点编号后豁免仍然有效', async () => {
    const preflightFinding = toPreflightStateFinding(itemStateFinding, [ITEM_NODE])
    expect(stateExemptionReason(preflightFinding.stateCheck.targets[0]!, (zh, en, ja) => localize('zh-CN', zh, en, ja))).toBe('温若 · 关键物品')
    expect(stateExemptionReason(preflightFinding.stateCheck.targets[0]!, (zh, en, ja) => localize('en-US', zh, en, ja))).toBe('温若 · key items')
    expect(stateExemptionReason(preflightFinding.stateCheck.targets[0]!, (zh, en, ja) => localize('ja-JP', zh, en, ja))).toBe('温若 · 重要な持ち物')

    const physicalTarget = toPreflightStateFinding(deadStateFinding, [DEAD_NODE]).stateCheck.targets[0]!
    expect(stateExemptionReason(physicalTarget, (zh, en, ja) => localize('zh-CN', zh, en, ja))).toBe('温若 · 身体状态')
    expect(stateExemptionReason(physicalTarget, (zh, en, ja) => localize('en-US', zh, en, ja))).toBe('温若 · physical state')
    expect(stateExemptionReason(physicalTarget, (zh, en, ja) => localize('ja-JP', zh, en, ja))).toBe('温若 · 身体の状態')

    const saved: Array<{ stableFactKey: string; reason: string; revoked: boolean; chapterNumber: number | null }> = []
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string, ...args: unknown[]) => {
      if (channel === 'db:consistency-exemption-save') {
        saved.push({ stableFactKey: String(args[0]), reason: String(args[1]), revoked: false, chapterNumber: args[2] as number | null })
        return { success: true }
      }
      if (channel === 'db:consistency-exemption-revoke') {
        for (const item of saved) {
          if (item.stableFactKey === args[0] && item.chapterNumber === args[1]) item.revoked = true
        }
        return { success: true }
      }
      throw new Error(`unexpected ${channel}`)
    })

    await saveFindingExemption(SESSION, preflightFinding, 'chapter', (zh, en, ja) => localize('zh-CN', zh, en, ja))
    expect(saved).toEqual([{ stableFactKey: 'state:wenruo:keyItems', reason: '温若 · 关键物品', revoked: false, chapterNumber: 2 }])

    const afterRefinalize: StateFinding = {
      ...itemStateFinding,
      eventIds: ['ev-item-refinalized-2'],
    }
    expect(filterStateFindingsForPreflight([afterRefinalize], [], saved)).toEqual([])

    await revokeFindingExemption(SESSION, preflightFinding, 'chapter')
    expect(filterStateFindingsForPreflight([afterRefinalize], [], saved)).toEqual([afterRefinalize])
  })

  it('全书豁免（chapterNumber 为 null）对后面各章都生效，多依据需全部豁免才隐藏', () => {
    const multi: StateFinding = {
      chapterNumber: 4,
      eventIds: ['ev-dead-1', 'ev-item-1'],
      subjects: [
        { subjectId: 'wenruo', aspect: 'physicalState' },
        { subjectId: 'wenruo', aspect: 'keyItems' },
      ],
      sourceChapter: 1,
      issue: '已死且无残纸。',
      stableFactKeys: ['state:wenruo:keyItems', 'state:wenruo:physicalState'],
    }
    const onlyOne = [{ stableFactKey: 'state:wenruo:physicalState', reason: '温若 · 身体状态', revoked: false, chapterNumber: null }]
    expect(filterStateFindingsForPreflight([multi], [], onlyOne)).toEqual([multi])

    const both = [
      ...onlyOne,
      { stableFactKey: 'state:wenruo:keyItems', reason: '温若 · 关键物品', revoked: false, chapterNumber: null },
    ]
    expect(filterStateFindingsForPreflight([multi], [], both)).toEqual([])
  })

  it('手动 AI 检查的依据节点全部已被可见状态提醒覆盖时隐藏，否则保留', () => {
    expect(isAiFindingCoveredByStateFindings(['ev-dead-1'], [deadStateFinding])).toBe(true)
    expect(isAiFindingCoveredByStateFindings(['ev-dead-1', 'ev-item-1'], [deadStateFinding, itemStateFinding])).toBe(true)
    expect(isAiFindingCoveredByStateFindings(['ev-dead-1', 'ev-other'], [deadStateFinding])).toBe(false)
    expect(isAiFindingCoveredByStateFindings(['ev-dead-1'], [])).toBe(false)
  })

  it('读取状态提醒失败时静默降级，不报错也不标 statesUnread；传入 includeStateFindings:false 时不查状态提醒', async () => {
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:consistency-exemption-list') return []
      if (channel === 'db:blueprint-relationship-hints') return {}
      if (channel === 'db:character-continuity-preflight-nodes') return [ITEM_NODE]
      if (channel === 'finalized-character:list-relation-candidates') return []
      if (channel === 'db:continuity-list-before') return []
      if (channel === 'graph-generation:state-findings') throw new Error('IPC_HANDLER_FAILED')
      throw new Error(`unexpected ${channel}`)
    })
    const result = await readConsistencyPreflight(SESSION, [BLUEPRINT_CH2])
    expect(result.findings).toEqual([])
    expect(result.statesUnread).toBe(false)

    invokeWithProjectSession.mockClear()
    const withoutState = await readConsistencyPreflight(SESSION, [BLUEPRINT_CH2], { includeStateFindings: false })
    expect(withoutState.findings).toEqual([])
    expect(invokeWithProjectSession).not.toHaveBeenCalledWith(SESSION, 'graph-generation:state-findings', expect.anything())
  })

  it('写作表单已改动、或核对已存蓝图失败时均不带出旧状态提醒；传入 persistedBlueprints 时不再重复查库', async () => {
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:consistency-exemption-list') return []
      if (channel === 'db:blueprint-relationship-hints') return {}
      if (channel === 'db:character-continuity-preflight-nodes') return [ITEM_NODE]
      if (channel === 'finalized-character:list-relation-candidates') return []
      if (channel === 'db:continuity-list-before') return []
      if (channel === 'graph-generation:state-findings') return [itemStateFinding]
      if (channel === 'db:blueprint-get') return BLUEPRINT_CH2
      throw new Error(`unexpected ${channel}`)
    })
    const edited = { ...BLUEPRINT_CH2, keyEvents: '温若徒手查看船头水线，没有拿残纸。' }
    expect((await readConsistencyPreflight(SESSION, [edited])).findings).toEqual([])

    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:consistency-exemption-list') return []
      if (channel === 'db:blueprint-relationship-hints') return {}
      if (channel === 'db:character-continuity-preflight-nodes') return [ITEM_NODE]
      if (channel === 'finalized-character:list-relation-candidates') return []
      if (channel === 'db:continuity-list-before') return []
      if (channel === 'graph-generation:state-findings') return [itemStateFinding]
      if (channel === 'db:blueprint-get') throw new Error('DB_READ_FAILED')
      throw new Error(`unexpected ${channel}`)
    })
    expect((await readConsistencyPreflight(SESSION, [BLUEPRINT_CH2])).findings).toEqual([])

    invokeWithProjectSession.mockClear()
    const reused = await readConsistencyPreflight(SESSION, [BLUEPRINT_CH2], {
      persistedBlueprints: new Map([[2, BLUEPRINT_CH2]]),
    })
    expect(reused.findings.map(finding => finding.stableFactKey)).toEqual(['state:wenruo:keyItems'])
    expect(invokeWithProjectSession).not.toHaveBeenCalledWith(SESSION, 'db:blueprint-get', expect.anything(), expect.anything())
  })

  it('多依据提醒在已有部分豁免时只补写缺失键，撤销时保留原有豁免；全量豁免与撤销后均反映在最终可见性上', async () => {
    const multi: StateFinding = {
      chapterNumber: 2,
      eventIds: ['ev-dead-1', 'ev-item-1'],
      subjects: [
        { subjectId: 'wenruo', aspect: 'physicalState' },
        { subjectId: 'wenruo', aspect: 'keyItems' },
      ],
      sourceChapter: 1,
      issue: '已死且无残纸。',
      stableFactKeys: ['state:wenruo:keyItems', 'state:wenruo:physicalState'],
    }
    const preflightFinding = toPreflightStateFinding(multi, [DEAD_NODE, ITEM_NODE])
    const store: Array<{ stableFactKey: string; reason: string; revoked: boolean; chapterNumber: number | null }> = [
      { stableFactKey: 'state:wenruo:physicalState', reason: '温若 · 身体状态', revoked: false, chapterNumber: 2 },
    ]
    const upsert = (entry: { stableFactKey: string; reason: string; chapterNumber: number | null }) => {
      const existing = store.find(item => item.stableFactKey === entry.stableFactKey && item.chapterNumber === entry.chapterNumber)
      if (existing) { existing.reason = entry.reason; existing.revoked = false }
      else store.push({ ...entry, revoked: false })
    }
    const markRevoked = (entry: { stableFactKey: string; chapterNumber: number | null }) => {
      for (const item of store) {
        if (item.stableFactKey === entry.stableFactKey && item.chapterNumber === entry.chapterNumber) item.revoked = true
      }
    }
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string, ...args: unknown[]) => {
      if (channel === 'db:consistency-exemption-save') {
        upsert({ stableFactKey: String(args[0]), reason: String(args[1]), chapterNumber: args[2] as number | null })
        return { success: true }
      }
      if (channel === 'db:consistency-exemption-save-many') {
        for (const entry of args[0] as Array<{ stableFactKey: string; reason: string; chapterNumber: number | null }>) upsert(entry)
        return { success: true }
      }
      if (channel === 'db:consistency-exemption-revoke') {
        markRevoked({ stableFactKey: String(args[0]), chapterNumber: args[1] as number | null })
        return { success: true }
      }
      if (channel === 'db:consistency-exemption-revoke-many') {
        for (const entry of args[0] as Array<{ stableFactKey: string; chapterNumber: number | null }>) markRevoked(entry)
        return { success: true }
      }
      throw new Error(`unexpected ${channel}`)
    })

    const partial = await saveFindingExemption(SESSION, preflightFinding, 'chapter', (zh, en, ja) => localize('zh-CN', zh, en, ja), [...store])
    expect(partial.success).toBe(true)
    expect(partial.savedExemptions).toEqual([{ stableFactKey: 'state:wenruo:keyItems', reason: '温若 · 关键物品', revoked: false, chapterNumber: 2 }])
    expect(filterStateFindingsForPreflight([multi], [], store)).toEqual([])

    await revokeFindingExemption(SESSION, preflightFinding, 'chapter', partial.savedKeys)
    expect(store).toEqual([
      { stableFactKey: 'state:wenruo:physicalState', reason: '温若 · 身体状态', revoked: false, chapterNumber: 2 },
      { stableFactKey: 'state:wenruo:keyItems', reason: '温若 · 关键物品', revoked: true, chapterNumber: 2 },
    ])
    expect(filterStateFindingsForPreflight([multi], [], store)).toEqual([multi])

    store.length = 0
    const batchSave = await saveFindingExemption(SESSION, preflightFinding, 'chapter', (zh, en, ja) => localize('zh-CN', zh, en, ja), [])
    expect(batchSave.savedExemptions).toHaveLength(2)
    expect(filterStateFindingsForPreflight([multi], [], store)).toEqual([])

    await revokeFindingExemption(SESSION, preflightFinding, 'chapter', batchSave.savedKeys)
    expect(store.every(item => item.revoked)).toBe(true)
    expect(filterStateFindingsForPreflight([multi], [], store)).toEqual([multi])
  })

  it('IPC 返回 undefined 或非数组时安全归空，不抛未捕获异常', async () => {
    invokeWithProjectSession.mockResolvedValue(undefined)
    expect(await readBlueprintStateFindings(SESSION)).toEqual([])
    const preflight = await readConsistencyPreflight(SESSION, [BLUEPRINT_CH2])
    expect(preflight).toEqual({ findings: [], exemptions: [], statesUnread: true })
  })
})
