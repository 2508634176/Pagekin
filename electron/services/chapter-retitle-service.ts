import { getProjectDb } from '../database'
import { BlueprintRepository } from '../repositories/blueprint-repository'
import { GenerationRunRepository } from '../repositories/generation-run-repository'
import { GenerationDraftEffects } from './generation-draft-effects'
import type { SetChapterTitleRequest, SetChapterTitleResult } from '../../src/shared/chapter-retitle'

export function setChapterTitle(projectId: string, { chapterNumber, expectedTitle, title }: SetChapterTitleRequest): SetChapterTitleResult {
  const db = getProjectDb()
  if (!db) throw new Error('PROJECT_NOT_OPEN')
  return db.transaction((): SetChapterTitleResult => {
    const batches = new GenerationDraftEffects(db, new GenerationRunRepository(() => db))
    if (batches.unfinishedBatchChapters(projectId).has(chapterNumber)) return { success: true, status: 'batch' }
    return { success: true, status: BlueprintRepository.updateTitle(chapterNumber, expectedTitle, title, db) ? 'updated' : 'changed' }
  }).immediate()
}
