import type Database from 'better-sqlite3'
import { textHash } from '../repositories/generation-run-repository'
import { countDraftUnits } from '../../src/shared/draft-units'
import { createImportRunChapterBatchCheckpointId, parseImportRunChapterBatchCheckpointId } from '../../src/shared/import-run'
import { buildManuscriptCastIndex, type ManuscriptCastIndex, type ManuscriptCastIndexBlueprint, type ManuscriptCastIndexChapterNote } from '../../src/shared/import-cast-index'
import type { ImportGenerationContext, ImportGenerationSlot } from '../../src/shared/import-generation'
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
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name))
}

function captureGlobalCastIndex(
  db: Database.Database,
  rows: readonly { chapter_number: number; title: string; content_snapshot: string }[],
): ManuscriptCastIndex | undefined {
  if (!rows.length) return undefined
  const chapterNumbers = new Set(rows.map(row => row.chapter_number))
  const relationHintsByChapter = new Map<number, Array<{ from: string; to: string; relation: string }>>()
  if (tableExists(db, 'blueprint_commit_operations')) {
    const ops = db.prepare('SELECT character_sync_input FROM blueprint_commit_operations ORDER BY rowid').all() as Array<{ character_sync_input: string }>
    for (const op of ops) {
      let items: unknown
      try { items = JSON.parse(op.character_sync_input) } catch { continue }
      if (!Array.isArray(items)) continue
      for (const item of items) {
        if (!item || typeof item !== 'object') continue
        const chapterNumber = (item as { chapterNumber?: unknown }).chapterNumber
        const hints = (item as { relationshipHints?: unknown }).relationshipHints
        if (typeof chapterNumber !== 'number' || !chapterNumbers.has(chapterNumber) || !Array.isArray(hints)) continue
        const valid = hints.flatMap(hint => {
          if (!hint || typeof hint !== 'object') return []
          const { from, to, relation } = hint as { from?: unknown; to?: unknown; relation?: unknown }
          if (typeof from !== 'string' || typeof to !== 'string' || typeof relation !== 'string') return []
          return [{ from, to, relation }]
        })
        if (valid.length > 0) relationHintsByChapter.set(chapterNumber, valid)
      }
    }
  }

  const blueprints: ManuscriptCastIndexBlueprint[] = []
  if (tableExists(db, 'blueprints')) {
    const blueprintRows = db.prepare('SELECT chapter_number,title,key_events,characters FROM blueprints ORDER BY chapter_number').all() as Array<{
      chapter_number: number; title: string; key_events: string; characters: string
    }>
    for (const row of blueprintRows) {
      if (!chapterNumbers.has(row.chapter_number)) continue
      let characters: string[] = []
      try {
        const parsed = JSON.parse(row.characters) as unknown
        if (Array.isArray(parsed)) characters = parsed.filter((name): name is string => typeof name === 'string')
      } catch { characters = [] }
      blueprints.push({
        chapterNumber: row.chapter_number,
        title: row.title,
        keyEvents: row.key_events,
        characters,
        ...(relationHintsByChapter.has(row.chapter_number) ? { relationshipHints: relationHintsByChapter.get(row.chapter_number) } : {}),
      })
    }
  }

  const chapterNotes: ManuscriptCastIndexChapterNote[] = []
  if (tableExists(db, 'summary_snapshots')) {
    const unresolvedByChapter = new Map<number, Set<string>>()
    if (tableExists(db, 'character_identity_proposals') && tableExists(db, 'finalization_outbox')) {
      const finalizationChapters = new Map((db.prepare('SELECT finalization_id,chapter_number FROM finalization_outbox').all() as Array<{
        finalization_id: string; chapter_number: number
      }>).map(row => [row.finalization_id, row.chapter_number]))
      const proposals = db.prepare("SELECT raw_value FROM character_identity_proposals WHERE source_key LIKE 'character-proposal-v1:%' ORDER BY proposal_id").all() as Array<{ raw_value: string }>
      for (const proposal of proposals) {
        let envelope: { batch?: { source?: { kind?: string }; items?: Array<{ fields?: { name?: unknown } }> }; proof?: { provenance?: { source?: { sourceId?: string } } } }
        try { envelope = JSON.parse(proposal.raw_value) } catch { continue }
        if (envelope.batch?.source?.kind !== 'finalized-generation') continue
        const sourceId = envelope.proof?.provenance?.source?.sourceId
        const chapterNumber = sourceId ? finalizationChapters.get(sourceId) : undefined
        if (chapterNumber === undefined || !chapterNumbers.has(chapterNumber)) continue
        let names = unresolvedByChapter.get(chapterNumber)
        if (!names) {
          names = new Set()
          unresolvedByChapter.set(chapterNumber, names)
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
