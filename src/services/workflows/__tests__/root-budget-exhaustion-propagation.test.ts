import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'

import {
  GENERATION_FAILURE_CODES,
  TERMINAL_PROVIDER_FAILURE_CODES,
  isNonRetryableGenerationFailure,
  isRootBudgetExhaustedFailure,
  isTerminalProviderFailure,
} from '../../../shared/generation-contract'
import { planFinalizationRetry } from '../../../shared/finalization-step-error'
import { withRetry } from '../workflow-utils'
import {
  DRAFT_GENERATION_BUDGET,
  GenerateDraftCommand,
  type GenerateDraftCommandDependencies,
} from '../commands/generate-draft.command'
import { runFinalizationGeneration } from '../../finalization-generation'
import { createWorkflowMainGenerationRuntime } from '../workflow-main-generation'
import type { createMainGenerationTransport } from '../../generation/main-generation-transport'
import { createBatchChapterWorkflow } from '../batch-chapter-workflow'
import { createBatchRecoveryWorkflow } from '../draft-recovery-workflow'
import { createBoundedCompletionError } from '../bounded-completion'
import type {
  GenerationOutcome,
  GenerationTask,
} from '../../generation/generation-harness'
import type {
  GenerationRuntime,
  GenerationRuntimeScope,
  MainGenerationRunHandle,
  MainGenerationRunView,
} from '../../generation/generation-runtime'
import {
  materialBudgetFrom,
  type BeginGenerationBatchRequest,
  type GenerationBatchProgress,
} from '../../../shared/generation-owner-contract'
import type { CommandExecuteParams } from '../commands/base-command'
import { authorError, displayedErrorMessage, errorCodeOf, failureText } from '../../../i18n/app-errors'
import { note } from '../../../shared/failure'
import { shown } from '../../../i18n/__tests__/shown-locale'
import { translate } from '../../../i18n/core'
import { useEditorStore } from '../../../stores/editor-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore, type StepCallbacks, type WorkflowContext } from '../../../stores/workflow-store'
import { fixtureArtifact, fixtureGenerationOutcome } from '../../../../test/helpers/generation-outcome'
import { shownFailure } from '../../../stores/__tests__/run-failure-expect'

const batchDoubles = vi.hoisted(() => ({
  active: false,
  batch: null as GenerationBatchProgress | null,
  rootBlockedCode: 'ROOT_BUDGET_EXHAUSTED' as string | null | 'throw',
  draftFailure: null as unknown,
  finalizeFailure: null as unknown,
  repairFailure: null as unknown,
}))

vi.mock('../../workflow-guards', async importOriginal => {
  const actual = await importOriginal<typeof import('../../workflow-guards')>()
  return {
    ...actual,
    guardChapterWriting: vi.fn(async (...args: Parameters<typeof actual.guardChapterWriting>) => (
      batchDoubles.active ? { ok: true } : actual.guardChapterWriting(...args)
    )),
  }
})

vi.mock('../commands/finalize-chapter.command', async importOriginal => {
  const actual = await importOriginal<typeof import('../commands/finalize-chapter.command')>()
  return {
    ...actual,
    FinalizeChapterCommand: class extends actual.FinalizeChapterCommand {
      override execute = async (params: CommandExecuteParams) => {
        if (batchDoubles.active && batchDoubles.finalizeFailure) throw batchDoubles.finalizeFailure
        return actual.FinalizeChapterCommand.prototype.execute.call(this, params)
      }
    },
    RunFinalizePostProcessCommand: class extends actual.RunFinalizePostProcessCommand {
      override execute = async (params: CommandExecuteParams) => {
        if (batchDoubles.active && batchDoubles.repairFailure) throw batchDoubles.repairFailure
        return actual.RunFinalizePostProcessCommand.prototype.execute.call(this, params)
      }
    },
  }
})

const PROJECT_PATH = 'C:\\novels\\budget-propagation'
const SESSION = {
  projectId: 'budget-propagation',
  leaseId: 'lease-budget-propagation',
  projectPath: PROJECT_PATH,
} as const

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function makeOutcome(
  content: string,
  finishReason: 'stop' | 'length' | 'error' | 'cancelled' | 'content_filter' | 'unknown',
  failureCode?: (typeof GENERATION_FAILURE_CODES)[number],
  attempt = 1,
): GenerationOutcome {
  const base = fixtureGenerationOutcome(content, {
    model: {
      id: 'frozen-model',
      configurationRevision: 'a'.repeat(64),
      endpointFingerprint: 'b'.repeat(64),
    },
    capabilities: {
      contextWindowTokens: null,
      maxOutputTokens: 32_768,
      reasoning: false,
      structuredOutput: false,
      usage: false,
      source: {
        contextWindowTokens: 'unknown',
        maxOutputTokens: 'user-operational-cap',
        featureFlags: 'unknown',
      },
    },
    budget: {
      attempt,
      maxAttempts: DRAFT_GENERATION_BUDGET.maxAttempts,
      requestedOutputTokens: 4096,
      cumulativeRequestedOutputTokens: attempt * 4096,
      maxRequestedOutputTokens: DRAFT_GENERATION_BUDGET.maxRequestedOutputTokens,
      maxRequestedOutputTokensPerAttempt: DRAFT_GENERATION_BUDGET.maxRequestedOutputTokensPerAttempt,
      deadlineAt: Date.now() + DRAFT_GENERATION_BUDGET.deadlineMs,
    },
    finishReason,
  })
  return {
    ...base,
    receipt: {
      ...base.receipt,
      ...(failureCode ? { failureCode } : {}),
    },
  } as GenerationOutcome
}

