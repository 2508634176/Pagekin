import type { CharacterProposalBatch, CharacterProposalDecision } from './character-proposal'
import { CHARACTER_STATE_TEXT_FIELDS, type CharacterStateTextField } from './character-roster'
import type { FinalizedCharacterEvidence } from './finalized-continuity'
import { normalizeCharacterAliases } from './import-cast-index'

const IMPORT_STATE_PLACEHOLDERS = new Set([
  '（待确认）',
  '(待确认)',
  '待确认',
  '(to be confirmed)',
  '(unknown)',
])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

export function isPlaceholderStateValue(value: string): boolean {
  const trimmed = value.trim()
  return !trimmed || IMPORT_STATE_PLACEHOLDERS.has(trimmed.toLocaleLowerCase('en-US'))
}

function extractNonEmptyStateFields(
  rawState: Record<string, unknown>,
  filterPlaceholders: boolean,
): Partial<Record<CharacterStateTextField, string>> {
  const fields: Partial<Record<CharacterStateTextField, string>> = {}
  for (const field of CHARACTER_STATE_TEXT_FIELDS) {
    if (!Object.hasOwn(rawState, field)) continue
    const value = rawState[field]
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed || (filterPlaceholders && isPlaceholderStateValue(trimmed))) continue
    fields[field] = trimmed
  }
  return fields
}

export function extractImportProposalCurrentState(rawValue: unknown): Partial<Record<CharacterStateTextField, string>> {
  if (!isRecord(rawValue) || !isRecord(rawValue.currentState)) return {}
  return extractNonEmptyStateFields(rawValue.currentState, true)
}

export interface FinalizedProposalApprovedState {
  currentState: Partial<Record<CharacterStateTextField, string>>
  evidence: FinalizedCharacterEvidence
}

export function extractFinalizedProposalStateForApproval(
  rawValue: unknown,
  content: string,
): FinalizedProposalApprovedState | null {
  if (!isRecord(rawValue) || !isRecord(rawValue.currentState) || !isRecord(rawValue.evidence)) return null
  const { start, end, text } = rawValue.evidence
  if (
    typeof start !== 'number' || !Number.isSafeInteger(start)
    || typeof end !== 'number' || !Number.isSafeInteger(end)
    || typeof text !== 'string'
    || start < 0 || end <= start || end > content.length
    || content.slice(start, end) !== text
  ) return null
  const currentState = extractNonEmptyStateFields(rawValue.currentState, false)
  if (!Object.keys(currentState).length) return null
  return { currentState, evidence: { start, end, text } }
}

export interface ProposalStatePreview {
  fields: Partial<Record<CharacterStateTextField, string>>
  evidenceText?: string
}

export function extractProposalStatePreview(
  sourceKind: CharacterProposalBatch['source']['kind'],
  rawValue: unknown,
): ProposalStatePreview | null {
  if (sourceKind === 'import') {
    const fields = extractImportProposalCurrentState(rawValue)
    return Object.keys(fields).length ? { fields } : null
  }
  if (sourceKind === 'finalized-generation') {
    if (!isRecord(rawValue) || !isRecord(rawValue.currentState)) return null
    const fields = extractNonEmptyStateFields(rawValue.currentState, false)
    if (!Object.keys(fields).length) return null
    const evidenceText = isRecord(rawValue.evidence) && typeof rawValue.evidence.text === 'string' && rawValue.evidence.text.trim()
      ? rawValue.evidence.text.trim()
      : undefined
    return { fields, ...(evidenceText ? { evidenceText } : {}) }
  }
  return null
}

export function extractProposalAliases(rawValue: unknown, primaryName: string): string[] {
  if (!isRecord(rawValue)) return []
  return normalizeCharacterAliases(rawValue.aliases, primaryName) ?? []
}

export function hasAdoptedCharacterProposalSelection(selections: readonly CharacterProposalDecision[]): boolean {
  return selections.some(selection => selection.action === 'create' || selection.action === 'map')
}
