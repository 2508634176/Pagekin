import fs from 'node:fs'
import path from 'node:path'
import * as lance from '@lancedb/lancedb'
import { Field, FixedSizeList, Float32, Int32, Schema, Utf8 } from 'apache-arrow'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matchedPassages, textSearch, version1Snapshot, version2Snapshot } from '../../../test/helpers/captured-knowledge'
import { freezeKnowledgeCandidates, recallKnowledgeCandidates, verifyGenerationKnowledge } from '../generation-knowledge-source'

const reads = vi.hoisted(() => ({ count: 0 }))
vi.mock('../../lance-database', async importOriginal => {
  const original = await importOriginal<typeof import('../../lance-database')>()
  const counted = <T extends object>(target: T, replace: (name: string | symbol, method: (...args: unknown[]) => unknown) => ((...args: unknown[]) => unknown) | undefined): T => new Proxy(target, {
    get(object, name) {
      const value = Reflect.get(object, name, object)
      if (typeof value !== 'function') return value
      const method = value.bind(object)
      return replace(name, method) ?? method
    },
  })
  return {
    ...original,
    openLanceDatabase: async (...args: Parameters<typeof original.openLanceDatabase>) => counted(await original.openLanceDatabase(...args), (name, open) => name !== 'openTable' ? undefined
      : async (...openArgs) => counted(await open(...openArgs) as lance.Table, (tableMethod, read) => tableMethod !== 'query' && tableMethod !== 'vectorSearch' ? undefined
        : (...readArgs) => { reads.count++; return read(...readArgs) })),
  }
})

const PASSAGES = 5
const meaning = { queryVector: [0, 0], embeddingSpace: { modelFingerprint: 'synthetic', distanceMetric: 'l2' as const } }
let root: string
beforeEach(async () => {
  const parent = path.resolve('.runtime/.cache')
  fs.mkdirSync(parent, { recursive: true }); root = fs.mkdtempSync(path.join(parent, 'kbbatch-'))
  const rows = Array.from({ length: PASSAGES }, (_, index) => ({ id: `chunk-${index}`, docId: `doc-${index}`, fileName: `资料${index}.md`, text: `潮钟第${index}条`, chunkIndex: 0, totalChunks: 1, importedAt: '2026-12-15', corpusKind: 'project-knowledge' }))
  await withTable(async db => {
    const fields = Object.entries(rows[0]!).map(([name, value]) => new Field(name, typeof value === 'number' ? new Int32() : new Utf8()))
    const vector = new Field('vector', new FixedSizeList(2, new Field('item', new Float32())))
    for (const table of [
      await db.createTable('chunks', rows),
      await db.createTable('documents', rows.map(({ docId, fileName, corpusKind }) => ({ id: docId, fileName, chunkCount: 1, corpusKind, filePath: 'author-original' }))),
      await db.createTable('chunks__space_1', rows.map((row, index) => ({ ...row, vector: [index, 0] })), { schema: new Schema([...fields, vector]) }),
    ]) table.close()
  })
  fs.writeFileSync(path.join(root, 'embedding-spaces.json'), JSON.stringify({ version: 1, activeGeneration: 1, spaces: [{ generation: 1, tableName: 'chunks__space_1', modelFingerprint: 'synthetic', vectorDimension: 2, distanceMetric: 'l2', status: 'active', createdAt: '2026-12-15' }] }))
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

async function withTable(run: (db: lance.Connection) => Promise<unknown>) {
  const db = await lance.connect(path.join(root, 'lancedb'))
  try { await run(db) } finally { db.close() }
}
const update = (name: string, where: string, values: Record<string, string | number>) => withTable(async db => {
  const table = await db.openTable(name)
  try { await table.update({ where, values }) } finally { table.close() }
})
const search = (topK: number, vector = {}) => ({ projectStorageRoot: root, query: '潮钟', topK, ...vector })
const capture = (topK: number, vector = {}) => matchedPassages(search(topK, vector))
const recall = (topK: number) => recallKnowledgeCandidates(textSearch(search(topK, meaning)))
const freeze = async (topK: number) => {
  const recalled = await recall(topK)
  reads.count = 0
  return (await freezeKnowledgeCandidates(root, recalled, recalled.flatMap(lane => lane.candidates)))!.passages
}
const verified = async (topK: number, version: 1 | 2) => {
  const snapshot = version === 1 ? await version1Snapshot(search(topK)) : version2Snapshot(await capture(topK), 3)
  reads.count = 0
  await verifyGenerationKnowledge({ projectStorageRoot: root, snapshot })
  return snapshot.version === 1 ? snapshot.items : snapshot.passages
}

describe('reading a chapter\'s knowledge passages (#1312)', () => {
  it.each<[string, (topK: number) => Promise<{ documentId: string }[]>]>([
    ['finding passages by words', topK => capture(topK)],
    ['finding passages by meaning', topK => capture(topK, meaning)],
    ['freezing reranked passages', freeze],
    ['verifying a version 1 snapshot', topK => verified(topK, 1)],
    ['verifying a version 2 snapshot', topK => verified(topK, 2)],
  ])('%s reads the library as often for several passages as for one', async (_name, run) => {
    const readsFor = async (topK: number) => {
      reads.count = 0
      const passages = await run(topK)
      expect(new Set(passages.map(item => item.documentId)).size).toBe(topK)
      return reads.count
    }
    const one = await readsFor(1)
    expect(one).toBeGreaterThan(0)
    expect(await readsFor(PASSAGES - 1)).toBe(one)
  })

  it('keeps the search order of the passages', async () => {
    const expected = ['chunk-0', 'chunk-1', 'chunk-2', 'chunk-3', 'chunk-4']
    expect((await capture(PASSAGES, meaning)).map(item => item.chunkId)).toEqual(expected)
    const recalled = await recall(PASSAGES)
    const frozen = await freezeKnowledgeCandidates(root, recalled, recalled.flatMap(lane => lane.candidates).reverse())
    expect(frozen?.passages.map(item => item.chunkId)).toEqual([...expected].reverse())
  })

  it.each([
    ['DOCUMENT_INCOMPLETE', 0, 1],
    ['SOURCE_STALE', 1, 0],
  ] as const)('reports %s when that is what is wrong with the first passage', async (code, incomplete, stale) => {
    await update('documents', `id = 'doc-${incomplete}'`, { chunkCount: 7 })
    const recalled = await recall(PASSAGES), candidates = recalled.flatMap(lane => lane.candidates)
    candidates[stale]!.chunkId = 'no-such-chunk'
    const frozen = freezeKnowledgeCandidates(root, recalled, candidates)
    if (code === 'SOURCE_STALE') await expect(frozen).resolves.toBeNull()
    else await expect(frozen).rejects.toThrow(`GENERATION_KNOWLEDGE_${code}`)
  })

  it('reports the first damaged search row before a later row without an id', async () => {
    await update('chunks__space_1', "id = 'chunk-0'", { text: '过时向量镜像' })
    await update('chunks__space_1', "id = 'chunk-1'", { id: '' })
    await expect(capture(PASSAGES, meaning)).rejects.toThrow('GENERATION_KNOWLEDGE_VECTOR_CANONICAL_MISMATCH')
  })
})
