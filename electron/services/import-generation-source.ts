import type Database from 'better-sqlite3'
import { textHash } from '../repositories/generation-run-repository'
import { countDraftUnits } from '../../src/shared/draft-units'
import { createImportRunChapterBatchCheckpointId, parseImportRunChapterBatchCheckpointId } from '../../src/shared/import-run'
import { buildManuscriptCastIndex, type ManuscriptCastIndex, type ManuscriptCastIndexBlueprint, type ManuscriptCastIndexChapterNote } from '../../src/shared/import-cast-index'
import type { ImportGenerationContext, ImportGenerationSlot } from '../../src/shared/import-generation'
import { BlueprintRepository } from '../repositories/blueprint-repository'
import { ProjectCoreRepository } from '../repositories/project-core-repository'
import { inNonceChain, type GenerationClick } from '../repositories/generation-run-index'

export const IMPORT_STAGE_OPERATION = { global: 'import-global-facts', style: 'analyze-writing-style', blueprints: 'import-blueprints' } as const
export function importSlotClick(slot: ImportGenerationSlot): (click: GenerationClick) => boolean {
  const operation = IMPORT_STAGE_OPERATION[slot.stage], inChain = inNonceChain(`import:${importGenerationSlotKey(slot)}`)
  return click => click.operation === operation && inChain(click)
}

export function validateImportGenerationSlot(slot: ImportGenerationSlot): void {
  if (!slot || typeof slot !== 'object' || Array.isArray(slot) || Object.keys(slot).some(key => !['runId', 'stage', 'batchId'].includes(key))
    || typeof slot.runId !== 'string' || !slot.runId.trim() || slot.runId.length > 256
    || !['global', 'style', 'blueprints'].includes(slot.stage) || typeof slot.batchId !== 'string' || slot.batchId.length > 256
    || (slot.stage === 'blueprints' ? !parseImportRunChapterBatchCheckpointId(slot.batchId) : slot.batchId !== 'done'))
    throw new Error('GENERATION_IMPORT_SLOT_INVALID')
}
export function importGenerationSlotKey(slot: ImportGenerationSlot): string {
  validateImportGenerationSlot(slot)
  return textHash(JSON.stringify([slot.runId, slot.stage, slot.batchId]))
}
export function captureImportGenerationContext(db: Database.Database, slot: ImportGenerationSlot): ImportGenerationContext {
  validateImportGenerationSlot(slot)
  const run = db.prepare('SELECT manifest_fingerprint,manifest_chapter_count,manifest_word_count FROM import_runs WHERE id=?').get(slot.runId) as {
    manifest_fingerprint: string; manifest_chapter_count: number; manifest_word_count: number
  } | undefined
  if (!run || !/^[a-f0-9]{64}$/.test(run.manifest_fingerprint)) throw new Error('GENERATION_IMPORT_MANIFEST_REQUIRED')
  const range = slot.stage === 'blueprints' ? parseImportRunChapterBatchCheckpointId(slot.batchId) : null
  const rows = db.prepare('SELECT chapter_number,title,content_snapshot,content_fingerprint FROM import_run_chapters WHERE run_id=? ORDER BY chapter_number').all(slot.runId) as {
    chapter_number: number; title: string; content_snapshot: string; content_fingerprint: string
  }[]
  const selected = range ? rows.filter(row => row.chapter_number >= range.startChapter && row.chapter_number <= range.endChapter)
    : slot.stage === 'global' ? rows.filter((_, index) => index === 0 || index === rows.length - 1)
      : rows.filter((_, index) => rows.length <= 5 || index < 3 || index >= rows.length - 2)
  if (!selected.length || selected.some(row => textHash(row.content_snapshot) !== row.content_fingerprint)) throw new Error('GENERATION_IMPORT_CONTENT_CHANGED')
  const chapters = selected.map(row => ({ number: row.chapter_number, title: row.title, content: row.content_snapshot,
    contentFingerprint: row.content_fingerprint, wordCount: countDraftUnits(row.content_snapshot) }))
  if (range && createImportRunChapterBatchCheckpointId(chapters) !== slot.batchId) throw new Error('GENERATION_IMPORT_CHECKPOINT_CHANGED')
  const core = ProjectCoreRepository.get(db)
  const castIndex = slot.stage === 'global' ? captureGlobalCastIndex(db, rows) : undefined
  if (!core || Buffer.byteLength(JSON.stringify({ chapters, ...(castIndex ? { castIndex } : {}) }), 'utf8') > 8 * 1024 * 1024) {
    throw new Error('GENERATION_IMPORT_CONTEXT_LIMIT')
  }
  return {
    slot: { ...slot },
    manifestFingerprint: run.manifest_fingerprint,
    totalChapters: run.manifest_chapter_count,
    totalWords: run.manifest_word_count,
    chapters,
    core,
    prompts: {},
    ...(castIndex ? { castIndex } : {}),
  }
}

function tableExists(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=?").get(name))
}

