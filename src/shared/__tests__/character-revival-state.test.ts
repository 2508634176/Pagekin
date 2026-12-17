import { describe, expect, it } from 'vitest'
import corpus from './fixtures/revival-states.json'
import afterDeath from './fixtures/after-death-states.json'
import { isAliveState } from '../character-death-state'
import { findBlueprintContinuityRisks, type BlueprintForPreflight } from '../consistency-preflight'
import type { ContinuityNode } from '../character-continuity'

const blueprint: BlueprintForPreflight = { chapterNumber: 8, title: '', role: '', purpose: '', keyEvents: '', characters: ['温若'], suspenseHook: '', userGuidance: '', notes: '' }
const body = (value: string, effectiveChapter: number): ContinuityNode => ({ eventId: `e${effectiveChapter}`, subjectId: 'wen', subjectName: '温若', aspect: 'physicalState', value, effectiveChapter,
  provenance: { kind: 'derived', source: { draftId: effectiveChapter, finalizationId: `f${effectiveChapter}`, chapterNumber: effectiveChapter, contentHash: 'a'.repeat(64) } }, draftId: null, seq: effectiveChapter, quote: null })
const stillReminds = (after: string) => findBlueprintContinuityRisks([], blueprint, [], [body('已死', 3), body(after, 5)]).length > 0
const keptReminding = (values: readonly string[]) => values.filter(stillReminds)
const stoppedReminding = (values: readonly string[]) => values.filter(value => !stillReminds(value))

describe('第 3 章已死，第 5 章身体状态写到复活', () => {
  it('写明已经活过来的，不再提醒', () => {
    expect(keptReminding([...corpus.alive.zh, ...corpus.alive.en])).toEqual([])
    expect(keptReminding(afterDeath.flatMap(({ revived, after }) => revived && after ? [after] : []))).toEqual([])
  })

  it.each(['denied', 'guessed', 'wished'] as const)('没说成的复活（%s）仍提醒', tone => {
    expect(stoppedReminding([...corpus.unrealized.zh[tone], ...corpus.unrealized.en[tone], ...corpus.japanese[tone]])).toEqual([])
  })

  it('写了被谁救活的也看不出来：名字和「未能」「以为」这类字分不开，宁可多提醒一次', () => {
    expect(stoppedReminding(corpus.saviorNamed)).toEqual([])
  })

  it('同一分句里用「并」「但」接后文的看不出来：接的是归队还是没成功，分不开', () => {
    expect(stoppedReminding(corpus.joined)).toEqual([])
  })

  it('人物名字里带「死」，写明复活后照样不再提醒', () => {
    expect(isAliveState('不死已复活', '不死')).toBe(true)
    expect(isAliveState('不死已死', '不死')).toBe(false)
  })

  it('日文写法一律看不出死活，沿用前面的死亡', () => {
    expect(stoppedReminding(corpus.japanese.realized)).toEqual([])
  })

  it('别人活过来不算本人活着', () => {
    expect(stoppedReminding(['裴远舟已复活', '得知裴远舟还活着'])).toEqual([])
  })

  it.each(['仍然活着', '依然活着，右腿不便', '依旧活着', 'Survived the fall, two broken ribs', '还活着，险些遇害', '活着，牺牲了左臂', '活着，差点阵亡', '还活着，差点离世', '已复活，险些去世'])('写明还活着的说法都认：%s', value => {
    expect(isAliveState(value)).toBe(true)
    expect(stillReminds(value)).toBe(false)
  })

  it.each(['Survived by his daughter', 'Is survived by his wife', '复活后遇害', '醒来后去世', '苏醒后牺牲', '已复活，后失血身亡', '复活后坠崖身亡', '已复活，险些遇害但后来去世', '还活着，差点死了，夜里离世'])('死后留下亲人、活过来又死了的，不算活着：%s', value => {
    expect(isAliveState(value)).toBe(false)
    expect(stillReminds(value)).toBe(true)
  })

  it.each(['尚未复活', '还没复活'])('没复活的仍提醒：%s', value => expect(stillReminds(value)).toBe(true))
})
