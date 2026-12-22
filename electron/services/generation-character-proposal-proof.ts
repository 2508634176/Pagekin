import type Database from 'better-sqlite3'
import { isDeepStrictEqual } from 'node:util'
import type { MainGenerationRunHandle } from '../../src/services/generation/generation-runtime'
import { directoryProposalSelectionKey, type CharacterProposalItem, type CharacterProposalSource } from '../../src/shared/character-proposal'
import type { GenerationAuthorInput } from '../../src/shared/generation-owner-contract'
import { characterProposalMaterialChunks, parseArchitectureCharacterProposal, parsePlanningMaterialCharacterProposal, type ArchitectureDerivationVersion } from '../../src/shared/character-proposal-parser'
import { parseJsonOrUndefined } from '../../src/shared/ignore-failure'
import { resolveWritingLanguage, type WritingLanguage } from '../../src/shared/writing-language'
import { GenerationRunRepository, textHash } from '../repositories/generation-run-repository'
import type { BlueprintData } from '../repositories/blueprint-repository'
import type { CharacterProposalProof } from './character-proposal-service'
import type { ImportGlobalFactsReceipt } from '../../src/shared/import-global-facts'
import type { ImportGenerationContext } from '../../src/shared/import-generation'
import type { ManuscriptCastIndex } from '../../src/shared/import-cast-index'
import { proveFinalizedCharacterGeneration } from './finalized-character-generation-proof'
import { readLegacyRosterGenerationProof } from './legacy-roster-generation-proof'
import {
  decodeRecoveredImportInference,
  IMPORT_CARD_BATCH_SIZE,
  IMPORT_CARD_RECOVERY_PURPOSE,
  IMPORT_INFERENCE_ROUNDS,
  IMPORT_LEGACY_CARD_BATCH_SIZE,
} from '../../src/services/workflows/commands/import-inference-contract'
import { preservesStructuredJsonEvidence } from '../../src/services/workflows/structured-syntax-repair'

function importCharacterEntriesFromArtifacts(
  db: Database.Database,
  runs: GenerationRunRepository,
  runId: string,
  expectedEntries: unknown,
  castIndex?: ManuscriptCastIndex,
  allowLegacyReplay = false,
) {
  const rows = db.prepare(`SELECT t.attempt_id,json_extract(t.usage_receipt_json,'$.purpose') AS purpose
    FROM generation_attempts t JOIN generation_artifacts a ON a.attempt_id=t.attempt_id
    WHERE t.run_id=? AND a.status<>'discarded' ORDER BY t.rowid`).all(runId) as { attempt_id: string; purpose: string }[]
  const endpoint = rows.filter(row => row.purpose === IMPORT_CARD_RECOVERY_PURPOSE)
  const last = endpoint.at(-1) && runs.receipt(endpoint.at(-1)!.attempt_id)
  if (last && (last.failureCode || last.result?.finishReason !== 'stop')) endpoint.pop()
  const output = (row: typeof rows[number]) => {
    const receipt = runs.receipt(row.attempt_id), artifact = receipt.artifact
    if (!artifact || receipt.failureCode || receipt.result?.finishReason !== 'stop'
      || !['settled', 'unknown'].includes(receipt.attempt.status) || textHash(artifact.text) !== artifact.textHash)
      throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    return artifact.text
  }
  const rounds: { inference: string; repair?: string }[] = []
  for (const row of rows) {
    if (row.purpose === 'import-inference') rounds.push({ inference: output(row) })
    if (row.purpose !== 'import-inference:structured-syntax-repair') continue
    const round = rounds.at(-1)
    if (!round || round.repair !== undefined) return null
    round.repair = output(row)
  }
  const accepted = rounds.map(round => round.repair === undefined ? round.inference
    : preservesStructuredJsonEvidence(round.inference, round.repair) ? round.repair : null)
  if (!rounds.length || rounds.length > IMPORT_INFERENCE_ROUNDS
    || accepted.slice(0, -1).some(text => text !== null)) return null
  const original = accepted.at(-1)
  if (!original) return null
  try {
    const deltas = endpoint.map(output)
    const primary = decodeRecoveredImportInference(original, deltas, (_zh, en) => en, castIndex, { batchSize: IMPORT_CARD_BATCH_SIZE })
    if (isDeepStrictEqual(primary.result.characterCards, expectedEntries)) return primary.result.characterCards
    if (primary.accepted === deltas.length) {
      const preAliasMerge = decodeRecoveredImportInference(original, deltas, (_zh, en) => en, castIndex, {
        batchSize: IMPORT_CARD_BATCH_SIZE,
        legacyReplay: true,
      })
      if (isDeepStrictEqual(preAliasMerge.result.characterCards, expectedEntries)) return preAliasMerge.result.characterCards
    }
    if (allowLegacyReplay) {
      const legacy = decodeRecoveredImportInference(original, deltas, (_zh, en) => en, undefined, {
        batchSize: IMPORT_LEGACY_CARD_BATCH_SIZE,
        legacyReplay: true,
      })
      if (isDeepStrictEqual(legacy.result.characterCards, expectedEntries)) return legacy.result.characterCards
    }
    return primary.result.characterCards
  } catch { return null }
}

