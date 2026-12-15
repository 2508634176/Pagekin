import path from 'node:path'
import * as lance from '@lancedb/lancedb'
import { captureKnowledgePassages, type KnowledgeSearch } from '../../electron/services/generation-knowledge-source'
import type { EmbeddingSpaceIdentity } from '../../electron/vector-store'
import type { GenerationKnowledgeItem, GenerationKnowledgeSnapshotV1, GenerationKnowledgeSnapshotV2, KnowledgePassage } from '../../src/shared/generation-knowledge'

export interface TextSearch {
  projectStorageRoot: string; query: string; topK?: number
  queryVector?: number[]; embeddingSpace?: EmbeddingSpaceIdentity
}

export function textSearch({ projectStorageRoot, query, topK = 5, queryVector, embeddingSpace }: TextSearch): KnowledgeSearch {
  return { projectStorageRoot, query: { version: 2, fields: [{ kind: 'author-request', text: query }] }, lanes: ['author'], chapterNumber: 1, linkedChapters: new Map(),
    limits: { author: { recall: topK, perDocument: topK, candidates: topK }, history: { recall: 0, perDocument: 0, candidates: 0 } },
    ...(queryVector && embeddingSpace ? { vector: { queryVector, embeddingSpace } } : {}) }
}

export async function matchedPassages(search: TextSearch): Promise<KnowledgePassage[]> {
  return (await captureKnowledgePassages(textSearch(search))).passages.filter(passage => passage.matchedBy !== 'whole-library')
}

export function version2Snapshot(passages: KnowledgePassage[], chapterNumber: number): GenerationKnowledgeSnapshotV2 {
  return { version: 2, purpose: 'chapter-draft', chapterNumber, query: { version: 2, fields: [] }, outcome: { kind: 'searched' }, lanes: [], passages: structuredClone(passages) }
}

export async function version1Snapshot(search: TextSearch): Promise<GenerationKnowledgeSnapshotV1> {
  const passages = await matchedPassages(search)
  const db = await lance.connect(path.join(search.projectStorageRoot, 'lancedb'))
  const tables: lance.Table[] = []
  try {
    for (const name of ['chunks', 'documents']) tables.push(await db.openTable(name))
    const [canonicalRevision, documentsRevision] = await Promise.all(tables.map(table => table.version()))
    const kinds = new Map((await tables[0]!.query().toArray()).map(row => [row.id as string, (row.corpusKind ?? 'unknown') as GenerationKnowledgeItem['corpusKind']]))
    return { version: 1, state: passages.length ? 'stored' : 'empty', storageState: 'present', query: search.query, topK: search.topK ?? 5, canonicalRevision: canonicalRevision!, documentsRevision: documentsRevision!,
      items: passages.map(({ chunkId, documentId, chunkIndex, text, fileName, score, contentHash, documentChunkCount, documentChunkSetHash }) => ({
        revision: canonicalRevision!, chunkId, documentId, chunkIndex, text, fileName, score, corpusKind: kinds.get(chunkId)!, contentHash, documentChunkCount, documentChunkSetHash })) }
  } finally { for (const table of tables) table.close(); db.close() }
}
