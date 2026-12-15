import { isProjectSessionCurrent } from '../components/project-session-gate'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import { sameProjectPathKey } from '../shared/project-session-context'
import { useProjectStore } from '../stores/project-store'
import { useWorkflowStore, workflowResourceKey, type WorkflowRun } from '../stores/workflow-store'

const holdsChapter = (run: WorkflowRun, projectPath: string, chapterNumber: number) =>
  sameProjectPathKey(run.projectPath, projectPath) && Boolean(run.resourceKeys?.includes(workflowResourceKey('chapter', chapterNumber)))

export function isChapterProcessing(projectPath: string, chapterNumber: number): boolean {
  return useWorkflowStore.getState().activeRuns.some(run => holdsChapter(run, projectPath, chapterNumber))
}

export function waitUntilChapterProcessed(session: ProjectSessionContext, chapterNumber: number, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const holders = new Set<string>()
    const stops: (() => void)[] = []
    const settle = (processed: boolean) => {
      if (settled) return
      settled = true
      stops.forEach(stop => stop())
      resolve(processed)
    }
    const check = () => {
      if (signal.aborted || !isProjectSessionCurrent(session)) return settle(false)
      const { activeRuns, history } = useWorkflowStore.getState()
      const active = activeRuns.filter(run => holdsChapter(run, session.projectPath, chapterNumber))
      active.forEach(run => holders.add(run.id))
      if (active.length === 0) settle(!history.some(run => holders.has(run.id) && run.status === 'cancelled'))
    }
    const abort = () => settle(false)
    signal.addEventListener('abort', abort)
    stops.push(
      () => signal.removeEventListener('abort', abort),
      useWorkflowStore.subscribe(check),
      useProjectStore.subscribe(check),
    )
    check()
  })
}
