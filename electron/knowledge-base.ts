import { ignoreFailure } from '../src/shared/ignore-failure'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { chunkText, generateEmbeddings } from './embedding'
import { embeddingBatchSize, normalizeEmbeddingOptions, type EmbeddingModel } from '../src/shared/embedding-options'
import type { ImportRunExecutionAuthority } from '../src/shared/import-run'
import { knowledgeDocumentRole, type KnowledgeMaterialRole } from '../src/shared/knowledge-document-role'
import type { PlanningImportConflict, PlanningReplacement } from '../src/shared/planning-import'
import { rebuildEmbeddings } from './embedding-rebuild'
import { EmbeddingRequestError, EmbeddingResponseValidationError } from './services/embedding-response-error'
import { knowledgeFillRunning, runKnowledgeFill } from './services/knowledge-fill'
import { knowledgeRebuildRunning, knowledgeRebuildSettled, runKnowledgeRebuild, stopKnowledgeRebuild, type KnowledgeRebuildResult } from './services/knowledge-rebuild'
import type { KnowledgeCopyView } from '../src/shared/ipc-channels'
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
  documentChunksToFill,
  documentChunksWithoutVectors,
  replaceDocumentChunks,
  removeDocument as removeDocFromStore,
  clearAll as clearKnowledgeStore,
  search as storeSearch,
  listDocuments as storeListDocuments,
  getStats as storeGetStats,
  getChunksWithoutVectors as storeGetChunksWithoutVectors,
  getDocumentIntegrity,
  hashCanonicalChunkSet,
  planIncrementalEmbedding,
  KNOWLEDGE_COPY_MARKER,
  knowledgeStoreSupportsCommits,
  readDocuments,
  knowledgeCopyIndexed,
  readKnowledgeCopy,
  staleCopyDocuments,
  storeRebuiltVectors,
  tidyRebuiltVectors,
  usableVectors,
  writeKnowledgeCopy,
  type KnowledgeCopy,
  type DocumentInfo,
  type EmbeddingSpaceIdentity,
  type EmbeddingVectors,
  type KnownEmbeddingSpace,
  type IncrementalEmbeddingPlan,
  type KnowledgeCorpusKind,
  type SearchResult,
  type UnindexedChunks,
} from './vector-store'
import { getCurrentProjectPath, getProjectDb } from './database'
import { ImportRunRepository } from './repositories/import-run-repository'
import { assertRequiredExpectedProjectPath } from './utils/project-context'
import { getProjectDataRoot } from './services/project-data-locator'
import { withKnowledgeSourceGate } from './services/knowledge-source-gate'
import { rankPassages } from './rerank'
import type { RerankConfig } from '../src/shared/rerank-config'
import { RERANK_CANDIDATE_COUNT, type KnowledgeRanking, type KnowledgeRankingFallback } from '../src/shared/knowledge-ranking'
import type { GenerationKnowledgeSnapshotV2 } from '../src/shared/generation-knowledge'
import { knowledgeQueryText, type KnowledgeQuery } from '../src/shared/knowledge-query'
import type { KnowledgeSearch } from './services/generation-knowledge-source'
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
  if (error instanceof EmbeddingRequestError && error.refusal) return { error: error.refusal }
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

type ConfiguredEmbedding = { protocol: 'openai' | 'gemini'; model: EmbeddingModel } | null

export interface KnowledgeImportGuard {
  assertActive?: () => void
  signal?: AbortSignal
  configured?: () => ConfiguredEmbedding
}