function draftSetup(options: {
  complete: (task: GenerationTask) => Promise<GenerationOutcome>
  mainOwned?: boolean
  resumeHandle?: MainGenerationRunHandle
  wordsTarget?: number
  ipcOverride?: (channel: string, args: unknown[]) => Promise<unknown> | undefined
}) {
  const invoke = vi.fn(async (channel: string, ...args: unknown[]): Promise<unknown> => {
    const overridden = await options.ipcOverride?.(channel, args)
    if (overridden !== undefined) return overridden
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    if (channel === 'fs:check-exists') return false
    if (channel === 'fs:list-dir') return []
    if (channel === 'db:project-core-get') return { premise: '前提', charactersArch: '', worldbuilding: '', synopsis: '' }
    if (channel === 'db:blueprint-list' || channel === 'db:blueprint-get-all') return [{ chapterNumber: 1, title: '第一章', keyEvents: '开端' }]
    if (channel === 'db:blueprint-get') return { chapterNumber: 1, title: '第一章', keyEvents: '开端' }
    if (channel === 'db:draft-list' || channel === 'db:draft-list-all') return []
    if (channel === 'db:draft-get-latest' || channel === 'db:draft-get-finalized') return null
    if (channel === 'db:draft-next-version') return 1
    if (channel === 'db:continuity-list-before' || channel === 'db:continuity-list-finalized') return []
    if (channel === 'db:character-get-all') return []
    if (channel === 'db:character-roster-read') return { status: 'ready', entries: [], aliases: [] }
    if (channel === 'db:character-continuity-nodes') return []
    if (channel === 'db:narrative-thread-list-relevant' || channel === 'db:narrative-thread-list') return []
    if (channel === 'kb:search') return []
    if (channel === 'db:draft-create') return { success: true, id: 101, version: 1 }
    if (channel === 'db:recovery-candidate-record') return { success: true, candidate: { candidateId: 'cand-1' } }
    if (channel === 'generation:prepare-draft-context') {
      return {
        preparationId: 'prep-1',
        knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
        selectedDrafts: [],
        materialBudget: materialBudgetFrom({
          contextWindowTokens: 32_768,
          contextWindowSource: 'default',
          reservedOutputTokens: 4096,
          safetyMarginTokens: 512,
        }),
      }
    }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  vi.stubGlobal('window', {
    aiNovelAPI: {
      invoke,
      on: vi.fn(() => () => {}),
      once: vi.fn(),
    },
  })
  useProjectStore.setState({
    currentProject: {
      id: SESSION.projectId,
      name: 'Budget Test',
      path: PROJECT_PATH,
      sessionLease: SESSION.leaseId,
      novelConfig: {
        wordsPerChapter: options.wordsTarget ?? 1000,
        writingLanguage: 'zh-CN',
      },
    } as never,
  })
  const runtime = {
    ...(options.mainOwned ? { mainOwned: true as const } : {}),
    execute: vi.fn(async (operation: (scope: GenerationRuntimeScope) => Promise<unknown>) => operation({
      session: { complete: options.complete },
    })),
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as GenerationRuntime
  const createRuntime = vi.fn<GenerateDraftCommandDependencies['createRuntime']>().mockResolvedValue(runtime)
  const callbacks: StepCallbacks = {
    log: vi.fn(),
    setProgress: vi.fn(),
    appendText: vi.fn(),
    replaceText: vi.fn(),
  }
  const context: WorkflowContext = {
    runId: 'draft-budget-test',
    projectPath: PROJECT_PATH,
    projectSession: SESSION,
    writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN',
    interfaceLocale: shown('zh-CN'),
    generationModelId: 'model-a',
    data: {},
    cancelled: false,
    ...(options.resumeHandle ? {
      mainGenerationRootHandle: options.resumeHandle,
      mainGenerationRunHandle: options.resumeHandle,
    } : {}),
  }
  const command = new GenerateDraftCommand(
    {
      projectPath: PROJECT_PATH,
      chapterNumber: 1,
      title: '第一章',
      role: '开端',
      purpose: '建立冲突',
      characters: [],
      keyEvents: '开端',
      suspenseHook: '',
      userGuidance: '',
      wordsTarget: options.wordsTarget ?? 1000,
    },
    {
      ...(options.resumeHandle ? { resumeHandle: options.resumeHandle } : {}),
      dependencies: { createRuntime },
    },
  )
  return { invoke, context, callbacks, command }
}

const initialEditorState = useEditorStore.getState()

afterEach(() => {
  batchDoubles.active = false
  batchDoubles.batch = null
  batchDoubles.draftFailure = null
  batchDoubles.finalizeFailure = null
  batchDoubles.repairFailure = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
  useEditorStore.setState(initialEditorState, true)
  useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
})

describe('ROOT_BUDGET_EXHAUSTED 独立谓词与重试规则', () => {
  it('保持 TERMINAL_PROVIDER_FAILURE_CODES 仅含服务商终态错误，并提供独立根预算与不可重试谓词', () => {
    expect(TERMINAL_PROVIDER_FAILURE_CODES).toEqual([
      'GENERATION_CONTEXT_LENGTH_EXCEEDED',
      'GENERATION_PROVIDER_AUTH_FAILED',
    ])
    expect(isTerminalProviderFailure('ROOT_BUDGET_EXHAUSTED')).toBe(false)

    expect(isRootBudgetExhaustedFailure('ROOT_BUDGET_EXHAUSTED')).toBe(true)
    expect(isRootBudgetExhaustedFailure('GENERATION_PROVIDER_AUTH_FAILED')).toBe(false)
    expect(isRootBudgetExhaustedFailure('GENERATION_CONTEXT_LENGTH_EXCEEDED')).toBe(false)
    expect(isRootBudgetExhaustedFailure(undefined)).toBe(false)

    expect(isNonRetryableGenerationFailure('ROOT_BUDGET_EXHAUSTED')).toBe(true)
    expect(isNonRetryableGenerationFailure('GENERATION_CONTEXT_LENGTH_EXCEEDED')).toBe(true)
    expect(isNonRetryableGenerationFailure('GENERATION_PROVIDER_AUTH_FAILED')).toBe(true)
    expect(isNonRetryableGenerationFailure('GENERATION_PROVIDER_FAILED')).toBe(false)
    expect(isNonRetryableGenerationFailure('NETWORK_ERROR')).toBe(false)
    expect(isNonRetryableGenerationFailure('GENERATION_STORAGE_FAILED')).toBe(false)
  })

  it('定稿后处理 withRetry 遇 ROOT_BUDGET_EXHAUSTED 不自动重试，且 planFinalizationRetry 标记不可重试', async () => {
    const fn = vi.fn(async () => { throw new Error('ROOT_BUDGET_EXHAUSTED') })
    const result = await withRetry(
      fn,
      2,
      '章节剧情要点',
      { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
      undefined,
      shown('zh-CN'),
    )
    expect(fn).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ ok: false, error: 'ROOT_BUDGET_EXHAUSTED', attempts: 1 })
    expect(planFinalizationRetry({ chapter_notes: { ok: false, error: 'ROOT_BUDGET_EXHAUSTED' } }).rows.has('chapter_notes')).toBe(false)
  })
})

describe('GenerateDraftCommand 全四点 ROOT_BUDGET_EXHAUSTED 无损透传', () => {
  it('首轮短细纲收到 ROOT_BUDGET_EXHAUSTED 时直接透传错误码且不落盘', async () => {
    const f = draftSetup({
      complete: vi.fn(async () => makeOutcome('', 'error', 'ROOT_BUDGET_EXHAUSTED')),
    })
    const thrown = await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks }).catch((error: unknown) => error)
    expect(errorCodeOf(thrown)).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'db:draft-create' || channel === 'generation:commit-draft')).toBe(false)
  })

  it('重试短细纲收到 ROOT_BUDGET_EXHAUSTED 时直接透传错误码且不落盘', async () => {
    const handle: MainGenerationRunHandle = { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: '根1', runId: '运行1' }
    const f = draftSetup({
      mainOwned: true,
      resumeHandle: handle,
      complete: vi.fn(async () => { throw new Error('should not call session.complete') }),
      ipcOverride: async channel => {
        if (channel === 'generation:read-context') {
          return {
            draftSave: { kind: 'absent' },
            handle,
            operation: 'chapter-draft',
            chapterNumber: 1,
            authorInputs: [
              { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '第一章', role: '开端', purpose: '建立冲突', characters: [], keyEvents: '开端', suspenseHook: '', userGuidance: '' }) },
              { id: 'draft:author-config', text: JSON.stringify(useProjectStore.getState().currentProject!.novelConfig) },
              { id: 'draft:target-units', text: '1000' },
            ],
            selectedDraftIds: [],
            selectedFinalizedDraftIds: [],
            selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
            knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '第一章 开端', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
            composition: null,
            lastCompositionFinishReason: null,
            attemptedPurposes: ['chapter-draft-short-outline'],
            draftShortOutline: {
              artifactIds: ['outline-fail'],
              completedOutput: null,
              promptHash: 'a'.repeat(64),
              retry: { kind: 'available', failedAttemptId: 'attempt-outline-1' },
            },
          }
        }
        if (channel === 'generation:retry-draft-short-outline') {
          return {
            run: { handle, status: 'running', nonReplayable: false, artifacts: [] },
            outcome: makeOutcome('', 'error', 'ROOT_BUDGET_EXHAUSTED'),
          }
        }
        return undefined
      },
    })
    const thrown = await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks }).catch((error: unknown) => error)
    expect(errorCodeOf(thrown)).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:commit-draft' || channel === 'db:draft-create')).toBe(false)
  })

  it('正文与自动续写收到 ROOT_BUDGET_EXHAUSTED 时通过 createBoundedCompletionError 透传错误码而非通用兜底', async () => {
    for (const mode of ['initial', 'continuation'] as const) {
      let calls = 0
      const f = draftSetup({
        wordsTarget: 500,
        complete: vi.fn(async task => {
          if (task.purpose === 'chapter-draft-short-outline') return makeOutcome('短细纲内容。', 'stop')
          calls += 1
          if (mode === 'continuation' && calls === 1) return makeOutcome('初'.repeat(120), 'length', undefined, 1)
          return makeOutcome('', 'error', 'ROOT_BUDGET_EXHAUSTED', calls)
        }),
      })
      const thrown = await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks }).catch((error: unknown) => error)
      expect(errorCodeOf(thrown), mode).toBe('ROOT_BUDGET_EXHAUSTED')
      expect(displayedErrorMessage(shown('zh-CN'), thrown), mode).toBe(translate(shown('zh-CN'), 'error.generationStopped'))
      expect(displayedErrorMessage(shown('zh-CN'), thrown), mode).not.toContain('AI 未正常完成生成')
    }
  })

  it('压缩阶段 resolve 返回 ROOT_BUDGET_EXHAUSTED 时必须抛错，绝不回退 original() 并提交超长原稿', async () => {
    const overlongDraft = `${'长'.repeat(1400)}。`
    const f = draftSetup({
      wordsTarget: 1000,
      complete: vi.fn(async task => {
        if (task.purpose === 'chapter-draft-short-outline') return makeOutcome('短细纲内容。', 'stop')
        if (task.purpose === 'chapter-draft') return makeOutcome(overlongDraft, 'stop', undefined, 1)
        if (task.purpose === 'chapter-draft-condense') return makeOutcome('', 'error', 'ROOT_BUDGET_EXHAUSTED', 2)
        throw new Error(`unexpected purpose: ${task.purpose}`)
      }),
    })
    const thrown = await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks }).catch((error: unknown) => error)
    expect(errorCodeOf(thrown)).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'db:draft-create' || channel === 'generation:commit-draft')).toBe(false)
  })

  it('压缩阶段抛出 ROOT_BUDGET_EXHAUSTED（普通 Error 与带 code 错误）时必须继续抛出，绝不回退 original()', async () => {
    const overlongDraft = `${'长'.repeat(1400)}。`
    const failures = [
      new Error('ROOT_BUDGET_EXHAUSTED'),
      createBoundedCompletionError('error', makeOutcome('', 'error', 'ROOT_BUDGET_EXHAUSTED').receipt, shown('zh-CN'), { code: 'ROOT_BUDGET_EXHAUSTED' }),
    ]
    for (const rejection of failures) {
      const f = draftSetup({
        wordsTarget: 1000,
        complete: vi.fn(async task => {
          if (task.purpose === 'chapter-draft-short-outline') return makeOutcome('短细纲内容。', 'stop')
          if (task.purpose === 'chapter-draft') return makeOutcome(overlongDraft, 'stop', undefined, 1)
          if (task.purpose === 'chapter-draft-condense') throw rejection
          throw new Error(`unexpected purpose: ${task.purpose}`)
        }),
      })
      const thrown = await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks }).catch((error: unknown) => error)
      expect(errorCodeOf(thrown), String(thrown)).toBe('ROOT_BUDGET_EXHAUSTED')
      expect(f.invoke.mock.calls.some(([channel]) => channel === 'db:draft-create' || channel === 'generation:commit-draft')).toBe(false)
    }
  })
})

