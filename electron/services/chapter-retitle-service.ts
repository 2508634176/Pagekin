import { getProjectDb } from '../database'
import { BlueprintRepository } from '../repositories/blueprint-repository'
import { GenerationRunRepository } from '../repositories/generation-run-repository'
import { RecoveryCandidateRepository } from '../repositories/recovery-candidate-repository'
import { GenerationDraftEffects } from './generation-draft-effects'
import { chapterTitleFitsFileName } from '../../src/shared/chapter-title-limit'
import type { SetChapterTitleRequest, SetChapterTitleResult } from '../../src/shared/chapter-retitle'

export function setChapterTitle(projectId: string, { chapterNumber, expectedTitle, title }: SetChapterTitleRequest): SetChapterTitleResult {
  const db = getProjectDb()
  if (!db) throw new Error('PROJECT_NOT_OPEN')
  if (!chapterTitleFitsFileName(chapterNumber, title)) return { success: true, status: 'too-long' }
  return db.transaction((): SetChapterTitleResult => {
    const batches = new GenerationDraftEffects(db, new GenerationRunRepository(() => db)).unfinishedBatches(projectId)
    const inBatch = batches.some(batch => batch.nextChapterNumber === chapterNumber || batch.completedChapters.some(chapter => chapter.chapterNumber === chapterNumber))
    if (inBatch) return { success: true, status: 'batch' }
    if (RecoveryCandidateRepository.listPending().some(candidate => candidate.chapterNumber === chapterNumber)) return { success: true, status: 'recovery' }
    return { success: true, status: BlueprintRepository.updateTitle(chapterNumber, expectedTitle, title, db) ? 'updated' : 'changed' }
  }).immediate()
}