function stillConfigured(configured: () => ConfiguredEmbedding, { modelFingerprint }: KnownEmbeddingSpace): EmbeddingModel {
  const now = configured()
  if (!now || embeddingSpaceFor(now.protocol, now.model).modelFingerprint !== modelFingerprint) throw new Error('EMBEDDING_SPACE_CHANGED')
  return now.model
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

export interface KnowledgeRequest {
  projectPath: string
  purpose: { kind: GenerationKnowledgeSnapshotV2['purpose']; chapterNumber: number }
  query: KnowledgeQuery
  linkedChapters: ReadonlyMap<string, number>
  embedding: { protocol: 'openai' | 'gemini'; model: EmbeddingModel } | null
  rerank: RerankConfig
}

export async function captureKnowledge({ projectPath, purpose, query, linkedChapters, embedding, rerank }: KnowledgeRequest): Promise<GenerationKnowledgeSnapshotV2> {
  await ensureMigration(projectPath)
  const queryText = knowledgeQueryText(query)
  let queryVector: number[] | undefined
  if (embedding && hasRequiredApiKey(embedding.model) && queryText.trim()) {
    queryVector = await ignoreFailure('Writing query embedding failed; using full-text search', async () => {
      const [vector] = await generateEmbeddings([queryText], embedding.protocol, embedding.model, embedding.model.embeddingOptions?.batchSize)
      return vector?.length ? vector : undefined
    })
  }
  const { captureKnowledgePassages, recallKnowledgeCandidates, freezeKnowledgeCandidates } = await import('./services/generation-knowledge-source')
  const projectStorageRoot = getProjectDataRoot(projectPath)
  const search: KnowledgeSearch = {
    projectStorageRoot, query, chapterNumber: purpose.chapterNumber, linkedChapters,
    lanes: purpose.kind === 'chapter-draft' ? ['author', 'history'] : ['author'],
    ...(queryVector && embedding ? { vector: { queryVector, embeddingSpace: embeddingSpaceFor(embedding.protocol, embedding.model) } } : {}),
  }
  const snapshot = (captured: Pick<GenerationKnowledgeSnapshotV2, 'lanes' | 'passages'>, ranking: KnowledgeRanking): GenerationKnowledgeSnapshotV2 =>
    ({ version: 2, purpose: purpose.kind, chapterNumber: purpose.chapterNumber, query, outcome: { kind: 'searched' }, ...captured, ranking })
  const original = async (reason: KnowledgeRankingFallback) => {
    const captured = await withKnowledgeSourceGate(projectStorageRoot, () => captureKnowledgePassages(search))
    return snapshot(captured, { method: 'original', candidateCount: captured.passages.length, reason })
  }
  if (rerank.kind === 'none') return original(rerank.reason)
  const recalled = await withKnowledgeSourceGate(projectStorageRoot, () => recallKnowledgeCandidates(search))
  const { items, ranking } = await rankPassages(queryText, recalled.flatMap(lane => lane.candidates), rerank, RERANK_CANDIDATE_COUNT)
  const frozen = await withKnowledgeSourceGate(projectStorageRoot, () => freezeKnowledgeCandidates(projectStorageRoot, recalled, items))
  return frozen ? snapshot(frozen, ranking) : original('source-changed')
}

export async function searchKnowledge(
  query: string,
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
): Promise<SearchResult[]> {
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

export async function listDocuments(projectPath: string): Promise<DocumentInfo[]> {
  await ensureMigration(projectPath)
  const importOrder = ({ importedAt, fileName }: DocumentInfo) => `${importedAt} ${fileName}`
  return (await storeListDocuments(projectPath)).sort((left, right) => importOrder(left) < importOrder(right) ? -1 : 1)
}

const COPIES_PER_GATE = 200

export async function listStaleDocuments(projectPath: string): Promise<string[]> {
  const projectStorageRoot = getProjectDataRoot(projectPath)
  const documents = await listDocuments(projectPath)
  const stale: string[] = []
  for (let start = 0; start < documents.length; start += COPIES_PER_GATE) {
    const found = await withKnowledgeSourceGate(projectStorageRoot, () => staleCopyDocuments(projectStorageRoot, documents.slice(start, start + COPIES_PER_GATE)))
    stale.push(...found.map(({ id }) => id))
  }
  return stale
}

const copyHash = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex')

const copyView = (copy: KnowledgeCopy): KnowledgeCopyView => ({
  available: true, content: copy.content, contentHash: copyHash(copy.content), edited: copy.edited,
  indexStatus: knowledgeCopyIndexed(copy) ? 'current' : 'stale',
})

async function storedCopy(docId: string, projectPath: string): Promise<KnowledgeCopy | null> {
  const doc = (await storeListDocuments(projectPath)).find(item => item.id === docId)
  return doc?.filePath.startsWith(KNOWLEDGE_COPY_MARKER) ? readKnowledgeCopy(getProjectDataRoot(projectPath), docId) : null
}

export async function readDocumentCopy(docId: string, projectPath: string): Promise<KnowledgeCopyView> {
  await ensureMigration(projectPath)
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const copy = await storedCopy(docId, projectPath)
    return copy ? copyView(copy) : { available: false, indexStatus: 'unavailable' }
  })
}

