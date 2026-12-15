import { ignoreFailure } from '../src/shared/ignore-failure'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { chunkText, generateEmbeddings } from './embedding'
import { normalizeEmbeddingOptions, type EmbeddingModel } from '../src/shared/embedding-options'
import type { ImportRunExecutionAuthority } from '../src/shared/import-run'
import { knowledgeDocumentRole, type KnowledgeMaterialRole } from '../src/shared/knowledge-document-role'
import type { PlanningImportConflict, PlanningReplacement } from '../src/shared/planning-import'
import { EmbeddingResponseValidationError } from './services/embedding-response-error'
import { hasRequiredApiKey } from '../src/shared/provider-presets'
import { connectionFailureCode } from '../src/shared/connection-failure'
import { proxyFailureCode } from './network-proxy'
import { knowledgeFailureCode } from './services/knowledge-base-failure'
import {
  LEGACY_VECTOR_MIGRATION_BLOCKED,
  LegacyVectorMigrationBlockedError,
} from './services/knowledge-base-migration-error'
import {
  addChunks,
  replaceDocumentChunks,
  removeDocument as removeDocFromStore,
  clearAll as clearKnowledgeStore,
  search as storeSearch,
  listDocuments as storeListDocuments,
  getStats as storeGetStats,
  getChunksWithoutVectors as storeGetChunksWithoutVectors,
  getEmbeddingProbe,
  getDocumentIntegrity,
  hashCanonicalChunkSet,
  planEmbeddingRebuild,
  planIncrementalEmbedding,
  appendPlannedEmbeddings,
  activatePlannedEmbeddingSpace,
  rebuildPlannedEmbeddingSpace,
  KNOWLEDGE_COPY_MARKER,
  knowledgeStoreSupportsCommits,
  readDocuments,
  knowledgeCopyIndexed,
  readKnowledgeCopy,
  writeKnowledgeCopy,
  type DocumentInfo,
  type EmbeddingSpaceIdentity,
  type EmbeddingVectors,
  type IncrementalEmbeddingPlan,
  type KnowledgeCorpusKind,
} from './vector-store'
import { getCurrentProjectPath, getProjectDb } from './database'
import { ImportRunRepository } from './repositories/import-run-repository'
import { assertRequiredExpectedProjectPath } from './utils/project-context'
import { getProjectDataRoot } from './services/project-data-locator'
import { withKnowledgeSourceGate } from './services/knowledge-source-gate'
import { rankPassages } from './rerank'
import type { RerankConfig } from '../src/shared/rerank-config'
import { RERANK_CANDIDATE_COUNT, WRITING_KNOWLEDGE_COUNT, type KnowledgeRanking, type KnowledgeRankingFallback } from '../src/shared/knowledge-ranking'
import type { GenerationKnowledgeSnapshotV1 } from '../src/shared/generation-knowledge'
import type { WireFailure } from '../src/shared/failure'

export { LEGACY_VECTOR_MIGRATION_BLOCKED, LegacyVectorMigrationBlockedError }

async function ensureMigration(projectPath: string): Promise<void> {
  const root = getProjectDataRoot(projectPath)
  if (['vectors.json', 'vectors.json.migration-journal.json'].some(name => fs.existsSync(path.join(root, name)))) {
    throw new LegacyVectorMigrationBlockedError(LEGACY_VECTOR_MIGRATION_BLOCKED)
  }
}

function knowledgeFailureDetails(error: unknown): { error: string; errorCode?: typeof LEGACY_VECTOR_MIGRATION_BLOCKED; failure?: WireFailure } {
  if (error instanceof LegacyVectorMigrationBlockedError) {
    return { error: error.code, errorCode: error.code, failure: { code: error.code } }
  }
  if (error instanceof EmbeddingResponseValidationError) {
    console.warn('[AI Novel KB] 检索模型响应无效:', error.message)
    return { error: error.code }
  }
  if (error instanceof TypeError && error.message === 'fetch failed') {
    return { error: proxyFailureCode(error) ?? connectionFailureCode(error) ?? 'EMBEDDING_CONNECTION_FAILED' }
  }
  return { error: knowledgeFailureCode(error) }
}

function embeddingSpaceFor(
  protocol: 'openai' | 'gemini',
  model: { baseUrl: string; modelName?: string },
): Required<EmbeddingSpaceIdentity> {
  return {
    modelFingerprint: `${protocol}|${model.baseUrl.trim().replace(/\/+$/, '')}|${model.modelName?.trim() || 'default'}`,
    distanceMetric: 'l2',
  }
}

