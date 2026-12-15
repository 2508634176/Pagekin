import { isProjectSessionCurrent } from '../components/project-session-gate'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import { sameProjectPathKey } from '../shared/project-session-context'
import { useProjectStore } from '../stores/project-store'
import { useWorkflowStore, workflowResourceKey } from '../stores/workflow-store'

export function isChapterProcessing(projectPath: string, chapterNumber: number): boolean {
  const key = workflowResourceKey('chapter', chapterNumber)
  return useWorkflowStore.getState().activeRuns.some(run => sameProjectPathKey(run.projectPath, projectPath) && run.resourceKeys?.includes(key))
}

export function waitUntilChapterProcessed(session: ProjectSessionContext, chapterNumber: number, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const stops: (() => void)[] = []
    const settle = (processed: boolean) => {
      if (settled) return
      settled = true
      stops.forEach(stop => stop())
      resolve(processed)
    }
    const check = () => {
      if (signal.aborted || !isProjectSessionCurrent(session)) settle(false)
      else if (!isChapterProcessing(session.projectPath, chapterNumber)) settle(true)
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