export async function saveDocumentCopy(docId: string, content: string, expectedContentHash: string, projectPath: string, model: EmbeddingModel,
): Promise<{ success: boolean; error?: string; copy?: KnowledgeCopyView; searchError?: string }> {
  if (typeof content !== 'string' || typeof expectedContentHash !== 'string') return { success: false, error: 'KNOWLEDGE_BASE_COPY_REQUEST_INVALID' }
  await ensureMigration(projectPath)
  const projectStorageRoot = getProjectDataRoot(projectPath)
  return withKnowledgeSourceGate(projectStorageRoot, async () => {
    const copy = await storedCopy(docId, projectPath)
    if (!copy) return { success: false, error: 'KNOWLEDGE_BASE_COPY_UNAVAILABLE' }
    if (copyHash(copy.content) !== expectedContentHash) return { success: false, error: 'KNOWLEDGE_BASE_COPY_CHANGED' }
    const saved = copy.content === content ? copy : { ...copy, content, edited: true, indexDirty: true }
    if (saved !== copy) writeKnowledgeCopy(projectStorageRoot, docId, saved)
    const { error: searchError } = knowledgeCopyIndexed(saved) ? {} : await indexDocumentCopy(docId, saved, projectPath, model)
    return { success: true, copy: { ...copyView(saved), indexStatus: searchError ? 'stale' : 'current' }, ...(searchError ? { searchError } : {}) }
  })
}

function indexDocumentCopy(docId: string, copy: KnowledgeCopy, projectPath: string, model: EmbeddingModel): ReturnType<typeof replaceDocumentChunks> {
  if (!copy.content.trim()) return Promise.resolve({ success: false, chunkCount: 0, error: 'KNOWLEDGE_BASE_COPY_EMPTY' })
  return replaceDocumentChunks(projectPath, docId, importedChunks(copy.content, model), copy)
}

export async function fillDocumentVectors(
  docId: string,
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
  guard: KnowledgeImportGuard = {},
): Promise<void> {
  if (!hasRequiredApiKey(model) || !model.baseUrl.trim()) return
  await ensureMigration(projectPath)
  const embeddingSpace = embeddingSpaceFor(protocol, model)
  await runKnowledgeFill(projectPath, async stopped => {
    const signal = guard.signal ? AbortSignal.any([stopped, guard.signal]) : stopped
    const currentModel = () => {
      guard.assertActive?.()
      return guard.configured ? stillConfigured(guard.configured, embeddingSpace) : model
    }
    const active = { assertActive: currentModel, signal }
    await knowledgeRebuildSettled(projectPath)
    const missing = await withImportGate(projectPath, active, () => documentChunksWithoutVectors(projectPath, docId, embeddingSpace))
    if (!missing || missing.ids.length === 0) return
    const { space, ids } = missing
    while (ids.length > 0) {
      const batch = await withImportGate(projectPath, active, () =>
        documentChunksToFill(projectPath, docId, embeddingSpace, ids.splice(0, embeddingBatchSize(protocol, currentModel().embeddingOptions?.batchSize))))
      if (batch.length === 0) return
      const texts = batch.map(({ text }) => text)
      const current = currentModel()
      const vectors = usableVectors(texts, await generateEmbeddings(texts, protocol, current, current.embeddingOptions?.batchSize, currentModel, signal), space.vectorDimension)
      await withImportGate(projectPath, active, () => storeRebuiltVectors(projectPath, space, batch.map(({ id }, index) => ({ id, vector: vectors[index] }))))
    }
    await withImportGate(projectPath, active, () => tidyRebuiltVectors(projectPath, space.tableName))
  })
}

