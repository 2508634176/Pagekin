import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Connection, Table } from '@lancedb/lancedb'
import type { EmbeddingSpaceIdentity, KnowledgeCorpusKind } from '../vector-store'
import { currentCopyHits, staleCopyDocuments, tableSupportsField, withoutDocuments } from '../vector-store'

import { firstOfEach, fullTextFilter, fullTextTerms, rankFullText } from '../../src/shared/full-text-search'
import { fuseRecall } from '../../src/shared/knowledge-recall'
import type { GenerationKnowledgeItem, GenerationKnowledgeSnapshot, GenerationKnowledgeSnapshotV1, GenerationKnowledgeSnapshotV2 } from '../../src/shared/generation-knowledge'
import { isKnowledgeMaterialRole, type KnowledgeMaterialRole, type KnowledgeRoleEvidence } from '../../src/shared/knowledge-document-role'
export type { GenerationKnowledgeItem, GenerationKnowledgeSnapshot } from '../../src/shared/generation-knowledge'

type Row = Record<string, unknown>
const fail = (code: string): never => { throw new Error(`GENERATION_KNOWLEDGE_${code}`) }
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const quote = (text: string) => `'${text.replace(/'/g, "''")}'`
const string = (value: unknown): string => typeof value === 'string' && value.length > 0 ? value : fail('INVALID_ROW')
const integer = (value: unknown): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fail('INVALID_ROW')
const corpus = (value: unknown): KnowledgeCorpusKind => value === undefined ? 'unknown'
  : value === 'reference' || value === 'project-knowledge' || value === 'unknown' ? value : fail('INVALID_CORPUS')
