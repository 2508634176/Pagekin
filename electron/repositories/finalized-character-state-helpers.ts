import { createHash } from 'node:crypto'
import type BetterSqlite3 from 'better-sqlite3'
import { isDeathState, writesCausedDeath } from '../../src/shared/character-death-state'
import { decideDerivedPatch, type CharacterFieldSnapshot, type DerivedSourceOrder } from '../../src/shared/character-identity'
import type { CharacterStateNode } from '../../src/shared/character-continuity'
import type { CharacterStateFieldProvenance, CharacterStateTextField } from '../../src/shared/character-roster'
import type {
  FinalizedCharacterEvidence,
  FinalizedCharacterReference,
  FinalizedCharacterStateCandidate,
  FinalizedSourceIdentity,
  FinalizedSourceSnapshot,
} from '../../src/shared/finalized-continuity'
import type { ProjectEpoch } from '../../src/shared/source-ref'
import { CHARACTER_STATE_COLUMNS } from './character-continuity-repository'
import { isDerivedGenerationCurrent, parseContinuityEpochGeneration, readGenerationTrustContext } from './derived-continuity-trust'
import { hasCharacterIdentitySchema } from './character-repository'

export const FINALIZED_CHARACTER_SNAPSHOT_KIND = 'finalized-character-snapshot:v1'

export interface FinalizedCharacterSnapshot {
  kind: typeof FINALIZED_CHARACTER_SNAPSHOT_KIND
  source: FinalizedSourceIdentity
  identityRevision: number
  characters: Array<FinalizedCharacterReference & { aliases: string[] }>
}

export interface CharacterStateCandidateRow {
  id: number
  draftId: number
  chapterNumber: number
  candidates: string
  finalizationId: string
  contentHash: string
  projectionGeneration: number
}

export type FinalizedNotesStatus =
  | { kind: 'current'; row: CharacterStateCandidateRow }
  | { kind: 'stale' }
  | { kind: 'absent' }

export type FieldPatchOutcome =
  | { kind: 'apply' }
  | { kind: 'unchanged' }
  | { kind: 'candidate'; reason: 'author-protected' | 'legacy-protected' }
  | { kind: 'source-conflict' }
  | { kind: 'field-conflict' }

export interface FieldPatchEvaluationInput {
  displayName: string
  value: string
  actual: CharacterFieldSnapshot
  base: CharacterFieldSnapshot
  source: FinalizedSourceIdentity
  sourceOrder: DerivedSourceOrder
  originProjectId?: string
  nodes: readonly CharacterStateNode[]
  chapterStart: readonly CharacterStateNode[]
}

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function sameSource(left: FinalizedSourceIdentity, right: FinalizedSourceIdentity): boolean {
  return left.draftId === right.draftId
    && left.finalizationId === right.finalizationId
    && left.chapterNumber === right.chapterNumber
    && left.contentHash === right.contentHash
}

export function characterStateCandidateKey(
  source: FinalizedSourceIdentity,
  characterId: string,
  field: CharacterStateTextField,
  value: string,
): string {
  return `fcs-state:${sha256(JSON.stringify([source.draftId, source.finalizationId, source.contentHash, characterId, field, sha256(value)]))}`
}

export const activeCharacterRow = (db: BetterSqlite3.Database, characterId: string) =>
  db.prepare('SELECT * FROM characters WHERE character_id=? AND retired=0').get(characterId) as Record<string, unknown> | undefined

export function readFrozenCharacterSnapshot(
  db: BetterSqlite3.Database,
  source: FinalizedSourceIdentity,
): FinalizedCharacterSnapshot | null {
  if (!hasCharacterIdentitySchema(db)) return null
  const row = db.prepare('SELECT source_key,source_hash,raw_value FROM character_identity_proposals WHERE proposal_id=?')
    .get(`fcs:${source.finalizationId}`) as { source_key: string; source_hash: string; raw_value: string } | undefined
  if (!row) return null
  const snapshot = JSON.parse(row.raw_value) as FinalizedCharacterSnapshot
  if (row.source_key !== FINALIZED_CHARACTER_SNAPSHOT_KIND || sha256(row.raw_value) !== row.source_hash
    || snapshot.kind !== FINALIZED_CHARACTER_SNAPSHOT_KIND || !sameSource(snapshot.source, source)
    || !Number.isSafeInteger(snapshot.identityRevision) || snapshot.identityRevision < 0 || !Array.isArray(snapshot.characters)
    || new Set(snapshot.characters.map(item => item.characterId)).size !== snapshot.characters.length
    || snapshot.characters.some(item => !item.characterId || typeof item.displayNameSnapshot !== 'string' || !Array.isArray(item.aliases)
      || item.aliases.some(alias => typeof alias !== 'string'))) throw new Error('FINALIZED_CHARACTER_SNAPSHOT_INVALID')
  return snapshot
}