export interface KnowledgeImportGuard {
  assertActive?: () => void
  signal?: AbortSignal
}

function assertStillWanted({ assertActive, signal }: KnowledgeImportGuard): void {
  signal?.throwIfAborted()
  assertActive?.()
}

function withImportGate<T>(projectPath: string, guard: KnowledgeImportGuard, write: () => Promise<T>): Promise<T> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => {
    assertStillWanted(guard)
    return write()
  })
}

async function embedImportedChunks(
  projectPath: string,
  chunks: string[],
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
  { assertActive, signal }: KnowledgeImportGuard = {},
): Promise<EmbeddingVectors | undefined> {
  if (!hasRequiredApiKey(model)) return undefined
  const embeddingSpace = embeddingSpaceFor(protocol, model)
  if ((await planIncrementalEmbedding(projectPath, embeddingSpace)).mode === 'text-only') return undefined
  try {
    const vectors = await generateEmbeddings(chunks, protocol, model, model.embeddingOptions?.batchSize, assertActive, signal)
    return { vectors, embeddingSpace }
  } catch (error) {
    assertStillWanted({ assertActive, signal })
    console.warn('[AI Novel KB] 资料没建上向量，只存文本:', error)
    return undefined
  }
}

function vectorsFitPlan({ vectors }: EmbeddingVectors, plan: IncrementalEmbeddingPlan): boolean {
  if (plan.mode === 'text-only') return false
  return plan.vectorDimension === undefined || plan.vectorDimension === vectors[0].length
}

async function addImportedChunks(
  projectPath: string,
  docId: string,
  fileName: string,
  chunks: string[],
  embedding: EmbeddingVectors | undefined,
  filePath: string | undefined,
  metadata: Parameters<typeof addChunks>[6],
): ReturnType<typeof addChunks> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const stillFits = embedding && vectorsFitPlan(embedding, await planIncrementalEmbedding(projectPath, embedding.embeddingSpace))
    return addChunks(projectPath, docId, fileName, chunks, stillFits ? embedding : undefined, filePath, metadata)
  })
}

export async function captureWritingKnowledgeSnapshot(query: string, projectPath: string,
  configuration: { protocol: 'openai' | 'gemini'; model: EmbeddingModel } | null, excludedDocumentIds: readonly string[] = [],
  rerankConfig: RerankConfig = { kind: 'none', reason: 'not-configured' }): Promise<GenerationKnowledgeSnapshotV1> {
  await ensureMigration(projectPath)
  let queryVector: number[] | undefined
  if (configuration && hasRequiredApiKey(configuration.model) && query.trim()) {
    queryVector = await ignoreFailure('Writing query embedding failed; using full-text search', async () => {
      const [vector] = await generateEmbeddings([query], configuration.protocol, configuration.model, configuration.model.embeddingOptions?.batchSize)
      return vector?.length ? vector : undefined
    })
  }
  const { captureGenerationKnowledge, recallGenerationKnowledgeCandidates, freezeGenerationKnowledge } = await import('./services/generation-knowledge-source')
  const { withKnowledgeSourceGate } = await import('./services/knowledge-source-gate')
  const projectStorageRoot = getProjectDataRoot(projectPath)
  const vector = queryVector && configuration ? { queryVector, embeddingSpace: embeddingSpaceFor(configuration.protocol, configuration.model) } : {}
  const read = <T>(search: (input: Parameters<typeof captureGenerationKnowledge>[0]) => Promise<T>, topK: number) =>
    withKnowledgeSourceGate(projectStorageRoot, async () => {
      try {
        return await search({ projectStorageRoot, query, topK, excludedDocumentIds, ...vector })
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'GENERATION_KNOWLEDGE_SPACE_NOT_MATCHED') throw error
        return search({ projectStorageRoot, query, topK, excludedDocumentIds })
      }
    })
  const withRanks = (snapshot: GenerationKnowledgeSnapshotV1, ranking: KnowledgeRanking): GenerationKnowledgeSnapshotV1 =>
    ({ ...snapshot, items: snapshot.items.map((item, index) => ({ ...item, rank: index + 1 })), ranking })
  const original = async (reason: KnowledgeRankingFallback) => {
    const snapshot = await read(captureGenerationKnowledge, WRITING_KNOWLEDGE_COUNT)
    return withRanks(snapshot, { method: 'original', candidateCount: snapshot.items.length, reason })
  }
  if (rerankConfig.kind === 'none') return original(rerankConfig.reason)
  const recalled = await read(recallGenerationKnowledgeCandidates, RERANK_CANDIDATE_COUNT)
  const { items, ranking } = await rankPassages(query, recalled.candidates, rerankConfig, WRITING_KNOWLEDGE_COUNT)
  const frozen = await withKnowledgeSourceGate(projectStorageRoot, () =>
    freezeGenerationKnowledge({ projectStorageRoot, query, topK: WRITING_KNOWLEDGE_COUNT, recalled, picks: items }))
  return frozen ? withRanks(frozen, ranking) : original('source-changed')
}