function captureGlobalCastIndex(
  db: Database.Database,
  rows: readonly { chapter_number: number; title: string; content_snapshot: string }[],
): ManuscriptCastIndex | undefined {
  if (!rows.length) return undefined
  const chapterNumbers = new Set(rows.map(row => row.chapter_number))
  const persistedBlueprints = tableExists(db, 'blueprints')
    ? BlueprintRepository.getAll(db).filter(blueprint => chapterNumbers.has(blueprint.chapterNumber))
    : []
  const committedHints = persistedBlueprints.length > 0 && tableExists(db, 'blueprint_commit_operations')
    ? BlueprintRepository.committedRelationshipHints(persistedBlueprints, db)
    : {}

  const blueprints: ManuscriptCastIndexBlueprint[] = persistedBlueprints.map(blueprint => {
    const rawHints = committedHints[blueprint.chapterNumber]
    const validHints = Array.isArray(rawHints)
      ? rawHints.flatMap(hint => {
          if (!hint || typeof hint !== 'object') return []
          const { from, to, relation } = hint as { from?: unknown; to?: unknown; relation?: unknown }
          if (typeof from !== 'string' || typeof to !== 'string' || typeof relation !== 'string') return []
          return [{ from, to, relation }]
        })
      : []
    return {
      chapterNumber: blueprint.chapterNumber,
      title: blueprint.title,
      keyEvents: blueprint.keyEvents,
      characters: blueprint.characters,
      ...(validHints.length > 0 ? { relationshipHints: validHints } : {}),
    }
  })

  const chapterNotes: ManuscriptCastIndexChapterNote[] = []
  if (tableExists(db, 'summary_snapshots')) {
    const unresolvedByChapter = new Map<number, Set<string>>()
    if (tableExists(db, 'character_identity_proposals') && tableExists(db, 'finalization_outbox') && tableExists(db, 'drafts')) {
      const authoritativeFinalizations = new Map(
        (db.prepare(`SELECT o.finalization_id, d.chapter_number, o.content_hash, d.version
          FROM drafts d
          JOIN finalization_outbox o ON o.draft_id = d.id
          WHERE d.status = 'finalized'
            AND NOT EXISTS (
              SELECT 1 FROM drafts newer
              WHERE newer.chapter_number = d.chapter_number
                AND newer.status = 'finalized'
                AND (newer.version > d.version OR (newer.version = d.version AND newer.id > d.id))
            )`).all() as Array<{
          finalization_id: string
          chapter_number: number
          content_hash: string
          version: number
        }>).map(row => [row.finalization_id, row]),
      )
      const proposals = db.prepare("SELECT raw_value FROM character_identity_proposals WHERE source_key LIKE 'character-proposal-v1:%' ORDER BY proposal_id").all() as Array<{ raw_value: string }>
      for (const proposal of proposals) {
        let envelope: {
          batch?: {
            status?: unknown
            source?: { kind?: string }
            items?: Array<{ fields?: { name?: unknown } }>
          }
          proof?: {
            provenance?: {
              source?: { sourceId?: string; contentHash?: string; revision?: number }
            }
          }
        }
        try { envelope = JSON.parse(proposal.raw_value) } catch { continue }
        if (envelope.batch?.source?.kind !== 'finalized-generation') continue
        if (envelope.batch?.status !== 'pending-approval') continue
        const provenanceSource = envelope.proof?.provenance?.source
        const authoritative = provenanceSource?.sourceId ? authoritativeFinalizations.get(provenanceSource.sourceId) : undefined
        if (!authoritative || !chapterNumbers.has(authoritative.chapter_number)) continue
        if (typeof provenanceSource?.contentHash === 'string' && provenanceSource.contentHash !== authoritative.content_hash) continue
        if (typeof provenanceSource?.revision === 'number' && provenanceSource.revision !== authoritative.version) continue
        let names = unresolvedByChapter.get(authoritative.chapter_number)
        if (!names) {
          names = new Set()
          unresolvedByChapter.set(authoritative.chapter_number, names)
        }
        for (const item of envelope.batch.items ?? []) {
          if (typeof item.fields?.name === 'string' && item.fields.name.trim()) names.add(item.fields.name.trim())
        }
      }
    }
    const notesRows = db.prepare(`SELECT chapter_number,chapter_notes FROM summary_snapshots
      WHERE chapter_notes<>'' ORDER BY chapter_number,id DESC`).all() as Array<{ chapter_number: number; chapter_notes: string }>
    const seenChapters = new Set<number>()
    for (const row of notesRows) {
      if (!chapterNumbers.has(row.chapter_number) || seenChapters.has(row.chapter_number)) continue
      seenChapters.add(row.chapter_number)
      const unresolved = unresolvedByChapter.get(row.chapter_number)
      chapterNotes.push({
        chapterNumber: row.chapter_number,
        chapterNotes: row.chapter_notes,
        ...(unresolved?.size ? { unresolvedNames: [...unresolved].sort() } : {}),
      })
    }
  }

  if (blueprints.length === 0 && chapterNotes.length === 0) return undefined
  const index = buildManuscriptCastIndex({
    blueprints,
    chapterNotes,
    chapters: rows.map(row => ({ number: row.chapter_number, title: row.title, content: row.content_snapshot })),
  })
  return index.candidates.length > 0 || index.chapterSummaries.length > 0 ? index : undefined
}
