import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ipc } from '../../../ipc-client'
import { useLLMStore } from '../../../../stores/llm-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore, type WorkflowContext, type WorkflowRun } from '../../../../stores/workflow-store'
import { RunFinalizePostProcessCommand } from '../finalize-chapter.command'
import { RepairLegacyCharacterRosterCommand } from '../legacy-character-roster-repair.command'
import { errorCodeOf } from '../../../../i18n/app-errors'
import { shown } from '../../../../i18n/__tests__/shown-locale'

const SESSION = { projectId: 'p1', leaseId: 'l1', projectPath: 'C:/book' }

const callbacks = () => ({
  log: vi.fn(),
  setProgress: vi.fn(),
  appendText: vi.fn(),
})

function contextOf(overrides: Partial<WorkflowContext> = {}): WorkflowContext {
  return {
    runId: 'run-missing-model',
    projectPath: SESSION.projectPath,
    projectSession: SESSION,
    writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN',
    interfaceLocale: shown('zh-CN'),
    data: {},
    cancelled: false,
    ...overrides,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  useProjectStore.setState({
    currentProject: { id: SESSION.projectId, sessionLease: SESSION.leaseId, path: SESSION.projectPath, novelConfig: {} } as never,
  })
  useLLMStore.setState({ models: [], defaultModelId: null, stageModelIds: {}, loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [] })
})

afterEach(() => {
  vi.restoreAllMocks()
  useProjectStore.setState({ currentProject: null })
  useLLMStore.setState({ models: [], defaultModelId: null, stageModelIds: {}, loaded: false })
  useWorkflowStore.setState({ activeRuns: [], history: [] })
})

describe('缺模型前置拦截与多阶段模型追踪 (#1425, #1428)', () => {
  it('定稿后处理无可用模型时前置报 GENERATION_MODEL_REQUIRED 且绝不发 finalization-generation:begin', async () => {
    const source = { draftId: 10, finalizationId: 'fin-1', chapterNumber: 1, contentHash: 'a'.repeat(64) }
    const stepRows: Array<Record<string, unknown>> = []
    const invoke = vi.spyOn(ipc, 'invokeWithProjectSession').mockImplementation(async (_session, channel, ...args) => {
      if (channel === 'db:continuity-read-source') {
        return { status: 'valid', snapshot: { source, content: '正文', chapterTitle: '第一章', projectionGeneration: 1 } } as never
      }
      if (channel === 'db:draft-list') return [] as never
      if (channel === 'db:post-process-get-latest-run') return null as never
      if (channel === 'db:post-process-create-run') return { success: true, id: 1 } as never
      if (channel === 'db:post-process-get-steps') return stepRows as never
      if (channel === 'db:post-process-mark-step-failed') {
        const [, stepKey, errorMsg] = args as [number, string, string, string]
        stepRows.push({ stepKey, label: '章节剧情要点', critical: true, ok: false, errorMsg, attemptCount: 1, lastAttemptAt: '2026-12-23T00:00:00.000Z' })
        return { success: true } as never
      }
      if (channel === 'finalization-generation:read') return null as never
      if (channel === 'finalization-generation:begin') throw new Error('MODEL_NOT_FOUND')
      throw new Error(`Unexpected channel: ${String(channel)}`)
    })

    const cmd = new RunFinalizePostProcessCommand({
      project: { path: SESSION.projectPath },
      chapterNumber: 1,
      chapterTitle: '第一章',
      draftId: 10,
      sourceLabel: '第1章定稿',
      finalizedSource: source,
      stepKeys: ['chapter_notes'],
    })

    const status = await cmd.execute({ step: {}, context: contextOf(), callbacks: callbacks() })
    expect(status.steps.chapter_notes?.ok).toBe(false)
    expect(status.steps.chapter_notes?.error).toBe('GENERATION_MODEL_REQUIRED')
    expect(status.steps.chapter_notes?.attemptCount).toBe(1)
    expect(invoke.mock.calls.some(([, channel]) => channel === 'finalization-generation:begin')).toBe(false)
  })

  it('旧角色名单修复无可用模型时前置抛 GENERATION_MODEL_REQUIRED 且绝不发 legacy-roster:begin', async () => {
    const invoke = vi.spyOn(ipc, 'invokeWithProjectSession').mockImplementation((async (_session: unknown, channel: string) => {
      if (channel === 'legacy-roster:read-source') {
        return { snapshot: { migrationState: 'legacy_markdown_only', revision: 1 } }
      }
      if (channel === 'generation:list') return []
      if (channel === 'legacy-roster:begin') throw new Error('SHOULD_NOT_CALL_BEGIN')
      throw new Error(`Unexpected channel: ${String(channel)}`)
    }) as never)

    const cmd = new RepairLegacyCharacterRosterCommand({ expectedProjectPath: SESSION.projectPath })
    let caught: unknown
    try {
      await cmd.execute({ step: {}, context: contextOf(), callbacks: callbacks() })
    } catch (error) {
      caught = error
    }
    expect(errorCodeOf(caught)).toBe('GENERATION_MODEL_REQUIRED')
    expect(invoke.mock.calls.some(([, channel]) => channel === 'legacy-roster:begin')).toBe(false)
  })

  it('WorkflowRun 维护多阶段去重数组 generationModelIds 及行内 AI 进行态', () => {
    const run: WorkflowRun = {
      id: 'multi-stage-1',
      projectPath: SESSION.projectPath,
      projectSession: SESSION,
      generationModelId: 'draft-model',
      writingLanguage: 'zh-CN',
      uiLocale: 'zh-CN',
      type: 'batch_generate',
      title: '批量写作',
      status: 'running',
      steps: [],
      currentStepIndex: 0,
      createdAt: '2026-12-23T00:00:00.000Z',
    }
    useWorkflowStore.setState({ activeRuns: [run] })
    useWorkflowStore.getState().recordRunGenerationModel(run.id, 'final-model')
    useWorkflowStore.getState().recordRunGenerationModel(run.id, 'draft-model')

    const updated = useWorkflowStore.getState().activeRuns[0] as WorkflowRun & { generationModelIds?: readonly string[] }
    expect(updated.generationModelId).toBe('draft-model')
    expect(updated.generationModelIds).toEqual(['draft-model', 'final-model'])

    const store = useWorkflowStore.getState() as unknown as {
      beginInlineGeneration?: (token: string, modelId: string) => void
      endInlineGeneration?: (token: string) => void
      activeInlineModelIds?: Readonly<Record<string, string>>
    }
    expect(typeof store.beginInlineGeneration).toBe('function')
    expect(typeof store.endInlineGeneration).toBe('function')
    store.beginInlineGeneration!('tok-1', 'inline-model')
    expect(useWorkflowStore.getState().activeInlineModelIds).toEqual({ 'tok-1': 'inline-model' })
    store.endInlineGeneration!('tok-1')
    expect(useWorkflowStore.getState().activeInlineModelIds).toEqual({})
  })
})
