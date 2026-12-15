import { describe, expect, it } from 'vitest'
import { knowledgeDocumentRole } from '../knowledge-document-role'

const linked = new Map([['chapter-doc', 3]])

describe('knowledgeDocumentRole', () => {
  it('拆书导入的文档是拆书参考，即使它带着别的声明或关联', () => {
    expect(knowledgeDocumentRole({ id: 'ref', corpusKind: 'reference' }, linked)).toBe('reference')
    expect(knowledgeDocumentRole({ id: 'chapter-doc', corpusKind: 'reference', materialRole: 'author-material' }, linked)).toBe('reference')
  })

  it('导入时声明过的按声明，定稿章节还没关联章号也不算创作资料', () => {
    expect(knowledgeDocumentRole({ id: 'just-finalized', corpusKind: 'project-knowledge', materialRole: 'finalized-chapter' }, linked)).toBe('finalized-chapter')
    expect(knowledgeDocumentRole({ id: 'notes', corpusKind: 'project-knowledge', materialRole: 'author-material' }, linked)).toBe('author-material')
  })

  it.each(['project-knowledge', 'unknown'] as const)('没有声明的旧 %s 文档按定稿关联区分', corpusKind => {
    expect(knowledgeDocumentRole({ id: 'chapter-doc', corpusKind }, linked)).toBe('finalized-chapter')
    expect(knowledgeDocumentRole({ id: 'old-notes', corpusKind, materialRole: null }, linked)).toBe('author-material')
  })
})