export function hasUniqueFrozenDisplayName(
  frozen: FinalizedCharacterSnapshot,
  characterId: string,
): FinalizedCharacterReference | null {
  const character = frozen.characters.find(item => item.characterId === characterId)
  if (!character) return null
  const matches = frozen.characters.filter(item => item.displayNameSnapshot === character.displayNameSnapshot)
  return matches.length === 1 ? character : null
}

export function stateSnapshot(
  row: Record<string, unknown>,
  field: CharacterStateTextField,
  scope: ProjectEpoch,
): CharacterFieldSnapshot {
  const provenance = JSON.parse(String(row.cs_provenance || '{}')) as Record<string, CharacterStateFieldProvenance & { revision?: number; sourceOrder?: DerivedSourceOrder }>
  const stored = provenance[field]
  const fieldProvenance: CharacterStateFieldProvenance = stored?.kind === 'derived'
    ? { kind: 'derived', source: structuredClone(stored.source) }
    : stored?.kind === 'author' ? { kind: 'author', chapterNumber: stored.chapterNumber } : { kind: 'legacy' }
  const revision = stored?.revision ?? 0
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('FINALIZED_CHARACTER_FIELD_REVISION_INVALID')
  const value = String(row[CHARACTER_STATE_COLUMNS[field]] ?? '')
  return {
    projectId: scope.projectId,
    epoch: scope.epoch,
    characterId: row.character_id as string,
    field,
    revision,
    value,
    valueHash: sha256(value),
    provenance: fieldProvenance,
    ...(stored?.sourceOrder ? { sourceOrder: structuredClone(stored.sourceOrder) } : {}),
  }
}

export interface BuildCharacterStateCandidateInput {
  source: FinalizedSourceIdentity
  characterId: string
  displayName: string
  field: CharacterStateTextField
  value: string
  evidence: FinalizedCharacterEvidence
  actual: Pick<CharacterFieldSnapshot, 'revision' | 'valueHash'>
  rawValue: unknown
  reason: 'author-protected' | 'legacy-protected'
}

export function buildFinalizedCharacterStateCandidate(
  input: BuildCharacterStateCandidateInput,
): FinalizedCharacterStateCandidate {
  return {
    candidateKey: characterStateCandidateKey(input.source, input.characterId, input.field, input.value),
    source: structuredClone(input.source),
    expectedFieldRevision: input.actual.revision,
    expectedFieldValueHash: input.actual.valueHash,
    characterId: input.characterId,
    characterName: input.displayName,
    displayName: input.displayName,
    selectionKey: `state:${input.characterId}:${input.field}`,
    field: input.field,
    value: input.value,
    evidence: input.evidence,
    rawValue: structuredClone(input.rawValue),
    reason: input.reason,
  }
}

export function readFinalizedSourceFromDb(
  db: BetterSqlite3.Database,
  draftId: number,
): FinalizedSourceSnapshot | null {
  const row = db.prepare(`
    SELECT drafts.id AS draftId, drafts.chapter_number AS chapterNumber, drafts.status,
           contents.body AS content, finalization_outbox.finalization_id AS finalizationId,
           finalization_outbox.chapter_title AS chapterTitle,
           finalization_outbox.content_hash AS contentHash,
           finalization_outbox.content_snapshot AS contentSnapshot,
           continuity_projection_meta.generation AS projectionGeneration
    FROM drafts
    JOIN contents ON contents.id = drafts.content_id
    JOIN finalization_outbox ON finalization_outbox.draft_id = drafts.id
    JOIN continuity_projection_meta ON continuity_projection_meta.id = 'main'
    WHERE drafts.id = ?
  `).get(draftId) as {
    draftId: number
    chapterNumber: number
    status: string
    content: string
    finalizationId: string
    chapterTitle: string
    contentHash: string
    contentSnapshot: string
    projectionGeneration: number
  } | undefined
  if (
    !row
    || row.status !== 'finalized'
    || !row.finalizationId.trim()
    || !/^[a-f0-9]{64}$/u.test(row.contentHash)
    || row.content !== row.contentSnapshot
    || sha256(row.contentSnapshot) !== row.contentHash
  ) return null
  return {
    source: {
      draftId: row.draftId,
      finalizationId: row.finalizationId,
      chapterNumber: row.chapterNumber,
      contentHash: row.contentHash,
    },
    chapterTitle: row.chapterTitle,
    content: row.contentSnapshot,
    projectionGeneration: row.projectionGeneration,
  }
}

