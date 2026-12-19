import { sameProjectPathKey } from '../../../shared/project-session-context'
import { FINALIZATION_SHARED_WRITE_RESOURCE_KINDS } from '../../../shared/workflow-resource-claims'
import type { ChapterPhase } from '../../../stores/navigation/stage-progress'
import { workflowResourceKey, type WorkflowRun } from '../../../stores/workflow-store'

export type ChapterStage = ChapterPhase | 'archived' | 'superseded'

export const STAGE_STEP: Record<ChapterStage, number> = {
  todo: 0,
  draft: 1,
  reviewed: 2,
  merge: 2,
  revised: 3,
  final: 4,
  archived: 4,
  superseded: 4,
}

export function isChapterFinalizing(
  activeRuns: readonly Pick<WorkflowRun, 'projectPath' | 'resourceKeys'>[],
  projectPath: string | null | undefined,
  chapterNumber: number,
): boolean {
  if (!projectPath) return false
  const finalizeKeys = [
    workflowResourceKey('chapter', chapterNumber),
    ...FINALIZATION_SHARED_WRITE_RESOURCE_KINDS.map(kind => workflowResourceKey(kind)),
  ]
  return activeRuns.some(run =>
    sameProjectPathKey(run.projectPath, projectPath)
    && finalizeKeys.every(key => run.resourceKeys?.includes(key)),
  )
}
