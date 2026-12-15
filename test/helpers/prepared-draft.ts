import type { GenerationKnowledgeSnapshotV2 } from '../../src/shared/generation-knowledge'
import { DEFAULT_MATERIAL_ADMISSION, type PreparedDraftContext } from '../../src/shared/generation-owner-contract'

const knowledgeSnapshot: GenerationKnowledgeSnapshotV2 = { version: 2, purpose: 'chapter-draft', chapterNumber: 1, query: { version: 2, fields: [] }, outcome: { kind: 'searched' }, lanes: [], passages: [] }

export const preparedWithoutKnowledge = (): PreparedDraftContext => ({ preparationId: '合成准备', materialBudget: structuredClone(DEFAULT_MATERIAL_ADMISSION.budget), selectedDrafts: [], knowledgeSnapshot: structuredClone(knowledgeSnapshot) })
