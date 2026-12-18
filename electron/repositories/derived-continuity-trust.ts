import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { ContinuityNode } from '../../src/shared/character-continuity'
import type { FinalizedSourceIdentity } from '../../src/shared/finalized-continuity'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

export interface GenerationTrustContext {
  watermark: { generation: number; staleFromChapter: number | null }
  summaryDraftGenerations: Map<number, number>
}

export interface ContinuityTrustContext extends GenerationTrustContext {
  currentSources: Map<string, { draftVersion: number; projectionGeneration: number }>
}

export const finalizedSourceKey = (source: FinalizedSourceIdentity): string =>
  JSON.stringify([source.draftId, source.finalizationId, source.chapterNumber, source.contentHash])

export function parseContinuityEpochGeneration(continuityEpoch: string | undefined): number | undefined {
  if (!continuityEpoch) return undefined
  const separator = continuityEpoch.lastIndexOf(':')
  if (separator < 0) return undefined
  const parsed = Number(continuityEpoch.slice(separator + 1))
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

export function readGenerationTrustContext(db: Database.Database): GenerationTrustContext {
  const watermark = (db.prepare("SELECT generation,stale_from_chapter AS staleFromChapter FROM continuity_projection_meta WHERE id='main'").get() as {
    generation: number; staleFromChapter: number | null
  } | undefined) ?? { generation: 0, staleFromChapter: null }
  const summaryDraftGenerations = new Map(
    (db.prepare('SELECT draft_id AS draftId, projection_generation AS projectionGeneration FROM summary_snapshots').all() as {
      draftId: number; projectionGeneration: number
    }[]).map(row => [row.draftId, row.projectionGeneration]),
  )
  return { watermark, summaryDraftGenerations }
}

export function readStrictContinuityTrustContext(db: Database.Database): ContinuityTrustContext {
  const base = readGenerationTrustContext(db)
  const { watermark } = base
  const currentSources = new Map((db.prepare(`
    SELECT d.id AS draftId,d.chapter_number AS chapterNumber,d.version AS draftVersion,c.body,
           o.finalization_id AS finalizationId,o.content_hash AS contentHash,o.content_snapshot AS contentSnapshot,
           s.projection_generation AS projectionGeneration
    FROM drafts d JOIN contents c ON c.id=d.content_id JOIN finalization_outbox o ON o.draft_id=d.id
    JOIN summary_snapshots s ON s.draft_id=d.id AND s.chapter_number=d.chapter_number
      AND s.source_finalization_id=o.finalization_id AND s.source_content_hash=o.content_hash
    WHERE d.status='finalized' AND NOT EXISTS (
      SELECT 1 FROM drafts newer WHERE newer.chapter_number=d.chapter_number AND newer.status='finalized'
        AND (newer.version>d.version OR (newer.version=d.version AND newer.id>d.id))
    )
  `).all() as Array<FinalizedSourceIdentity & {
    body: string; contentSnapshot: string; draftVersion: number; projectionGeneration: number
  }>).filter(row => typeof row.body === 'string' && typeof row.contentSnapshot === 'string'
    && typeof row.finalizationId === 'string' && typeof row.contentHash === 'string'
    && row.body === row.contentSnapshot && sha256(row.body) === row.contentHash
    && Number.isSafeInteger(row.draftVersion) && row.draftVersion > 0
    && Number.isSafeInteger(row.projectionGeneration) && row.projectionGeneration >= 0
    && row.projectionGeneration <= watermark.generation).map(row => [
    finalizedSourceKey(row),
    { draftVersion: row.draftVersion, projectionGeneration: row.projectionGeneration },
  ] as const))
  return { ...base, currentSources }
}

export function isDerivedGenerationCurrent(
  source: Pick<FinalizedSourceIdentity, 'draftId' | 'chapterNumber'>,
  eventGeneration: number | undefined,
  context: GenerationTrustContext,
): boolean {
  const { watermark, summaryDraftGenerations } = context
  if (eventGeneration !== undefined && (!Number.isSafeInteger(eventGeneration) || eventGeneration < 0 || eventGeneration > watermark.generation)) {
    return false
  }
  const staleChapter = watermark.staleFromChapter !== null && source.chapterNumber >= watermark.staleFromChapter
  const summaryGeneration = summaryDraftGenerations.get(source.draftId)
  if (staleChapter) {
    if (summaryGeneration === undefined || summaryGeneration < watermark.generation) return false
    if (watermark.generation > 0 && (eventGeneration === undefined || eventGeneration < watermark.generation)) return false
  }
  if (summaryGeneration !== undefined && eventGeneration !== undefined && eventGeneration !== summaryGeneration) return false
  return true
}

export interface StrictDerivedNodeTrustOptions {
  strictSource: true
  rejectedDerivedSources?: ReadonlySet<string>
}

export function isDerivedContinuityNodeCurrent(
  node: ContinuityNode,
  context: GenerationTrustContext | ContinuityTrustContext,
  options?: StrictDerivedNodeTrustOptions,
): boolean {
  if (node.provenance.kind !== 'derived') return true
  const { source, projectionGeneration: eventGeneration } = node.provenance
  if (options?.strictSource) {
    const strictContext = context as ContinuityTrustContext
    const proof = strictContext.currentSources.get(finalizedSourceKey(source))
    if (!proof) return false
    if (!isDerivedGenerationCurrent(source, eventGeneration, strictContext)) return false
    if (eventGeneration !== undefined && eventGeneration !== proof.projectionGeneration) return false
    if (node.aspect !== 'relation' && options.rejectedDerivedSources?.has(`${node.subjectId}:${node.aspect}:${finalizedSourceKey(source)}`)) {
      return false
    }
    return true
  }
  return isDerivedGenerationCurrent(source, eventGeneration, context)
}

export function filterCurrentContinuityNodes<T extends ContinuityNode>(
  db: Database.Database,
  nodes: readonly T[],
  options?: StrictDerivedNodeTrustOptions,
  context?: GenerationTrustContext | ContinuityTrustContext,
): T[] {
  if (!nodes.some(node => node.provenance.kind === 'derived')) return [...nodes]
  const resolvedContext = context ?? (options?.strictSource ? readStrictContinuityTrustContext(db) : readGenerationTrustContext(db))
  return nodes.filter(node => isDerivedContinuityNodeCurrent(node, resolvedContext, options))
}
