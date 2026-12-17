import { useMemo } from 'react'
import type { FinalizedRelationCandidate } from '../../shared/finalized-continuity'
import { readCharacterDraftLedger, type CharacterCard } from '../../stores/character-store'
import { useEditorStore } from '../../stores/editor-store'
import { CHARACTER_DRAFT_TAB, getProjectEditorDraft } from '../../stores/project-editor-draft-ledger'

export const SAVE_BEFORE_ADOPT = ['先保存角色，再采用', 'Save the character first, then adopt', '人物を保存してから採用してください'] as const

const relationshipsOf = (cards: readonly CharacterCard[], id: string) => cards.find(card => card.characterId === id)?.relationships ?? ''

export function useUnsavedRelationships(projectKey: string): (relation: Pick<FinalizedRelationCandidate, 'sourceId' | 'targetId'>) => boolean {
  const ledger = useEditorStore(state => state.draftLedgers[CHARACTER_DRAFT_TAB.id])
  const draft = useMemo(() => getProjectEditorDraft(readCharacterDraftLedger(projectKey, ledger), projectKey), [projectKey, ledger])
  return ({ sourceId, targetId }) => !!draft
    && [sourceId, targetId].some(id => relationshipsOf(draft.baseValue, id) !== relationshipsOf(draft.draftValue, id))
}