function physicalDirectory(directory: string): void {
  const stat = fs.lstatSync(directory)
  const normalize = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
  if (!stat.isDirectory() || stat.isSymbolicLink() || normalize(fs.realpathSync.native(directory)) !== normalize(directory)) fail('UNSAFE_ROOT')
}
function registryBytes(root: string): string | null {
  const file = path.join(root, 'embedding-spaces.json')
  if (!fs.existsSync(file)) return null
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('UNSAFE_REGISTRY')
  return fs.readFileSync(file, 'utf8')
}
interface Reader {
  root: string
  state: GenerationKnowledgeSnapshotV1['storageState']; canonicalRevision: number | null; documentsRevision: number | null
  chunks?: Table; documents?: Table; connection?: Connection; names: string[]
  pin(table: Table): Promise<void>
}
async function readStable<T>(root: string, read: (reader: Reader) => Promise<T>): Promise<T> {
  if (!path.isAbsolute(root)) fail('ABSOLUTE_ROOT_REQUIRED')
  const directory = path.join(root, 'lancedb')
  let connection: Connection | undefined
  const pinned: { table: Table; version: number }[] = []
  try {
    physicalDirectory(root)
    const registry = registryBytes(root)
    if (fs.existsSync(path.join(root, 'vectors.json')) || fs.existsSync(path.join(root, 'vectors.json.migration-journal.json'))) fail('LEGACY_PENDING')
    const reader: Reader = { root, state: 'absent', canonicalRevision: null, documentsRevision: null, names: [], async pin(table) {
      const entry = { table, version: 0 }; pinned.push(entry)
      entry.version = integer(await table.version())
      await table.checkout(entry.version)
    } }
    if (fs.existsSync(directory)) {
      physicalDirectory(directory)
      const { openLanceDatabase } = await import('../lance-database')
      connection = await openLanceDatabase(directory)
      reader.connection = connection
      reader.names = await connection.tableNames()
      const hasChunks = reader.names.includes('chunks'), hasDocuments = reader.names.includes('documents')
      if (hasChunks !== hasDocuments) fail('INCOMPLETE_TABLES')
      reader.state = hasChunks ? 'present' : 'empty'
      if (hasChunks) {
        reader.chunks = await connection.openTable('chunks'); await reader.pin(reader.chunks)
        reader.documents = await connection.openTable('documents'); await reader.pin(reader.documents)
        reader.canonicalRevision = pinned[0].version; reader.documentsRevision = pinned[1].version
      }
    }
    const result = await read(reader)
    for (const { table, version } of pinned) {
      await table.checkoutLatest()
      if (await table.version() !== version) fail('CHANGED_DURING_READ')
    }
    if (registryBytes(root) !== registry) fail('CHANGED_DURING_READ')
    if (connection) {
      if (!isDeepStrictEqual((await connection.tableNames()).sort(), [...reader.names].sort())) fail('CHANGED_DURING_READ')
    } else if (fs.existsSync(directory)) fail('CHANGED_DURING_READ')
    return result
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('GENERATION_KNOWLEDGE_')) throw error
    return fail('READ_FAILED')
  } finally {
    for (const { table } of pinned.reverse()) table.close()
    connection?.close()
  }
}
interface SourceDocument { kind: KnowledgeCorpusKind; materialRole: KnowledgeMaterialRole | null; fileName: string; ordered: Row[]; chunkSetHash: string }
type SourceDocuments = (documentId: string) => Promise<SourceDocument | 'stale' | 'incomplete'>
async function rowsBy(table: Table, column: 'id' | 'docId', values: readonly unknown[]): Promise<Map<string, Row[]>> {
  const found = new Map<string, Row[]>(values.filter(value => typeof value === 'string').map(value => [value, []]))
  if (found.size) {
    for (const row of await table.query().where(`\`${column}\` IN (${[...found.keys()].map(quote).join(', ')})`).toArray()) found.get(row[column])!.push(row)
  }
  return found
}
async function sourceDocuments(reader: Reader, documentIds: readonly unknown[]): Promise<SourceDocuments> {
  const [documents, chunks] = await Promise.all([rowsBy(reader.documents!, 'id', documentIds), rowsBy(reader.chunks!, 'docId', documentIds)])
  const read = new Map<string, SourceDocument | 'incomplete'>()
  return async documentId => {
    const docs = documents.get(documentId)!
    if (docs.length === 1 && (await staleCopyDocuments(reader.root, docs.map(doc => ({ id: doc.id, filePath: doc.filePath })))).length) return 'stale'
    const document = read.get(documentId) ?? sourceDocument(docs, chunks.get(documentId)!)
    read.set(documentId, document)
    return document
  }
}
function sourceDocument(docs: Row[], chunks: Row[]): SourceDocument | 'incomplete' {
  const ordered = chunks.sort((a, b) => integer(a.chunkIndex) - integer(b.chunkIndex))
  if (docs.length !== 1 || !ordered.length || integer(docs[0].chunkCount) !== ordered.length) return 'incomplete'
  const fileName = string(docs[0].fileName), kind = corpus(docs[0].corpusKind)
  if (new Set(ordered.map(item => string(item.id))).size !== ordered.length
    || ordered.some((item, index) => integer(item.chunkIndex) !== index || integer(item.totalChunks) !== ordered.length
      || corpus(item.corpusKind) !== kind || string(item.fileName) !== fileName || typeof item.text !== 'string')) return 'incomplete'
  const materialRole = isKnowledgeMaterialRole(docs[0].materialRole) ? docs[0].materialRole : null
  return { kind, materialRole, fileName, ordered, chunkSetHash: hash(JSON.stringify(ordered.map(item => item.text))) }
}
async function sourceItem(reader: Reader, documents: SourceDocuments, row: Row, score: number): Promise<GenerationKnowledgeItem> {
  const chunkId = string(row.id), documentId = string(row.docId), text = string(row.text), fileName = string(row.fileName)
  const chunkIndex = integer(row.chunkIndex), kind = corpus(row.corpusKind)
  if (kind === 'reference' || !Number.isFinite(score)) fail('INELIGIBLE_SOURCE')
  const document = await documents(documentId)
  if (document === 'stale') return fail('SOURCE_STALE')
  if (document === 'incomplete') return fail('DOCUMENT_INCOMPLETE')
  const { ordered } = document
  const same = ordered.filter(item => item.id === chunkId)
  if (same.length !== 1 || same[0].text !== text || integer(same[0].chunkIndex) !== chunkIndex) fail('SOURCE_MISMATCH')
  return { revision: reader.canonicalRevision!, chunkId, documentId, chunkIndex, text, fileName, score, corpusKind: kind, contentHash: hash(text),
    documentChunkCount: ordered.length, documentChunkSetHash: document.chunkSetHash }
}
type KnowledgeSearch = {
  projectStorageRoot: string; query: string; topK?: number; queryVector?: number[]; embeddingSpace?: EmbeddingSpaceIdentity
  excludedDocumentIds?: readonly string[]
}
function requestedTopK(input: KnowledgeSearch): number {
  const topK = input.topK ?? 5
  if (typeof input.query !== 'string' || !Number.isSafeInteger(topK) || topK < 1 || topK > 100) fail('INVALID_REQUEST')
  return topK
}
function emptySnapshot(reader: Reader, query: string, topK: number): GenerationKnowledgeSnapshotV1 {
  return { version: 1, state: 'empty', storageState: reader.state, query, topK, canonicalRevision: reader.canonicalRevision, documentsRevision: reader.documentsRevision, items: [] }
}
async function searchHits(reader: Reader, input: KnowledgeSearch, topK: number): Promise<{ row: Row; score: number }[]> {
  if (!reader.chunks) return []
  const documents = await reader.documents!.query().toArray() as { id: unknown; filePath: unknown }[]
  const excluded = input.excludedDocumentIds ?? [], documentFilter = withoutDocuments(excluded)
  const meaning: { row: Row; score: number }[] = []
  if (input.queryVector) {
    const bytes = registryBytes(reader.root)
    if (!bytes) fail('SPACE_NOT_MATCHED')
    const { validateRegistry } = await import('../vector-store')
    const registry = validateRegistry(JSON.parse(bytes!))
    const active = registry.spaces.filter(space => space.generation === registry.activeGeneration && space.status === 'active')
    if (active.length === 0) fail('SPACE_NOT_MATCHED')
    if (active.length !== 1 || !reader.names.includes(active[0].tableName)) fail('SPACE_UNPROVEN')
    if (!input.queryVector.every(Number.isFinite)) fail('INVALID_VECTOR')
    if (!input.embeddingSpace || active[0].modelFingerprint !== input.embeddingSpace.modelFingerprint
      || active[0].distanceMetric !== (input.embeddingSpace.distanceMetric ?? 'l2')
      || input.queryVector.length !== active[0].vectorDimension) fail('SPACE_NOT_MATCHED')
    const table = await reader.connection!.openTable(active[0].tableName); await reader.pin(table)
    if (!['l2', 'cosine', 'dot'].includes(active[0].distanceMetric)) fail('SPACE_UNPROVEN')
    const rows = await currentCopyHits(reader.root, documents, {
      topK, ranked: (count, stale) => table.vectorSearch(input.queryVector!).distanceType(active[0].distanceMetric as 'l2' | 'cosine' | 'dot')
        .where(["`corpusKind` != 'reference'", withoutDocuments([...stale, ...excluded])].filter(Boolean).join(' AND ')).limit(count).toArray(),
      documentId: hit => hit.docId,
    })
    const canonicalRows = await rowsBy(reader.chunks!, 'id', rows.map(hit => hit.id))
    for (const hit of rows) {
      const canonical = canonicalRows.get(string(hit.id))!
      if (canonical.length !== 1 || ['docId', 'text', 'fileName', 'chunkIndex', 'totalChunks', 'corpusKind'].some(key => !isDeepStrictEqual(canonical[0][key], hit[key]))) fail('VECTOR_CANONICAL_MISMATCH')
      const distance = hit._distance
      if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0 && active[0].distanceMetric !== 'dot') fail('INVALID_DISTANCE')
      meaning.push({ row: canonical[0], score: active[0].distanceMetric === 'dot' ? 1 / (1 + Math.exp(distance)) : 1 / (1 + distance) })
    }
  }
  const terms = fullTextTerms(input.query)
  let words: { row: Row; score: number }[] = []
  if (terms.length || !meaning.length) {
    const rows = await reader.chunks!.query().where(`${fullTextFilter(terms)}${documentFilter ? ` AND ${documentFilter}` : ''}`).toArray()
    const candidates = rows.filter(row => corpus(row.corpusKind) !== 'reference').map(row => ({ row, text: string(row.text), fileName: string(row.fileName) }))
    const corpusFilter = await tableSupportsField(reader.chunks!, 'corpusKind') ? "`corpusKind` != 'reference'" : ''
    const ranked = rankFullText(candidates, terms, await reader.chunks!.countRows([corpusFilter, documentFilter].filter(Boolean).join(' AND ') || undefined))
    const distinct = firstOfEach(ranked, ({ row }) => JSON.stringify([string(row.row.docId), row.text])).map(({ row }) => row.row)
    words = (await currentCopyHits(reader.root, documents, {
      topK, ranked: async (count, stale) => distinct.filter(row => !stale.has(row.docId)).slice(0, count),
      documentId: row => row.docId,
    })).map(row => ({ row, score: 0.5 }))
  }
  if ([meaning, words].some(hits => new Set(hits.map(hit => hit.row.id)).size !== hits.length)) fail('DUPLICATE_CHUNK')
  return fuseRecall(meaning, words, hit => string(hit.row.id)).slice(0, topK)
}
export async function captureGenerationKnowledge(input: KnowledgeSearch): Promise<GenerationKnowledgeSnapshotV1> {
  const topK = requestedTopK(input)
  return readStable(input.projectStorageRoot, async reader => {
    const snapshot = emptySnapshot(reader, input.query, topK)
    const hits = await searchHits(reader, input, topK), documents = await sourceDocuments(reader, hits.map(hit => hit.row.docId))
    for (const hit of hits) snapshot.items.push(await sourceItem(reader, documents, hit.row, hit.score))
    snapshot.state = snapshot.items.length ? 'stored' : 'empty'
    return snapshot
  })
}
export interface GenerationKnowledgeCandidates {
  canonicalRevision: number | null; documentsRevision: number | null
  candidates: { chunkId: string; text: string; score: number }[]
}
export async function recallGenerationKnowledgeCandidates(input: KnowledgeSearch): Promise<GenerationKnowledgeCandidates> {
  const topK = requestedTopK(input)
  return readStable(input.projectStorageRoot, async reader => ({
    canonicalRevision: reader.canonicalRevision, documentsRevision: reader.documentsRevision,
    candidates: (await searchHits(reader, input, topK)).map(hit => ({ chunkId: string(hit.row.id), text: string(hit.row.text), score: hit.score })),
  }))
}
export async function freezeGenerationKnowledge(input: {
  projectStorageRoot: string; query: string; topK: number; recalled: GenerationKnowledgeCandidates; picks: readonly { chunkId: string; score: number }[]
}): Promise<GenerationKnowledgeSnapshotV1 | null> {
  return readStable(input.projectStorageRoot, async reader => {
    if (reader.canonicalRevision !== input.recalled.canonicalRevision || reader.documentsRevision !== input.recalled.documentsRevision) return null
    const snapshot = emptySnapshot(reader, input.query, input.topK)
    try {
      const picked = await rowsBy(reader.chunks!, 'id', input.picks.map(pick => pick.chunkId))
      const documents = await sourceDocuments(reader, [...picked.values()].flat().map(row => row.docId))
      for (const pick of input.picks) {
        const rows = picked.get(pick.chunkId)!
        if (rows.length !== 1) fail('SOURCE_STALE')
        snapshot.items.push(await sourceItem(reader, documents, rows[0], pick.score))
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'GENERATION_KNOWLEDGE_SOURCE_STALE') return null
      throw error
    }
    snapshot.state = snapshot.items.length ? 'stored' : 'empty'
    return snapshot
  })
}
async function verifyWholeLibrary(projectStorageRoot: string, expected: GenerationKnowledgeSnapshotV1): Promise<void> {
  if (!Array.isArray(expected.items) || typeof expected.query !== 'string'
    || !Number.isSafeInteger(expected.topK) || expected.topK < 1 || expected.topK > 100
    || expected.items.length > expected.topK || expected.state !== (expected.items.length ? 'stored' : 'empty')
    || expected.items.some((item, index) => item.rank !== undefined && item.rank !== index + 1)) fail('INVALID_SNAPSHOT')
  await readStable(projectStorageRoot, async reader => {
    if (reader.state !== expected.storageState || reader.canonicalRevision !== expected.canonicalRevision || reader.documentsRevision !== expected.documentsRevision) fail('SOURCE_STALE')
    if (new Set(expected.items.map(item => item.chunkId)).size !== expected.items.length) fail('INVALID_SNAPSHOT')
    if (!expected.items.length) return
    if (!reader.chunks) fail('SOURCE_STALE')
    const chunks = await rowsBy(reader.chunks!, 'id', expected.items.map(item => item.chunkId))
    const documents = await sourceDocuments(reader, [...chunks.values()].flat().map(row => row.docId))
    for (const item of expected.items) {
      const rows = chunks.get(string(item.chunkId))!
      const current = rows.length === 1 ? await sourceItem(reader, documents, rows[0], item.score) : undefined
      if (!current || !isDeepStrictEqual(item.rank === undefined ? current : { ...current, rank: item.rank }, item)) fail('SOURCE_STALE')
    }
  })
}
async function verifyPassages(projectStorageRoot: string, { passages }: GenerationKnowledgeSnapshotV2): Promise<KnowledgeRoleEvidence[]> {
  if (!Array.isArray(passages) || new Set(passages.map(passage => passage.chunkId)).size !== passages.length) fail('INVALID_SNAPSHOT')
  if (!passages.length) return []
  return readStable(projectStorageRoot, async reader => {
    if (!reader.chunks) fail('SOURCE_STALE')
    const documentIds = [...new Set(passages.map(passage => passage.documentId))], read = await sourceDocuments(reader, documentIds)
    const documents: KnowledgeRoleEvidence[] = []
    for (const documentId of documentIds) {
      const document = await read(documentId)
      if (typeof document === 'string' || document.kind === 'reference') return fail('SOURCE_STALE')
      for (const passage of passages.filter(item => item.documentId === documentId)) {
        const chunk = document.ordered.find(item => item.id === passage.chunkId)
        if (!chunk || chunk.text !== passage.text || hash(passage.text) !== passage.contentHash
          || chunk.chunkIndex !== passage.chunkIndex || document.fileName !== passage.fileName
          || document.ordered.length !== passage.documentChunkCount || document.chunkSetHash !== passage.documentChunkSetHash) fail('SOURCE_STALE')
      }
      documents.push({ id: documentId, corpusKind: document.kind, materialRole: document.materialRole })
    }
    return documents
  })
}
export async function verifyGenerationKnowledge(input: { projectStorageRoot: string; snapshot: GenerationKnowledgeSnapshot }): Promise<KnowledgeRoleEvidence[] | undefined> {
  const { projectStorageRoot, snapshot } = input
  switch (snapshot.version) {
    case 1:
      await verifyWholeLibrary(projectStorageRoot, snapshot)
      return undefined
    case 2: return verifyPassages(projectStorageRoot, snapshot)
    default: return fail('INVALID_SNAPSHOT')
  }
}