export function assertDirectoryBlueprintsUnchanged(db: Database.Database, operationId: string): void {
  const input = db.prepare(`SELECT c.character_sync_input FROM blueprint_character_sync_operations s
    JOIN blueprint_commit_operations c ON c.operation_id=s.blueprint_commit_operation_id WHERE s.operation_id=?`).pluck().get(operationId) as string | undefined
  if (input === undefined) throw new Error('CHARACTER_PROPOSAL_SOURCE_MISSING')
  for (const blueprint of JSON.parse(input) as BlueprintData[]) {
    const current = db.prepare('SELECT title,role,purpose,key_events,characters,suspense_hook,user_guidance FROM blueprints WHERE chapter_number=?').get(blueprint.chapterNumber) as Record<string, string> | undefined
    if (!current || JSON.stringify([current.title, current.role, current.purpose, current.key_events, JSON.parse(current.characters), current.suspense_hook, current.user_guidance])
      !== JSON.stringify([blueprint.title, blueprint.role, blueprint.purpose, blueprint.keyEvents, blueprint.characters, blueprint.suspenseHook, blueprint.userGuidance])) throw new Error('CHARACTER_PROPOSAL_SOURCE_CHANGED')
  }
}

function isWritingLanguage(value: unknown): value is WritingLanguage {
  return value === 'zh-CN' || value === 'en-US'
}

function architectureProposalWritingLanguage(
  db: Database.Database,
  sourceManifest: Readonly<Record<string, unknown>>,
): WritingLanguage {
  if (isWritingLanguage(sourceManifest.writingLanguage)) return sourceManifest.writingLanguage
  const authorInputs = Array.isArray(sourceManifest.authorInputs)
    ? sourceManifest.authorInputs as GenerationAuthorInput[]
    : []
  const authorConfigText = authorInputs.find(input => input?.id === 'architecture:author-config')?.text
  if (typeof authorConfigText === 'string') {
    const parsed = parseJsonOrUndefined(authorConfigText, 'architecture author config in proposal proof')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && isWritingLanguage((parsed as { writingLanguage?: unknown }).writingLanguage)) {
      return (parsed as { writingLanguage: WritingLanguage }).writingLanguage
    }
  }
  const row = db.prepare("SELECT writing_language FROM project_core WHERE id='main'").pluck().get()
  return resolveWritingLanguage(row)
}

