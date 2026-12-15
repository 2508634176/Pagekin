import { useEffect, useState } from 'react'
import { globalEventBus } from '../../../shared/event-bus'
import { ignoreFailure } from '../../../shared/ignore-failure'
import { ipc } from '../../../services/ipc-client'
import { useProjectStore } from '../../../stores/project-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'

export function useHasRecoveryCandidate(chapterNumber: number, projectKey: string): boolean | undefined {
  const [checked, setChecked] = useState<{ key: string; found: boolean }>()
  const lastEnded = useWorkflowStore(s => s.history[0] ? `${s.history[0].id}:${s.history[0].completedAt ?? ''}` : '')
  const runSheetOpen = useStageStore(s => s.sheet?.kind === 'run')
  const [discards, setDiscards] = useState(0)
  useEffect(() => globalEventBus.on('CHAPTER_RECOVERY_DISCARDED', ({ projectSession }) => {
    if (isProjectSessionCurrent(projectSession)) setDiscards(count => count + 1)
  }), [])
  const key = JSON.stringify([chapterNumber, projectKey, lastEnded, runSheetOpen, discards])
  useEffect(() => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session || !isProjectSessionPath(session, projectKey)) return
    let cancelled = false
    void ignoreFailure('recovery candidates unavailable', () => ipc.invokeWithProjectSession(session, 'db:recovery-candidate-list', session.projectPath)).then(list => {
      if (!cancelled && isProjectSessionCurrent(session)) setChecked({ key, found: list?.some(candidate => candidate.chapterNumber === chapterNumber) ?? false })
    })
    return () => { cancelled = true }
  }, [chapterNumber, projectKey, key])
  return checked?.key === key ? checked.found : undefined
}
