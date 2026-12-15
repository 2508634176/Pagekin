import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Connection, Table } from '@lancedb/lancedb'
import type { EmbeddingSpaceIdentity, KnowledgeCorpusKind } from '../vector-store'
import { staleCopyDocuments } from '../vector-store'

import { firstOfEach, fullTextFilter, rankFullText } from '../../src/shared/full-text-search'
import { fuseRecall } from '../../src/shared/knowledge-recall'
import { knowledgeTerms, type KnowledgeQuery } from '../../src/shared/knowledge-query'
import { KNOWLEDGE_LANE_LIMITS, knowledgeLaneOf } from '../../src/shared/generation-knowledge'
import type { GenerationKnowledgeItem, GenerationKnowledgeSnapshot, GenerationKnowledgeSnapshotV1, GenerationKnowledgeSnapshotV2, KnowledgeLane, KnowledgeLaneLimits, KnowledgeLaneResult, KnowledgePassage } from '../../src/shared/generation-knowledge'
import { isKnowledgeMaterialRole, type KnowledgeMaterialRole, type KnowledgeRoleEvidence } from '../../src/shared/knowledge-document-role'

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
    if (!docs.length) return 'stale'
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
type SourcePassage = Pick<KnowledgePassage, 'documentId' | 'chunkId' | 'chunkIndex' | 'fileName' | 'text' | 'contentHash' | 'documentChunkCount' | 'documentChunkSetHash'>
async function readDocument(documents: SourceDocuments, documentId: string): Promise<SourceDocument> {
  const document = await documents(documentId)
  if (document === 'stale') return fail('SOURCE_STALE')
  if (document === 'incomplete') return fail('DOCUMENT_INCOMPLETE')
  return document.kind === 'reference' ? fail('INELIGIBLE_SOURCE') : document
}
function sourcePassage(documentId: string, { fileName, ordered, chunkSetHash }: SourceDocument, chunkId: string): SourcePassage | undefined {
  const chunk = ordered.find(item => item.id === chunkId)
  if (!chunk) return undefined
  const text = chunk.text as string
  return { documentId, chunkId, chunkIndex: integer(chunk.chunkIndex), fileName, text, contentHash: hash(text), documentChunkCount: ordered.length, documentChunkSetHash: chunkSetHash }
}
export interface KnowledgeSearch {
  projectStorageRoot: string; query: KnowledgeQuery; lanes: readonly KnowledgeLane[]
  chapterNumber: number; linkedChapters: ReadonlyMap<string, number>
  vector?: { queryVector: number[]; embeddingSpace: EmbeddingSpaceIdentity }
  limits?: Readonly<Record<KnowledgeLane, KnowledgeLaneLimits>>
}
export type KnowledgeCandidate = Pick<KnowledgePassage, 'lane' | 'documentId' | 'chunkId' | 'text' | 'score' | 'matchedBy'>
export interface RecalledLane extends KnowledgeLaneResult { recall: number; perDocument: number; candidates: KnowledgeCandidate[] }
interface LaneDocuments { lane: KnowledgeLane; chunks: ReadonlyMap<string, number>; total: number; whole: boolean; recall: number; perDocument: number; pool: { count: number; perDocument: number } }
const WORDS_SCORE = 0.5