export function isAuthoritativeSource(db: BetterSqlite3.Database, source: FinalizedSourceIdentity): boolean {
  const current = readFinalizedSourceFromDb(db, source.draftId)
  return current !== null && sameSource(current.source, source)
}

interface AuthoritativeFinalizedWatermark {
  snapshot: FinalizedSourceSnapshot
  staleFromChapter: number | null
}

function readAuthoritativeFinalizedWatermark(
  db: BetterSqlite3.Database,
  draftId: number,
): AuthoritativeFinalizedWatermark | null {
  const snapshot = readFinalizedSourceFromDb(db, draftId)
  const latest = snapshot && db.prepare("SELECT id FROM drafts WHERE chapter_number=? AND status='finalized' ORDER BY version DESC,id DESC LIMIT 1")
    .pluck().get(snapshot.source.chapterNumber) as number | undefined
  if (!snapshot || latest !== draftId) return null
  const staleFromChapter = db.prepare("SELECT stale_from_chapter FROM continuity_projection_meta WHERE id='main'").pluck().get() as number | null
  return { snapshot, staleFromChapter }
}

function isWatermarkProposalOutdated(
  watermark: AuthoritativeFinalizedWatermark | null,
  proposalGeneration: number | undefined,
): boolean {
  if (!watermark) return true
  if (proposalGeneration === undefined) {
    return watermark.staleFromChapter !== null && watermark.snapshot.source.chapterNumber >= watermark.staleFromChapter
  }
  return proposalGeneration > watermark.snapshot.projectionGeneration
    || (watermark.staleFromChapter !== null
      && watermark.snapshot.source.chapterNumber >= watermark.staleFromChapter
      && proposalGeneration < watermark.snapshot.projectionGeneration)
}

function readSummarySnapshotRow(db: BetterSqlite3.Database, draftId: number): CharacterStateCandidateRow | undefined {
  return db.prepare(`SELECT id,draft_id AS draftId,chapter_number AS chapterNumber,
    character_state_candidates AS candidates,source_finalization_id AS finalizationId,
    source_content_hash AS contentHash,projection_generation AS projectionGeneration
    FROM summary_snapshots WHERE draft_id=?`).get(draftId) as CharacterStateCandidateRow | undefined
}

function evaluateSummarySnapshotRow(
  row: CharacterStateCandidateRow | undefined,
  watermark: AuthoritativeFinalizedWatermark,
): FinalizedNotesStatus {
  if (!row) return { kind: 'absent' }
  const source = { draftId: row.draftId, finalizationId: row.finalizationId, chapterNumber: row.chapterNumber, contentHash: row.contentHash }
  const invalidGeneration = row.projectionGeneration > watermark.snapshot.projectionGeneration
    || (row.projectionGeneration < watermark.snapshot.projectionGeneration
      && watermark.staleFromChapter !== null
      && row.chapterNumber >= watermark.staleFromChapter)
  return sameSource(source, watermark.snapshot.source) && !invalidGeneration ? { kind: 'current', row } : { kind: 'stale' }
}

export function isFinalizedProposalOutdated(
  db: BetterSqlite3.Database,
  draftId: number,
  proposalGeneration: number | undefined,
): boolean {
  return isWatermarkProposalOutdated(readAuthoritativeFinalizedWatermark(db, draftId), proposalGeneration)
}

export function readFinalizedNotesStatus(
  db: BetterSqlite3.Database,
  draftId: number,
): FinalizedNotesStatus {
  const watermark = readAuthoritativeFinalizedWatermark(db, draftId)
  if (!watermark) return { kind: 'stale' }
  return evaluateSummarySnapshotRow(readSummarySnapshotRow(db, draftId), watermark)
}

export function readFinalizedProposalNotesStatus(
  db: BetterSqlite3.Database,
  draftId: number,
  proposalGeneration: number | undefined,
): FinalizedNotesStatus {
  const watermark = readAuthoritativeFinalizedWatermark(db, draftId)
  if (!watermark || isWatermarkProposalOutdated(watermark, proposalGeneration)) return { kind: 'stale' }
  return evaluateSummarySnapshotRow(readSummarySnapshotRow(db, draftId), watermark)
}

