import type Database from 'better-sqlite3'
import { textHash } from '../repositories/generation-run-repository'
import { countDraftUnits } from '../../src/shared/draft-units'
import { createImportRunChapterBatchCheckpointId, parseImportRunChapterBatchCheckpointId, type ImportPurpose } from '../../src/shared/import-run'
import {
  buildManuscriptCastIndex,
  type ManuscriptCastIndex,
  type ManuscriptCastIndexBlueprint,
  type ManuscriptCastIndexChapterNote,
} from '../../src/shared/import-cast-index'
import type { ImportGenerationContext, ImportGenerationSlot } from '../../src/shared/import-generation'
import { BlueprintRepository, type BlueprintData, type BlueprintRelationshipHint } from '../repositories/blueprint-repository'
import { ProjectCoreRepository } from '../repositories/project-core-repository'
import { SummaryRepository } from '../repositories/summary-repository'
import { listPendingFinalizedProposalNamesByChapter } from './character-proposal-service'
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

interface ImportRunChapterRow {
  chapter_number: number
  title: string
  content_snapshot: string
  content_fingerprint: string
}

function relationExists(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=?").get(name))
}

function collectRunChainIds(db: Database.Database, startRunId: string): string[] {
  const chain: string[] = []
  const visited = new Set<string>()
  let currentId: string | null = startRunId
  const readBase = db.prepare('SELECT base_run_id FROM import_runs WHERE id=?')
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId)
    chain.push(currentId)
    const row = readBase.get(currentId) as { base_run_id: string | null } | undefined
    currentId = row?.base_run_id ?? null
  }
  return chain
}

function loadManifestChapterRows(db: Database.Database, runChainIds: readonly string[]): ImportRunChapterRow[] {
  const byChapter = new Map<number, ImportRunChapterRow>()
  const readChapters = db.prepare(
    'SELECT chapter_number,title,content_snapshot,content_fingerprint FROM import_run_chapters WHERE run_id=? ORDER BY chapter_number',
  )
  for (const runId of runChainIds) {
    const rows = readChapters.all(runId) as ImportRunChapterRow[]
    for (const row of rows) {
      if (!byChapter.has(row.chapter_number)) byChapter.set(row.chapter_number, row)
    }
  }
  return [...byChapter.values()].sort((left, right) => left.chapter_number - right.chapter_number)
}

function readStructuredHints(value: unknown): BlueprintRelationshipHint[] {
  if (!Array.isArray(value)) return []
  const list: BlueprintRelationshipHint[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const from = 'from' in entry ? entry.from : undefined
    const to = 'to' in entry ? entry.to : undefined
    const relation = 'relation' in entry ? entry.relation : undefined
    if (typeof from === 'string' && typeof to === 'string' && typeof relation === 'string') {
      list.push({ from, to, relation })
    }
  }
  return list
}

function committedBlueprintSnapshotsForRunChain(
  db: Database.Database,
  runChainIds: readonly string[],
  chapterByNumber: ReadonlyMap<number, ImportRunChapterRow>,
): ManuscriptCastIndexBlueprint[] {
  const byChapter = new Map<number, ManuscriptCastIndexBlueprint>()
  if (runChainIds.length === 0 || !relationExists(db, 'import_run_receipts')) return []
  const readReceipts = db.prepare(
    "SELECT effect_receipt_json FROM import_run_receipts WHERE run_id = ? AND stage='blueprints' AND state='committed'",
  )
  for (const runId of runChainIds) {
    const receipts = readReceipts.all(runId) as Array<{ effect_receipt_json: string | null }>
    for (const row of receipts) {
      if (!row.effect_receipt_json) continue
      let parsed: { characterSyncInput?: unknown }
      try {
        parsed = JSON.parse(row.effect_receipt_json) as { characterSyncInput?: unknown }
      } catch {
        continue
      }
      if (!Array.isArray(parsed?.characterSyncInput)) continue
      for (const item of parsed.characterSyncInput) {
        if (!item || typeof item !== 'object') continue
        const candidate = item as Partial<BlueprintData>
        const chapterNumber = candidate.chapterNumber
        if (
          typeof chapterNumber !== 'number'
          || candidate.retainedByFillEmpty !== undefined
          || !chapterByNumber.has(chapterNumber)
          || byChapter.has(chapterNumber)
          || typeof candidate.title !== 'string'
          || typeof candidate.keyEvents !== 'string'
          || !Array.isArray(candidate.characters)
          || !candidate.characters.every(name => typeof name === 'string')
        ) continue
        const hints = readStructuredHints(candidate.relationshipHints)
        byChapter.set(chapterNumber, {
          chapterNumber,
          title: candidate.title,
          keyEvents: candidate.keyEvents,
          characters: candidate.characters,
          ...(hints.length > 0 ? { relationshipHints: hints } : {}),
        })
      }
    }
  }
  return [...byChapter.values()].sort((left, right) => left.chapterNumber - right.chapterNumber)
}