describe('定稿后处理与导入运行时 ROOT_BUDGET_EXHAUSTED 透传', () => {
  const handle: MainGenerationRunHandle = { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: '定稿根', runId: '定稿运行' }
  const source = { finalizationId: '定稿1', draftId: 1, chapterNumber: 1, contentHash: 'a'.repeat(64) }
  const slot = { source, stepKey: 'chapter_notes' as const }
  const view = { handle, artifacts: [], status: 'running', ledger: { physicalRequests: 1 } }
  const stored = { view, attemptCount: 1, modelId: '模型', context: { slot }, sourceStatus: 'current' }

  it('runFinalizationGeneration 恢复读取到 latestAttempt.failureCode=ROOT_BUDGET_EXHAUSTED 时直接透传且不再执行', async () => {
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'finalization-generation:read' || channel === 'finalization-generation:begin') {
        return {
          ...stored,
          latestAttempt: { attemptId: 'att-1', inFlight: false, finishReason: 'error', failureCode: 'ROOT_BUDGET_EXHAUSTED' },
        }
      }
      throw new Error(`unexpected ${channel}`)
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke, on: () => () => {} } })
    await expect(runFinalizationGeneration({
      session: SESSION,
      slot,
      modelId: () => '模型',
      cancelled: () => false,
    })).rejects.toThrow('ROOT_BUDGET_EXHAUSTED')
    expect(invoke.mock.calls.some(([channel]) => channel === 'finalization-generation:execute')).toBe(false)
  })

  it('runFinalizationGeneration 执行回执含 ROOT_BUDGET_EXHAUSTED 时直接透传而非改写为 FINALIZATION_GENERATION_INCOMPLETE', async () => {
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'finalization-generation:read') return null
      if (channel === 'finalization-generation:begin') return { ...stored, attemptCount: 0 }
      if (channel === 'finalization-generation:execute') {
        return { run: view, outcome: makeOutcome('', 'error', 'ROOT_BUDGET_EXHAUSTED') }
      }
      throw new Error(`unexpected ${channel}`)
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke, on: () => () => {} } })
    await expect(runFinalizationGeneration({
      session: SESSION,
      slot,
      modelId: () => '模型',
      cancelled: () => false,
    })).rejects.toThrow('ROOT_BUDGET_EXHAUSTED')
  })

  it('workflow-main-generation 导入阶段保留 outcome.receipt.failureCode=ROOT_BUDGET_EXHAUSTED 供导入侧区分活动时长耗尽', async () => {
    const failed = makeOutcome('', 'error', 'ROOT_BUDGET_EXHAUSTED')
    const importView: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'import-generation:read') return { view: importView, modelId: 'model', frozenContext: {} }
      if (channel === 'import-generation:execute') return { run: importView, outcome: { ...failed, receipt: { ...failed.receipt, visibleArtifact: fixtureArtifact(1, '') } } }
      throw new Error(`unexpected ${channel}`)
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke } })
    const context: WorkflowContext = {
      runId: 'import-wf',
      projectPath: PROJECT_PATH,
      projectSession: SESSION,
      generationModelId: 'model',
      writingLanguage: 'zh-CN',
      uiLocale: 'zh-CN',
      interfaceLocale: shown('zh-CN'),
      data: {},
      cancelled: false,
    }
    const runtime = await createWorkflowMainGenerationRuntime(
      {
        context,
        callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
        selection: {
          operation: 'import-global-facts',
          promptKeys: [],
          skillStages: [],
          output: 'structured-data',
          importSlot: { runId: 'import-run', stage: 'global', batchId: 'done' },
        },
      },
      { read: vi.fn(async () => importView), subscribe: vi.fn(() => () => {}) } as unknown as ReturnType<typeof createMainGenerationTransport>,
    )
    const outcome = await runtime.execute(({ session }) => session.complete({ purpose: 'import-global-facts', output: 'structured-data', messages: [] }))
    expect(outcome.receipt.failureCode).toBe('ROOT_BUDGET_EXHAUSTED')
  })
})

