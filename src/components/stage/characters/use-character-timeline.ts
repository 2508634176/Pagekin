import { ignoreFailure } from '../../../shared/ignore-failure'
import { useEffect, useState } from 'react'
import type { LocalizedText } from '../../../i18n/core'
import { characterTimeline, latestNodesBefore, type CharacterContinuityView, type CharacterStateNode, type CharacterTimelineChapter, type StateChapterRange } from '../../../shared/character-continuity'
import type { CharacterStateTextField } from '../../../shared/character-roster'
import type { FinalizedRelationLine } from '../../../shared/finalized-continuity'
import { ipc } from '../../../services/ipc-client'
import { useCharacterStore } from '../../../stores/character-store'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession, isProjectSessionCurrent } from '../../project-session-gate'

export type CharacterTimelineView =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; chapters: CharacterTimelineChapter[]; changeCount: number; chapterRange: StateChapterRange
    relations: FinalizedRelationLine[]; unfinalizedChapters: number[]; hasFinalizedRecord: boolean; survivingStates: CharacterStateNode[] }

export function useCharacterTimeline(characterId: string | undefined, enabled: boolean): { timeline: CharacterTimelineView; reload: () => void } {
  const rosterRevision = useCharacterStore(state => state.rosterRevision)
  const rosterLoads = useCharacterStore(state => state.rosterLoads)
  const [reloads, setReloads] = useState(0)
  const [loaded, setLoaded] = useState<{ characterId: string; timeline: CharacterContinuityView | null } | null>(null)

  useEffect(() => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!enabled || !characterId || !session) return
    let latest = true
    void ignoreFailure('character timeline unavailable', () =>
      ipc.invokeWithProjectSession(session, 'db:character-continuity-timeline', characterId, session.projectPath))
      .then(timeline => { if (latest && isProjectSessionCurrent(session)) setLoaded({ characterId, timeline: timeline ?? null }) })
    return () => { latest = false }
  }, [enabled, characterId, rosterRevision, rosterLoads, reloads])

  return { timeline: timelineView(loaded, characterId), reload: () => setReloads(count => count + 1) }
}

function timelineView(loaded: { characterId: string; timeline: CharacterContinuityView | null } | null, characterId: string | undefined): CharacterTimelineView {
  if (!loaded || loaded.characterId !== characterId) return { status: 'loading' }
  if (!loaded.timeline) return { status: 'failed' }
  const { nodes, chapterRange, relations, unfinalizedChapters } = loaded.timeline
  const chapters = characterTimeline(nodes)
  const authorFields = new Set(nodes.filter(node => node.provenance.kind === 'author' || node.provenance.kind === 'adopted').map(node => node.aspect))
  const survivingStates = latestNodesBefore(nodes, Number.POSITIVE_INFINITY).states.filter(node => authorFields.has(node.aspect))
  return { status: 'ready', chapters, changeCount: chapters.reduce((sum, group) => sum + group.changes.length, 0), chapterRange, relations, unfinalizedChapters, survivingStates,
    hasFinalizedRecord: nodes.some(node => 'source' in node.provenance && !!node.provenance.source) }
}

export function survivingState(timeline: CharacterTimelineView, field: CharacterStateTextField): CharacterStateNode | undefined {
  return timeline.status === 'ready' ? timeline.survivingStates.find(node => node.aspect === field) : undefined
}

export function unfinalizedNote(timeline: CharacterTimelineView, text: LocalizedText): string | null {
  if (timeline.status !== 'ready' || timeline.hasFinalizedRecord || !timeline.unfinalizedChapters.length) return null
  const runs: { from: number; to: number }[] = []
  for (const chapter of timeline.unfinalizedChapters) {
    const open = runs.at(-1)
    if (open && open.to === chapter - 1) open.to = chapter
    else runs.push({ from: chapter, to: chapter })
  }
  const list = (range: string, separator: string) => runs.map(({ from, to }) => from === to ? `${from}` : `${from}${range}${to}`).join(separator)
  const one = timeline.unfinalizedChapters.length === 1
  return text(`第 ${list(' 到 ', '、')} 章还没定稿，定稿后更新。`, `${one ? 'Chapter' : 'Chapters'} ${list('–', ', ')} ${one ? 'is' : 'are'} not finalized yet. This updates after you finalize.`,
    `第${list('–', '、')}章は未定稿です。定稿後に更新されます。`)
}
