const AUTHOR_KNOWLEDGE_SHARE = 0.25
const AUTHOR_KNOWLEDGE_MAX_UNITS = 24_000

export function authorKnowledgeUnits(optionalUnits: number): number {
  return Math.min(AUTHOR_KNOWLEDGE_MAX_UNITS, Math.floor(Math.max(0, optionalUnits) * AUTHOR_KNOWLEDGE_SHARE))
}
