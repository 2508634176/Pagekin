import { ignoreFailureSync } from '../src/shared/ignore-failure'
import { assertKnowledgeSourceIdle, withKnowledgeSourceGate } from './services/knowledge-source-gate'
import { knowledgeFailureCode } from './services/knowledge-base-failure'
import { queueKnowledgeTidy, tidyKnowledgeTables, type KnowledgeTables } from './services/knowledge-tidy'
import { searchWords } from './services/knowledge-word-search'
import type * as lancedb from '@lancedb/lancedb'
import { openLanceDatabase } from './lance-database'
import { Field, FixedSizeList as ArrowFixedSizeList, Float32, Int32, Utf8, Schema as ArrowSchema } from 'apache-arrow'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { getProjectDataRoot } from './services/project-data-locator'
import { isKnowledgeMaterialRole, type KnowledgeMaterialRole } from '../src/shared/knowledge-document-role'
import { CANONICAL_PROJECT_DIRECTORY } from '../src/shared/project-format'
import { firstOfEach } from '../src/shared/full-text-search'
import { textKnowledgeQuery, knowledgeTerms } from '../src/shared/knowledge-query'
import { fuseRecall } from '../src/shared/knowledge-recall'

export interface ChunkRecord {
  [key: string]: unknown
  id: string
  docId: string
  fileName: string
  chapterNumber?: number
  chapterTitle?: string
  text: string
  vector?: number[]
  chunkIndex: number
  totalChunks: number
  importedAt: string
  corpusKind: KnowledgeCorpusKind
}

export type KnowledgeCorpusKind = 'reference' | 'project-knowledge' | 'unknown'

export interface DocumentInfo {
  [key: string]: unknown
  id: string
  fileName: string
  importedAt: string
  chunkCount: number
  filePath: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
}

export interface PortableKnowledgeDocument {
  docId: string
  fileName: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
  chunks: Array<{ chunkIndex: number; text: string }>
  copy?: KnowledgeCopy
}

export interface PortableKnowledgeSnapshot {
  version: 1
  documents: PortableKnowledgeDocument[]
}

export interface SearchResult {
  text: string
  score: number
  fileName: string
  docId: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
}

export interface KBStats {
  documentCount: number
  totalChunks: number
  vectorDimension: number
}

export interface EmbeddingSpaceIdentity {
  modelFingerprint?: string
  distanceMetric?: string
}

export type KnownEmbeddingSpace = EmbeddingSpaceIdentity & { modelFingerprint: string }

export interface VectorQuery {
  queryVector: number[]
  embeddingSpace: KnownEmbeddingSpace
}

export interface EmbeddingVectors {
  vectors: number[][]
  embeddingSpace: KnownEmbeddingSpace
}

export type EmbeddingSpaceStatus = 'active' | 'building' | 'inactive'

export interface EmbeddingSpace {
  generation: number
  tableName: string
  modelFingerprint: string
  vectorDimension: number
  distanceMetric: string
  status: EmbeddingSpaceStatus
  createdAt: string
}

export interface EmbeddingSpaceRegistry {
  version: 1
  activeGeneration: number | null
  spaces: EmbeddingSpace[]
}

export type IncrementalEmbeddingPlan = { mode: 'text-only' } | { mode: 'embed'; vectorDimension?: number }

export interface EmbeddingRebuildRound {
  space: EmbeddingSpace
  total: number
  missing: string[]
}

export interface ChunkText {
  id: string
  text: string
}
export interface EmbeddedChunk {
  id: string
  vector: number[]
}

const TABLE_NAME = 'chunks'
const DOCS_TABLE_NAME = 'documents'
const EMBEDDING_TABLE_PREFIX = 'chunks__space_'
const EMBEDDING_REGISTRY_FILE = 'embedding-spaces.json'
const LEGACY_MODEL_FINGERPRINT = 'legacy:unknown'
const LEGACY_COMPAT_MODEL_PREFIX = 'legacy:dimension:'
const DEFAULT_DISTANCE_METRIC = 'l2'
export const KNOWLEDGE_COPY_MARKER = 'knowledge-copy:'

export interface KnowledgeCopy { content: string; indexedHash: string; edited: boolean; indexDirty: boolean }
const contentHash = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex')
const copyVerdicts = new Map<string, { mtimeMs: number; ctimeMs: number; size: number; ino: number; current: boolean }>()
const COPY_READS_IN_FLIGHT = 8
const copiesDirectory = (projectStorageRoot: string) => path.join(projectStorageRoot, 'knowledge-copies')
const copyFile = (directory: string, docId: string) => path.join(directory, `${contentHash(docId)}.json`)

function knowledgeCopyPath(projectStorageRoot: string, docId: string): string {
  const directory = copiesDirectory(projectStorageRoot)
  if (fs.existsSync(directory)) {
    const stat = fs.lstatSync(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('KNOWLEDGE_COPY_UNSAFE_PATH')
  }
  return copyFile(directory, docId)
}

export function readKnowledgeCopy(projectStorageRoot: string, docId: string): KnowledgeCopy | null {
  const file = knowledgeCopyPath(projectStorageRoot, docId)
  if (!fs.existsSync(file)) return null
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('KNOWLEDGE_COPY_UNSAFE_PATH')
  return parseKnowledgeCopy(fs.readFileSync(file, 'utf8'))
}

function parseKnowledgeCopy(text: string): KnowledgeCopy {
  const value = JSON.parse(text) as Partial<KnowledgeCopy>
  if (typeof value.content !== 'string' || typeof value.indexedHash !== 'string' || typeof value.edited !== 'boolean' || typeof value.indexDirty !== 'boolean') {
    throw new Error('KNOWLEDGE_COPY_INVALID')
  }
  return value as KnowledgeCopy
}

export function writeKnowledgeCopy(projectStorageRoot: string, docId: string, copy: KnowledgeCopy): void {
  const file = knowledgeCopyPath(projectStorageRoot, docId)
  copyVerdicts.delete(file)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(copy), { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(temporary, file)
  } finally {
    if (fs.existsSync(temporary)) fs.rmSync(temporary)
  }
}

export function knowledgeCopyIndexed(copy: KnowledgeCopy): boolean {
  return !copy.indexDirty && contentHash(copy.content) === copy.indexedHash
}

function indexMatchesCopy(text: string): boolean {
  try { return knowledgeCopyIndexed(parseKnowledgeCopy(text)) }
  catch { return false }
}

async function copyIndexCurrent(file: string): Promise<boolean> {
  const stat = await fs.promises.lstat(file).catch(() => undefined)
  if (!stat?.isFile() || stat.nlink !== 1) {
    copyVerdicts.delete(file)
    return false
  }
  const known = copyVerdicts.get(file)
  if (known?.mtimeMs === stat.mtimeMs && known.ctimeMs === stat.ctimeMs && known.size === stat.size && known.ino === stat.ino) return known.current
  const text = await fs.promises.readFile(file, 'utf8').catch(() => undefined)
  if (text === undefined) return false
  const current = indexMatchesCopy(text)
  copyVerdicts.set(file, { mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, size: stat.size, ino: stat.ino, current })
  return current
}

export async function staleCopyDocuments<T extends { id: unknown; filePath: unknown }>(projectStorageRoot: string, documents: readonly T[]): Promise<T[]> {
  const copies = documents.filter(doc => typeof doc.filePath === 'string' && doc.filePath.startsWith(KNOWLEDGE_COPY_MARKER))
  if (!copies.length) return []
  const directory = copiesDirectory(projectStorageRoot)
  const folder = await fs.promises.lstat(directory).catch(() => undefined)
  if (!folder?.isDirectory()) return copies
  const current: boolean[] = []
  for (let start = 0; start < copies.length; start += COPY_READS_IN_FLIGHT) {
    current.push(...await Promise.all(copies.slice(start, start + COPY_READS_IN_FLIGHT).map(doc => copyIndexCurrent(copyFile(directory, String(doc.id))))))
  }
  return copies.filter((_, index) => !current[index])
}

export interface RankedHits<T> {
  topK: number
  ranked: (count: number, staleDocumentIds: ReadonlySet<unknown>) => Promise<readonly T[]>
  documentId: (hit: T) => unknown
  distinct?: (hits: readonly T[]) => readonly T[]
}

export async function currentCopyHits<T>(
  projectStorageRoot: string,
  documents: readonly { id: unknown; filePath: unknown }[],
  { topK, ranked, documentId, distinct = hits => hits }: RankedHits<T>,
): Promise<readonly T[]> {
  const checked = new Set<unknown>(), stale = new Set<unknown>()
  for (let count = topK; ; count *= 2) {
    const hits = await ranked(count, stale)
    const unchecked = new Set(hits.map(documentId).filter(id => !checked.has(id)))
    const found = unchecked.size ? await staleCopyDocuments(projectStorageRoot, documents.filter(({ id }) => unchecked.has(id))) : []
    for (const { id } of found) stale.add(id)
    for (const id of unchecked) checked.add(id)
    const current = distinct(hits.filter(hit => !stale.has(documentId(hit))))
    const mayHaveMore = hits.length >= count
    if (current.length >= topK || !mayHaveMore) return current.slice(0, topK)
  }
}

const connectionPool = new Map<string, lancedb.Connection>()
const connectionExposure = new Set<string>()
const migrationFences = new Set<string>()
function migrationProjectKey(projectPath: string): string {
  const resolved = path.resolve(projectPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function closeVectorStoreForMigration(projectPath: string): { closed: true; release: () => void } {
  assertKnowledgeSourceIdle(path.join(path.resolve(projectPath), CANONICAL_PROJECT_DIRECTORY))
  const key = migrationProjectKey(projectPath)
  if (connectionExposure.has(key) || migrationFences.has(key)) throw new Error('VECTOR_MIGRATION_BUSY_OR_HANDLES_UNPROVEN')
  migrationFences.add(key)
  let released = false
  return { closed: true, release: () => { if (!released) { released = true; migrationFences.delete(key) } } }
}
const embeddingTableCreationOwners = new Set<string>()

function databasePath(projectPath: string): string {
  return path.join(getProjectDataRoot(projectPath), 'lancedb')
}

function registryPath(projectPath: string): string {
  return path.join(getProjectDataRoot(projectPath), EMBEDDING_REGISTRY_FILE)
}

export async function getConnection(projectPath: string): Promise<lancedb.Connection> {
  if (migrationFences.has(migrationProjectKey(projectPath))) throw new Error('VECTOR_MIGRATION_FENCED')
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => getConnectionInternal(projectPath))
}

async function getConnectionInternal(projectPath: string): Promise<lancedb.Connection> {
  if (migrationFences.has(migrationProjectKey(projectPath))) throw new Error('VECTOR_MIGRATION_FENCED')
  const dbPath = databasePath(projectPath)
  connectionExposure.add(migrationProjectKey(projectPath))
  const cached = connectionPool.get(dbPath)
  if (cached) return cached

  fs.mkdirSync(dbPath, { recursive: true })
  const db = await openLanceDatabase(dbPath)
  connectionPool.set(dbPath, db)
  return db
}

const LINK_UNSUPPORTED_CODES = new Set(['EISDIR', 'ENOTSUP'])

export function knowledgeStoreSupportsCommits(projectPath: string): boolean {
  const directory = path.join(getProjectDataRoot(projectPath), 'temp')
  fs.mkdirSync(directory, { recursive: true })
  const source = path.join(directory, `.link-probe-${randomUUID()}`)
  const link = `${source}.link`
  fs.writeFileSync(source, '')
  let failure: NodeJS.ErrnoException | undefined
  try { fs.linkSync(source, link) } catch (error) { failure = error as NodeJS.ErrnoException }
  for (const file of failure ? [source] : [link, source]) {
    ignoreFailureSync(`Failed to remove hard-link probe ${file}`, () => fs.unlinkSync(file))
  }
  if (failure && !LINK_UNSUPPORTED_CODES.has(failure.code ?? '')) throw failure
  return !failure
}

export function closeConnection(projectPath: string): void {
  assertKnowledgeSourceIdle(path.join(path.resolve(projectPath), CANONICAL_PROJECT_DIRECTORY))
  const dbPath = path.join(path.resolve(projectPath), CANONICAL_PROJECT_DIRECTORY, 'lancedb')
  const connection = connectionPool.get(dbPath)
  connectionPool.delete(dbPath)
  connection?.close()
}

function canonicalChunkSchema(): ArrowSchema {
  return new ArrowSchema([
    new Field('id', new Utf8()),
    new Field('docId', new Utf8()),
    new Field('fileName', new Utf8()),
    new Field('chapterNumber', new Int32(), true),
    new Field('chapterTitle', new Utf8(), true),
    new Field('text', new Utf8()),
    new Field('chunkIndex', new Int32()),
    new Field('totalChunks', new Int32()),
    new Field('importedAt', new Utf8()),
    new Field('corpusKind', new Utf8()),
  ])
}

function embeddingChunkSchema(dimension: number): ArrowSchema {
  return new ArrowSchema([
    new Field('id', new Utf8()),
    new Field('docId', new Utf8()),
    new Field('fileName', new Utf8()),
    new Field('chapterNumber', new Int32(), true),
    new Field('chapterTitle', new Utf8(), true),
    new Field('text', new Utf8()),
    new Field('vector', new ArrowFixedSizeList(dimension, new Field('item', new Float32())), false),
    new Field('chunkIndex', new Int32()),
    new Field('totalChunks', new Int32()),
    new Field('importedAt', new Utf8()),
    new Field('corpusKind', new Utf8()),
  ])
}

function normalizedIdentity(identity: KnownEmbeddingSpace): Required<EmbeddingSpaceIdentity> {
  const modelFingerprint = identity.modelFingerprint.trim()
  if (!modelFingerprint) throw new Error('EMBEDDING_MODEL_NOT_CONFIGURED')
  return {
    modelFingerprint,
    distanceMetric: identity.distanceMetric?.trim().toLowerCase() || DEFAULT_DISTANCE_METRIC,
  }
}

function validateVectorsForChunks(chunks: readonly unknown[], vectors?: unknown): { vectors?: number[][]; dimension?: number; error?: string } {
  if (vectors === undefined) return {}
  if (!Array.isArray(vectors)) {
    return { error: 'EMBEDDING_RESPONSE_INVALID' }
  }
  if (vectors.length !== chunks.length) {
    return { error: 'EMBEDDING_RESPONSE_INVALID' }
  }
  if (vectors.length === 0) {
    return { error: 'EMBEDDING_RESPONSE_INVALID' }
  }

  let dimension: number | undefined
  const normalized: number[][] = []
  for (let index = 0; index < vectors.length; index += 1) {
    const vector = vectors[index]
    if (!Array.isArray(vector) || vector.length === 0) {
      return { error: 'EMBEDDING_RESPONSE_INVALID' }
    }
    if (dimension === undefined) {
      dimension = vector.length
    } else if (vector.length !== dimension) {
      return { error: 'EMBEDDING_RESPONSE_INVALID' }
    }
    const values: number[] = []
    for (const value of vector) {
      if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
        return { error: 'EMBEDDING_RESPONSE_INVALID' }
      }
      values.push(value)
    }
    normalized.push(values)
  }

  return { vectors: normalized, dimension }
}

function validateChunks(chunks: unknown): chunks is string[] {
  return Array.isArray(chunks) && chunks.length > 0 && chunks.every(chunk => typeof chunk === 'string')
}

function asNumberArray(value: unknown): number[] | undefined {
  if (Array.isArray(value)) return value.filter((entry): entry is number => typeof entry === 'number')
  if (value && typeof value === 'object' && 'toArray' in value && typeof value.toArray === 'function') {
    return asNumberArray(value.toArray())
  }
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return Array.from(value as unknown as ArrayLike<number>)
  }
  return undefined
}

