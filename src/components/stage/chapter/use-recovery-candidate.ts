import { useEffect, useState } from 'react'
import { ignoreFailure } from '../../../shared/ignore-failure'
import { ipc } from '../../../services/ipc-client'
import { useProjectStore } from '../../../stores/project-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'

export function useHasRecoveryCandidate(chapterNumber: number, projectKey: string): boolean {
  const [found, setFound] = useState(false)
  const lastEnded = useWorkflowStore(s => s.history[0] ? `${s.history[0].id}:${s.history[0].completedAt ?? ''}` : '')
  const runSheetOpen = useStageStore(s => s.sheet?.kind === 'run')
  useEffect(() => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session || !isProjectSessionPath(session, projectKey)) return
    let cancelled = false
    void ignoreFailure('recovery candidates unavailable', () => ipc.invokeWithProjectSession(session, 'db:recovery-candidate-list', session.projectPath)).then(list => {
      if (!cancelled && isProjectSessionCurrent(session)) setFound(list?.some(candidate => candidate.chapterNumber === chapterNumber) ?? false)
    })
    return () => { cancelled = true }
  }, [chapterNumber, projectKey, lastEnded, runSheetOpen])
  return found
}