function laneDocuments(documents: readonly Row[], { lanes, chapterNumber, linkedChapters, limits = KNOWLEDGE_LANE_LIMITS }: KnowledgeSearch, reranked: boolean): LaneDocuments[] {
  return lanes.map(lane => {
    const { recall, perDocument, candidates } = limits[lane]
    const chunks = new Map(documents
      .filter(document => knowledgeLaneOf({ id: string(document.id), corpusKind: corpus(document.corpusKind),
        materialRole: isKnowledgeMaterialRole(document.materialRole) ? document.materialRole : null }, linkedChapters, chapterNumber) === lane)
      .map(document => [string(document.id), integer(document.chunkCount)]))
    const total = [...chunks.values()].reduce((sum, count) => sum + count, 0)
    const whole = lane === 'author' && total <= recall
    return { lane, chunks, total, whole, recall, perDocument: whole ? Infinity : perDocument,
      pool: whole ? { count: total, perDocument: Infinity } : reranked ? { count: candidates, perDocument: perDocument * 2 } : { count: recall, perDocument } }
  })
}
function onlyDocuments(allowed: readonly string[], all: readonly string[]): string {
  const wanted = new Set(allowed), others = all.filter(id => !wanted.has(id))
  if (!others.length) return ''
  return allowed.length <= others.length ? `\`docId\` IN (${allowed.map(quote).join(', ')})` : `\`docId\` NOT IN (${others.map(quote).join(', ')})`
}
type StaleAmong = (documentIds: readonly string[]) => Promise<string[]>
function staleCopies(reader: Reader, documents: readonly Row[]): StaleAmong {
  const copies = new Map(documents.map(document => [string(document.id), { id: string(document.id), filePath: document.filePath }]))
  const checked = new Set<string>(), stale = new Set<string>()
  let previous: Promise<unknown> = Promise.resolve()
  return documentIds => {
    const check = previous.then(async () => {
      const unchecked = documentIds.filter(id => !checked.has(id))
      for (const { id } of await staleCopyDocuments(reader.root, unchecked.map(id => copies.get(id)!))) stale.add(id)
      for (const id of unchecked) checked.add(id)
      return documentIds.filter(id => stale.has(id))
    })
    previous = check
    return check
  }
}
interface Hit { row: Row; score: number }
async function currentHits({ chunks, pool }: LaneDocuments, staleAmong: StaleAmong, stale: Set<string>,
  ranked: (limit: number, skip: ReadonlySet<string>) => Promise<readonly Hit[]>): Promise<Hit[]> {
  const wanted = Math.min(pool.count, [...chunks.values()].reduce((sum, count) => sum + Math.min(count, pool.perDocument), 0))
  const held = new Map<string, Hit>(), taken = new Map<string, number>(), full = new Set<string>()
  for (let limit = wanted; held.size < wanted; limit *= 2) {
    const skip = new Set([...full, ...stale])
    if ([...chunks.keys()].every(id => skip.has(id))) break
    const hits = await ranked(limit, skip)
    const documentIds = [...new Set(hits.map(hit => hit.row.docId as string))].filter(id => chunks.has(id))
    for (const id of await staleAmong(documentIds)) stale.add(id)
    for (const hit of hits) {
      const id = hit.row.id as string, documentId = hit.row.docId as string, count = taken.get(documentId) ?? 0
      if (held.size >= wanted || held.has(id) || !chunks.has(documentId) || stale.has(documentId) || count >= pool.perDocument) continue
      held.set(id, hit)
      taken.set(documentId, count + 1)
      if (count + 1 >= pool.perDocument) full.add(documentId)
    }
    if (hits.length < limit) break
  }
  return [...held.values()]
}
async function openVectors(reader: Reader, { queryVector, embeddingSpace }: NonNullable<KnowledgeSearch['vector']>) {
  const bytes = registryBytes(reader.root)
  if (!bytes) return undefined
  const { validateRegistry } = await import('../vector-store')
  const registry = validateRegistry(JSON.parse(bytes))
  const active = registry.spaces.filter(space => space.generation === registry.activeGeneration && space.status === 'active')
  if (!active.length) return undefined
  const [{ tableName, distanceMetric, modelFingerprint, vectorDimension }] = active
  if (active.length !== 1 || !reader.names.includes(tableName)) fail('SPACE_UNPROVEN')
  if (!queryVector.every(Number.isFinite)) fail('INVALID_VECTOR')
  if (modelFingerprint !== embeddingSpace.modelFingerprint || distanceMetric !== (embeddingSpace.distanceMetric ?? 'l2')
    || queryVector.length !== vectorDimension) return undefined
  if (!['l2', 'cosine', 'dot'].includes(distanceMetric)) fail('SPACE_UNPROVEN')
  const table = await reader.connection!.openTable(tableName); await reader.pin(table)
  return async (filter: string, limit: number): Promise<Hit[]> => {
    const search = table.vectorSearch(queryVector).distanceType(distanceMetric as 'l2' | 'cosine' | 'dot')
    const rows = await (filter ? search.where(filter) : search).limit(limit).toArray()
    return rows.map(row => {
      const distance = row._distance
      if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0 && distanceMetric !== 'dot') fail('INVALID_DISTANCE')
      return { row, score: distanceMetric === 'dot' ? 1 / (1 + Math.exp(distance)) : 1 / (1 + distance) }
    })
  }
}
async function canonicalHits(reader: Reader, hits: readonly Hit[]): Promise<Hit[]> {
  const canonicalRows = await rowsBy(reader.chunks!, 'id', hits.map(hit => hit.row.id))
  return hits.map(({ row, score }) => {
    const canonical = canonicalRows.get(string(row.id))!
    if (canonical.length !== 1 || ['docId', 'text', 'fileName', 'chunkIndex', 'totalChunks', 'corpusKind'].some(key => !isDeepStrictEqual(canonical[0][key], row[key]))) fail('VECTOR_CANONICAL_MISMATCH')
    return { row: canonical[0], score }
  })
}
async function recallLanes(reader: Reader, input: KnowledgeSearch, reranked: boolean): Promise<RecalledLane[]> {
  if (!reader.chunks) return input.lanes.map(lane => ({ lane, documents: 0, staleDocuments: 0, recall: 0, perDocument: 0, candidates: [] }))
  const documents: Row[] = await reader.documents!.query().toArray()
  const all = documents.map(document => string(document.id)), lanes = laneDocuments(documents, input, reranked), staleAmong = staleCopies(reader, documents)
  const terms = knowledgeTerms(input.query), searched = onlyDocuments(lanes.flatMap(({ chunks }) => [...chunks.keys()]), all)
  const scanned: Row[] = terms.length && lanes.some(({ total }) => total)
    ? await reader.chunks.query().where([fullTextFilter(terms), searched].filter(Boolean).join(' AND ')).toArray() : []
  const vectors = input.vector && await openVectors(reader, input.vector)
  const settled = await Promise.allSettled(lanes.map(async laneDocs => {
    const { lane, chunks, total, whole, recall, perDocument, pool } = laneDocs, stale = new Set<string>()
    const ranked = rankFullText(scanned.filter(row => chunks.has(row.docId as string)).map(row => ({ row, text: string(row.text), fileName: string(row.fileName) })), terms, total)
    const distinct = firstOfEach(ranked, ({ row }) => JSON.stringify([row.row.docId, row.text])).map(({ row }) => ({ row: row.row, score: WORDS_SCORE }))
    const words = await currentHits(laneDocs, staleAmong, stale, async (limit, skip) => distinct.filter(({ row }) => !skip.has(row.docId as string)).slice(0, limit))
    const meaning = vectors ? await canonicalHits(reader, await currentHits(laneDocs, staleAmong, stale, (limit, skip) =>
      vectors(onlyDocuments([...chunks.keys()].filter(id => !skip.has(id)), all), limit))) : []
    const wordIds = new Set(words.map(hit => hit.row.id)), scores = new Map(meaning.map(hit => [hit.row.id, hit.score]))
    const candidates: KnowledgeCandidate[] = fuseRecall(meaning, words, hit => string(hit.row.id)).map(({ row }) => ({
      lane, documentId: string(row.docId), chunkId: string(row.id), text: string(row.text), score: scores.get(row.id) ?? WORDS_SCORE,
      matchedBy: !scores.has(row.id) ? 'words' : wordIds.has(row.id) ? 'both' : 'meaning',
    }))
    if (whole) candidates.push(...await unmatchedPassages(reader, [...chunks.keys()], staleAmong, stale, new Set(candidates.map(candidate => candidate.chunkId))))
    return { lane, documents: chunks.size, staleDocuments: stale.size, recall, perDocument, candidates: firstPerDocument(candidates, pool.perDocument).slice(0, pool.count) }
  }))
  return settled.map(lane => {
    if (lane.status === 'rejected') throw lane.reason
    return lane.value
  })
}
async function unmatchedPassages(reader: Reader, documentIds: readonly string[], staleAmong: StaleAmong, stale: Set<string>, matched: ReadonlySet<string>): Promise<KnowledgeCandidate[]> {
  const rows = await rowsBy(reader.chunks!, 'docId', documentIds)
  const passages: KnowledgeCandidate[] = []
  for (const id of await staleAmong(documentIds)) stale.add(id)
  for (const documentId of documentIds.filter(id => !stale.has(id))) {
    for (const row of rows.get(documentId)!.sort((a, b) => integer(a.chunkIndex) - integer(b.chunkIndex))) {
      const chunkId = string(row.id)
      if (!matched.has(chunkId)) passages.push({ lane: 'author', documentId, chunkId, text: string(row.text), score: WORDS_SCORE, matchedBy: 'whole-library' })
    }
  }
  return passages
}
function firstPerDocument(candidates: readonly KnowledgeCandidate[], perDocument: number): KnowledgeCandidate[] {
  const taken = new Map<string, number>()
  return candidates.filter(({ documentId }) => {
    const count = taken.get(documentId) ?? 0
    taken.set(documentId, count + 1)
    return count < perDocument
  })
}
async function freezePassages(reader: Reader, lanes: readonly RecalledLane[]): Promise<KnowledgePassage[]> {
  const picked = lanes.flatMap(({ candidates, perDocument, recall }) => firstPerDocument(candidates, perDocument).slice(0, recall).map((candidate, index) => ({ ...candidate, rank: index + 1 })))
  if (!picked.length) return []
  if (!reader.chunks) return fail('SOURCE_STALE')
  const documents = await sourceDocuments(reader, [...new Set(picked.map(candidate => candidate.documentId))])
  const passages: KnowledgePassage[] = []
  for (const { lane, documentId, chunkId, text, rank, score, matchedBy } of picked) {
    const passage = sourcePassage(documentId, await readDocument(documents, documentId), chunkId)
    if (passage?.text !== text) return fail('SOURCE_STALE')
    passages.push({ lane, ...passage, rank, score, matchedBy })
  }
  return passages
}
const laneResults = (lanes: readonly RecalledLane[]): KnowledgeLaneResult[] => lanes.map(({ lane, documents, staleDocuments }) => ({ lane, documents, staleDocuments }))
export async function captureKnowledgePassages(input: KnowledgeSearch): Promise<Pick<GenerationKnowledgeSnapshotV2, 'lanes' | 'passages'>> {
  return readStable(input.projectStorageRoot, async reader => {
    const recalled = await recallLanes(reader, input, false)
    return { lanes: laneResults(recalled), passages: await freezePassages(reader, recalled) }
  })
}
export async function recallKnowledgeCandidates(input: KnowledgeSearch): Promise<RecalledLane[]> {
  return readStable(input.projectStorageRoot, reader => recallLanes(reader, input, true))
}
export async function freezeKnowledgeCandidates(projectStorageRoot: string, recalled: readonly RecalledLane[], ranked: readonly KnowledgeCandidate[]): Promise<Pick<GenerationKnowledgeSnapshotV2, 'lanes' | 'passages'> | null> {
  const lanes = recalled.map(lane => ({ ...lane, candidates: ranked.filter(candidate => candidate.lane === lane.lane) }))
  try {
    return { lanes: laneResults(recalled), passages: await readStable(projectStorageRoot, reader => freezePassages(reader, lanes)) }
  } catch (error) {
    if (error instanceof Error && error.message === 'GENERATION_KNOWLEDGE_SOURCE_STALE') return null
    throw error
  }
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
      if (rows.length !== 1) return fail('SOURCE_STALE')
      const documentId = string(rows[0].docId), document = await readDocument(documents, documentId)
      const current: GenerationKnowledgeItem = { ...sourcePassage(documentId, document, item.chunkId)!, revision: reader.canonicalRevision!, score: item.score, corpusKind: document.kind,
        ...(item.rank === undefined ? {} : { rank: item.rank }) }
      if (!isDeepStrictEqual(current, item)) fail('SOURCE_STALE')
    }
  })
}
function validPassages(passages: unknown): passages is KnowledgePassage[] {
  return Array.isArray(passages) && passages.every((passage: Partial<KnowledgePassage> | null) => typeof passage?.documentId === 'string' && typeof passage.chunkId === 'string'
    && typeof passage.score === 'number' && passage.score >= 0 && passage.score <= 1)
    && new Set(passages.map(passage => passage.chunkId)).size === passages.length
}
async function verifyPassages(projectStorageRoot: string, { passages }: GenerationKnowledgeSnapshotV2): Promise<KnowledgeRoleEvidence[]> {
  if (!validPassages(passages)) return fail('INVALID_SNAPSHOT')
  if (!passages.length) return []
  return readStable(projectStorageRoot, async reader => {
    if (!reader.chunks) fail('SOURCE_STALE')
    const used = new Map<string, KnowledgePassage[]>()
    for (const passage of passages) used.set(passage.documentId, [...used.get(passage.documentId) ?? [], passage])
    const read = await sourceDocuments(reader, [...used.keys()])
    const documents: KnowledgeRoleEvidence[] = []
    for (const [documentId, expected] of used) {
      const document = await read(documentId)
      if (typeof document === 'string' || document.kind === 'reference') return fail('SOURCE_STALE')
      for (const passage of expected) {
        const current = sourcePassage(documentId, document, passage.chunkId)
        if (!current || !isDeepStrictEqual({ ...passage, ...current }, passage)) fail('SOURCE_STALE')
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