function vectorIsUsable(value: unknown, dimension?: number): boolean {
  const vector = asNumberArray(value)
  return vector !== undefined
    && vector.length > 0
    && (dimension === undefined || vector.length === dimension)
    && vector.every(Number.isFinite)
}

function dimensionFromField(field: { type?: unknown } | undefined): number | undefined {
  if (!field?.type || typeof field.type !== 'object') return undefined
  const listSize = (field.type as { listSize?: unknown }).listSize
  return typeof listSize === 'number' && Number.isInteger(listSize) && listSize > 0 ? listSize : undefined
}

async function vectorDimensionFromTable(table: lancedb.Table): Promise<number | undefined> {
  const schema = await table.schema()
  const vectorField = schema.fields.find(field => field.name === 'vector')
  const fieldDimension = dimensionFromField(vectorField)
  if (fieldDimension !== undefined) return fieldDimension

  if (!vectorField) return undefined
  const rows = await table.query().select(['vector']).limit(1).toArray()
  const vector = rows[0] && asNumberArray((rows[0] as { vector?: unknown }).vector)
  return vector?.length || undefined
}

function emptyRegistry(): EmbeddingSpaceRegistry {
  return { version: 1, activeGeneration: null, spaces: [] }
}

export function validateRegistry(value: unknown): EmbeddingSpaceRegistry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID')
  }
  const candidate = value as Partial<EmbeddingSpaceRegistry>
  if (candidate.version !== 1 || !Array.isArray(candidate.spaces)) {
    throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID')
  }
  const spaces = candidate.spaces.map((space) => {
    if (
      !space
      || typeof space.generation !== 'number'
      || !Number.isInteger(space.generation)
      || space.generation < 0
      || typeof space.tableName !== 'string'
      || !space.tableName
      || typeof space.modelFingerprint !== 'string'
      || !space.modelFingerprint
      || typeof space.vectorDimension !== 'number'
      || !Number.isInteger(space.vectorDimension)
      || space.vectorDimension <= 0
      || typeof space.distanceMetric !== 'string'
      || !space.distanceMetric
      || !['active', 'building', 'inactive'].includes(space.status)
      || typeof space.createdAt !== 'string'
    ) {
      throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID')
    }
    return { ...space }
  })
  const activeGeneration = candidate.activeGeneration ?? null
  if (activeGeneration !== null && (!Number.isInteger(activeGeneration) || !spaces.some(space => space.generation === activeGeneration))) {
    throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID')
  }
  return { version: 1, activeGeneration, spaces }
}

function readRegistry(projectPath: string): EmbeddingSpaceRegistry | undefined {
  const filePath = registryPath(projectPath)
  if (!fs.existsSync(filePath)) return undefined
  try {
    return validateRegistry(JSON.parse(fs.readFileSync(filePath, 'utf8')))
  } catch (error) {
    throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID', { cause: error })
  }
}

function writeRegistry(projectPath: string, registry: EmbeddingSpaceRegistry): void {
  const filePath = registryPath(projectPath)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
    fs.renameSync(temporaryPath, filePath)
  } finally {
    if (fs.existsSync(temporaryPath)) fs.rmSync(temporaryPath, { force: true })
  }
}

async function inferLegacyRegistry(
  db: lancedb.Connection,
  tableNames: string[],
): Promise<EmbeddingSpaceRegistry> {
  const registry = emptyRegistry()
  if (tableNames.includes(TABLE_NAME)) {
    const legacyTable = await db.openTable(TABLE_NAME)
    try {
    const dimension = await vectorDimensionFromTable(legacyTable)
    if (dimension !== undefined) {
      registry.activeGeneration = 0
      registry.spaces.push({
        generation: 0,
        tableName: TABLE_NAME,
        modelFingerprint: LEGACY_MODEL_FINGERPRINT,
        vectorDimension: dimension,
        distanceMetric: DEFAULT_DISTANCE_METRIC,
        status: 'active',
        createdAt: new Date().toISOString(),
      })
    }
    } finally { legacyTable.close() }
  }
  return registry
}

function storedRegistry(projectPath: string, tableNames: readonly string[]): EmbeddingSpaceRegistry | undefined {
  const stored = readRegistry(projectPath)
  if (!stored) return undefined
  const ownsTable = ({ generation, tableName }: EmbeddingSpace) => tableName === embeddingTableName(generation)
    && stored.spaces.filter(space => space.tableName === tableName).length === 1
  const unusable = stored.spaces.filter(space => space.status === 'building'
    && !(ownsTable(space) && tableNames.includes(space.tableName) && embeddingTableCommitted(projectPath, space.tableName)))
  if (unusable.length === 0) return stored
  for (const { tableName } of unusable.filter(ownsTable)) {
    fs.rmSync(embeddingTableDirectory(projectPath, tableName), { recursive: true, force: true })
  }
  const pruned = { ...stored, spaces: stored.spaces.filter(space => !unusable.includes(space)) }
  try {
    writeRegistry(projectPath, pruned)
  } catch (error) {
    console.warn('[AI Novel VectorStore] 剪掉已删的嵌入代际后写回失败', error)
  }
  return pruned
}

async function loadOrRegisterLegacyRegistry(
  projectPath: string,
  db: lancedb.Connection,
  tableNames: string[],
): Promise<EmbeddingSpaceRegistry> {
  const stored = storedRegistry(projectPath, tableNames)
  if (stored) return stored

  const registry = await inferLegacyRegistry(db, tableNames)
  if (registry.spaces.length > 0) {
    writeRegistry(projectPath, registry)
  }
  return registry
}

