import { beforeEach, describe, expect, it, vi } from 'vitest'

const triggerBlueprintStateCheck = vi.hoisted(() => vi.fn())

vi.mock('../../services/blueprint-state-check', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/blueprint-state-check')>(),
  triggerBlueprintStateCheck,
}))

import { BATCH_STATE_CHECK_FINALIZATION_ID_KEY } from '../../services/blueprint-state-check'
import { WorkflowCancelledError } from '../../services/workflows/workflow-cancellation'
import { useLocaleStore } from '../locale-store'
import { useProjectStore } from '../project-store'
import { useWorkflowStore, type WorkflowDefinition } from '../workflow-store'

const SESSION = { projectId: 'batch-state-check', leaseId: 'lease-1', projectPath: 'C:\\novels\\batch-state-check' }

function batchDefinition(steps: WorkflowDefinition['steps'], overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    type: 'batch_generate',
    title: '批量自动定稿 · 第 1 至 3 章',
    projectPath: SESSION.projectPath,
    projectSession: SESSION,
    steps,
    ...overrides,
  }
}

beforeEach(() => {
  triggerBlueprintStateCheck.mockReset()
  triggerBlueprintStateCheck.mockResolvedValue(undefined)
  vi.stubGlobal('window', {
    aiNovelAPI: {
      invoke: vi.fn(async (channel: string) => {
        if (channel === 'skills:list-user') return []
        if (channel === 'fs:check-exists') return false
        throw new Error(`unexpected ${channel}`)
      }),
      on: vi.fn(() => () => {}),
      once: vi.fn(),
    },
  })
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({
    currentProject: { id: SESSION.projectId, sessionLease: SESSION.leaseId, name: '批量书', path: SESSION.projectPath, novelConfig: {} } as never,
  })
  useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
})

describe('批量创作三种退出触发定稿后状态检查', () => {
  it('批量正常完成（3 章定稿）时仅在退出处用第 3 章的 finalizationId 触发一次', async () => {
    const runId = await useWorkflowStore.getState().startWorkflow(batchDefinition([
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 1 } },
        executor: async (_step, context) => {
          context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = 'fin-1'
          expect(triggerBlueprintStateCheck).not.toHaveBeenCalled()
        },
      },
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 2 } },
        executor: async (_step, context) => {
          context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = 'fin-2'
          expect(triggerBlueprintStateCheck).not.toHaveBeenCalled()
        },
      },
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 3 } },
        executor: async (_step, context) => {
          context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = 'fin-3'
          expect(triggerBlueprintStateCheck).not.toHaveBeenCalled()
        },
      },
    ]))

    const ended = useWorkflowStore.getState().history.find(run => run.id === runId)
    expect(ended?.status).toBe('completed')
    expect(triggerBlueprintStateCheck).toHaveBeenCalledTimes(1)
    expect(triggerBlueprintStateCheck).toHaveBeenCalledWith(SESSION, 'fin-3')
  })

  it('批量在第 2 章定稿后、第 3 章失败停下时，用第 2 章的 finalizationId 触发一次', async () => {
    const runId = await useWorkflowStore.getState().startWorkflow(batchDefinition([
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 1 } },
        executor: async (_step, context) => {
          context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = 'fin-1'
        },
      },
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 2 } },
        executor: async (_step, context) => {
          context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = 'fin-2'
        },
      },
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 3 } },
        executor: async () => {
          throw new Error('NETWORK_ERROR')
        },
      },
    ]))

    const ended = useWorkflowStore.getState().history.find(run => run.id === runId)
    expect(ended?.status).toBe('failed')
    expect(triggerBlueprintStateCheck).toHaveBeenCalledTimes(1)
    expect(triggerBlueprintStateCheck).toHaveBeenCalledWith(SESSION, 'fin-2')
  })

  it('批量在第 1 章定稿后被作者取消时，用第 1 章的 finalizationId 触发一次', async () => {
    const runId = await useWorkflowStore.getState().startWorkflow(batchDefinition([
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 1 } },
        executor: async (_step, context) => {
          context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = 'fin-1'
        },
      },
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 2 } },
        executor: async (_step, context) => {
          useWorkflowStore.getState().cancelWorkflow(context.runId)
          throw new WorkflowCancelledError('批量创作已取消')
        },
      },
    ]))

    const ended = useWorkflowStore.getState().history.find(run => run.id === runId)
    expect(ended?.status).toBe('cancelled')
    expect(triggerBlueprintStateCheck).toHaveBeenCalledTimes(1)
    expect(triggerBlueprintStateCheck).toHaveBeenCalledWith(SESSION, 'fin-1')
  })

  it('批量失败或取消前没有任何章节定稿时，一次都不触发', async () => {
    const failedRunId = await useWorkflowStore.getState().startWorkflow(batchDefinition([
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 1 } },
        executor: async () => {
          throw new Error('NETWORK_ERROR')
        },
      },
    ]))
    expect(useWorkflowStore.getState().history.find(run => run.id === failedRunId)?.status).toBe('failed')

    const cancelledRunId = await useWorkflowStore.getState().startWorkflow(batchDefinition([
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 1 } },
        executor: async (_step, context) => {
          useWorkflowStore.getState().cancelWorkflow(context.runId)
          throw new WorkflowCancelledError('批量创作已取消')
        },
      },
    ]))
    expect(useWorkflowStore.getState().history.find(run => run.id === cancelledRunId)?.status).toBe('cancelled')

    const draftOnlyRunId = await useWorkflowStore.getState().startWorkflow(batchDefinition([
      {
        name: { key: 'batch.review-draft', params: { chapter: 1 } },
        executor: async () => undefined,
      },
    ]))
    expect(useWorkflowStore.getState().history.find(run => run.id === draftOnlyRunId)?.status).toBe('completed')

    expect(triggerBlueprintStateCheck).not.toHaveBeenCalled()
  })

  it('会话已切换、非批量工作流（如导入）或状态检查抛错时，均不误触发也不破坏工作流收尾', async () => {
    const importRunId = await useWorkflowStore.getState().startWorkflow(batchDefinition([
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 1 } },
        executor: async (_step, context) => {
          context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = 'fin-import'
        },
      },
    ], { type: 'novel_import', title: '导入原稿' }))
    expect(useWorkflowStore.getState().history.find(run => run.id === importRunId)?.status).toBe('completed')
    expect(triggerBlueprintStateCheck).not.toHaveBeenCalled()

    triggerBlueprintStateCheck.mockImplementationOnce(() => {
      throw new Error('IPC_UNAVAILABLE')
    })
    const syncThrowRunId = await useWorkflowStore.getState().startWorkflow(batchDefinition([
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 1 } },
        executor: async (_step, context) => {
          context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = 'fin-sync-err'
        },
      },
    ]))
    expect(useWorkflowStore.getState().history.find(run => run.id === syncThrowRunId)?.status).toBe('completed')
    expect(useWorkflowStore.getState().activeRuns).toEqual([])
    expect(triggerBlueprintStateCheck).toHaveBeenCalledTimes(1)

    triggerBlueprintStateCheck.mockClear()
    const switchedRunId = await useWorkflowStore.getState().startWorkflow(batchDefinition([
      {
        name: { key: 'batch.auto-finalize', params: { chapter: 1 } },
        executor: async (_step, context) => {
          context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = 'fin-switched'
          useProjectStore.setState({ currentProject: null })
        },
      },
    ]))
    expect(useWorkflowStore.getState().history.find(run => run.id === switchedRunId)?.status).toBe('failed')
    expect(triggerBlueprintStateCheck).not.toHaveBeenCalled()
  })
})