export function evaluateFinalizedFieldPatch(
  db: BetterSqlite3.Database,
  input: FieldPatchEvaluationInput,
): FieldPatchOutcome {
  const { displayName, value, actual, base, source, sourceOrder, originProjectId, nodes, chapterStart } = input
  const authorNodes = nodes.filter(node => node.aspect === actual.field
    && (node.provenance.kind === 'author' || node.provenance.kind === 'adopted'))
  const authorChapters = authorNodes.map(node => node.effectiveChapter)
  const ownerDraftAuthoritative = actual.provenance.kind === 'derived' && isAuthoritativeSource(db, actual.provenance.source)
  const ownerGeneration = actual.provenance.kind === 'derived'
    ? parseContinuityEpochGeneration(actual.sourceOrder?.continuityEpoch)
    : undefined
  const ownerGenerationCurrent = actual.provenance.kind !== 'derived'
    || isDerivedGenerationCurrent(actual.provenance.source, ownerGeneration, readGenerationTrustContext(db))
  const ownerInvalidatedByWatermark = ownerDraftAuthoritative && !ownerGenerationCurrent
  const ownerAuthoritative = ownerDraftAuthoritative && ownerGenerationCurrent
  const decision = decideDerivedPatch(actual, {
    projectId: actual.projectId,
    epoch: actual.epoch,
    characterId: actual.characterId,
    field: actual.field,
    value,
    valueHash: sha256(value),
    baseFieldRevision: base.revision,
    baseValueHash: base.valueHash,
    baseProvenance: base.provenance,
    source,
    sourceOrder,
  }, {
    source,
    order: sourceOrder,
    originProjectId,
    ownerAuthoritative,
    ...(authorChapters.length && { authorEffectiveChapter: Math.max(...authorChapters) }),
  })
  if (decision === 'source-conflict') return { kind: 'source-conflict' }
  if (decision === 'field-conflict') return { kind: 'field-conflict' }
  if (decision === 'later-source-owns') return { kind: 'unchanged' }
  if (decision === 'already-applied' && !ownerInvalidatedByWatermark) return { kind: 'unchanged' }
  const reapplyingOverInvalidatedDerived = ownerInvalidatedByWatermark
    && (decision === 'already-applied'
      || (decision === 'proposal-required' && authorChapters.every(chapter => chapter < source.chapterNumber)))
  const effectiveDecision = reapplyingOverInvalidatedDerived ? 'apply-derived' : decision
  const authorFilled = effectiveDecision === 'proposal-required' || actual.provenance.kind === 'author'
  const before = chapterStart.find(node => node.aspect === actual.field)
  const authorBefore = before !== undefined && before.provenance.kind !== 'derived'
  const guardedDeath = actual.field === 'physicalState' && before !== undefined && (authorBefore || authorChapters.length > 0)
    && (isDeathState(before.value, before.subjectName) || (authorBefore && writesCausedDeath(before.value, before.subjectName)))
  const highestAuthorChapter = authorChapters.length
    ? Math.max(...authorChapters)
    : actual.provenance.kind === 'author' ? actual.provenance.chapterNumber : 0
  const highestAuthorNodes = authorNodes.filter(node => node.effectiveChapter === highestAuthorChapter)
  const ownedByUpgradeableAdoption = effectiveDecision === 'apply-derived'
    && actual.provenance.kind === 'author'
    && highestAuthorChapter < source.chapterNumber
    && highestAuthorNodes.length > 0
    && highestAuthorNodes.every(node => node.provenance.kind === 'adopted'
      && (highestAuthorChapter === 0 || Boolean(node.provenance.source)))
  const repeatsAuthor = authorFilled && actual.provenance.kind !== 'derived' && !ownedByUpgradeableAdoption && value === actual.value
  const blanksAuthor = (authorFilled || authorBefore || guardedDeath) && !value.trim()
  if (repeatsAuthor || blanksAuthor) return { kind: 'unchanged' }
  const hidesDeath = guardedDeath && !isDeathState(value, displayName)
  if (effectiveDecision === 'proposal-required' || hidesDeath) {
    return { kind: 'candidate', reason: actual.provenance.kind === 'legacy' ? 'legacy-protected' : 'author-protected' }
  }
  return { kind: 'apply' }
}