export async function getEmbeddingSpaces(projectPath: string): Promise<EmbeddingSpaceRegistry> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => getEmbeddingSpacesInternal(projectPath))
}

async function getEmbeddingSpacesInternal(projectPath: string): Promise<EmbeddingSpaceRegistry> {
  const db = await getConnection(projectPath)
  const registry = await loadOrRegisterLegacyRegistry(projectPath, db, await db.tableNames())
  return {
    ...registry,
    spaces: registry.spaces.map(space => ({ ...space })),
  }
}

const SPACE_PREFERENCE: readonly EmbeddingSpaceStatus[] = ['active', 'building', 'inactive']

function spacesForIdentity(
  registry: EmbeddingSpaceRegistry,
  identity: Required<EmbeddingSpaceIdentity>,
  dimension?: number,
): EmbeddingSpace[] {
  const candidates = registry.spaces.filter(space => (
    space.modelFingerprint === identity.modelFingerprint
    && space.distanceMetric === identity.distanceMetric
    && (dimension === undefined || space.vectorDimension === dimension)
  ))
  return SPACE_PREFERENCE.flatMap(status => candidates.filter(candidate => candidate.status === status))
}

function spaceForIdentity(
  registry: EmbeddingSpaceRegistry,
  identity: Required<EmbeddingSpaceIdentity>,
  dimension?: number,
): EmbeddingSpace | undefined {
  return spacesForIdentity(registry, identity, dimension)[0]
}

const embeddingTableName = (generation: number) => `${EMBEDDING_TABLE_PREFIX}${generation}`

function nextSpace(registry: EmbeddingSpaceRegistry, identity: Required<EmbeddingSpaceIdentity>, dimension: number): EmbeddingSpace {
  const generation = Math.max(0, ...registry.spaces.map(space => space.generation)) + 1
  return {
    generation,
    tableName: embeddingTableName(generation),
    modelFingerprint: identity.modelFingerprint,
    distanceMetric: identity.distanceMetric,
    vectorDimension: dimension,
    status: 'building',
    createdAt: new Date().toISOString(),
  }
}

function embeddingTableDirectory(projectPath: string, tableName: string): string {
  return path.join(databasePath(projectPath), `${tableName}.lance`)
}

function embeddingTableCommitted(projectPath: string, tableName: string): boolean {
  const versions = path.join(embeddingTableDirectory(projectPath, tableName), '_versions')
  return fs.existsSync(versions) && fs.readdirSync(versions).length > 0
}

function removeEmptyUnregisteredTableDirectory(projectPath: string, tableName: string): void {
  const tableDirectory = embeddingTableDirectory(projectPath, tableName)
  if (!fs.existsSync(tableDirectory)) return
  const stat = fs.statSync(tableDirectory)
  if (!stat.isDirectory() || fs.readdirSync(tableDirectory).length > 0) {
    throw new Error('EMBEDDING_SPACE_UNREGISTERED_DATA')
  }
  fs.rmdirSync(tableDirectory)
}

async function cleanupOwnedTableCreation(
  projectPath: string,
  db: lancedb.Connection,
  tableName: string,
): Promise<void> {
  const registry = readRegistry(projectPath)
  if (registry?.spaces.some(space => space.tableName === tableName)) return
  try {
    if ((await db.tableNames()).includes(tableName)) {
      await db.dropTable(tableName)
    } else {
      removeEmptyUnregisteredTableDirectory(projectPath, tableName)
    }
  } catch (cleanupError) {
    console.warn(`[AI Novel VectorStore] 清理本次失败的嵌入表 ${tableName} 失败:`, cleanupError)
  }
}

async function createOwnedEmbeddingTable(
  projectPath: string,
  db: lancedb.Connection,
  space: EmbeddingSpace,
  records: ReadonlyArray<Record<string, unknown>>,
  schema: ArrowSchema,
): Promise<void> {
  const ownershipKey = `${databasePath(projectPath)}\0${space.tableName}`
  if (embeddingTableCreationOwners.has(ownershipKey)) {
    throw new Error('EMBEDDING_SPACE_BUSY')
  }

  embeddingTableCreationOwners.add(ownershipKey)
  try {
    removeEmptyUnregisteredTableDirectory(projectPath, space.tableName)
    try {
      await db.createTable(space.tableName, recordsForSchema(records, schema), { schema })
    } catch (error) {
      await cleanupOwnedTableCreation(projectPath, db, space.tableName)
      throw error
    }
  } finally {
    embeddingTableCreationOwners.delete(ownershipKey)
  }
}

function recordsForSchema(records: ReadonlyArray<Record<string, unknown>>, schema: { fields: Array<{ name: string }> }): Record<string, unknown>[] {
  const fieldNames = new Set(schema.fields.map(field => field.name))
  return records.map((record) => {
    const compatible: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(record)) {
      if (value !== undefined && fieldNames.has(key)) compatible[key] = value
    }
    return compatible
  })
}

async function appendCompatibleRecords(table: lancedb.Table, records: ReadonlyArray<Record<string, unknown>>): Promise<void> {
  if (records.length === 0) return
  await ensureCorpusKindColumn(table)
  const schema = await table.schema()
  await table.add(recordsForSchema(records, schema))
}

async function ensureCorpusKindColumn(table: lancedb.Table): Promise<void> {
  const schema = await table.schema()
  if (schema.fields.some(field => field.name === 'corpusKind')) return
  await table.addColumns([{ name: 'corpusKind', valueSql: "'unknown'" }])
}

async function ensureMaterialRoleColumn(table: lancedb.Table): Promise<void> {
  if (await tableSupportsField(table, 'materialRole')) return
  await table.addColumns([{ name: 'materialRole', valueSql: 'CAST(NULL AS STRING)' }])
}

async function appendCanonicalRecords(
  db: lancedb.Connection,
  tableNames: readonly string[],
  records: ReadonlyArray<ChunkRecord>,
): Promise<void> {
  if (!tableNames.includes(TABLE_NAME)) {
    await db.createTable(TABLE_NAME, recordsForSchema(records, canonicalChunkSchema()), { schema: canonicalChunkSchema() })
    return
  }
  await appendCompatibleRecords(await db.openTable(TABLE_NAME), records)
}

interface EmbeddingWrite {
  space: EmbeddingSpace
  tableName: string
  newlyCreated: boolean
}

async function appendEmbeddingRecords(
  projectPath: string,
  db: lancedb.Connection,
  registry: EmbeddingSpaceRegistry,
  records: ReadonlyArray<ChunkRecord>,
  dimension: number,
  identity: Required<EmbeddingSpaceIdentity>,
): Promise<EmbeddingWrite> {
  const existing = spaceForIdentity(registry, identity, dimension)
  if (existing) {
    await appendCompatibleRecords(await db.openTable(existing.tableName), records)
    return { space: existing, tableName: existing.tableName, newlyCreated: false }
  }

  const space = nextSpace(registry, identity, dimension)
  await createOwnedEmbeddingTable(projectPath, db, space, records, embeddingChunkSchema(dimension))
  return { space, tableName: space.tableName, newlyCreated: true }
}

async function compensateEmbeddingWrite(
  db: lancedb.Connection,
  write: EmbeddingWrite,
  recordIds: readonly string[],
): Promise<void> {
  try {
    const tableNames = await db.tableNames()
    if (!tableNames.includes(write.tableName)) return
    if (write.newlyCreated) {
      await db.dropTable(write.tableName)
      return
    }

    const table = await db.openTable(write.tableName)
    for (const recordId of recordIds) {
      await table.delete(`id = '${recordId.replace(/'/g, "''")}'`)
    }
  } catch (error) {
    console.warn(`[AI Novel VectorStore] 补偿嵌入写入 ${write.tableName} 失败:`, error)
  }
}

async function idsWithVectors(db: lancedb.Connection, space: EmbeddingSpace): Promise<unknown[]> {
  const table = await db.openTable(space.tableName)
  if (await vectorDimensionFromTable(table) !== space.vectorDimension) return []
  const rows = await table.query().where('vector IS NOT NULL').select(['id']).toArray()
  return rows.map(row => (row as { id?: unknown }).id)
}

async function completeForCanonicalTable(
  db: lancedb.Connection,
  space: EmbeddingSpace,
): Promise<boolean> {
  const canonicalRows = await (await db.openTable(TABLE_NAME)).query().select(['id']).toArray()
  const canonicalIds = canonicalRows.map(row => (row as { id?: unknown }).id)
  const vectorIds = await idsWithVectors(db, space)
  if (
    canonicalIds.length !== vectorIds.length
    || await (await db.openTable(space.tableName)).countRows() !== vectorIds.length
    || canonicalIds.some(id => typeof id !== 'string' || !id)
    || vectorIds.some(id => typeof id !== 'string' || !id)
    || new Set(canonicalIds).size !== canonicalIds.length
    || new Set(vectorIds).size !== vectorIds.length
  ) {
    return false
  }

  const vectorIdSet = new Set(vectorIds)
  return canonicalIds.every(id => vectorIdSet.has(id))
}

async function verifyQueryableEmbeddingSpace(
  db: lancedb.Connection,
  space: EmbeddingSpace,
): Promise<boolean> {
  const table = await db.openTable(space.tableName)
  const rows = await table.query().select(['vector']).limit(1).toArray()
  const probe = rows[0] && asNumberArray((rows[0] as { vector?: unknown }).vector)
  if (!probe || !vectorIsUsable(probe, space.vectorDimension)) return false
  return (await table.search(probe).limit(1).toArray()).length > 0
}

function registryWithActiveGeneration(
  registry: EmbeddingSpaceRegistry,
  generation: number,
): EmbeddingSpaceRegistry {
  return {
    version: 1,
    activeGeneration: generation,
    spaces: registry.spaces.map((space) => ({
      ...space,
      status: space.generation === generation
        ? 'active'
        : space.status === 'active'
          ? 'inactive'
          : space.status,
    })),
  }
}

async function finaliseEmbeddingWrite(
  projectPath: string,
  db: lancedb.Connection,
  registry: EmbeddingSpaceRegistry,
  write: EmbeddingWrite,
): Promise<void> {
  if (registry.activeGeneration === write.space.generation) return
  if (write.newlyCreated) registry.spaces.push(write.space)
  const complete = await completeForCanonicalTable(db, write.space)
  const queryable = complete && await verifyQueryableEmbeddingSpace(db, write.space)
  if (queryable) {
    for (const space of registry.spaces) {
      if (space.generation === write.space.generation) {
        space.status = 'active'
      } else if (space.status === 'active') {
        space.status = 'inactive'
      }
    }
    registry.activeGeneration = write.space.generation
  } else {
    write.space.status = 'building'
  }
  writeRegistry(projectPath, registry)
}

