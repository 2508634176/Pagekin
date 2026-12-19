import { useCallback, useEffect, useRef, useState } from 'react'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore } from '../../stores/workflow-store'
import { readPostProcessStatus, type PostProcessStatus } from '../../services/workflows/workflow-utils'
import { globalEventBus } from '../../shared/event-bus'
import { sameProjectSessionContext } from '../../shared/project-session-context'
import { captureProjectSession, isProjectSessionCurrent } from '../project-session-gate'

export type StepPresentation = 'success' | 'pending' | 'failed'

export function getStepPresentation(step: PostProcessStatus['steps'][string]): StepPresentation {
  if (step.ok) return 'success'

  const hasFailureEvidence = Number(step.attemptCount) > 0
    || Boolean(step.error?.trim())
    || Boolean(step.lastAttemptAt?.trim())
    || Boolean(step.completedAt?.trim())

  return hasFailureEvidence ? 'failed' : 'pending'
}

export function usePostProcessStatus(scope: string, busy = false) {
  const [status, setStatus] = useState<PostProcessStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const project = useProjectStore(s => s.currentProject)
  const latestRead = useRef(0)

  const loadStatus = useCallback(async () => {
    const read = ++latestRead.current
    const projectSession = captureProjectSession(project)
    const s = projectSession && await readPostProcessStatus(projectSession.projectPath, scope, projectSession)
    if (read !== latestRead.current) return
    setRefreshing(false)
    if (!projectSession || !isProjectSessionCurrent(projectSession)) return
    setStatus(s)
    setLoading(false)
  }, [project, scope])

  useEffect(() => {
    const init = async () => {
      setLoading(true)
      await loadStatus()
    }
    void init()
  }, [loadStatus])

  useEffect(() => {
    const matchesCurrentProject = (eventSession: Parameters<typeof sameProjectSessionContext>[0]) => {
      const projectSession = captureProjectSession(project)
      return !!projectSession && sameProjectSessionContext(projectSession, eventSession)
    }
    const unsub1 = globalEventBus.on('FINALIZE_COMPLETE', ({ projectSession }) => {
      if (matchesCurrentProject(projectSession)) void loadStatus()
    })
    const unsub2 = globalEventBus.on('WORKFLOW_COMPLETE', ({ projectSession }) => {
      if (matchesCurrentProject(projectSession)) void loadStatus()
    })
    const unsub3 = globalEventBus.on('POST_PROCESS_UPDATED', ({ projectSession, scope: eventScope }) => {
      if (eventScope === scope && matchesCurrentProject(projectSession)) void loadStatus()
    })
    return () => { unsub1(); unsub2(); unsub3() }
  }, [loadStatus, project, scope])

  useEffect(() => useWorkflowStore.subscribe(({ history }, previous) => {
    if (history[0] !== previous.history[0]) void loadStatus()
  }), [loadStatus])

  const wasBusy = useRef(busy)
  useEffect(() => {
    if (wasBusy.current && !busy) {
      setRefreshing(true)
      void loadStatus()
    }
    wasBusy.current = busy
  }, [busy, loadStatus])

  const steps = status
    ? Object.entries(status.steps).map(([key, step]) => ({ key, step, presentation: getStepPresentation(step) }))
    : []
  return { status, loading, refreshing, steps }
}
