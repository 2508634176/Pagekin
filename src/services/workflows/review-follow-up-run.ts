import { create } from 'zustand'
import { authorError } from '../../i18n/app-errors'
import { note } from '../../shared/failure'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { currentInterfaceLocale } from '../../stores/locale-store'
import { randomUUID } from '../../utils/id'
import type { ReviewOnlyParams } from './chapter-workflow'

export type FollowUpLaunch = { runId: string } | { unchanged: true }

interface FollowUpRunsState {
  byCycle: Record<string, FollowUpLaunch>
  record: (cycleId: string, launch: FollowUpLaunch) => void
}

export const useFollowUpRuns = create<FollowUpRunsState>(set => ({
  byCycle: {},
  record: (cycleId, launch) => set(state => ({ byCycle: { ...state.byCycle, [cycleId]: launch } })),
}))

export async function startFollowUp(
  params: Omit<ReviewOnlyParams, 'followUpCycleId' | 'reviewCycleId' | 'expectedMergedHash' | 'reviewFocus'> & { cycleId: string },
  projectSession: ProjectSessionContext,
): Promise<void> {
  const [{ createReviewOnlyWorkflow }, { useWorkflowStore }] = await Promise.all([
    import('./chapter-workflow'),
    import('../../stores/workflow-store'),
  ])
  const { cycleId, ...review } = params
  const definition = createReviewOnlyWorkflow({ ...review, followUpCycleId: cycleId }, projectSession)
  const conflict = useWorkflowStore.getState().getResourceConflict(definition)
  if (conflict) throw authorError(currentInterfaceLocale(), { note: note('本章还有任务在跑，等它结束再复查。', 'Another task is using this chapter. Try the follow-up review when it ends.', 'この章で別の処理が実行中です。終わってから再確認してください。') })
  const runId = randomUUID()
  definition.runId = runId
  let started: (() => void) | undefined
  const admission = new Promise<void>(resolve => { started = resolve })
  definition.onStarted = started
  useFollowUpRuns.getState().record(cycleId, { runId })
  await Promise.race([admission, useWorkflowStore.getState().startWorkflow(definition, false).then(id => {
    const run = useWorkflowStore.getState().history.find(item => item.id === id)
    if (run?.status === 'failed') throw authorError(currentInterfaceLocale(), run.failure ?? { note: note('合并后的复查没有启动。', 'The follow-up review did not start after the merge.', 'マージ後の再確認を開始できませんでした。') })
  })])
}
