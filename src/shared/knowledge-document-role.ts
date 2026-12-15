export const KNOWLEDGE_MATERIAL_ROLES = ['author-material', 'finalized-chapter'] as const
export type KnowledgeMaterialRole = (typeof KNOWLEDGE_MATERIAL_ROLES)[number]
export type KnowledgeDocumentRole = KnowledgeMaterialRole | 'reference'

export function isKnowledgeMaterialRole(value: unknown): value is KnowledgeMaterialRole {
  return (KNOWLEDGE_MATERIAL_ROLES as readonly unknown[]).includes(value)
}

export function knowledgeDocumentRole(
  document: { id: string; corpusKind: 'reference' | 'project-knowledge' | 'unknown'; materialRole?: KnowledgeMaterialRole | null },
  linkedChapters: ReadonlyMap<string, number>,
): KnowledgeDocumentRole {
  if (document.corpusKind === 'reference') return 'reference'
  return document.materialRole ?? (linkedChapters.has(document.id) ? 'finalized-chapter' : 'author-material')
}
