import { describe, expect, it } from 'vitest'
import { knowledgeLanesCurrent, type GenerationKnowledgeSnapshotV2, type KnowledgeLane } from '../generation-knowledge'
import type { KnowledgeRoleEvidence } from '../knowledge-document-role'

const snapshotOf = (lane: KnowledgeLane): GenerationKnowledgeSnapshotV2 => ({
  version: 2, purpose: 'chapter-draft', chapterNumber: 3, query: { version: 2, fields: [] }, outcome: { kind: 'searched' }, lanes: [],
  passages: [{ lane, documentId: 'doc', chunkId: 'doc-0', chunkIndex: 0, fileName: '资料.txt', text: '潮钟', contentHash: '', documentChunkCount: 1, documentChunkSetHash: '', rank: 1, score: 0.5, matchedBy: 'words' }],
})
const declared = (materialRole: KnowledgeRoleEvidence['materialRole']): KnowledgeRoleEvidence[] => [{ id: 'doc', corpusKind: 'project-knowledge', materialRole }]

describe('knowledgeLanesCurrent', () => {
  it.each<[string, KnowledgeRoleEvidence[], number | undefined, boolean, boolean]>([
    ['声明为创作资料', declared('author-material'), undefined, true, false],
    ['声明为定稿章节但没有定稿关联', declared('finalized-chapter'), undefined, false, false],
    ['声明为定稿章节并关联更早的章', declared('finalized-chapter'), 2, false, true],
    ['声明为定稿章节并关联本章', declared('finalized-chapter'), 3, false, false],
    ['没有声明也没有关联的旧资料', declared(null), undefined, true, false],
    ['没有声明但关联更早的章', declared(null), 2, false, true],
    ['拆书参考', [{ id: 'doc', corpusKind: 'reference' }], undefined, false, false],
    ['复核没读到的文档', [], 2, false, false],
  ])('%s', (_name, documents, chapter, author, history) => {
    const linked = new Map(chapter === undefined ? [] : [['doc', chapter]])
    expect(knowledgeLanesCurrent(snapshotOf('author'), documents, linked)).toBe(author)
    expect(knowledgeLanesCurrent(snapshotOf('history'), documents, linked)).toBe(history)
  })
})