export async function getCanonicalChunksForEmbeddingRebuild(
  projectPath: string,
): Promise<ChunkText[]> {
  const db = await getConnection(projectPath)
  if (!(await db.tableNames()).includes(TABLE_NAME)) return []
  const rows = await (await db.openTable(TABLE_NAME)).query().select(['id', 'text']).toArray() as ChunkText[]
  return rows.map(({ id, text }) => ({ id, text }))
}

const idFilter = (ids: readonly string[]) => `id IN (${ids.map(id => `'${id.replace(/'/g, "''")}'`).join(', ')})`

async function withTable<T>(db: lancedb.Connection, name: string, action: (table: lancedb.Table) => Promise<T>): Promise<T> {
  const table = await db.openTable(name)
  try { return await action(table) } finally { table.close() }
}

async function canonicalChunkIds(db: lancedb.Connection): Promise<string[]> {
  const rows = await withTable(db, TABLE_NAME, table => table.query().select(['id']).toArray()) as Array<{ id: string }>
  return rows.map(({ id }) => id)
}

async function canonicalChunkTexts(db: lancedb.Connection, ids: readonly string[]): Promise<ChunkText[]> {
  const rows = await withTable(db, TABLE_NAME, table => table.query().where(idFilter(ids)).select(['id', 'text']).toArray()) as ChunkText[]
  return rows.map(({ id, text }) => ({ id, text }))
}

export function chunkTextsInTurn(projectPath: string, ids: readonly string[], batchSize: number): () => Promise<ChunkText[]> {
  const unsent = new Set(ids)
  let texts: ChunkText[] = []
  let readAt: number | undefined
  return () => withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => withTable(await getConnection(projectPath), TABLE_NAME, async table => {
    const version = await table.version()
    if (version !== readAt) {
      texts = []
      for await (const rows of table.query().select(['id', 'text'])) {
        for (const { id, text } of rows as Iterable<ChunkText>) if (unsent.has(id)) texts.push({ id, text })
      }
      readAt = version
    }
    const batch = texts.splice(0, batchSize)
    for (const { id } of batch) unsent.delete(id)
    return batch
  }))
}

export async function getEmbeddingProbe(
  projectPath: string,
  embeddingSpace: KnownEmbeddingSpace,
): Promise<{ chunk: { id: string; text: string }; total: number; missing: number } | undefined> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    if (!tableNames.includes(TABLE_NAME)) return undefined
    const registry = storedRegistry(projectPath, tableNames) ?? emptyRegistry()
    const ids = await canonicalChunkIds(db)
    if (ids.length === 0) return undefined
    const space = indexedSpaceForIdentity(registry, embeddingSpace)
    const vectorised = await vectorisedIdsForSpace(db, space && tableNames.includes(space.tableName) ? space : undefined)
    const missing = ids.filter(id => !vectorised.has(id))
    const [chunk] = await canonicalChunkTexts(db, [missing[0] ?? ids[0]])
    return { chunk, total: ids.length, missing: missing.length }
  })
}

export async function planIncrementalEmbedding(
  projectPath: string,
  embeddingSpace: KnownEmbeddingSpace,
): Promise<IncrementalEmbeddingPlan> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const identity = normalizedIdentity(embeddingSpace)
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    const registry = readRegistry(projectPath) ?? await inferLegacyRegistry(db, tableNames)
    const space = spaceForIdentity(registry, identity)
    const active = activeSpace(registry)
    if (active) {
      return active === space && tableNames.includes(active.tableName)
        ? { mode: 'embed', vectorDimension: active.vectorDimension }
        : { mode: 'text-only' }
    }
    if (tableNames.includes(TABLE_NAME) && await (await db.openTable(TABLE_NAME)).countRows() > 0) return { mode: 'text-only' }
    if (registry.spaces.length === 0) return { mode: 'embed' }
    return space && tableNames.includes(space.tableName)
      ? { mode: 'embed', vectorDimension: space.vectorDimension }
      : { mode: 'text-only' }
  })
}

export function usableVectors(texts: readonly string[], vectors: unknown, dimension?: number): number[][] {
  const validation = validateVectorsForChunks(texts, vectors)
  if (!validation.vectors || (dimension !== undefined && validation.dimension !== dimension)) throw new Error('EMBEDDING_RESPONSE_INVALID')
  return validation.vectors
}

export async function openEmbeddingRebuild(
  projectPath: string,
  embeddingSpace: KnownEmbeddingSpace,
  vectorDimension: number,
): Promise<EmbeddingRebuildRound | undefined> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const identity = normalizedIdentity(embeddingSpace)
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    if (!tableNames.includes(TABLE_NAME)) return undefined
    const ids = await canonicalChunkIds(db)
    if (ids.length === 0) return undefined
    const registry = await loadOrRegisterLegacyRegistry(projectPath, db, tableNames)
    const { space, vectorised } = await resumableSpace(projectPath, db, registry, tableNames, identity, vectorDimension, new Set(ids))
      ?? { space: await startSpace(projectPath, db, registry, identity, vectorDimension), vectorised: new Set<string>() }
    const missing = ids.filter(id => !vectorised.has(id))
    if (missing.length === 0) await activateRebuiltSpace(projectPath, db, registry, space)
    else if (space.status === 'inactive') {
      space.status = 'building'
      writeRegistry(projectPath, registry)
    }
    return { space, total: ids.length, missing }
  })
}

async function resumableSpace(
  projectPath: string,
  db: lancedb.Connection,
  registry: EmbeddingSpaceRegistry,
  tableNames: readonly string[],
  identity: Required<EmbeddingSpaceIdentity>,
  dimension: number,
  canonicalIds: ReadonlySet<string>,
): Promise<{ space: EmbeddingSpace; vectorised: Set<string> } | undefined> {
  for (const space of spacesForIdentity(registry, identity, dimension)) {
    if (!tableNames.includes(space.tableName)) continue
    const vectorised = await reconciledVectorIds(db, space, canonicalIds).catch((error: unknown) => {
      console.warn(`[AI Novel VectorStore] 向量表 ${space.tableName} 读不了，重新建一份:`, error)
      return undefined
    })
    if (vectorised && (vectorised.size < canonicalIds.size || await verifyQueryableEmbeddingSpace(db, space))) return { space, vectorised }
    if (space.status === 'building') await discardSpaces(projectPath, db, registry, [space])
  }
  return undefined
}

async function reconciledVectorIds(
  db: lancedb.Connection,
  space: EmbeddingSpace,
  canonicalIds: ReadonlySet<string>,
): Promise<Set<string> | undefined> {
  return withTable(db, space.tableName, async table => {
    if (await vectorDimensionFromTable(table) !== space.vectorDimension) return undefined
    const vectorised = await vectorisedIdsForSpace(db, space)
    const orphans = [...vectorised].filter(id => !canonicalIds.has(id))
    if (orphans.length > 0) {
      if (space.status === 'active') return undefined
      await table.delete(idFilter(orphans))
      for (const id of orphans) vectorised.delete(id)
    }
    return await table.countRows() === vectorised.size ? vectorised : undefined
  })
}

async function startSpace(
  projectPath: string,
  db: lancedb.Connection,
  registry: EmbeddingSpaceRegistry,
  identity: Required<EmbeddingSpaceIdentity>,
  dimension: number,
): Promise<EmbeddingSpace> {
  const space = nextSpace(registry, identity, dimension)
  removeEmptyUnregisteredTableDirectory(projectPath, space.tableName)
  writeRegistry(projectPath, { ...registry, spaces: [...registry.spaces, space] })
  try {
    await createOwnedEmbeddingTable(projectPath, db, space, [], embeddingChunkSchema(dimension))
  } catch (error) {
    writeRegistry(projectPath, registry)
    await cleanupOwnedTableCreation(projectPath, db, space.tableName)
    throw error
  }
  registry.spaces.push(space)
  return space
}

async function activateRebuiltSpace(
  projectPath: string,
  db: lancedb.Connection,
  registry: EmbeddingSpaceRegistry,
  space: EmbeddingSpace,
): Promise<void> {
  const switching = registry.activeGeneration !== space.generation
  const active = switching ? registryWithActiveGeneration(registry, space.generation) : registry
  if (switching) writeRegistry(projectPath, active)
  await discardSpaces(projectPath, db, active, active.spaces.filter(({ status, modelFingerprint }) => (
    status === 'building' && (switching || modelFingerprint === space.modelFingerprint)
  )))
}

async function discardSpaces(
  projectPath: string,
  db: lancedb.Connection,
  registry: EmbeddingSpaceRegistry,
  unwanted: readonly EmbeddingSpace[],
): Promise<void> {
  const removed = new Set<EmbeddingSpace>()
  for (const space of unwanted) {
    try {
      await db.dropTable(space.tableName)
      removed.add(space)
    } catch (error) {
      console.warn('[AI Novel VectorStore] 删除没建完的嵌入表失败', space.tableName, error)
    }
  }
  if (removed.size === 0) return
  try {
    writeRegistry(projectPath, { ...registry, spaces: registry.spaces.filter(space => !removed.has(space)) })
    registry.spaces = registry.spaces.filter(space => !removed.has(space))
  } catch (error) {
    console.warn('[AI Novel VectorStore] 清理没建完的嵌入代际失败', error)
  }
}

export async function storeRebuiltVectors(
  projectPath: string,
  space: EmbeddingSpace,
  embedded: readonly EmbeddedChunk[],
): Promise<number> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const db = await getConnection(projectPath)
    const current = readRegistry(projectPath)?.spaces.find(({ generation, createdAt }) => generation === space.generation && createdAt === space.createdAt)
    if (!current || current.status === 'inactive') throw new Error('EMBEDDING_SPACE_CHANGED')
    const vectors = new Map(embedded.map(({ id, vector }) => [id, vector]))
    const filter = idFilter([...vectors.keys()])
    return withTable(db, space.tableName, async table => {
      const stored = new Set((await table.query().where(filter).select(['id']).toArray() as Array<{ id: string }>).map(({ id }) => id))
      const rows = await withTable(db, TABLE_NAME, chunks => chunks.query().where(filter).toArray()) as ChunkRecord[]
      const records = rows.filter(({ id }) => !stored.has(id)).map(row => ({ ...row, vector: vectors.get(row.id)! }))
      await appendCompatibleRecords(table, records)
      return records.length
    })
  })
}