export async function searchKnowledge(
  query: string,
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
): Promise<Array<{ text: string; score: number; fileName: string }>> {
  await ensureMigration(projectPath)

  let queryVector: number[] | undefined
  if (hasRequiredApiKey(model) && query.trim()) {
    queryVector = await ignoreFailure('Knowledge search embedding failed; using full-text search', async () => {
      const [vec] = await generateEmbeddings([query], protocol, model, model.embeddingOptions?.batchSize)
      return vec && vec.length > 0 ? vec : undefined
    })
  }

  return storeSearch(
    projectPath,
    query,
    queryVector && { queryVector, embeddingSpace: embeddingSpaceFor(protocol, model) },
    topK,
    excludedCorpusKinds,
  )
}

export function listDocuments(projectPath: string) {
  return ensureMigration(projectPath).then(() => storeListDocuments(projectPath))
}

const copyHash = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex')

export async function readDocumentCopy(docId: string, projectPath: string): Promise<{
  available: boolean; content?: string; contentHash?: string; edited?: boolean; indexStatus: 'current' | 'stale' | 'unavailable'
}> {
  await ensureMigration(projectPath)
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const doc = (await storeListDocuments(projectPath)).find(item => item.id === docId)
    if (!doc?.filePath.startsWith(KNOWLEDGE_COPY_MARKER)) return { available: false, indexStatus: 'unavailable' }
    const copy = readKnowledgeCopy(getProjectDataRoot(projectPath), docId)
    if (!copy) return { available: false, indexStatus: 'unavailable' }
    return {
      available: true, content: copy.content, contentHash: copyHash(copy.content), edited: copy.edited,
      indexStatus: knowledgeCopyIndexed(copy) ? 'current' : 'stale',
    }
  })
}

export async function saveDocumentCopy(docId: string, content: string, expectedContentHash: string, projectPath: string): Promise<{ success: boolean; error?: string }> {
  if (typeof content !== 'string' || typeof expectedContentHash !== 'string') return { success: false, error: 'KNOWLEDGE_BASE_COPY_REQUEST_INVALID' }
  await ensureMigration(projectPath)
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const doc = (await storeListDocuments(projectPath)).find(item => item.id === docId)
    if (!doc?.filePath.startsWith(KNOWLEDGE_COPY_MARKER)) return { success: false, error: 'KNOWLEDGE_BASE_COPY_UNAVAILABLE' }
    const copy = readKnowledgeCopy(getProjectDataRoot(projectPath), docId)
    if (!copy) return { success: false, error: 'KNOWLEDGE_BASE_COPY_UNAVAILABLE' }
    if (copyHash(copy.content) !== expectedContentHash) return { success: false, error: 'KNOWLEDGE_BASE_COPY_CHANGED' }
    writeKnowledgeCopy(getProjectDataRoot(projectPath), docId, { ...copy, content, edited: true, indexDirty: true })
    return { success: true }
  })
}

export async function reindexDocumentCopy(docId: string, projectPath: string): Promise<{ success: boolean; docId?: string; chunkCount?: number; error?: string }> {
  await ensureMigration(projectPath)
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const doc = (await storeListDocuments(projectPath)).find(item => item.id === docId)
    if (!doc?.filePath.startsWith(KNOWLEDGE_COPY_MARKER)) return { success: false, error: 'KNOWLEDGE_BASE_COPY_UNAVAILABLE' }
    const copy = readKnowledgeCopy(getProjectDataRoot(projectPath), docId)
    if (!copy?.content.trim()) return { success: false, error: 'KNOWLEDGE_BASE_COPY_EMPTY' }
    const chunks = chunkText(copy.content, normalizeEmbeddingOptions(undefined).chunkSize, normalizeEmbeddingOptions(undefined).chunkOverlap)
    const result = await replaceDocumentChunks(projectPath, docId, chunks, copy)
    if (!result.success) return { success: false, error: result.error }
    return { success: true, docId, chunkCount: result.chunkCount }
  })
}

