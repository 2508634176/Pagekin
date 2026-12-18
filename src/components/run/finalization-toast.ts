import { finalizationGap, finalizationGapAction, finalizationGapTitle } from '../../shared/finalization-gap'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../shared/project-session-context'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { navigate } from '../../stores/navigation/navigation-intents'
import { useProjectStore } from '../../stores/project-store'
import type { WorkflowRun } from '../../stores/workflow-store'
import { actionToast } from '../ui/ActionToast'
import { toast } from '../ui/Toast'
import { finalizationGapReasons } from './finalization-gap-reasons'

const shown = new Map<number, () => void>()

useProjectStore.subscribe(({ currentProject }, previous) => {
  if (sameProjectSessionContext(projectSessionContextFromProject(currentProject), projectSessionContextFromProject(previous.currentProject))) return
  for (const dismiss of shown.values()) dismiss()
  shown.clear()
})

export function announceFinalization(run: WorkflowRun): boolean {
  if (run.revisionAllSkipped) {
    const { text } = useLocaleStore.getState()
    toast.info(text(
      '核对后未修改正文，已列出不改理由。',
      'No changes were needed after verification. Reasons are listed.',
      '確認の結果、本文は修正していません。理由を一覧に示しました。',
    ))
    return true
  }
  if (!run.finalizeOutcome) return false
  const { chapterNumber } = run.finalizeOutcome
  shown.get(chapterNumber)?.()
  shown.delete(chapterNumber)
  const gap = finalizationGap(run)
  if (!gap) return false
  const { text } = useLocaleStore.getState()
  shown.set(chapterNumber, actionToast.show({
    type: 'warning',
    message: `${finalizationGapTitle(gap, text)}\n\n${finalizationGapReasons(gap, currentInterfaceLocale(), text).join('\n')}`,
    actions: [{ label: finalizationGapAction(gap, text), onClick: () => navigate({ kind: 'chapter', chapterNumber, postProcess: true }) }],
  }))
  return true
}
