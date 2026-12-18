import type { LocalizedText } from '../../../i18n/core'
import { failureText } from '../../../i18n/app-errors'
import type { ErrorDisplayLocale } from '../../../i18n/types'
import { useFollowUpRuns } from '../../../services/workflows/review-follow-up-run'
import type { ReviewCycleProjection } from '../../../shared/review-cycle'
import { useWorkflowStore } from '../../../stores/workflow-store'

export type FollowUpState = 'running' | 'failed' | 'auth' | 'changed' | 'cancelled' | 'unchanged' | 'unavailable' | 'missing'

const FAILURE_STATES: Record<string, FollowUpState> = {
  GENERATION_PROVIDER_AUTH_FAILED: 'auth',
  SOURCE_DRAFT_CHANGED: 'changed',
  GENERATION_REVIEW_FOLLOW_UP_UNCHANGED: 'unchanged',
  GENERATION_REVIEW_FOLLOW_UP_UNAVAILABLE: 'unavailable',
}

export function useFollowUpState(cycle: ReviewCycleProjection | null | undefined): FollowUpState | null {
  const due = cycle?.revisionStatus === 'merge-committed' && !cycle.restoredHistory && cycle.recheckDisposition !== 'completed'
    && (cycle.followUp === 'none' || cycle.followUp === 'unchanged')
  const launch = useFollowUpRuns(state => (due && cycle.followUp === 'none' ? state.byCycle[cycle.cycleId] : undefined))
  const runId = launch && 'runId' in launch ? launch.runId : undefined
  const active = useWorkflowStore(state => Boolean(runId && state.activeRuns.some(run => run.id === runId)))
  const ended = useWorkflowStore(state => (runId ? state.history.find(run => run.id === runId) : undefined))
  if (!due) return null
  if (cycle.followUp === 'unchanged') return 'unchanged'
  if (!launch) return 'missing'
  if (!runId) return 'unchanged'
  if (active) return 'running'
  if (!ended) return 'missing'
  if (ended.status === 'cancelled') return 'cancelled'
  if (ended.status !== 'failed') return null
  return FAILURE_STATES[ended.failure?.code ?? ''] ?? 'failed'
}

export function cancelFollowUp(cycle: ReviewCycleProjection | null | undefined): void {
  const launch = cycle ? useFollowUpRuns.getState().byCycle[cycle.cycleId] : undefined
  if (launch && 'runId' in launch) useWorkflowStore.getState().cancelWorkflow(launch.runId)
}

export function useFollowUpFailureReason(cycle: ReviewCycleProjection | null | undefined, locale: ErrorDisplayLocale): string | null {
  const launch = useFollowUpRuns(state => (cycle ? state.byCycle[cycle.cycleId] : undefined))
  const runId = launch && 'runId' in launch ? launch.runId : undefined
  const failure = useWorkflowStore(state => (runId ? state.history.find(run => run.id === runId && run.status === 'failed')?.failure : undefined))
  return failure && !FAILURE_STATES[failure.code ?? ''] ? failureText(locale, failure) : null
}

export function followUpStateCopy(state: FollowUpState, text: LocalizedText): string {
  switch (state) {
    case 'running': return text('正在复查这次改动…', 'Rechecking what this merge changed…', '今回の変更を再確認しています…')
    case 'auth': return text('API Key 不可用，复查没跑成。', 'The API key is not working, so the follow-up review did not run.', 'APIキーが使えず、再確認できませんでした。')
    case 'changed': return text('正文改过，这次复查没保存。', 'The text changed, so this follow-up review was not saved.', '本文が変わったため、今回の再確認は保存していません。')
    case 'cancelled': return text('复查已取消。', 'The follow-up review was cancelled.', '再確認を取り消しました。')
    case 'unchanged': return text('合并没有改动正文，没有复查。', 'The merge did not change the text, so nothing was rechecked.', 'マージで本文は変わっていないため、再確認していません。')
    case 'unavailable': return text('这次合并之后又合并过，不再复查它。', 'A later merge replaced this one, so it is no longer rechecked.', 'この後に別のマージがあったため、このマージは再確認しません。')
    case 'missing': return text('还没复查。', 'Not rechecked yet.', 'まだ再確認していません。')
    case 'failed': return text('复查没跑成，不影响定稿。', 'The follow-up review did not run. You can still finalize.', '再確認できませんでしたが、定稿はできます。')
  }
}

export const followUpRetryable = (state: FollowUpState) => state !== 'running' && state !== 'unchanged' && state !== 'unavailable'