describe('batch-chapter-workflow 写稿与自动定稿双阶段 ROOT_BUDGET_EXHAUSTED 专属提示', () => {
  beforeEach(() => {
    batchDoubles.active = true
    batchDoubles.batch = null
    batchDoubles.rootBlockedCode = 'ROOT_BUDGET_EXHAUSTED'
    batchDoubles.draftFailure = null
    batchDoubles.finalizeFailure = null
    batchDoubles.repairFailure = null
    useProjectStore.setState({
      currentProject: {
        id: SESSION.projectId,
        name: 'Batch Test',
        path: PROJECT_PATH,
        sessionLease: SESSION.leaseId,
        novelConfig: { wordsPerChapter: 1000, writingLanguage: 'zh-CN' },
      } as never,
    })
    useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
  })

  function stubBatchIpc(draftContent = `${'正'.repeat(1000)}。`, options?: {
    onExecute?: (request: { handle: MainGenerationRunHandle; task: GenerationTask }) => {
      run: MainGenerationRunView
      outcome: GenerationOutcome
    }
  }) {
    const invoke = vi.fn(async (channel: string, ...args: unknown[]): Promise<unknown> => {
      if (channel === 'fs:check-exists') return false
      if (channel === 'fs:list-dir') return []
      if (channel === 'skills:list-user') return []
      if (channel === 'window:notify-stage') return { shown: false }
      if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
      if (channel === 'db:project-core-get') return { premise: '前提', charactersArch: '', worldbuilding: '', synopsis: '' }
      if (channel === 'db:blueprint-list' || channel === 'db:blueprint-get-all') {
        return [
          { chapterNumber: 1, title: '第1章', keyEvents: '推进' },
          { chapterNumber: 2, title: '第2章', keyEvents: '推进' },
        ]
      }
      if (channel === 'db:draft-list' || channel === 'db:draft-list-all') return []
      if (channel === 'db:draft-get-finalized') return null
      if (channel === 'db:continuity-list-before' || channel === 'db:continuity-list-finalized') return []
      if (channel === 'db:character-get-all') return []
      if (channel === 'db:character-roster-read') return { status: 'ready', entries: [], aliases: [] }
      if (channel === 'db:character-continuity-nodes') return []
      if (channel === 'db:narrative-thread-list-relevant' || channel === 'db:narrative-thread-list') return []
      if (channel === 'generation:prepare-draft-context') {
        return {
          preparationId: 'prep-batch-1',
          knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
          selectedDrafts: [],
          materialBudget: materialBudgetFrom({
            contextWindowTokens: 32_768,
            contextWindowSource: 'default',
            reservedOutputTokens: 4096,
            safetyMarginTokens: 512,
          }),
        }
      }
      if (channel === 'generation:begin') {
        const rootActionId = batchDoubles.batch?.rootHandle.rootActionId ?? 'batch-root-1'
        return {
          handle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId, runId: 'draft-run-1' },
          status: 'running',
          nonReplayable: false,
          artifacts: [],
        }
      }
      if (channel === 'generation:execute' && options?.onExecute) {
        return options.onExecute(args[0] as { handle: MainGenerationRunHandle; task: GenerationTask })
      }
      if (channel === 'generation:begin-batch') {
        const input = args[0] as BeginGenerationBatchRequest
        batchDoubles.batch = {
          ...input,
          models: { drafting: input.modelId, finalization: input.modelId },
          batchId: 'batch-1',
          rootHandle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: 'batch-root-1', runId: 'batch-1' },
          completedChapters: [],
          nextChapterNumber: input.range.startChapter,
        }
        return structuredClone(batchDoubles.batch)
      }
      if (channel === 'generation:read-batch' || channel === 'generation:confirm-batch-finalization') {
        return structuredClone(batchDoubles.batch)
      }
      if (channel === 'generation:read') {
        if (batchDoubles.rootBlockedCode === 'throw') throw new Error('GENERATION_STORAGE_FAILED')
        return {
          handle: args[0],
          status: 'running',
          nonReplayable: Boolean(batchDoubles.rootBlockedCode),
          artifacts: [],
          ledger: {
            policy: { maxPhysicalRequests: 32, maxTokenLiability: 100000, maxOutputPerRequest: 8192, maxActiveElapsedMs: 3600000 },
            tokenLiability: 1000,
            physicalRequests: 10,
            activeElapsedMs: 3600028,
            blockedCode: batchDoubles.rootBlockedCode,
          },
        }
      }
      if (channel === 'db:blueprint-get') {
        const chapterNumber = Number(args[0])
        return { chapterNumber, title: `第${chapterNumber}章`, role: '发展', purpose: '推进', characters: [], keyEvents: '推进' }
      }
      if (channel === 'db:draft-get-latest') return null
      if (channel === 'db:draft-get-full') {
        return { id: Number(args[0]), version: 1, content: draftContent }
      }
      if (channel === 'db:post-process-get-latest-run') return null
      throw new Error(`Unexpected batch IPC channel: ${channel}`)
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke, on: vi.fn(() => () => {}), once: vi.fn() } })
    return invoke
  }

  function stubDraftCommand(draftContent = `${'正'.repeat(1000)}。`) {
    vi.spyOn(GenerateDraftCommand.prototype, 'execute').mockImplementation(async function (this: GenerateDraftCommand, params) {
      if (batchDoubles.draftFailure) throw batchDoubles.draftFailure
      const chapterNumber = (this as unknown as { chapterInfo: { chapterNumber: number } }).chapterInfo.chapterNumber
      params.context.data.draftId = 200 + chapterNumber
      params.context.data.draftVersion = 1
      params.context.data.draftPath = `ai-novel://draft/${200 + chapterNumber}`
      batchDoubles.batch!.completedChapters.push({
        chapterNumber,
        draftId: 200 + chapterNumber,
        version: 1,
        contentHash: sha256(draftContent),
        sourceRunHandle: batchDoubles.batch!.rootHandle,
      })
      return draftContent
    })
  }

  it.each([
    { locale: 'zh-CN' as const, blockedExpected: '已完成章节已保存，这一批额度用完了', forbiddenDismiss: '不再恢复', forbiddenHour: '1 小时' },
    { locale: 'en-US' as const, blockedExpected: 'Completed chapters are saved; this batch reached its limit', forbiddenDismiss: 'Dismiss', forbiddenHour: '1 hour' },
    { locale: 'ja-JP' as const, blockedExpected: '完了した章は保存済みです', forbiddenDismiss: '復元を見送る', forbiddenHour: '1時間' },
  ])('writeBatchDraft 遇已封禁根 ROOT_BUDGET_EXHAUSTED（$locale）时显示专属提示且不引导不存在的不再恢复按钮', async ({ locale, blockedExpected, forbiddenDismiss, forbiddenHour }) => {
    stubBatchIpc()
    stubDraftCommand()
    batchDoubles.rootBlockedCode = 'ROOT_BUDGET_EXHAUSTED'
    batchDoubles.draftFailure = createBoundedCompletionError(
      'error',
      makeOutcome('', 'error', 'ROOT_BUDGET_EXHAUSTED').receipt,
      shown(locale),
      { code: 'ROOT_BUDGET_EXHAUSTED' },
    )
    useLocaleStore.setState({ interfaceLocale: locale, locale: locale === 'en-US' ? 'en-US' : 'zh-CN' })

    await useWorkflowStore.getState().startWorkflow(createBatchChapterWorkflow({
      projectPath: PROJECT_PATH,
      projectSession: SESSION,
      startChapterNumber: 1,
      chapterCount: 2,
      locale: locale === 'en-US' ? 'en-US' : 'zh-CN',
      generationModelId: 'model-a',
      completionMode: 'draft_review',
    }))

    const run = useWorkflowStore.getState().history[0]!
    const message = failureText(shown(locale), run.failure)
    expect(run.status).toBe('failed')
    expect(run.failure?.code).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(message).toContain(blockedExpected)
    expect(message).not.toContain(forbiddenDismiss)
    expect(message).not.toContain(forbiddenHour)
    expect(message).not.toContain('AI 未正常完成生成')
  })

  it('writeBatchDraft 遇未封禁可恢复根 ROOT_BUDGET_EXHAUSTED 时引导点不再恢复再重新开批', async () => {
    stubBatchIpc()
    stubDraftCommand()
    batchDoubles.rootBlockedCode = null
    batchDoubles.draftFailure = new Error('ROOT_BUDGET_EXHAUSTED')
    useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })

    await useWorkflowStore.getState().startWorkflow(createBatchChapterWorkflow({
      projectPath: PROJECT_PATH,
      projectSession: SESSION,
      startChapterNumber: 1,
      chapterCount: 2,
      locale: 'zh-CN',
      generationModelId: 'model-a',
      completionMode: 'draft_review',
    }))

    const run = useWorkflowStore.getState().history[0]!
    expect(run.failure?.code).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(shownFailure(run, 'zh-CN')).toBe('这一批的额度用完了。请点「不再恢复」，重新开批。')
  })

  it.each([
    {
      locale: 'zh-CN' as const,
      expected: '这一批额度用完了，暂未能确认批次状态。请刷新后查看。',
      forbiddenDismiss: '不再恢复',
      forbiddenRebatch: '重新开批',
    },
    {
      locale: 'en-US' as const,
      expected: 'This batch reached its limit, and its status could not be confirmed. Refresh to check the batch state.',
      forbiddenDismiss: 'Dismiss',
      forbiddenRebatch: 'Start a new batch',
    },
    {
      locale: 'ja-JP' as const,
      expected: 'この一括執筆は上限に達しましたが、状態を確認できませんでした。更新して状況を確認してください。',
      forbiddenDismiss: '復元を見送る',
      forbiddenRebatch: '新しく開始',
    },
  ])('writeBatchDraft 遇根账本读取失败（$locale）时使用中性提示，既不承诺不再恢复也不断言已封禁重开批', async ({
    locale,
    expected,
    forbiddenDismiss,
    forbiddenRebatch,
  }) => {
    stubBatchIpc()
    stubDraftCommand()
    batchDoubles.rootBlockedCode = 'throw'
    batchDoubles.draftFailure = new Error('ROOT_BUDGET_EXHAUSTED')
    useLocaleStore.setState({ interfaceLocale: locale, locale: locale === 'en-US' ? 'en-US' : 'zh-CN' })

    await useWorkflowStore.getState().startWorkflow(createBatchChapterWorkflow({
      projectPath: PROJECT_PATH,
      projectSession: SESSION,
      startChapterNumber: 1,
      chapterCount: 2,
      locale: locale === 'en-US' ? 'en-US' : 'zh-CN',
      generationModelId: 'model-a',
      completionMode: 'draft_review',
    }))

    const run = useWorkflowStore.getState().history[0]!
    const message = failureText(shown(locale), run.failure)
    expect(run.status).toBe('failed')
    expect(run.failure?.code).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(message).toBe(expected)
    expect(message).not.toContain(forbiddenDismiss)
    expect(message).not.toContain(forbiddenRebatch)
  })

  it.each([
    {
      blockedCode: 'ROOT_BUDGET_EXHAUSTED' as const,
      locale: 'zh-CN' as const,
      expected: '本章已保存，额度用完。请先到「正文」处理，再为剩余章节开批。',
      forbiddenDismiss: '不再恢复',
    },
    {
      blockedCode: 'ROOT_BUDGET_EXHAUSTED' as const,
      locale: 'en-US' as const,
      expected: 'This chapter is saved; this batch reached its limit. Finish it in Manuscript first, then start a new batch for the remaining chapters.',
      forbiddenDismiss: 'Dismiss',
    },
    {
      blockedCode: 'ROOT_BUDGET_EXHAUSTED' as const,
      locale: 'ja-JP' as const,
      expected: 'この章は保存済みです。この一括執筆は上限に達しました。先に「本文」でこの章を処理し、残りの章で新しく開始してください。',
      forbiddenDismiss: '復元を見送る',
    },
    {
      blockedCode: null,
      locale: 'zh-CN' as const,
      expected: '这一批额度用完。请点「不再恢复」，到「正文」处理本章再开批。',
      forbiddenDismiss: null,
    },
    {
      blockedCode: 'throw' as const,
      locale: 'zh-CN' as const,
      expected: '本章已保存，额度用完，批次状态未确认。请先到「正文」查看。',
      forbiddenDismiss: '不再恢复',
    },
  ])('auto_finalize 后处理遇 ROOT_BUDGET_EXHAUSTED（blockedCode=$blockedCode, $locale）时引导先到正文处理当前章', async ({
    blockedCode,
    locale,
    expected,
    forbiddenDismiss,
  }) => {
    stubBatchIpc()
    stubDraftCommand()
    batchDoubles.rootBlockedCode = blockedCode
    batchDoubles.finalizeFailure = authorError(
      shown(locale),
      { note: note('后处理步骤失败：章节剧情要点 — 这次的请求额度用完了，重试没用。请重新定稿。', 'Post-processing step failed.', '後処理に失敗しました。') },
      { cause: 'ROOT_BUDGET_EXHAUSTED' },
    )
    useLocaleStore.setState({ interfaceLocale: locale, locale: locale === 'en-US' ? 'en-US' : 'zh-CN' })

    await useWorkflowStore.getState().startWorkflow(createBatchChapterWorkflow({
      projectPath: PROJECT_PATH,
      projectSession: SESSION,
      startChapterNumber: 1,
      chapterCount: 2,
      locale: locale === 'en-US' ? 'en-US' : 'zh-CN',
      generationModelId: 'model-a',
      completionMode: 'auto_finalize',
    }))

    const run = useWorkflowStore.getState().history[0]!
    const message = failureText(shown(locale), run.failure)
    expect(run.status).toBe('failed')
    expect(run.failure?.code).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(message).not.toContain('后处理步骤失败')
    expect(message).toBe(expected)
    if (forbiddenDismiss) expect(message).not.toContain(forbiddenDismiss)
    if (blockedCode === 'throw') expect(message).not.toContain('开批')
  })

  it('恢复批量自动定稿补跑 characterStatePending 遇已封禁根 ROOT_BUDGET_EXHAUSTED 时引导先到正文处理本章', async () => {
    stubBatchIpc()
    batchDoubles.rootBlockedCode = 'ROOT_BUDGET_EXHAUSTED'
    batchDoubles.batch = {
      batchId: 'batch-resume',
      modelId: 'model-a',
      models: { drafting: 'model-a', finalization: 'model-a' },
      mode: 'auto_finalize',
      range: { startChapter: 1, endChapter: 2 },
      targetUnits: 1000,
      rootHandle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: 'batch-root-resume', runId: 'batch-resume' },
      completedChapters: [{
        chapterNumber: 1,
        draftId: 11,
        version: 1,
        contentHash: sha256('已保存'),
        sourceRunHandle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: 'batch-root-resume', runId: 'run-1' },
        finalizationId: 'fin-1',
        postProcessComplete: false,
        characterStatePending: ['character_cards'],
      }],
      nextChapterNumber: 2,
      authorInputs: [],
    }
    batchDoubles.repairFailure = authorError(
      shown('zh-CN'),
      { note: note('后处理步骤失败：角色状态 — 这次的请求额度用完了，重试没用。请重新定稿。', 'Post-processing step failed.', '後処理に失敗しました。') },
      { cause: 'ROOT_BUDGET_EXHAUSTED' },
    )
    useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })

    const definition = await createBatchRecoveryWorkflow(SESSION, 'batch-resume')
    await useWorkflowStore.getState().startWorkflow(definition)

    const run = useWorkflowStore.getState().history[0]!
    const message = shownFailure(run, 'zh-CN')
    expect(run.status).toBe('failed')
    expect(run.failure?.code).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(message).toBe('本章已保存，额度用完。请先到「正文」处理，再为剩余章节开批。')
    expect(message).not.toContain('不再恢复')
  })

  it('auto_finalize 批次经真实 GenerateDraftCommand 收到正文 ROOT_BUDGET_EXHAUSTED 回执后透传至运行历史专属提示', async () => {
    batchDoubles.rootBlockedCode = null
    const executedPurposes: string[] = []
    const invoke = stubBatchIpc(undefined, {
      onExecute: ({ handle, task }) => {
        executedPurposes.push(task.purpose)
        if (task.purpose === 'chapter-draft-short-outline') {
          return {
            run: { handle, status: 'running', nonReplayable: false, artifacts: [] },
            outcome: makeOutcome('短细纲内容。', 'stop'),
          }
        }
        batchDoubles.rootBlockedCode = 'ROOT_BUDGET_EXHAUSTED'
        return {
          run: { handle, status: 'failed', nonReplayable: true, artifacts: [] },
          outcome: makeOutcome('', 'error', 'ROOT_BUDGET_EXHAUSTED'),
        }
      },
    })
    useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })

    await useWorkflowStore.getState().startWorkflow(createBatchChapterWorkflow({
      projectPath: PROJECT_PATH,
      projectSession: SESSION,
      startChapterNumber: 1,
      chapterCount: 2,
      locale: 'zh-CN',
      generationModelId: 'model-a',
      completionMode: 'auto_finalize',
    }))

    const run = useWorkflowStore.getState().history[0]!
    const message = shownFailure(run, 'zh-CN')
    expect(executedPurposes).toEqual(['chapter-draft-short-outline', 'chapter-draft'])
    expect(invoke.mock.calls.some(([channel]) => channel === 'db:draft-create' || channel === 'generation:commit-draft')).toBe(false)
    expect(run.status).toBe('failed')
    expect(run.failure?.code).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(message).toBe('已完成章节已保存，这一批额度用完了。请为剩余章节重新开批。')
    expect(message).not.toContain('不再恢复')
    expect(message).not.toContain('AI 未正常完成生成')
  })
})
