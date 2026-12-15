import { knowledgeDocumentRole, type KnowledgeRoleEvidence } from './knowledge-document-role'
import type { KnowledgeQuery } from './knowledge-query'
import type { KnowledgeRanking } from './knowledge-ranking'

export interface GenerationKnowledgeItem {
  revision: number
  chunkId: string; documentId: string; chunkIndex: number; text: string; fileName: string; score: number
  corpusKind: 'reference' | 'project-knowledge' | 'unknown'
  contentHash: string; documentChunkCount: number; documentChunkSetHash: string
  rank?: number
}
export interface GenerationKnowledgeSnapshotV1 {
  version: 1
  state: 'empty' | 'stored'
  storageState: 'absent' | 'empty' | 'present'
  query: string; topK: number
  canonicalRevision: number | null; documentsRevision: number | null
  items: GenerationKnowledgeItem[]
  ranking?: KnowledgeRanking
}

export type KnowledgeLane = 'author' | 'history'
export interface KnowledgePassage {
  lane: KnowledgeLane
  documentId: string; chunkId: string; chunkIndex: number; fileName: string; text: string
  contentHash: string; documentChunkCount: number; documentChunkSetHash: string
  rank: number
  matchedBy: 'meaning' | 'words' | 'both' | 'whole-library'
}
export interface KnowledgeLaneResult { lane: KnowledgeLane; documents: number; staleDocuments: number }
export type KnowledgeOutcome =
  | { kind: 'searched' }
  | { kind: 'unavailable'; reason: 'legacy-migration' | 'native-unavailable' | 'busy' | 'read-failed' }
export interface GenerationKnowledgeSnapshotV2 {
  version: 2
  purpose: 'chapter-draft' | 'review' | 'revision'; chapterNumber: number
  query: KnowledgeQuery; outcome: KnowledgeOutcome
  lanes: KnowledgeLaneResult[]; passages: KnowledgePassage[]
  ranking?: KnowledgeRanking
}
export type GenerationKnowledgeSnapshot = GenerationKnowledgeSnapshotV1 | GenerationKnowledgeSnapshotV2

export function knowledgeSourceId(passage: Pick<KnowledgePassage, 'documentId' | 'chunkId'>): string {
  return `kb:${passage.documentId}:${passage.chunkId}`
}
export function knowledgeSources(snapshot: GenerationKnowledgeSnapshot): { sourceId: string; revision: number; text: string }[] {
  const passages = snapshot.version === 1 ? snapshot.items : snapshot.passages.map(passage => ({ ...passage, revision: 1 }))
  return passages.map(passage => ({ sourceId: knowledgeSourceId(passage), revision: passage.revision, text: passage.text }))
}
export function knowledgeLanesCurrent(
  snapshot: GenerationKnowledgeSnapshotV2, documents: readonly KnowledgeRoleEvidence[], linkedChapters: ReadonlyMap<string, number>,
): boolean {
  const roles = new Map(documents.map(document => [document.id, knowledgeDocumentRole(document, linkedChapters)]))
  return snapshot.passages.every(({ lane, documentId }) => {
    if (lane === 'author') return roles.get(documentId) === 'author-material'
    const chapter = linkedChapters.get(documentId)
    return roles.get(documentId) === 'finalized-chapter' && chapter !== undefined && chapter < snapshot.chapterNumber
  })
}