export async function removeDocument(docId: string, projectPath: string): Promise<boolean> {
  await ensureMigration(projectPath)
  return removeDocFromStore(projectPath, docId)
}

export async function clearKnowledgeBase(projectPath: string): Promise<boolean> {
  await ensureMigration(projectPath)
  return clearKnowledgeStore(projectPath)
}

export async function getKnowledgeStats(projectPath: string): Promise<{
  documentCount: number
  totalChunks: number
  vectorDimension: number
}> {
  await ensureMigration(projectPath)
  const stats = await storeGetStats(projectPath)
  return {
    documentCount: stats.documentCount,
    totalChunks: stats.totalChunks,
    vectorDimension: stats.vectorDimension,
  }
}

function parseChapterMetaFromFileName(fileName: string): { chapterNumber?: number; chapterTitle?: string } | undefined {
  const match = fileName.match(/^第(\d+)章\s+(.+?)\s+(正文|要点|蓝图)\.md$/)
  if (match) {
    return {
      chapterNumber: parseInt(match[1]),
      chapterTitle: match[2],
    }
  }
  return undefined
}

type KnowledgeImportResult = { success: boolean; docId?: string; chunkCount?: number; replaced?: string[]; error?: string; errorCode?: typeof LEGACY_VECTOR_MIGRATION_BLOCKED }

const importedChunks = (text: string, model: EmbeddingModel) => {
  const { chunkSize, chunkOverlap } = normalizeEmbeddingOptions(model.embeddingOptions)
  return chunkText(text, chunkSize, chunkOverlap)
}

async function importFailure(text: string, projectPath: string): Promise<KnowledgeImportResult | undefined> {
  if (!text.trim()) return { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' }
  await ensureMigration(projectPath)
  if (!knowledgeStoreSupportsCommits(projectPath)) return { success: false, error: 'KNOWLEDGE_BASE_VOLUME_UNSUPPORTED' }
  return undefined
}

async function writeImportedText(
  text: string,
  fileName: string,
  projectPath: string,
  chunks: string[],
  embedding: EmbeddingVectors | undefined,
  materialRole: KnowledgeMaterialRole,
  supersedes: (document: DocumentInfo) => boolean,
): Promise<KnowledgeImportResult> {
  const docId = randomUUID()
  writeKnowledgeCopy(getProjectDataRoot(projectPath), docId, {
    content: text, indexedHash: createHash('sha256').update(text).digest('hex'), edited: false, indexDirty: false,
  })
  const result = await addImportedChunks(projectPath, docId, fileName, chunks, embedding, `${KNOWLEDGE_COPY_MARKER}${docId}`,
    { ...parseChapterMetaFromFileName(fileName), corpusKind: 'project-knowledge', materialRole, supersedes })
  return result.success
    ? { success: true, docId, chunkCount: chunks.length, replaced: result.removed }
    : { success: false, error: result.error }
}

export async function importText(
  text: string,
  fileName: string,
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
  materialRole: KnowledgeMaterialRole,
  options: KnowledgeImportGuard & { supersedes?: (document: DocumentInfo) => boolean } = {},
): Promise<KnowledgeImportResult> {
  try {
    const failure = await importFailure(text, projectPath)
    if (failure) return failure
    const chunks = importedChunks(text, model)
    const embedding = await embedImportedChunks(projectPath, chunks, protocol, model, options)
    return await withImportGate(projectPath, options, () => writeImportedText(text, fileName, projectPath, chunks, embedding, materialRole, options.supersedes ?? (() => false)))
  } catch (error) {
    return { success: false, ...knowledgeFailureDetails(error) }
  }
}

function numberedFileName(fileName: string, number: number): string {
  const { name, ext } = path.parse(fileName)
  return `${name} (${number})${ext}`
}

function isNumberedCopyOf(candidate: string, fileName: string): boolean {
  const number = /\((\d+)\)$/.exec(path.parse(candidate).name)?.[1]
  return number !== undefined && candidate === numberedFileName(fileName, Number(number))
}

async function planningMaterialShelf(projectPath: string, linkedChapters: ReadonlyMap<string, number>) {
  const root = getProjectDataRoot(projectPath)
  const documents = (await readDocuments(projectPath))
    .filter(document => knowledgeDocumentRole(document, linkedChapters) === 'author-material')
  const readCopy = (document: DocumentInfo) => {
    try { return { copy: readKnowledgeCopy(root, document.id), readable: true } }
    catch (error) {
      console.warn('[AI Novel KB] 读不出资料副本，按内容不同处理:', error)
      return { copy: null, readable: false }
    }
  }
  const copies = (matches: (document: DocumentInfo) => boolean) => documents.filter(matches).map(document => {
    const { copy, readable } = readCopy(document)
    return { document, copy, readable, contentHash: copy ? copyHash(copy.content) : null }
  })
  const stored = (fileName: string, text: string) =>
    copies(document => document.fileName === fileName || isNumberedCopyOf(document.fileName, fileName)).find(({ copy }) => copy?.content === text)
  return { documents, copies, stored }
}

export async function planningImportConflicts(
  materials: ReadonlyArray<{ fileName: string; text: string }>,
  projectPath: string,
  linkedChapters: ReadonlyMap<string, number>,
): Promise<PlanningImportConflict[]> {
  await ensureMigration(projectPath)
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const shelf = await planningMaterialShelf(projectPath, linkedChapters)
    return [...new Set(materials.map(material => material.fileName))].flatMap(fileName => {
      const incoming = materials.filter(material => material.fileName === fileName)
      const indexWhere = (matches: (stored: ReturnType<typeof shelf.stored>) => boolean) =>
        materials.findIndex(material => material.fileName === fileName && matches(shelf.stored(fileName, material.text)))
      const added = indexWhere(stored => !stored)
      const materialIndex = added < 0 ? indexWhere(stored => stored?.document.fileName === fileName) : added
      const documents = shelf.copies(document => document.fileName === fileName)
        .filter(({ copy }) => !incoming.some(material => material.text === copy?.content))
        .map(({ document, copy, contentHash }) => ({ id: document.id, contentHash, importedAt: document.importedAt, edited: copy?.edited === true }))
      return materialIndex < 0 || documents.length === 0 ? [] : [{ materialIndex, fileName, documents }]
    })
  })
}