async function writeDocumentInfo(
  db: lancedb.Connection,
  tableNames: readonly string[],
  docInfo: DocumentInfo,
): Promise<void> {
  if (!tableNames.includes(DOCS_TABLE_NAME)) {
    await db.createTable(DOCS_TABLE_NAME, [docInfo])
    return
  }
  const docsTable = await db.openTable(DOCS_TABLE_NAME)
  await ensureCorpusKindColumn(docsTable)
  if (docInfo.materialRole) await ensureMaterialRoleColumn(docsTable)
  await docsTable.add([docInfo])
}

async function pruneSupersededDocuments(
  db: lancedb.Connection,
  projectPath: string,
  docInfo: DocumentInfo,
  supersedes: (document: DocumentInfo) => boolean,
): Promise<string[]> {
  const docsTable = await db.openTable(DOCS_TABLE_NAME)
  try {
    const fileName = docInfo.fileName.replace(/'/g, "''")
    const corpusKind = docInfo.corpusKind.replace(/'/g, "''")
    const documents = (await docsTable.query().toArray()).map(documentFromRow)
    const oldIds = new Set(documents.filter(document => document.id !== docInfo.id && supersedes(document)).map(document => document.id))
    const knownIds = new Set(documents.map(document => document.id))
    const chunks = await db.openTable(TABLE_NAME)
    try {
      const sameSource = await chunks.query()
        .filter(`\`fileName\` = '${fileName}' AND \`corpusKind\` = '${corpusKind}'`)
        .select(['docId']).toArray()
      for (const id of new Set(sameSource.map(row => String(row.docId)))) {
        if (knownIds.has(id)) continue
        const rows = await chunks.query().filter(`\`docId\` = '${id.replace(/'/g, "''")}'`).toArray()
        if (rows.every(row => row.fileName === docInfo.fileName && row.corpusKind === docInfo.corpusKind
          && typeof row.importedAt === 'string' && row.importedAt <= docInfo.importedAt)) oldIds.add(id)
      }
    } finally { chunks.close() }
    const removed: string[] = []
    for (const id of oldIds) if (await removeDocumentInternal(projectPath, id)) removed.push(id)
    return removed
  } finally { docsTable.close() }
}

async function rollbackCurrentWrite(
  db: lancedb.Connection,
  chunkIds: readonly string[],
  docId: string,
): Promise<void> {
  try {
    const tableNames = await db.tableNames()
    const escapedDocId = docId.replace(/'/g, "''")
    for (const tableName of tableNames) {
      try {
        const table = await db.openTable(tableName)
        if (tableName === DOCS_TABLE_NAME) {
          await table.delete(`id = '${escapedDocId}'`)
        } else if (tableName === TABLE_NAME || tableName.startsWith(EMBEDDING_TABLE_PREFIX)) {
          for (const chunkId of chunkIds) {
            await table.delete(`id = '${chunkId.replace(/'/g, "''")}'`)
          }
        }
      } catch (error) {
        console.warn(`[AI Novel VectorStore] 回滚 ${tableName} 的本次写入失败:`, error)
      }
    }
  } catch (error) {
    console.warn('[AI Novel VectorStore] 读取回滚目标失败:', error)
  }
}

export async function addChunks(
  projectPath: string,
  docId: string,
  fileName: string,
  chunks: string[],
  embedding?: EmbeddingVectors,
  filePath?: string,
  metadata?: {
    chapterNumber?: number
    chapterTitle?: string
    corpusKind?: KnowledgeCorpusKind
    materialRole?: KnowledgeMaterialRole
    supersedes?: (document: DocumentInfo) => boolean
  },
): Promise<{ success: boolean; chunkCount: number; removed?: string[]; error?: string }> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => addChunksInternal(projectPath, docId, fileName, chunks, embedding, filePath, metadata))
}

function writtenTables(names: readonly string[]): KnowledgeTables {
  return {
    text: names.filter(name => name === TABLE_NAME || name === DOCS_TABLE_NAME),
    vectors: names.filter(name => name.startsWith(EMBEDDING_TABLE_PREFIX)),
  }
}

export async function tidyRebuiltVectors(projectPath: string, tableName: string): Promise<void> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () =>
    tidyKnowledgeTables(projectPath, () => getConnection(projectPath), () => ({ text: [], vectors: [tableName] })))
}

async function addChunksInternal(
  projectPath: string,
  docId: string,
  fileName: string,
  chunks: string[],
  embedding?: EmbeddingVectors,
  filePath?: string,
  metadata?: {
    chapterNumber?: number
    chapterTitle?: string
    corpusKind?: KnowledgeCorpusKind
    materialRole?: KnowledgeMaterialRole
    supersedes?: (document: DocumentInfo) => boolean
  },
): Promise<{ success: boolean; chunkCount: number; removed?: string[]; error?: string }> {
  if (!validateChunks(chunks)) {
    return { success: false, chunkCount: 0, error: 'KNOWLEDGE_BASE_CHUNKS_INVALID' }
  }
  const validation = validateVectorsForChunks(chunks, embedding?.vectors)
  if (validation.error) {
    return { success: false, chunkCount: 0, error: validation.error }
  }

  let db: lancedb.Connection | undefined
  let rollbackRequired = false
  let chunkIds: string[] = []
  let embeddingWrite: EmbeddingWrite | undefined
  try {
    const identity = embedding && normalizedIdentity(embedding.embeddingSpace)
    db = await getConnection(projectPath)
    const now = new Date().toISOString()
    const corpusKind = metadata?.corpusKind ?? 'unknown'
    const canonicalRecords: ChunkRecord[] = chunks.map((text, index) => ({
      id: randomUUID(),
      docId,
      fileName,
      text,
      chunkIndex: index,
      totalChunks: chunks.length,
      importedAt: now,
      chapterNumber: metadata?.chapterNumber,
      chapterTitle: metadata?.chapterTitle,
      corpusKind,
    }))
    chunkIds = canonicalRecords.map(record => record.id)
    const tableNames = await db.tableNames()
    const registry = await loadOrRegisterLegacyRegistry(projectPath, db, tableNames)

    if (identity && validation.vectors && validation.dimension !== undefined) {
      const existingSpace = spaceForIdentity(registry, identity, validation.dimension)
      const canonicalHasRows = tableNames.includes(TABLE_NAME)
        && await (await db.openTable(TABLE_NAME)).countRows() > 0
      if (!existingSpace && (registry.spaces.length > 0 || canonicalHasRows)) {
        const active = activeSpace(registry)
        console.warn('[AI Novel VectorStore] 导入的嵌入空间与现有索引不兼容，需要先显式重建', {
          incoming: { ...identity, vectorDimension: validation.dimension },
          active: active ? { modelFingerprint: active.modelFingerprint, vectorDimension: active.vectorDimension } : 'fts-only',
        })
        return {
          success: false,
          chunkCount: 0,
          error: 'EMBEDDING_SPACE_REINDEX_REQUIRED',
        }
      }
      const vectorRecords = canonicalRecords.map((record, index) => ({
        ...record,
        vector: validation.vectors![index],
      }))
      embeddingWrite = await appendEmbeddingRecords(
        projectPath,
        db,
        registry,
        vectorRecords,
        validation.dimension,
        identity,
      )
    }

    const docInfo: DocumentInfo = {
      id: docId,
      fileName,
      importedAt: now,
      chunkCount: chunks.length,
      filePath: filePath || '',
      corpusKind,
      ...(metadata?.materialRole ? { materialRole: metadata.materialRole } : {}),
    }
    rollbackRequired = true
    await writeDocumentInfo(db, tableNames, docInfo)

    await appendCanonicalRecords(db, await db.tableNames(), canonicalRecords)

    if (embeddingWrite) {
      await finaliseEmbeddingWrite(projectPath, db, registry, embeddingWrite)
    }

    rollbackRequired = false

    let removed: string[] | undefined
    if (metadata?.supersedes) {
      removed = []
      try {
        removed = await pruneSupersededDocuments(db, projectPath, docInfo, metadata.supersedes)
      } catch (error) {
        console.warn('[AI Novel VectorStore] 新文档已保存，旧文档清理未完成:', error)
      }
    }
    await tidyKnowledgeTables(projectPath, () => getConnection(projectPath), writtenTables)
    return { success: true, chunkCount: chunks.length, ...(removed ? { removed } : {}) }
  } catch (error) {
    if (rollbackRequired && db) {
      await rollbackCurrentWrite(db, chunkIds, docId)
    }
    if (rollbackRequired && db && embeddingWrite) {
      await compensateEmbeddingWrite(db, embeddingWrite, chunkIds)
    }
    console.error('[AI Novel VectorStore] 写入失败:', error)
    return { success: false, chunkCount: 0, error: knowledgeFailureCode(error) }
  }
}

async function changeTablesOrRestore<T>(db: lancedb.Connection, names: Iterable<string>, change: (tables: lancedb.Table[]) => Promise<T>): Promise<T> {
  const opened: Array<{ table: lancedb.Table; version: number }> = []
  try {
    for (const name of names) {
      const table = await db.openTable(name)
      opened.push({ table, version: await table.version() })
    }
    return await change(opened.map(({ table }) => table))
  } catch (error) {
    for (const { table, version } of opened.reverse()) {
      try { await table.checkout(version); await table.restore() }
      catch (rollbackError) { console.error('[AI Novel VectorStore] 恢复改动前的知识库表失败:', rollbackError) }
    }
    throw error
  } finally { for (const { table } of opened) table.close() }
}

async function documentVectors(db: lancedb.Connection, tableName: string, filter: string): Promise<Map<string, number[]> | undefined> {
  try {
    const rows = await withTable(db, tableName, table => table.query().where(`${filter} AND vector IS NOT NULL`).select(['text', 'vector']).toArray()) as Array<{ text: string; vector: unknown }>
    return new Map(rows.map(({ text, vector }) => [text, asNumberArray(vector)!]))
  } catch (error) {
    console.warn(`[AI Novel VectorStore] 向量表 ${tableName} 打不开，这次只更新字词:`, error)
    return undefined
  }
}

function retireUnwritableSpace(projectPath: string, unwritable: readonly string[]): EmbeddingSpaceRegistry | undefined {
  if (unwritable.length === 0) return undefined
  const registry = readRegistry(projectPath)
  const active = registry && activeSpace(registry)
  if (!registry || !active || !unwritable.includes(active.tableName)) return undefined
  writeRegistry(projectPath, { ...registry, activeGeneration: null, spaces: registry.spaces.map(space => space === active ? { ...space, status: 'inactive' } : space) })
  return registry
}

