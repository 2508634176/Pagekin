import { useCallback, useMemo } from 'react'
import { useStageStore, type MergeChoices } from '../../stores/navigation/stage-store'
import { computeSegments } from '../../shared/merge-segments'

export type HunkPick = 'original' | 'revised' | 'edit'

export const mergeChoicesKey = (projectId: string, revisionId: number) => `${projectId}:${revisionId}`

export function forgetMergeChoices(key: string) {
  useStageStore.setState(state => {
    const mergeChoices = { ...state.mergeChoices }
    delete mergeChoices[key]
    return { mergeChoices }
  })
}

export function useMergeSegments(originalContent: string, modifiedContent: string, choicesKey: string) {
  const segments = useMemo(() => computeSegments(originalContent, modifiedContent), [originalContent, modifiedContent])
  const hunks = useMemo(() => segments.filter(s => s.type === 'hunk').map(s => s.hunk!), [segments])
  const initial = useMemo<MergeChoices>(() => {
    const segTexts: Record<number, string> = {}
    segments.forEach((s, i) => {
      if (s.type === 'same') segTexts[i] = (s.lines || []).join('\n')
      else if (s.hunk) segTexts[i] = s.hunk.originalLines.join('\n')
    })
    return { picks: {}, segTexts }
  }, [segments])
  const { picks, segTexts } = useStageStore(s => s.mergeChoices[choicesKey]) ?? initial
  const update = useCallback((change: (prev: MergeChoices) => MergeChoices) => useStageStore.setState(state => ({
    mergeChoices: { ...state.mergeChoices, [choicesKey]: change(state.mergeChoices[choicesKey] ?? initial) },
  })), [choicesKey, initial])

  const hunkSegIdx = useMemo(() => {
    const m: Record<number, number> = {}
    segments.forEach((s, i) => { if (s.hunk) m[s.hunk.index] = i })
    return m
  }, [segments])

  const choose = useCallback((hunkIndex: number, pick: HunkPick) => {
    const hunk = hunks.find(h => h.index === hunkIndex)
    const si = hunkSegIdx[hunkIndex]
    update(prev => ({
      picks: { ...prev.picks, [hunkIndex]: pick },
      segTexts: !hunk || si === undefined || pick === 'edit'
        ? prev.segTexts
        : { ...prev.segTexts, [si]: (pick === 'revised' ? hunk.modifiedLines : hunk.originalLines).join('\n') },
    }))
  }, [hunks, hunkSegIdx, update])

  const editSegment = useCallback((segIndex: number, value: string) => {
    update(prev => ({ ...prev, segTexts: { ...prev.segTexts, [segIndex]: value } }))
  }, [update])

  const chooseAll = useCallback((pick: 'original' | 'revised') => {
    const next: Record<number, HunkPick> = {}
    const texts: Record<number, string> = {}
    hunks.forEach(h => {
      next[h.index] = pick
      texts[hunkSegIdx[h.index]] = (pick === 'revised' ? h.modifiedLines : h.originalLines).join('\n')
    })
    update(prev => ({ picks: next, segTexts: { ...prev.segTexts, ...texts } }))
  }, [hunks, hunkSegIdx, update])

  const mergedText = useCallback(() => segments.map((_, i) => segTexts[i] ?? '').filter(text => text.trim()).join('\n\n'), [segments, segTexts])

  return { segments, hunks, picks, segTexts, choose, editSegment, chooseAll, mergedText }
}