export async function removeDocument(docId: string, projectPath: string): Promise<boolean> {
  await ensureMigration(projectPath)
  return removeDocFromStore(projectPath, docId)
}

export async function clearKnowledgeBase(projectPath: string): Promise<boolean> {
  await ensureMigration(projectPath)
  await stopKnowledgeRebuild(projectPath)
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
    let refreshed: string | undefined
    const result = await withImportGate(projectPath, guard, async (): Promise<KnowledgeImportResult> => {
      const shelf = await planningMaterialShelf(projectPath, linkedChapters)
      const superseded = new Set(shelf.copies(document => replaces.some(({ id }) => id === document.id))
        .filter(({ document, readable, contentHash }) => readable && replaces.some(confirmed => confirmed.id === document.id && confirmed.contentHash === contentHash))
        .map(({ document }) => document.id))
      const same = shelf.stored(fileName, text)
      assertStillWanted(guard)
      if (same) {
        const { document: { id, chunkCount }, copy } = same
        let kept = chunkCount
        if (copy && !knowledgeCopyIndexed(copy)) {
          const indexed = await indexDocumentCopy(id, copy, projectPath, model)
          if (!indexed.success) return { success: false, error: indexed.error }
          kept = indexed.chunkCount
          refreshed = id
        }
        const replaced: string[] = []
        for (const old of superseded) if (old !== id && await removeDocFromStore(projectPath, old)) replaced.push(old)
        return { success: true, docId: id, chunkCount: kept, replaced }
      }
      const taken = new Set(shelf.documents.filter(document => !superseded.has(document.id)).map(document => document.fileName))
      let freeName = fileName
      for (let number = 2; taken.has(freeName); number += 1) freeName = numberedFileName(fileName, number)
      return writeImportedText(text, freeName, projectPath, chunks, embedding, 'author-material', document => superseded.has(document.id))
    })
    if (refreshed) {
      const queued = knowledgeRebuildRunning(projectPath) || knowledgeFillRunning(projectPath)
      const docId = refreshed
      const filling = ignoreFailure('资料已导入，有几段还没算好向量', () => fillDocumentVectors(docId, projectPath, protocol, model, guard))
      if (!queued) await filling
    }
    return result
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
): Promise<UnindexedChunks> {
  await ensureMigration(projectPath)
  return storeGetChunksWithoutVectors(projectPath, embeddingSpaceFor(protocol, model))
}

export async function backfillVectors(
  projectPath: string,
  protocol: 'openai' | 'gemini',
  model: EmbeddingModel,
  configured: () => ConfiguredEmbedding = () => ({ protocol, model }),
): Promise<KnowledgeRebuildResult> {
  if (!hasRequiredApiKey(model) || !model.baseUrl.trim()) {
    return { success: false, processed: 0, failed: 0, error: 'EMBEDDING_MODEL_NOT_CONFIGURED' }
  }
  const space = embeddingSpaceFor(protocol, model)
  const currentModel = () => stillConfigured(configured, space)
  return runKnowledgeRebuild(projectPath, space.modelFingerprint, async job => {
    try {
      await ensureMigration(projectPath)
      await rebuildEmbeddings({ projectPath, space, protocol, currentModel }, job)
      return { success: true, processed: job.stored, failed: 0 }
    } catch (error) {
      const kept = { processed: job.stored, failed: job.missing }
      if (job.stopped) return { success: true, stopped: true, ...kept }
      console.error('[AI Novel KB] 重建检索索引没有做完:', error)
      return { success: false, ...kept, ...knowledgeFailureDetails(error) }
    }
  })
}

export async function searchKnowledgeFTS(
  query: string,
  projectPath: string,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
): Promise<SearchResult[]> {
  await ensureMigration(projectPath)
  return storeSearch(projectPath, query, undefined, topK, excludedCorpusKinds)
}
