import { useMemo, useState } from 'react'
import { failureOr, failureText, reasonOf } from '../../../i18n/app-errors'
import { note } from '../../../shared/failure'
import type { FinalizedRelationLine } from '../../../shared/finalized-continuity'
import { useEditorStore } from '../../../stores/editor-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { readCharacterDraftLedger, type CharacterCard } from '../../../stores/character-store'
import { CHARACTER_DRAFT_TAB, getProjectEditorDraft } from '../../../stores/project-editor-draft-ledger'
import { useProjectStore } from '../../../stores/project-store'
import { decideFinalizedRelation } from '../../characters/use-pending-relation-candidates'
import { captureProjectSession, isProjectSessionCurrent } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { unfinalizedNote, type CharacterTimelineView } from './use-character-timeline'

const ADOPT_FAILED = note('没能采用这条关系，请再试一次。', 'Couldn’t adopt this relationship. Try again.', 'この関係を採用できませんでした。もう一度お試しください。')

function hasUnsavedRelationships(draft: ReturnType<typeof getProjectEditorDraft<CharacterCard[]>>, ids: readonly string[]): boolean {
  const relationshipsOf = (cards: readonly CharacterCard[], id: string) => cards.find(card => card.characterId === id)?.relationships ?? ''
  return !!draft && ids.some(id => relationshipsOf(draft.baseValue, id) !== relationshipsOf(draft.draftValue, id))
}

function RelationLine({ line, characterId, unsaved, busy, onAdopt }: { line: FinalizedRelationLine; characterId: string; unsaved: boolean; busy: boolean; onAdopt: () => void }) {
  const text = useLocaleStore(state => state.text)
  const who = line.sourceId === characterId ? line.targetName : `${line.sourceName} → ${line.targetName}`
  const chapter = line.source.chapterNumber
  const said = text(`正文里：${who}，${line.value}（第 ${chapter} 章）`, `In the manuscript: ${who}, ${line.value} (Chapter ${chapter})`, `本文：${who}、${line.value}（第${chapter}章）`)
  return (
    <li className="cast-finalized-relation">
      <span className="cast-finalized-relation-text">{said}</span>
      {line.recordedOn.length > 0 && <span>{text(`已写在${line.sourceId === characterId ? line.targetName : line.sourceName}的关系网`, `Already in ${line.sourceId === characterId ? line.targetName : line.sourceName}’s relationships`, `${line.sourceId === characterId ? line.targetName : line.sourceName}の人間関係に記入済み`)}</span>}
      {line.adoptable && line.authorRelations.length > 0 && <span>{text(`现在写的是：${line.authorRelations.join('、')}`, `Currently: ${line.authorRelations.join(', ')}`, `現在の設定：${line.authorRelations.join('、')}`)}</span>}
      {line.adoptable && (unsaved
        ? <span>{text('先保存角色，再采用', 'Save the character first, then adopt', '人物を保存してから採用してください')}</span>
        : <Button variant="text" size="sm" disabled={busy} onClick={onAdopt}
          aria-label={text(`采用到${line.sourceName}的关系网：${line.targetName}，${line.value}`, `Adopt into ${line.sourceName}’s relationships: ${line.targetName}, ${line.value}`, `${line.sourceName}の人間関係に採用：${line.targetName}、${line.value}`)}>
            {text('采用', 'Adopt', '採用')}
          </Button>)}
    </li>
  )
}

export default function FinalizedRelations({ timeline, characterId, projectKey, disabled, onStale }: { timeline: CharacterTimelineView; characterId: string; projectKey: string; disabled: boolean; onStale: () => void }) {
  const text = useLocaleStore(state => state.text)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const ledger = useEditorStore(state => state.draftLedgers[CHARACTER_DRAFT_TAB.id])
  const draft = useMemo(() => getProjectEditorDraft(readCharacterDraftLedger(projectKey, ledger), projectKey), [projectKey, ledger])
  if (timeline.status !== 'ready') return null
  const unfinalized = unfinalizedNote(timeline, text)

  const adopt = async (line: FinalizedRelationLine) => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session || busy) return
    setBusy(true); setFailure('')
    try {
      await decideFinalizedRelation(session, line, 'accept')
    } catch (cause) {
      if (!isProjectSessionCurrent(session)) return
      setFailure(failureText(currentInterfaceLocale(), failureOr(ADOPT_FAILED, reasonOf(cause))))
      onStale()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {unfinalized && <p className="cast-unfinalized-note">{unfinalized}</p>}
      {timeline.relations.length > 0 && (
        <ul className="cast-finalized-relations" aria-label={text('正文里的关系', 'Relationships in the manuscript', '本文での関係')}>
          {timeline.relations.map(line => <RelationLine key={line.candidateKey} line={line} characterId={characterId} unsaved={hasUnsavedRelationships(draft, [line.sourceId, line.targetId])}
            busy={busy || disabled} onAdopt={() => { void adopt(line) }} />)}
        </ul>
      )}
      {failure && <p className="cast-profile-error" role="alert">{failure}</p>}
    </>
  )
}