function collectCastBlueprints(
  db: Database.Database,
  purpose: ImportPurpose,
  runChainIds: readonly string[],
  chapterByNumber: ReadonlyMap<number, ImportRunChapterRow>,
): ManuscriptCastIndexBlueprint[] {
  if (purpose === 'reference') {
    return committedBlueprintSnapshotsForRunChain(db, runChainIds, chapterByNumber)
  }
  if (!relationExists(db, 'blueprints')) return []
  const scoped = BlueprintRepository.getAll(db).filter(blueprint => chapterByNumber.has(blueprint.chapterNumber))
  if (scoped.length === 0) return []
  const committedHints = relationExists(db, 'blueprint_commit_operations')
    ? BlueprintRepository.committedStructuredRelationshipHints(scoped, db)
    : {}
  return scoped.map(blueprint => {
    const hints = committedHints[blueprint.chapterNumber]
    return {
      chapterNumber: blueprint.chapterNumber,
      title: blueprint.title,
      keyEvents: blueprint.keyEvents,
      characters: blueprint.characters,
      ...(hints?.length ? { relationshipHints: hints } : {}),
    }
  })
}

function collectAuthorChapterNotes(
  db: Database.Database,
  chapterNumbers: ReadonlySet<number>,
): ManuscriptCastIndexChapterNote[] {
  const { authoritativeByFinalizationId, notesByChapter } = SummaryRepository.readAuthoritativeChapterNotes(db, chapterNumbers)
  const unresolvedByChapter = listPendingFinalizedProposalNamesByChapter(db, authoritativeByFinalizationId, chapterNumbers)
  const allChapters = [...new Set([...notesByChapter.keys(), ...unresolvedByChapter.keys()])].sort((left, right) => left - right)
  return allChapters.map(chapterNumber => {
    const unresolved = unresolvedByChapter.get(chapterNumber)
    return {
      chapterNumber,
      chapterNotes: notesByChapter.get(chapterNumber) ?? '',
      ...(unresolved?.size ? { unresolvedNames: [...unresolved].sort() } : {}),
    }
  })
}

function captureGlobalCastIndex(
  db: Database.Database,
  purpose: ImportPurpose,
  runChainIds: readonly string[],
  manifestRows: readonly ImportRunChapterRow[],
): ManuscriptCastIndex | undefined {
  if (!manifestRows.length) return undefined
  const chapterByNumber = new Map(manifestRows.map(row => [row.chapter_number, row]))
  const chapterNumbers = new Set(chapterByNumber.keys())
  const blueprints = collectCastBlueprints(db, purpose, runChainIds, chapterByNumber)
  const chapterNotes = purpose === 'author-manuscript' ? collectAuthorChapterNotes(db, chapterNumbers) : []
  if (blueprints.length === 0 && chapterNotes.length === 0) return undefined
  const index = buildManuscriptCastIndex({
    blueprints,
    chapterNotes,
    chapters: manifestRows.map(row => ({ number: row.chapter_number, title: row.title, content: row.content_snapshot })),
  })
  return index.candidates.length > 0 || index.chapterSummaries.length > 0 ? index : undefined
}

export function captureImportGenerationContext(db: Database.Database, slot: ImportGenerationSlot): ImportGenerationContext {
  validateImportGenerationSlot(slot)
  const run = db.prepare('SELECT purpose,manifest_fingerprint,manifest_chapter_count,manifest_word_count FROM import_runs WHERE id=?').get(slot.runId) as {
    purpose: ImportPurpose; manifest_fingerprint: string; manifest_chapter_count: number; manifest_word_count: number
  } | undefined
  if (!run || !/^[a-f0-9]{64}$/.test(run.manifest_fingerprint)) throw new Error('GENERATION_IMPORT_MANIFEST_REQUIRED')
  const range = slot.stage === 'blueprints' ? parseImportRunChapterBatchCheckpointId(slot.batchId) : null
  const rows = db.prepare('SELECT chapter_number,title,content_snapshot,content_fingerprint FROM import_run_chapters WHERE run_id=? ORDER BY chapter_number').all(slot.runId) as ImportRunChapterRow[]
  const selected = range ? rows.filter(row => row.chapter_number >= range.startChapter && row.chapter_number <= range.endChapter)
    : slot.stage === 'global' ? rows.filter((_, index) => index === 0 || index === rows.length - 1)
      : rows.filter((_, index) => rows.length <= 5 || index < 3 || index >= rows.length - 2)
  if (!selected.length || selected.some(row => textHash(row.content_snapshot) !== row.content_fingerprint)) throw new Error('GENERATION_IMPORT_CONTENT_CHANGED')
  const chapters = selected.map(row => ({ number: row.chapter_number, title: row.title, content: row.content_snapshot,
    contentFingerprint: row.content_fingerprint, wordCount: countDraftUnits(row.content_snapshot) }))
  if (range && createImportRunChapterBatchCheckpointId(chapters) !== slot.batchId) throw new Error('GENERATION_IMPORT_CHECKPOINT_CHANGED')
  const core = ProjectCoreRepository.get(db)
  let castIndex: ManuscriptCastIndex | undefined
  if (slot.stage === 'global') {
    const runChainIds = collectRunChainIds(db, slot.runId)
    const manifestRows = loadManifestChapterRows(db, runChainIds)
    if (manifestRows.some(row => textHash(row.content_snapshot) !== row.content_fingerprint)) {
      throw new Error('GENERATION_IMPORT_CONTENT_CHANGED')
    }
    castIndex = captureGlobalCastIndex(db, run.purpose, runChainIds, manifestRows)
  }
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
