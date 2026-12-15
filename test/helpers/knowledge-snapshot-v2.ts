import type { GenerationKnowledgeSnapshotV1, GenerationKnowledgeSnapshotV2, KnowledgeLane } from '../../src/shared/generation-knowledge'

export function asVersion2(captured: GenerationKnowledgeSnapshotV1, chapterNumber: number, laneOf: (fileName: string) => KnowledgeLane = () => 'author'): GenerationKnowledgeSnapshotV2 {
  return {
    version: 2, purpose: 'chapter-draft', chapterNumber,
    query: { version: 2, fields: [{ kind: 'title', text: captured.query }] },
    outcome: { kind: 'searched' }, lanes: [],
    passages: captured.items.map(({ documentId, chunkId, chunkIndex, fileName, text, contentHash, documentChunkCount, documentChunkSetHash }, index) => ({
      lane: laneOf(fileName), documentId, chunkId, chunkIndex, fileName, text, contentHash, documentChunkCount, documentChunkSetHash,
      rank: index + 1, matchedBy: 'words',
    })),
  }
}