export async function importPlanningMaterial(
  text: string,
  fileName: string,
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
  linkedChapters: ReadonlyMap<string, number>,
  replaces: readonly PlanningReplacement[],
  guard: KnowledgeImportGuard = {},
): Promise<KnowledgeImportResult> {
  try {
    const failure = await importFailure(text, projectPath)
    if (failure) return failure
    const alreadyStored = await withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => (await planningMaterialShelf(projectPath, linkedChapters)).stored(fileName, text))
    const chunks = importedChunks(text, model)
    const embedding = alreadyStored ? undefined : await embedImportedChunks(projectPath, chunks, protocol, model, guard)
    return await withImportGate(projectPath, guard, async () => {
      const shelf = await planningMaterialShelf(projectPath, linkedChapters)
      const superseded = new Set(shelf.copies(document => replaces.some(({ id }) => id === document.id))
        .filter(({ document, readable, contentHash }) => readable && replaces.some(confirmed => confirmed.id === document.id && confirmed.contentHash === contentHash))
        .map(({ document }) => document.id))
      const same = shelf.stored(fileName, text)
      assertStillWanted(guard)
      if (same) {
        const { id, chunkCount } = same.document
        const kept = same.copy && knowledgeCopyIndexed(same.copy)
          ? { success: true, docId: id, chunkCount }
          : await reindexDocumentCopy(id, projectPath)
        if (!kept.success) return kept
        const replaced: string[] = []
        for (const old of superseded) if (old !== id && await removeDocFromStore(projectPath, old)) replaced.push(old)
        return { ...kept, replaced }
      }
      const taken = new Set(shelf.documents.filter(document => !superseded.has(document.id)).map(document => document.fileName))
      let freeName = fileName
      for (let number = 2; taken.has(freeName); number += 1) freeName = numberedFileName(fileName, number)
      return writeImportedText(text, freeName, projectPath, chunks, embedding, 'author-material', document => superseded.has(document.id))
    })
  } catch (error) {
    return { success: false, ...knowledgeFailureDetails(error) }
  }
}