export async function replaceDocumentChunks(projectPath: string, docId: string, chunks: string[], copy: KnowledgeCopy): Promise<{ success: boolean; chunkCount: number; error?: string }> {
  const projectStorageRoot = getProjectDataRoot(projectPath)
  return withKnowledgeSourceGate(projectStorageRoot, async () => {
    let beforeRetiring: EmbeddingSpaceRegistry | undefined
    try {
      const db = await getConnection(projectPath)
      const vectorTables = (await db.tableNames()).filter(name => name.startsWith(EMBEDDING_TABLE_PREFIX))
      const filter = `\`docId\` = '${docId.replace(/'/g, "''")}'`
      const known = new Map<string, Map<string, number[]>>()
      for (const name of vectorTables) {
        const vectors = await documentVectors(db, name, filter)
        if (vectors) known.set(name, vectors)
      }
      await changeTablesOrRestore(db, [TABLE_NAME, DOCS_TABLE_NAME, ...known.keys()], async ([canonical, documents, ...writable]) => {
        const previous = await canonical.query().filter(filter).toArray()
        if (!previous.length || !validateChunks(chunks)) throw new Error('KNOWLEDGE_DOCUMENT_CHUNKS_MISSING')
        const records = chunks.map((text, chunkIndex) => ({ ...previous[0], id: randomUUID(), text, chunkIndex, totalChunks: chunks.length }))
        beforeRetiring = retireUnwritableSpace(projectPath, vectorTables.filter(name => !known.has(name)))
        for (const [index, vectors] of [...known.values()].entries()) {
          await writable[index].delete(filter)
          await appendCompatibleRecords(writable[index], records.filter(({ text }) => vectors.has(text)).map(record => ({ ...record, vector: vectors.get(record.text) })))
        }
        await canonical.mergeInsert('id').whenNotMatchedInsertAll()
          .whenNotMatchedBySourceDelete({ where: filter })
          .execute(recordsForSchema(records, await canonical.schema()))
        await documents.update({ where: `id = '${docId.replace(/'/g, "''")}'`, values: { chunkCount: chunks.length } })
        writeKnowledgeCopy(projectStorageRoot, docId, { ...copy, indexedHash: contentHash(copy.content), indexDirty: false })
      })
      queueKnowledgeTidy(projectPath, projectStorageRoot, () => getConnection(projectPath), writtenTables)
      return { success: true, chunkCount: chunks.length }
    } catch (error) {
      const registry = beforeRetiring
      if (registry) ignoreFailureSync('没能恢复停用前的登记，查资料先只按字词', () => writeRegistry(projectPath, registry))
      return { success: false, chunkCount: 0, error: knowledgeFailureCode(error) }
    }
  })
}

function documentSpaceToFill(projectPath: string, docId: string, embeddingSpace: KnownEmbeddingSpace): EmbeddingSpace | undefined {
  const registry = readRegistry(projectPath)
  const space = registry && activeSpace(registry)
  if (!space || space !== spaceForIdentity(registry, normalizedIdentity(embeddingSpace))) return undefined
  const copy = readKnowledgeCopy(getProjectDataRoot(projectPath), docId)
  return copy && !knowledgeCopyIndexed(copy) ? undefined : space
}

export async function documentChunksWithoutVectors(
  projectPath: string,
  docId: string,
  embeddingSpace: KnownEmbeddingSpace,
): Promise<{ space: EmbeddingSpace; ids: string[] } | undefined> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const space = documentSpaceToFill(projectPath, docId, embeddingSpace)
    if (!space) return undefined
    const db = await getConnection(projectPath)
    const filter = `\`docId\` = '${docId.replace(/'/g, "''")}'`
    const idsIn = async (name: string) => (await withTable(db, name, table => table.query().where(filter).select(['id']).toArray()) as Array<{ id: string }>).map(({ id }) => id)
    const stored = new Set(await idsIn(space.tableName))
    return { space, ids: (await idsIn(TABLE_NAME)).filter(id => !stored.has(id)) }
  })
}

export async function documentChunksToFill(projectPath: string, docId: string, embeddingSpace: KnownEmbeddingSpace, ids: readonly string[]): Promise<ChunkText[]> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () =>
    documentSpaceToFill(projectPath, docId, embeddingSpace) ? canonicalChunkTexts(await getConnection(projectPath), ids) : [])
}

export async function removeDocument(projectPath: string, docId: string): Promise<boolean> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => removeDocumentInternal(projectPath, docId))
}

async function removeDocumentInternal(projectPath: string, docId: string): Promise<boolean> {
  try {
    const db = await getConnection(projectPath)
    const registry = await loadOrRegisterLegacyRegistry(projectPath, db, await db.tableNames())
    const tableNames = await db.tableNames()
    const known = new Set([TABLE_NAME, DOCS_TABLE_NAME, ...registry.spaces.map(space => space.tableName)])
    const targets = tableNames.filter(name => known.has(name) || name.startsWith(EMBEDDING_TABLE_PREFIX))
    const escapedId = docId.replace(/'/g, "''")
    await changeTablesOrRestore(db, targets, async tables => {
      for (const [index, table] of tables.entries()) {
        const filter = targets[index] === DOCS_TABLE_NAME ? `id = '${escapedId}'` : `\`docId\` = '${escapedId}'`
        await table.delete(filter)
        if (await table.countRows(filter) > 0) throw new Error('KNOWLEDGE_DOCUMENT_ROWS_REMAIN')
      }
    })
  } catch (error) {
    console.error('[AI Novel VectorStore] 删除失败:', error)
    return false
  }
  try { fs.rmSync(knowledgeCopyPath(getProjectDataRoot(projectPath), docId), { force: true }) }
  catch (error) { console.warn('[AI Novel VectorStore] 资料已删除，副本文件没删掉:', error) }
  return true
}

export async function clearAll(projectPath: string): Promise<boolean> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => clearAllInternal(projectPath))
}

async function clearAllInternal(projectPath: string): Promise<boolean> {
  try {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    for (const tableName of tableNames) {
      if (tableName === TABLE_NAME || tableName === DOCS_TABLE_NAME || tableName.startsWith(EMBEDDING_TABLE_PREFIX)) {
        await db.dropTable(tableName)
      }
    }
    const filePath = registryPath(projectPath)
    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true })
    const copies = copiesDirectory(getProjectDataRoot(projectPath))
    if (fs.existsSync(copies)) {
      const stat = fs.lstatSync(copies)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('KNOWLEDGE_COPY_UNSAFE_PATH')
      fs.rmSync(copies, { recursive: true })
    }
    return true
  } catch (error) {
    console.error('[AI Novel VectorStore] 清空知识库失败:', error)
    return false
  }
}

function activeSpace(registry: EmbeddingSpaceRegistry): EmbeddingSpace | undefined {
  return registry.activeGeneration === null
    ? undefined
    : registry.spaces.find(space => space.generation === registry.activeGeneration)
}

function requestMatchesActiveSpace(space: EmbeddingSpace, { queryVector, embeddingSpace }: VectorQuery): boolean {
  if (!vectorIsUsable(queryVector, space.vectorDimension)) return false
  const fingerprint = embeddingSpace?.modelFingerprint?.trim()
  if (!fingerprint || fingerprint === LEGACY_MODEL_FINGERPRINT || fingerprint.startsWith(LEGACY_COMPAT_MODEL_PREFIX)) return false
  const requested = normalizedIdentity(embeddingSpace)
  return space.modelFingerprint === requested.modelFingerprint && space.distanceMetric === requested.distanceMetric
}

async function tableSupportsField(table: lancedb.Table, fieldName: string): Promise<boolean> {
  return (await table.schema()).fields.some(field => field.name === fieldName)
}

function withoutDocuments(documentIds: Iterable<unknown>): string {
  const ids = [...documentIds].map(id => `'${String(id).replace(/'/g, "''")}'`)
  return ids.length ? `\`docId\` NOT IN (${ids.join(', ')})` : ''
}

function excludedCorpusFilter(excludedCorpusKinds: readonly KnowledgeCorpusKind[]): string | undefined {
  const values = [...new Set(excludedCorpusKinds)]
  return values.length > 0
    ? `\`corpusKind\` NOT IN (${values.map(value => `'${value}'`).join(', ')})`
    : undefined
}

export async function search(
  projectPath: string,
  queryText: string,
  vector?: VectorQuery,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
): Promise<SearchResult[]> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => searchInternal(projectPath, queryText, vector, topK, excludedCorpusKinds))
}

async function searchInternal(
  projectPath: string,
  queryText: string,
  vector?: VectorQuery,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
): Promise<SearchResult[]> {
  let documentsTable: lancedb.Table | undefined
  try {
    const projectStorageRoot = getProjectDataRoot(projectPath)
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    if (!tableNames.includes(TABLE_NAME)) return []
    documentsTable = tableNames.includes(DOCS_TABLE_NAME) ? await db.openTable(DOCS_TABLE_NAME) : undefined
    const documents = documentsTable ? await documentsTable.query().toArray() : []
    const shelves = new Map(documents.map(row => [row.id, shelfOf(row)]))
    const hit = (row: { docId: string; fileName: string; text: string }, score: number): SearchResult =>
      ({ text: row.text, score, fileName: row.fileName, docId: row.docId, ...(shelves.get(row.docId) ?? { corpusKind: 'unknown' }) })

    let meaning: SearchResult[] = []
    if (vector && vectorIsUsable(vector.queryVector)) {
      try {
        const registry = await loadOrRegisterLegacyRegistry(projectPath, db, tableNames)
        const active = activeSpace(registry)
        if (active && tableNames.includes(active.tableName) && requestMatchesActiveSpace(active, vector)) {
          const vectorTable = await db.openTable(active.tableName)
          try {
          const corpusFilter = excludedCorpusFilter(excludedCorpusKinds)
          const scope = corpusFilter && await tableSupportsField(vectorTable, 'corpusKind') ? corpusFilter : undefined
          const results = await currentCopyHits(projectStorageRoot, documents, {
            topK, ranked: (count, stale) => {
              const filters = [scope, withoutDocuments(stale)].filter(Boolean)
              const query = vectorTable.search(vector.queryVector).limit(count)
              return (filters.length ? query.where(filters.join(' AND ')) : query).toArray()
            },
            documentId: row => row.docId,
          })
          meaning = results.map(row => hit(row, row._distance != null ? 1 / (1 + row._distance) : 0.5))
          } finally { vectorTable.close() }
        }
      } catch (error) {
        console.warn('[AI Novel VectorStore] 向量检索失败，只用全文检索结果:', error)
      }
    }

    const searchTerms = knowledgeTerms(textKnowledgeQuery(queryText))
    if (!searchTerms.length && meaning.length) return meaning
    let words: SearchResult[] = []
    let canonicalTable: lancedb.Table | undefined
    try {
      canonicalTable = await db.openTable(TABLE_NAME)
      const corpusFilter = excludedCorpusFilter(excludedCorpusKinds)
      const scope = corpusFilter && await tableSupportsField(canonicalTable, 'corpusKind') ? corpusFilter : ''
      const [rankWords, totalRows] = await Promise.all([searchWords(canonicalTable, searchTerms, scope), canonicalTable.countRows(scope || undefined)])
      words = (await currentCopyHits(projectStorageRoot, documents, {
        topK, ranked: rankWords({ totalRows }),
        documentId: ({ row }) => row.docId,
        distinct: hits => firstOfEach(hits, ({ row }) => JSON.stringify([row.fileName, row.text])),
      })).map(({ row }) => hit(row, 0.5))
    } catch (error) {
      console.warn('[AI Novel VectorStore] 纯文本检索失败:', error)
    } finally {
      canonicalTable?.close()
    }
    return fuseRecall(meaning, words, row => JSON.stringify([row.fileName, row.text])).slice(0, topK)
  } catch (error) {
    console.error('[AI Novel VectorStore] 检索失败:', error)
    return []
  } finally { documentsTable?.close() }
}

