import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import { ignoreFailureSync } from '../../src/shared/ignore-failure'
import {
  appliedReviewNotes,
  buildParagraphRevisionFromSnapshot,
  resolveSkippedNotes,
  type RevisionSkippedNote,
} from '../../src/shared/paragraph-revision'
import { readReviewProof } from '../../src/shared/review-proof'
import { reviewWordsPerChapter } from '../../src/shared/review-revision-generation'
import { readPatchRevisionProofSource } from '../repositories/generation-run-repository'

const contentHash = (value: string) => createHash('sha256').update(value).digest('hex')

export function readRevisionSkippedNotes(
  db: Database.Database,
  revisionId: number,
): readonly RevisionSkippedNote[] | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='review_cycles'").get()) return undefined
  const cycle = db.prepare('SELECT root_action_id FROM review_cycles WHERE revision_id = ?')
    .get(revisionId) as { root_action_id: string } | undefined
  if (!cycle) return undefined
  const proofSource = readPatchRevisionProofSource(db, cycle.root_action_id, revisionId)
  if (!proofSource) return undefined
  const proof = readReviewProof(proofSource.sourceManifest, contentHash)
  if (proof.kind === 'absent' || proof.kind === 'unproven') return undefined
  const snapshot = proof.context.confirmation?.snapshot
  if (!snapshot) return undefined
  const notes = appliedReviewNotes(snapshot)
  return ignoreFailureSync(`Failed to rebuild skipped notes for revision ${revisionId}`, () => {
    const built = buildParagraphRevisionFromSnapshot({
      source: proof.context.source.content,
      rawOutput: proofSource.rawOutput,
      snapshot,
      wordsPerChapter: reviewWordsPerChapter(proof.context),
      uiLocale: proof.context.uiLocale,
    })
    if (built.kind !== 'patched' || built.skipped.length === 0) return undefined
    const list = resolveSkippedNotes(notes, built.skipped)
    return list.length > 0 ? list : undefined
  })
}
