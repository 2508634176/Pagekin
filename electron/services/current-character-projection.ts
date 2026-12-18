import { parseJsonOrUndefined } from '../../src/shared/ignore-failure'
import type Database from 'better-sqlite3'
import { isFinalizedSourceIdentity } from '../../src/shared/source-ref'
import { CHARACTER_STATE_TEXT_FIELDS, type CharacterStateTextField } from '../../src/shared/character-roster'
import { survivingAuthoredStates } from '../../src/shared/character-continuity'
import { readCharacterContinuityNodes } from '../repositories/character-continuity-repository'
import {
  filterCurrentContinuityNodes,
  finalizedSourceKey,
  readStrictContinuityTrustContext,
  type ContinuityTrustContext,
} from '../repositories/derived-continuity-trust'
import type { FinalizedSourceIdentity } from '../../src/shared/finalized-continuity'

const without = (row: Record<string, unknown>, excluded: readonly string[]) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !excluded.includes(key)))

const characterStateColumns: Record<CharacterStateTextField, string> = {
  location: 'cs_location', powerLevel: 'cs_power_level', physicalState: 'cs_physical_state',
  mentalState: 'cs_mental_state', keyItems: 'cs_key_items', recentEvents: 'cs_recent_events',
}

function trustedCharacterProjection(
  db: Database.Database,
  projectId: string,
  originProjectId?: string,
  context: ContinuityTrustContext = readStrictContinuityTrustContext(db),
): { rows: Record<string, unknown>[]; rejectedDerivedSources: Set<string> } {
  const { watermark, currentSources } = context
  const currentProjects = [projectId, originProjectId].filter((value): value is string => Boolean(value))
  const rejectedDerivedSources = new Set<string>()
  const rows = (db.prepare('SELECT * FROM characters ORDER BY character_id').all() as Record<string, unknown>[]).map(raw => {
    const row = without(raw, ['created_at', 'updated_at'])
    const parsed = parseJsonOrUndefined(String(row.cs_provenance || '{}'), `Failed to read provenance for character ${row.character_id}`)
    const provenance = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
    const projectedProvenance: Record<string, unknown> = {}
    for (const field of CHARACTER_STATE_TEXT_FIELDS) {
      const entry = provenance[field]
      let trusted = false
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const value = entry as Record<string, unknown>
        const keys = Object.keys(value).sort()
        const safeRevision = value.revision === undefined
          || Number.isSafeInteger(value.revision) && Number(value.revision) >= 0
        if (value.kind === 'author') trusted = (keys.join() === 'chapterNumber,kind' || keys.join() === 'chapterNumber,kind,revision')
          && Number.isSafeInteger(value.chapterNumber) && Number(value.chapterNumber) >= 0 && safeRevision
        else if (value.kind === 'legacy') trusted = (keys.join() === 'kind' || keys.join() === 'kind,revision') && safeRevision
        else if (value.kind === 'derived') {
          const source = value.source
          const order = value.sourceOrder
          const validSource = Boolean(source && typeof source === 'object' && !Array.isArray(source)
            && typeof (source as { finalizationId?: unknown }).finalizationId === 'string'
            && isFinalizedSourceIdentity(source as FinalizedSourceIdentity))
          const proof = validSource ? currentSources.get(finalizedSourceKey(source as FinalizedSourceIdentity)) : undefined
          trusted = keys.join() === 'kind,revision,source,sourceOrder' && Number.isSafeInteger(value.revision) && Number(value.revision) > 0
            && Boolean(proof && order && typeof order === 'object' && !Array.isArray(order)
              && Object.keys(order).sort().join() === 'authoritativeFinalizationRevision,chapterNumber,continuityEpoch'
              && (order as Record<string, unknown>).chapterNumber === (source as FinalizedSourceIdentity).chapterNumber
              && (order as Record<string, unknown>).authoritativeFinalizationRevision === proof!.draftVersion
              && currentProjects.some(current => (order as Record<string, unknown>).continuityEpoch === `${current}:${proof!.projectionGeneration}`)
              && !(watermark.staleFromChapter !== null
                && (source as FinalizedSourceIdentity).chapterNumber >= watermark.staleFromChapter
                && proof!.projectionGeneration < watermark.generation))
          if (!trusted && validSource) {
            rejectedDerivedSources.add(`${String(row.character_id)}:${field}:${finalizedSourceKey(source as FinalizedSourceIdentity)}`)
          }
        }
      }
      trusted = trusted && typeof row[characterStateColumns[field]] === 'string'
      if (trusted) projectedProvenance[field] = entry
      else delete row[characterStateColumns[field]]
    }
    if (Object.keys(projectedProvenance).length) row.cs_provenance = JSON.stringify(projectedProvenance)
    else {
      delete row.cs_provenance
      delete row.cs_updated_at_chapter
    }
    return row
  })
  return { rows, rejectedDerivedSources }
}

export function currentCharacterProjection(db: Database.Database, projectId: string, originProjectId?: string): Record<string, unknown>[] {
  const context = readStrictContinuityTrustContext(db)
  const { rows, rejectedDerivedSources } = trustedCharacterProjection(db, projectId, originProjectId, context)
  const nodes = filterCurrentContinuityNodes(
    db,
    readCharacterContinuityNodes(db),
    { strictSource: true, rejectedDerivedSources },
    context,
  )
  const surviving = survivingAuthoredStates(nodes)
  return rows.map(row => {
    const missing = surviving.filter(node => node.subjectId === row.character_id && !Object.hasOwn(row, characterStateColumns[node.aspect]))
    if (!missing.length) return row
    const provenance = JSON.parse(String(row.cs_provenance || '{}')) as Record<string, unknown>
    for (const node of missing) provenance[node.aspect] = { kind: node.provenance.kind, chapterNumber: node.effectiveChapter }
    return { ...row, ...Object.fromEntries(missing.map(node => [characterStateColumns[node.aspect], node.value])), cs_provenance: JSON.stringify(provenance) }
  })
}

export function currentDerivedCharacterFields(db: Database.Database, projectId: string, originProjectId?: string): Record<string, CharacterStateTextField[]> {
  return Object.fromEntries(trustedCharacterProjection(db, projectId, originProjectId).rows.map(row => {
    const provenance = JSON.parse(String(row.cs_provenance || '{}')) as Record<string, { kind?: string }>
    return [String(row.character_id), CHARACTER_STATE_TEXT_FIELDS.filter(field => provenance[field]?.kind === 'derived')]
  }))
}