export async function readDocuments(projectPath: string): Promise<DocumentInfo[]> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => readDocumentsInternal(projectPath))
}

export async function listDocuments(projectPath: string): Promise<DocumentInfo[]> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => listDocumentsInternal(projectPath))
}

const PORTABLE_KNOWLEDGE_VERSION = 1 as const
const PORTABLE_KNOWLEDGE_DATE = '1970-01-01T00:00:00.000Z'

function exactPortableKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
}

function portableRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  return value as Record<string, unknown>
}

function portableText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  return value
}

function portableFileName(value: unknown): string {
  const fileName = portableText(value)
  if (fileName.length > 512 || path.posix.isAbsolute(fileName) || path.win32.isAbsolute(fileName)) {
    throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
  return fileName
}

function portableCorpusKind(value: unknown): KnowledgeCorpusKind {
  if (value !== 'reference' && value !== 'project-knowledge' && value !== 'unknown') {
    throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
  return value
}

function portableMaterialRole(value: unknown): { materialRole?: KnowledgeMaterialRole } {
  if (value === undefined || value === null) return {}
  if (!isKnowledgeMaterialRole(value)) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  return { materialRole: value }
}

export function parsePortableKnowledgeSnapshot(value: unknown): PortableKnowledgeSnapshot {
  const source = portableRecord(value)
  exactPortableKeys(source, ['version', 'documents'])
  if (source.version !== PORTABLE_KNOWLEDGE_VERSION || !Array.isArray(source.documents)) {
    throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
  const documentIds = new Set<string>()
  const documents = source.documents.map((item) => {
    const document = portableRecord(item)
    exactPortableKeys(document, ['docId', 'fileName', 'corpusKind', 'chunks',
      ...(document.materialRole === undefined ? [] : ['materialRole']),
      ...(document.copy === undefined ? [] : ['copy'])])
    const docId = portableText(document.docId)
    const fileName = portableFileName(document.fileName)
    const corpusKind = portableCorpusKind(document.corpusKind)
    if (documentIds.has(docId) || !Array.isArray(document.chunks) || document.chunks.length === 0) {
      throw new Error('PORTABLE_KNOWLEDGE_INVALID')
    }
    documentIds.add(docId)
    const chunks = document.chunks.map((item, index) => {
      const chunk = portableRecord(item)
      exactPortableKeys(chunk, ['chunkIndex', 'text'])
      if (chunk.chunkIndex !== index) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
      return { chunkIndex: index, text: portableText(chunk.text) }
    })
    let copy: KnowledgeCopy | undefined
    if (document.copy !== undefined) {
      const value = portableRecord(document.copy)
      exactPortableKeys(value, ['content', 'indexedHash', 'edited', 'indexDirty'])
      if (typeof value.content !== 'string' || typeof value.indexedHash !== 'string'
        || !/^[a-f0-9]{64}$/u.test(value.indexedHash)
        || typeof value.edited !== 'boolean' || typeof value.indexDirty !== 'boolean'
        || (!value.indexDirty && contentHash(value.content) !== value.indexedHash)) {
        throw new Error('PORTABLE_KNOWLEDGE_INVALID')
      }
      copy = { content: value.content, indexedHash: value.indexedHash, edited: value.edited, indexDirty: value.indexDirty }
    }
    return { docId, fileName, corpusKind, ...portableMaterialRole(document.materialRole), chunks, ...(copy ? { copy } : {}) }
  })
  documents.sort((left, right) => left.docId.localeCompare(right.docId))
  return { version: PORTABLE_KNOWLEDGE_VERSION, documents }
}

export function serializePortableKnowledgeSnapshot(snapshot: PortableKnowledgeSnapshot): Buffer {
  return Buffer.from(`${JSON.stringify(parsePortableKnowledgeSnapshot(snapshot))}\n`, 'utf8')
}

async function readPortableKnowledgeSnapshotInternal(projectStorageRoot: string): Promise<PortableKnowledgeSnapshot> {
  const dbPath = path.join(projectStorageRoot, 'lancedb')
  if (!fs.existsSync(dbPath)) return { version: PORTABLE_KNOWLEDGE_VERSION, documents: [] }
  const assertPhysicalTree = (entry: string): void => {
    const info = fs.lstatSync(entry, { bigint: true })
    if (info.isSymbolicLink() || path.resolve(fs.realpathSync.native(entry)) !== path.resolve(entry)) {
      throw new Error('PORTABLE_KNOWLEDGE_INVALID')
    }
    if (info.isDirectory()) {
      for (const name of fs.readdirSync(entry)) assertPhysicalTree(path.join(entry, name))
    } else if (!info.isFile() || info.nlink !== 1n) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
  const storageInfo = fs.lstatSync(projectStorageRoot)
  if (!storageInfo.isDirectory() || storageInfo.isSymbolicLink()
    || path.resolve(fs.realpathSync.native(projectStorageRoot)) !== path.resolve(projectStorageRoot)) {
    throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
  assertPhysicalTree(dbPath)
  const db = await openLanceDatabase(dbPath)
  try {
    const tableNames = await db.tableNames()
    const hasDocuments = tableNames.includes(DOCS_TABLE_NAME)
    const hasChunks = tableNames.includes(TABLE_NAME)
    if (!hasDocuments && !hasChunks) return { version: PORTABLE_KNOWLEDGE_VERSION, documents: [] }
    if (!hasDocuments || !hasChunks) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
    const documentsTable = await db.openTable(DOCS_TABLE_NAME)
    const chunksTable = await db.openTable(TABLE_NAME)
    try {
      const documentRows = await documentsTable.query().toArray()
      const chunkRows = await chunksTable.query()
        .select(['docId', 'fileName', 'text', 'chunkIndex', 'totalChunks', 'corpusKind']).toArray()
      const grouped = new Map<string, Array<{ chunkIndex: number; text: string; fileName: string; corpusKind: KnowledgeCorpusKind; totalChunks: number }>>()
      for (const row of chunkRows as Array<Record<string, unknown>>) {
        const docId = portableText(row.docId)
        const chunkIndex = row.chunkIndex
        const totalChunks = row.totalChunks
        if (!Number.isSafeInteger(chunkIndex) || (chunkIndex as number) < 0
          || !Number.isSafeInteger(totalChunks) || (totalChunks as number) <= 0) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
        const values = grouped.get(docId) ?? []
        values.push({ chunkIndex: chunkIndex as number, totalChunks: totalChunks as number,
          text: portableText(row.text), fileName: portableFileName(row.fileName), corpusKind: portableCorpusKind(row.corpusKind) })
        grouped.set(docId, values)
      }
      const documents = (documentRows as Array<Record<string, unknown>>).map((row) => {
        const docId = portableText(row.id)
        const fileName = portableFileName(row.fileName)
        const corpusKind = portableCorpusKind(row.corpusKind)
        const chunkCount = row.chunkCount
        const rows = grouped.get(docId) ?? []
        if (!Number.isSafeInteger(chunkCount) || chunkCount !== rows.length || rows.length === 0) {
          throw new Error('PORTABLE_KNOWLEDGE_INVALID')
        }
        rows.sort((left, right) => left.chunkIndex - right.chunkIndex)
        if (rows.some((chunk, index) => chunk.chunkIndex !== index || chunk.totalChunks !== rows.length
          || chunk.fileName !== fileName || chunk.corpusKind !== corpusKind)) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
        grouped.delete(docId)
        let copy: KnowledgeCopy | undefined
        if (typeof row.filePath === 'string' && row.filePath.startsWith(KNOWLEDGE_COPY_MARKER)) {
          copy = readKnowledgeCopy(projectStorageRoot, docId) ?? undefined
          if (!copy) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
        }
        return { docId, fileName, corpusKind, ...portableMaterialRole(row.materialRole), chunks: rows.map(chunk => ({ chunkIndex: chunk.chunkIndex, text: chunk.text })), ...(copy ? { copy } : {}) }
      })
      if (grouped.size > 0) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
      const snapshot = parsePortableKnowledgeSnapshot({ version: PORTABLE_KNOWLEDGE_VERSION, documents })
      assertPhysicalTree(dbPath)
      return snapshot
    } finally {
      documentsTable.close()
      chunksTable.close()
    }
  } finally { db.close() }
}

export async function readPortableKnowledgeSnapshot(projectStorageRoot: string): Promise<PortableKnowledgeSnapshot> {
  return withKnowledgeSourceGate(projectStorageRoot, () => readPortableKnowledgeSnapshotInternal(projectStorageRoot))
}

export async function restorePortableKnowledgeSnapshot(
  projectStorageRoot: string,
  value: unknown,
): Promise<PortableKnowledgeSnapshot> {
  const snapshot = parsePortableKnowledgeSnapshot(value)
  return withKnowledgeSourceGate(projectStorageRoot, async () => {
    const dbPath = path.join(projectStorageRoot, 'lancedb')
    if (fs.existsSync(dbPath) || fs.existsSync(path.join(projectStorageRoot, EMBEDDING_REGISTRY_FILE))) {
      throw new Error('PORTABLE_KNOWLEDGE_TARGET_EXISTS')
    }
    if (snapshot.documents.length === 0) return snapshot
    fs.mkdirSync(dbPath, { recursive: false })
    const db = await openLanceDatabase(dbPath)
    try {
      const documentRows: DocumentInfo[] = snapshot.documents.map(document => ({
        id: document.docId,
        fileName: document.fileName,
        importedAt: PORTABLE_KNOWLEDGE_DATE,
        chunkCount: document.chunks.length,
        filePath: document.copy ? `${KNOWLEDGE_COPY_MARKER}${document.docId}` : '',
        corpusKind: document.corpusKind,
        ...(document.materialRole ? { materialRole: document.materialRole } : {}),
      }))
      const chunkRows: ChunkRecord[] = snapshot.documents.flatMap(document => document.chunks.map(chunk => ({
        id: `portable:${createHash('sha256').update(`${document.docId}\0${chunk.chunkIndex}\0${chunk.text}`).digest('hex')}`,
        docId: document.docId,
        fileName: document.fileName,
        text: chunk.text,
        chunkIndex: chunk.chunkIndex,
        totalChunks: document.chunks.length,
        importedAt: PORTABLE_KNOWLEDGE_DATE,
        corpusKind: document.corpusKind,
      })))
      await db.createTable(DOCS_TABLE_NAME, documentRows)
      const chunks = await db.createTable(TABLE_NAME, recordsForSchema(chunkRows, canonicalChunkSchema()), { schema: canonicalChunkSchema() })
      chunks.close()
    } finally { db.close() }
    for (const document of snapshot.documents) {
      if (document.copy) writeKnowledgeCopy(projectStorageRoot, document.docId, document.copy)
    }
    const rebuilt = await readPortableKnowledgeSnapshotInternal(projectStorageRoot)
    if (serializePortableKnowledgeSnapshot(rebuilt).compare(serializePortableKnowledgeSnapshot(snapshot)) !== 0) {
      throw new Error('PORTABLE_KNOWLEDGE_REBUILD_FAILED')
    }
    return rebuilt
  })
}

export async function verifyPortableKnowledgeSnapshot(projectStorageRoot: string, value: unknown): Promise<boolean> {
  const expected = serializePortableKnowledgeSnapshot(parsePortableKnowledgeSnapshot(value))
  return withKnowledgeSourceGate(projectStorageRoot, async () => (
    expected.compare(serializePortableKnowledgeSnapshot(await readPortableKnowledgeSnapshotInternal(projectStorageRoot))) === 0
  ))
}

interface DocumentRow { id: string; fileName: string; importedAt: string; chunkCount: number; filePath?: string; corpusKind?: KnowledgeCorpusKind; materialRole?: unknown }

function shelfOf(row: Pick<DocumentRow, 'corpusKind' | 'materialRole'>): Pick<DocumentInfo, 'corpusKind' | 'materialRole'> {
  return { corpusKind: row.corpusKind ?? 'unknown', ...(isKnowledgeMaterialRole(row.materialRole) ? { materialRole: row.materialRole } : {}) }
}

function documentFromRow(row: DocumentRow): DocumentInfo {
  return {
    id: row.id,
    fileName: row.fileName,
    importedAt: row.importedAt,
    chunkCount: row.chunkCount,
    filePath: row.filePath || '',
    ...shelfOf(row),
  }
}

async function readDocumentsInternal(projectPath: string): Promise<DocumentInfo[]> {
  const db = await getConnection(projectPath)
  if (!(await db.tableNames()).includes(DOCS_TABLE_NAME)) return []
  const table = await db.openTable(DOCS_TABLE_NAME)
  await ensureCorpusKindColumn(table)
  const rows = await table.query().toArray()
  return rows.map(documentFromRow)
}

async function listDocumentsInternal(projectPath: string): Promise<DocumentInfo[]> {
  try {
    return await readDocumentsInternal(projectPath)
  } catch {
    return []
  }
}

export interface DocumentIntegrity {
  docId: string
  corpusKind: KnowledgeCorpusKind
  chunkCount: number
  chunkSetHash: string
  complete: boolean
  embeddingGenerations: Array<{
    generation: number | null
    tableName: string
    status: EmbeddingSpaceStatus | 'unregistered'
    chunkCount: number
    complete: boolean
  }>
}

export function hashCanonicalChunkSet(chunks: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(chunks), 'utf8').digest('hex')
}

export async function getDocumentIntegrity(
  projectPath: string,
  docId: string,
): Promise<DocumentIntegrity | null> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => getDocumentIntegrityInternal(projectPath, docId))
}

async function getDocumentIntegrityInternal(
  projectPath: string,
  docId: string,
): Promise<DocumentIntegrity | null> {
  const db = await getConnection(projectPath)
  const stored = storedRegistry(projectPath, await db.tableNames())
  const tableNames = await db.tableNames()
  const escapedId = docId.replace(/'/g, "''")
  let chunkRows: Array<{ id: string; chunkIndex: number; totalChunks: number; text: string; corpusKind?: KnowledgeCorpusKind }> = []
  if (tableNames.includes(TABLE_NAME)) {
    const chunksTable = await db.openTable(TABLE_NAME)
    await ensureCorpusKindColumn(chunksTable)
    chunkRows = await chunksTable.query()
      .filter(`\`docId\` = '${escapedId}'`)
      .select(['id', 'chunkIndex', 'totalChunks', 'text', 'corpusKind'])
      .toArray() as typeof chunkRows
  }
  let documentRows: Array<{ id: string; chunkCount: number; corpusKind?: KnowledgeCorpusKind }> = []
  if (tableNames.includes(DOCS_TABLE_NAME)) {
    const docsTable = await db.openTable(DOCS_TABLE_NAME)
    await ensureCorpusKindColumn(docsTable)
    documentRows = await docsTable.query()
      .filter(`id = '${escapedId}'`)
      .select(['id', 'chunkCount', 'corpusKind'])
      .toArray() as typeof documentRows
  }
  const ordered = [...chunkRows].sort((left, right) => left.chunkIndex - right.chunkIndex)
  const document = documentRows[0]
  const corpusKind = document?.corpusKind ?? ordered[0]?.corpusKind ?? 'unknown'
  const canonicalComplete = documentRows.length === 1
    && ordered.length > 0
    && document?.chunkCount === ordered.length
    && new Set(ordered.map(row => row.id)).size === ordered.length
    && ordered.every((row, index) => (
      row.chunkIndex === index
      && row.totalChunks === ordered.length
      && (row.corpusKind ?? 'unknown') === corpusKind
      && typeof row.text === 'string'
    ))

  const registry = stored ?? await inferLegacyRegistry(db, tableNames)
  const registeredByTable = new Map(registry.spaces.map(space => [space.tableName, space] as const))
  const physicalEmbeddingTables = new Set(
    tableNames.filter(tableName => tableName.startsWith(EMBEDDING_TABLE_PREFIX)),
  )
  for (const space of registry.spaces) {
    physicalEmbeddingTables.add(space.tableName)
  }
  const canonicalByIndex = new Map(ordered.map(row => [row.chunkIndex, row] as const))
  const embeddingGenerations: DocumentIntegrity['embeddingGenerations'] = []
  for (const tableName of [...physicalEmbeddingTables].sort()) {
    let rows: Array<{
      id?: unknown
      chunkIndex?: unknown
      totalChunks?: unknown
      text?: unknown
      vector?: unknown
      corpusKind?: KnowledgeCorpusKind
    }> = []
    if (tableNames.includes(tableName)) {
      const table = await db.openTable(tableName)
      await ensureCorpusKindColumn(table)
      rows = await table.query()
        .filter(`\`docId\` = '${escapedId}'`)
        .toArray() as typeof rows
    }
    const registered = registeredByTable.get(tableName)
    const matchesCanonical = canonicalComplete
      && !!registered
      && new Set(rows.map(row => row.chunkIndex)).size === rows.length
      && rows.every(row => {
        const canonical = canonicalByIndex.get(row.chunkIndex as number)
        return canonical !== undefined
          && row.totalChunks === ordered.length
          && row.id === canonical.id
          && row.text === canonical.text
          && (row.corpusKind ?? 'unknown') === corpusKind
          && vectorIsUsable(row.vector, registered.vectorDimension)
      })
    embeddingGenerations.push({
      generation: registered?.generation ?? null,
      tableName,
      status: registered?.status ?? 'unregistered',
      chunkCount: rows.length,
      complete: rows.length === 0 || matchesCanonical,
    })
  }
  if (
    documentRows.length === 0
    && chunkRows.length === 0
    && embeddingGenerations.every(generation => generation.chunkCount === 0)
  ) return null
  return {
    docId,
    corpusKind,
    chunkCount: ordered.length,
    chunkSetHash: hashCanonicalChunkSet(ordered.map(row => row.text)),
    complete: canonicalComplete && embeddingGenerations.every(generation => (
      generation.status === 'building' || generation.complete
    )),
    embeddingGenerations,
  }
}

export async function getStats(projectPath: string): Promise<KBStats> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => getStatsInternal(projectPath))
}

async function getStatsInternal(projectPath: string): Promise<KBStats> {
  try {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    if (!tableNames.includes(TABLE_NAME)) {
      return { documentCount: 0, totalChunks: 0, vectorDimension: 0 }
    }
    const docs = tableNames.includes(DOCS_TABLE_NAME)
      ? await (await db.openTable(DOCS_TABLE_NAME)).countRows()
      : 0
    const registry = await loadOrRegisterLegacyRegistry(projectPath, db, tableNames)
    const active = activeSpace(registry)
    return {
      documentCount: docs,
      totalChunks: await (await db.openTable(TABLE_NAME)).countRows(),
      vectorDimension: active?.vectorDimension ?? 0,
    }
  } catch {
    return { documentCount: 0, totalChunks: 0, vectorDimension: 0 }
  }
}

function indexedSpaceForIdentity(registry: EmbeddingSpaceRegistry, identity: KnownEmbeddingSpace): EmbeddingSpace | undefined {
  const space = spaceForIdentity(registry, normalizedIdentity(identity))
  return space?.status === 'inactive' ? undefined : space
}

async function vectorisedIdsForSpace(db: lancedb.Connection, space: EmbeddingSpace | undefined): Promise<Set<string>> {
  if (!space) return new Set()
  return new Set(await idsWithVectors(db, space) as string[])
}

export interface UnindexedChunks {
  count: number
  resumable?: true
}

export async function getChunksWithoutVectors(
  projectPath: string,
  embeddingSpace: KnownEmbeddingSpace,
): Promise<UnindexedChunks> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    if (!tableNames.includes(TABLE_NAME)) return { count: 0 }
    const registry = await loadOrRegisterLegacyRegistry(projectPath, db, tableNames)
    const space = indexedSpaceForIdentity(registry, embeddingSpace)
    const vectorised = await vectorisedIdsForSpace(db, space)
    const count = (await canonicalChunkIds(db)).filter(id => !vectorised.has(id)).length
    return { count, ...(space?.status === 'building' && vectorised.size > 0 ? { resumable: true } : {}) }
  })
}
