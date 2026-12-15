import type { GenerationKnowledgeSnapshotV2, KnowledgeOutcome } from '../../src/shared/generation-knowledge'
import type { KnowledgeRequest } from '../knowledge-base'
import { KnowledgeBaseUnavailableError, knowledgeBaseLoader } from './knowledge-base-loader'
import { LegacyVectorMigrationBlockedError } from './knowledge-base-migration-error'

type UnavailableReason = Extract<KnowledgeOutcome, { kind: 'unavailable' }>['reason']

const REASONS = new Map<string, UnavailableReason>([
  ['GENERATION_KNOWLEDGE_LEGACY_PENDING', 'legacy-migration'],
  ['GENERATION_KNOWLEDGE_BUSY', 'busy'],
  ...['READ_FAILED', 'CHANGED_DURING_READ', 'UNSAFE_ROOT', 'UNSAFE_REGISTRY', 'INCOMPLETE_TABLES', 'INVALID_ROW', 'INVALID_CORPUS',
    'DOCUMENT_INCOMPLETE', 'SOURCE_STALE', 'INELIGIBLE_SOURCE', 'SPACE_UNPROVEN', 'INVALID_VECTOR', 'INVALID_DISTANCE', 'VECTOR_CANONICAL_MISMATCH']
    .map(code => [`GENERATION_KNOWLEDGE_${code}`, 'read-failed'] as const),
])

function unavailableReason(error: unknown): UnavailableReason | undefined {
  if (error instanceof LegacyVectorMigrationBlockedError) return 'legacy-migration'
  if (error instanceof KnowledgeBaseUnavailableError) return 'native-unavailable'
  return error instanceof Error ? REASONS.get(error.message) : undefined
}

export async function captureGenerationKnowledge(request: KnowledgeRequest): Promise<GenerationKnowledgeSnapshotV2> {
  try {
    return await (await knowledgeBaseLoader.load()).captureKnowledge(request)
  } catch (error) {
    const reason = unavailableReason(error)
    if (!reason) throw error
    console.warn('[AI Novel KB] 这次没查成资料，按没有资料继续:', reason, error)
    return { version: 2, purpose: request.purpose.kind, chapterNumber: request.purpose.chapterNumber, query: request.query,
      outcome: { kind: 'unavailable', reason }, lanes: [], passages: [] }
  }
}
