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
export interface KnowledgeLaneLimits { recall: number; perDocument: number; candidates: number }
export const KNOWLEDGE_LANE_LIMITS: Readonly<Record<KnowledgeLane, KnowledgeLaneLimits>> = {
  author: { recall: 16, perDocument: 4, candidates: 28 },
  history: { recall: 5, perDocument: 2, candidates: 12 },
}
export interface KnowledgePassage {
  lane: KnowledgeLane
  documentId: string; chunkId: string; chunkIndex: number; fileName: string; text: string
  contentHash: string; documentChunkCount: number; documentChunkSetHash: string
  rank: number; score: number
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
export function knowledgeInPrompt(snapshot: GenerationKnowledgeSnapshot, included: readonly { sourceId: string }[] | undefined): GenerationKnowledgeSnapshot {
  if (snapshot.version === 1 || !included) return snapshot
  const used = new Set(included.map(source => source.sourceId))
  return { ...snapshot, passages: snapshot.passages.filter(passage => used.has(knowledgeSourceId(passage))) }
}
export function knowledgeLaneOf(
  document: KnowledgeRoleEvidence, linkedChapters: ReadonlyMap<string, number>, chapterNumber: number,
): KnowledgeLane | null {
  const role = knowledgeDocumentRole(document, linkedChapters)
  if (role === 'author-material') return 'author'
  if (role === 'reference') return null
  const chapter = linkedChapters.get(document.id)
  return chapter !== undefined && chapter < chapterNumber ? 'history' : null
}
export function knowledgeLanesCurrent(
  snapshot: GenerationKnowledgeSnapshotV2, documents: readonly KnowledgeRoleEvidence[], linkedChapters: ReadonlyMap<string, number>,
): boolean {
  const lanes = new Map(documents.map(document => [document.id, knowledgeLaneOf(document, linkedChapters, snapshot.chapterNumber)]))
  return snapshot.passages.every(({ lane, documentId }) => lanes.get(documentId) === lane)
}