type ReferenceImportResult = {
  success: boolean
  docId?: string
  chunkCount?: number
  idempotent?: boolean
  error?: string
  errorCode?: typeof LEGACY_VECTOR_MIGRATION_BLOCKED
}

interface ReferenceImportAuthorityRequest {
  runId: string
  executionAuthority: ImportRunExecutionAuthority
  chapterNumber: number
  stableKey: string
  content: string
}

interface ReferenceImportFlight {
  bindingHash: string
  authorities: ReferenceImportAuthorityRequest[]
  promise?: Promise<ReferenceImportResult>
}

const referenceImportFlights = new Map<string, ReferenceImportFlight>()

function referenceImportProjectIdentity(projectPath: string): string {
  const canonical = fs.realpathSync.native(projectPath)
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

function assertReferenceImportAuthority(request: ReferenceImportAuthorityRequest): void {
  const binding = ImportRunRepository.resolveReferenceImportAuthority(
    request.runId,
    request.executionAuthority,
    request.chapterNumber,
  )
  if (binding.stableKey !== request.stableKey || binding.content !== request.content) {
    throw new Error('KNOWLEDGE_BASE_REFERENCE_AUTHORITY_MISMATCH')
  }
}

function currentFlightAuthority(flight: ReferenceImportFlight): void {
  let lastError: unknown
  for (let index = flight.authorities.length - 1; index >= 0; index -= 1) {
    try {
      assertReferenceImportAuthority(flight.authorities[index])
      return
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error('KNOWLEDGE_BASE_REFERENCE_AUTHORITY_MISMATCH')
}

async function runReferenceImportSingleFlight(
  flightKey: string,
  bindingHash: string,
  authority: ReferenceImportAuthorityRequest,
  operation: (assertAuthority: () => void) => Promise<ReferenceImportResult>,
): Promise<ReferenceImportResult> {
  assertReferenceImportAuthority(authority)
  for (;;) {
    const active = referenceImportFlights.get(flightKey)
    if (active) {
      if (!active.promise) throw new Error('KNOWLEDGE_BASE_REFERENCE_FLIGHT_INVALID')
      if (active.bindingHash !== bindingHash) {
        await active.promise.catch(() => undefined)
        assertReferenceImportAuthority(authority)
        continue
      }
      if (!active.authorities.some(candidate => (
        candidate.runId === authority.runId
        && candidate.executionAuthority.owner === authority.executionAuthority.owner
        && candidate.executionAuthority.epoch === authority.executionAuthority.epoch
      ))) active.authorities.push(authority)
      return active.promise
    }

    const flight: ReferenceImportFlight = { bindingHash, authorities: [authority] }
    const promise = Promise.resolve().then(() => operation(() => currentFlightAuthority(flight)))
    flight.promise = promise
    referenceImportFlights.set(flightKey, flight)
    try {
      return await promise
    } finally {
      if (referenceImportFlights.get(flightKey) === flight) {
        referenceImportFlights.delete(flightKey)
      }
    }
  }
}

async function performReferenceTextImport(
  text: string,
  fileName: string,
  stableKey: string,
  documentId: string,
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
  assertAuthority: () => void,
): Promise<ReferenceImportResult> {
  try {
    if (!text.trim()) return { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' }
    assertAuthority()
    await ensureMigration(projectPath)
    if (!knowledgeStoreSupportsCommits(projectPath)) return { success: false, error: 'KNOWLEDGE_BASE_VOLUME_UNSUPPORTED' }
    assertAuthority()
    const projectDb = getProjectDb()
    if (!projectDb) return { success: false, error: 'PROJECT_NOT_OPEN' }
    const chunks = importedChunks(text, model)
    const contentHash = createHash('sha256').update(text, 'utf8').digest('hex')
    const chunkSetHash = hashCanonicalChunkSet(chunks)
    const keyHash = createHash('sha256').update(stableKey, 'utf8').digest('hex')

    const receipt = projectDb.prepare(`
      SELECT document_id, idempotency_key_hash, content_hash, chunk_set_hash,
             expected_chunk_count, corpus_kind, state
      FROM import_reference_documents
      WHERE document_id = ? OR idempotency_key_hash = ?
    `).get(documentId, keyHash) as {
      document_id: string
      idempotency_key_hash: string
      content_hash: string
      chunk_set_hash: string
      expected_chunk_count: number
      corpus_kind: string
      state: 'prepared' | 'committed'
    } | undefined
    if (receipt && (
      receipt.document_id !== documentId
      || receipt.idempotency_key_hash !== keyHash
      || receipt.content_hash !== contentHash
      || receipt.chunk_set_hash !== chunkSetHash
      || receipt.expected_chunk_count !== chunks.length
      || receipt.corpus_kind !== 'reference'
    )) return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_RECEIPT_CONFLICT' }
    if (!receipt) {
      assertAuthority()
      projectDb.prepare(`
        INSERT INTO import_reference_documents (
          document_id, idempotency_key_hash, content_hash, chunk_set_hash,
          expected_chunk_count, corpus_kind, state
        ) VALUES (?, ?, ?, ?, ?, 'reference', 'prepared')
      `).run(documentId, keyHash, contentHash, chunkSetHash, chunks.length)
    }

    const existingIntegrity = await getDocumentIntegrity(projectPath, documentId)
    assertAuthority()
    if (
      existingIntegrity?.complete
      && existingIntegrity.corpusKind === 'reference'
      && existingIntegrity.chunkCount === chunks.length
      && existingIntegrity.chunkSetHash === chunkSetHash
    ) {
      assertAuthority()
      projectDb.prepare(`
        UPDATE import_reference_documents
        SET state = 'committed', updated_at = datetime('now')
        WHERE document_id = ?
      `).run(documentId)
      return { success: true, docId: documentId, chunkCount: chunks.length, idempotent: true }
    }
    if (existingIntegrity && !await removeDocFromStore(projectPath, documentId)) {
      return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_CLEANUP_FAILED' }
    }
    assertAuthority()
    projectDb.prepare(`
      UPDATE import_reference_documents
      SET state = 'prepared', updated_at = datetime('now')
      WHERE document_id = ?
    `).run(documentId)

    const guard = { assertActive: assertAuthority }
    const embedding = await embedImportedChunks(projectPath, chunks, protocol, model, guard)
    const result = await withImportGate(projectPath, guard, () => addImportedChunks(projectPath, documentId, fileName, chunks, embedding, undefined,
      { ...parseChapterMetaFromFileName(fileName), corpusKind: 'reference' }))
    if (!result.success) return { success: false, error: result.error }
    try {
      assertAuthority()
    } catch (error) {
      await removeDocFromStore(projectPath, documentId)
      throw error
    }
    const committedIntegrity = await getDocumentIntegrity(projectPath, documentId)
    try {
      assertAuthority()
    } catch (error) {
      await removeDocFromStore(projectPath, documentId)
      throw error
    }
    if (
      !committedIntegrity?.complete
      || committedIntegrity.corpusKind !== 'reference'
      || committedIntegrity.chunkCount !== chunks.length
      || committedIntegrity.chunkSetHash !== chunkSetHash
    ) {
      await removeDocFromStore(projectPath, documentId)
      return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_VERIFY_FAILED' }
    }
    assertAuthority()
    projectDb.prepare(`
      UPDATE import_reference_documents
      SET state = 'committed', updated_at = datetime('now')
      WHERE document_id = ?
    `).run(documentId)
    return { success: true, docId: documentId, chunkCount: chunks.length, idempotent: false }
  } catch (error) {
    return { success: false, ...knowledgeFailureDetails(error) }
  }
}

export async function importReferenceText(
  text: string,
  fileName: string,
  stableImportKey: string,
  chapterNumber: number,
  runId: string,
  executionAuthority: ImportRunExecutionAuthority,
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
): Promise<ReferenceImportResult> {
  const stableKey = stableImportKey.trim()
  if (!stableKey || stableKey.length > 512 || !/^[\w:.-]+$/u.test(stableKey)) {
    return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_KEY_INVALID' }
  }
  const documentId = createHash('sha256').update(`reference-import:${stableKey}`, 'utf8').digest('hex')
  const authority = { runId, executionAuthority, chapterNumber, stableKey, content: text }
  try {
    const embeddingOptions = normalizeEmbeddingOptions(model.embeddingOptions)
    const bindingHash = createHash('sha256').update(JSON.stringify({
      contentHash: createHash('sha256').update(text, 'utf8').digest('hex'),
      protocol,
      baseUrl: model.baseUrl,
      modelName: model.modelName ?? '',
      embeddingOptions,
    })).digest('hex')
    const flightKey = `${referenceImportProjectIdentity(projectPath)}\0${documentId}`
    return await runReferenceImportSingleFlight(
      flightKey,
      bindingHash,
      authority,
      assertAuthority => {
        const assertCurrentAuthority = () => {
          assertRequiredExpectedProjectPath(getCurrentProjectPath(), projectPath)
          assertAuthority()
        }
        return performReferenceTextImport(
          text,
          fileName,
          stableKey,
          documentId,
          projectPath,
          protocol,
          model,
          assertCurrentAuthority,
        )
      },
    )
  } catch (error) {
    return { success: false, ...knowledgeFailureDetails(error) }
  }
}

export async function getVectorlessCount(
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
): Promise<{ count: number }> {
  await ensureMigration(projectPath)
  return storeGetChunksWithoutVectors(projectPath, embeddingSpaceFor(protocol, model))
}

export async function backfillVectors(
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
): Promise<{
  success: boolean
  processed: number
  failed: number
  error?: string
  errorCode?: typeof LEGACY_VECTOR_MIGRATION_BLOCKED
}> {
  let pending = 0
  try {
    await ensureMigration(projectPath)
    if (!hasRequiredApiKey(model) || !model.baseUrl.trim()) {
      return { success: false, processed: 0, failed: 0, error: 'EMBEDDING_MODEL_NOT_CONFIGURED' }
    }
    const space = embeddingSpaceFor(protocol, model)
    const probe = await getEmbeddingProbe(projectPath, space)
    if (!probe) return { success: true, processed: 0, failed: 0 }
    pending = probe.missing

    const probeVectors = await generateEmbeddings(
      [probe.chunk.text],
      protocol,
      model,
      model.embeddingOptions?.batchSize,
    )
    if (probeVectors.length !== 1) {
      return { success: false, processed: 0, failed: pending, error: 'EMBEDDING_RESPONSE_INVALID' }
    }
    const planned = await planEmbeddingRebuild(projectPath, space, probeVectors[0])
    if (!planned.success) {
      return { success: false, processed: 0, failed: pending, error: planned.error }
    }

    const { plan } = planned
    if (plan.mode === 'up-to-date') {
      return { success: true, processed: 0, failed: 0 }
    }
    if (plan.mode === 'activate') {
      const activated = await activatePlannedEmbeddingSpace(projectPath, plan)
      return activated.success
        ? { success: true, processed: 0, failed: 0 }
        : { success: false, processed: 0, failed: 0, error: activated.error }
    }

    pending = plan.chunks.length
    const vectorsById = new Map<string, number[]>()
    const probeTarget = plan.chunks.find(chunk => chunk.id === probe.chunk.id)
    if (probeTarget) vectorsById.set(probeTarget.id, probeVectors[0])
    const remaining = plan.chunks.filter(chunk => !vectorsById.has(chunk.id))
    if (remaining.length > 0) {
      const vectors = await generateEmbeddings(
        remaining.map(chunk => chunk.text),
        protocol,
        model,
        model.embeddingOptions?.batchSize,
      )
      if (vectors.length !== remaining.length) {
        return { success: false, processed: 0, failed: pending, error: 'EMBEDDING_RESPONSE_INVALID' }
      }
      for (const [index, vector] of vectors.entries()) vectorsById.set(remaining[index].id, vector)
    }

    const updates = plan.chunks.map(chunk => ({ id: chunk.id, vector: vectorsById.get(chunk.id)! }))
    const result = plan.mode === 'append'
      ? await appendPlannedEmbeddings(projectPath, plan, updates)
      : { stillMissing: 0, ...await rebuildPlannedEmbeddingSpace(projectPath, plan, updates) }
    if (!result.success) {
      return { success: false, processed: 0, failed: pending, error: result.error }
    }
    return { success: true, processed: result.count, failed: result.stillMissing ?? 0 }
  } catch (error) {
    console.error('[AI Novel KB] 向量回填异常:', error)
    return {
      success: false,
      processed: 0,
      failed: pending,
      ...knowledgeFailureDetails(error),
    }
  }
}

export async function searchKnowledgeFTS(
  query: string,
  projectPath: string,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
): Promise<Array<{ text: string; score: number; fileName: string }>> {
  await ensureMigration(projectPath)
  return storeSearch(projectPath, query, undefined, topK, excludedCorpusKinds)
}