export function proveCharacterProposal(db: Database.Database, runs: GenerationRunRepository, projectId: string,
  source: CharacterProposalSource, forWrite: boolean, assertSources: (handle: MainGenerationRunHandle, committedBlueprintChapters?: number[]) => void,
  architectureDerivationVersion: ArchitectureDerivationVersion = 2): CharacterProposalProof {
  if (!source || typeof source !== 'object') throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
  if (source.kind === 'legacy-roster-generation') {
    const result = readLegacyRosterGenerationProof(db, runs, projectId, source)
    if (forWrite) assertSources(result.currentHandle)
    return result.proof
  }
  if (source.kind === 'finalized-generation') {
    if (Object.keys(source).some(key => !['kind', 'handle', 'artifact'].includes(key))) throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    const proof = proveFinalizedCharacterGeneration(db, runs, projectId, source.handle, source.artifact)
    if (forWrite) assertSources(proof.currentHandle)
    const items = proof.response.unresolved.filter(item => item.displayName.trim()).map(item => ({
      selectionKey: item.selectionKey, sourceId: `${proof.context.source.finalizationId}:${source.artifact.artifactId}:${item.selectionKey}`,
      fields: { name: item.displayName }, relationships: [], rawValue: structuredClone(item),
    }))
    const canonicalSource = proof.stableFinalizationSource ? { kind: source.kind, handle: proof.sourceHandle,
      artifact: { artifactId: source.artifact.artifactId, revision: source.artifact.revision, textHash: source.artifact.textHash } } : source
    const sourceHash = textHash(JSON.stringify([canonicalSource, items]))
    return { items, sourceHash, provenance: { kind: 'derived', modelRevision: proof.model.modelRevision,
      source: { projectId, epoch: proof.sourceHandle.epoch, sourceId: proof.context.source.finalizationId,
        revision: proof.context.sourceOrder.authoritativeFinalizationRevision, contentHash: proof.context.source.contentHash } } }
  }
  if (source.kind === 'import') {
    if (Object.keys(source).some(key => !['kind', 'operationId'].includes(key))) throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    const row = db.prepare('SELECT payload_hash,receipt_json FROM import_global_fact_operations WHERE operation_id=?').get(source.operationId) as { payload_hash: string; receipt_json: string } | undefined
    if (!row) throw new Error('CHARACTER_PROPOSAL_SOURCE_MISSING')
    const receipt = JSON.parse(row.receipt_json) as ImportGlobalFactsReceipt
    if (!receipt.proposalSource || receipt.payloadHash !== row.payload_hash || receipt.operationId !== source.operationId
      || textHash(JSON.stringify(receipt.proposalSource)) !== row.payload_hash) throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    const items = receipt.proposalSource.characterEntries.map((entry, index) => {
      const { relationships, currentState, legacyRelationshipNotes, aliases, ...fields } = entry
      void currentState; void legacyRelationshipNotes; void aliases
      return { selectionKey: `import:${index}`, sourceId: `${source.operationId}:${index}`, fields,
        relationships: relationships.map(relation => ({ targetName: relation.target, relation: relation.relation, raw: structuredClone(relation) })), rawValue: structuredClone(entry) }
    })
    const sourceHash = textHash(JSON.stringify([row.payload_hash, receipt.proposalSource.characterEntries]))
    const effects = db.prepare(`SELECT run_id,batch_id,state,payload_json,payload_hash FROM import_run_receipts
      WHERE stage='global' AND kind='project-global-facts' AND json_extract(payload_json,'$.operationId')=?`).all(source.operationId) as {
      run_id: string; batch_id: string; state: string; payload_json: string; payload_hash: string
    }[]
    if (effects.length !== 1) return { items, sourceHash, provenance: null }
    const effect = effects[0], payload = JSON.parse(effect.payload_json) as import('../../src/shared/import-global-facts').ImportGlobalFactsRequest
    const handle = payload.generationRunHandle
    if (textHash(effect.payload_json) !== effect.payload_hash || !isDeepStrictEqual(payload.characterEntries, receipt.proposalSource.characterEntries))
      throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    if (!handle) return { items, sourceHash, provenance: null }
    const run = runs.get(handle.runId)
    if (handle.projectId !== projectId || run.binding.projectId !== projectId || handle.rootActionId !== run.rootActionId
      || run.binding.sourceManifest.operation !== 'import-global-facts'
      || !isDeepStrictEqual(run.binding.sourceManifest.importSlot, { runId: effect.run_id, stage: 'global', batchId: effect.batch_id }))
      throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    if (forWrite && effect.state !== 'committed') throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    const castIndex = (run.binding.sourceManifest.importContext as ImportGenerationContext | undefined)?.castIndex
    const blueprintsBeforeGlobal = Boolean(db.prepare(
      "SELECT 1 FROM import_effect_ledger WHERE run_id=? AND stage='prepared' AND batch_id='blueprints-before-global' AND state='complete'",
    ).get(effect.run_id))
    const generated = importCharacterEntriesFromArtifacts(
      db,
      runs,
      run.runId,
      receipt.proposalSource.characterEntries,
      castIndex,
      !blueprintsBeforeGlobal,
    )
    if (!generated || !isDeepStrictEqual(generated, receipt.proposalSource.characterEntries)) return { items, sourceHash, provenance: null }
    const model = run.binding.sourceManifest.modelReceipt as { modelRevision: string }
    if (!model || !/^[a-f0-9]{64}$/u.test(model.modelRevision)) throw new Error('CHARACTER_PROPOSAL_PROVENANCE_REQUIRED')
    return { items, sourceHash, provenance: { kind: 'generated', modelRevision: model.modelRevision,
      source: { projectId, epoch: handle.epoch, sourceId: source.operationId, revision: 0, contentHash: sourceHash } } }
  }
  if (source.kind === 'directory') {
    if (Object.keys(source).some(key => !['kind', 'operationId'].includes(key)) || typeof source.operationId !== 'string') throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    const operation = db.prepare(`SELECT c.operation_id,c.payload_hash,c.character_sync_input,s.blueprint_commit_payload_hash,s.character_sync_input AS sync_input
      FROM blueprint_character_sync_operations s JOIN blueprint_commit_operations c ON c.operation_id=s.blueprint_commit_operation_id WHERE s.operation_id=?`).get(source.operationId) as {
      operation_id: string; payload_hash: string; character_sync_input: string; blueprint_commit_payload_hash: string; sync_input: string
    } | undefined
    if (!operation) throw new Error('CHARACTER_PROPOSAL_SOURCE_MISSING')
    if (operation.blueprint_commit_payload_hash !== operation.payload_hash || operation.sync_input !== operation.character_sync_input) throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    const blueprints = JSON.parse(operation.character_sync_input) as BlueprintData[]
    if (!Array.isArray(blueprints)) throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    const items: Omit<CharacterProposalItem, 'resolution'>[] = blueprints.flatMap(blueprint => (blueprint.newCharacterCandidates ?? []).map((candidate, index) => {
      if (!candidate || !candidate.name?.trim() || !['protagonist', 'antagonist', 'supporting', 'minor'].includes(candidate.role)
        || !blueprint.characters.includes(candidate.name)) throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
      const relationships = Array.isArray(blueprint.relationshipHints) ? blueprint.relationshipHints.filter((relation: unknown) => relation && typeof relation === 'object'
        && 'from' in relation && relation.from === candidate.name).map((relation: { to?: unknown; relation?: unknown }) => ({
          ...(typeof relation.to === 'string' ? { targetName: relation.to } : {}), relation: typeof relation.relation === 'string' ? relation.relation : '', raw: structuredClone(relation) })) : []
      return { selectionKey: directoryProposalSelectionKey(blueprint.chapterNumber, index), sourceId: `${operation.operation_id}:${blueprint.chapterNumber}:${index}`,
        fields: { name: candidate.name, role: candidate.role }, relationships, rawValue: { candidate: structuredClone(candidate), characters: [...blueprint.characters], relationshipHints: blueprint.relationshipHints } }
    }))
    const progress = runs.readDirectoryProgress(operation.operation_id, forWrite)
    if (progress && progress.sourceHandle.projectId !== projectId) throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    if (forWrite && progress) assertSources(progress.sourceHandle, blueprints.map(blueprint => blueprint.chapterNumber))
    const model = progress ? runs.get(progress.sourceHandle.runId).binding.sourceManifest.modelReceipt as { modelRevision: string } : undefined
    const sourceHash = textHash(JSON.stringify([operation.payload_hash, operation.character_sync_input]))
    return { items, sourceHash, provenance: progress && model ? { kind: 'generated', modelRevision: model.modelRevision,
      source: { projectId, epoch: progress.sourceHandle.epoch, sourceId: operation.operation_id, revision: 0, contentHash: sourceHash } } : null }
  }
  if (source.kind !== 'generation' || !['architecture', 'planning-material'].includes(source.inputKind)
    || Object.keys(source).some(key => !['kind', 'inputKind', 'handle', 'artifacts', 'manifestArtifactId'].includes(key))
    || !Array.isArray(source.artifacts) || !source.artifacts.length
    || new Set(source.artifacts.map(item => item.artifactId)).size !== source.artifacts.length) throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
  const run = runs.get(source.handle.runId)
  if (run.binding.projectId !== projectId || source.handle.projectId !== projectId || run.rootActionId !== source.handle.rootActionId)
    throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
  if (forWrite) assertSources(source.handle)
  const artifacts = source.artifacts.map(reference => {
    const row = db.prepare('SELECT run_id,attempt_id,status FROM generation_artifacts WHERE artifact_id=?').get(reference.artifactId) as { run_id: string; attempt_id: string; status: string } | undefined
    if (!row || row.run_id !== run.runId || row.status === 'discarded' || Object.keys(reference).some(key => !['artifactId', 'revision', 'textHash'].includes(key))) throw new Error('CHARACTER_PROPOSAL_ARTIFACT_INVALID')
    const receipt = runs.receipt(row.attempt_id), artifact = receipt.artifact
    if (!artifact || reference.revision !== artifact.revision || reference.textHash !== artifact.textHash
      || !['settled', 'unknown'].includes(receipt.attempt.status) || receipt.result?.finishReason !== 'stop') throw new Error('CHARACTER_PROPOSAL_ARTIFACT_INVALID')
    return { artifactId: artifact.artifactId, text: artifact.text }
  })
  let items: Omit<CharacterProposalItem, 'resolution'>[]
  if (source.inputKind === 'architecture') {
    const manifest = artifacts.find(item => item.artifactId === source.manifestArtifactId)
    if (!manifest || run.binding.sourceManifest.operation !== 'character-architecture') throw new Error('CHARACTER_PROPOSAL_MANIFEST_INVALID')
    items = parseArchitectureCharacterProposal(
      { manifest, details: artifacts.filter(item => item !== manifest) },
      architectureDerivationVersion,
      architectureProposalWritingLanguage(db, run.binding.sourceManifest),
    )
  } else {
    if (source.manifestArtifactId || run.binding.sourceManifest.operation !== 'planning-material-character-extraction') throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
    const inputs = run.binding.sourceManifest.authorInputs as GenerationAuthorInput[]
    const materials = inputs.map((input, index) => {
      if (input.id !== `planning-material:${index}`) throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
      const material = JSON.parse(input.text) as { fileName: string; text: string }
      if (typeof material.fileName !== 'string' || typeof material.text !== 'string') throw new Error('CHARACTER_PROPOSAL_SOURCE_INVALID')
      return material
    })
    items = parsePlanningMaterialCharacterProposal({ artifacts, expectedSourceIds: characterProposalMaterialChunks(materials).map(item => item.sourceId) })
  }
  const model = run.binding.sourceManifest.modelReceipt as { modelRevision: string }
  const sourceHash = textHash(JSON.stringify([source, items]))
  return { items, sourceHash, provenance: { kind: 'generated', modelRevision: model.modelRevision,
    source: { projectId, epoch: source.handle.epoch, sourceId: run.runId, revision: 0, contentHash: sourceHash } } }
}
