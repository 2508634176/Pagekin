import { describe, expect, it } from 'vitest'

import { countDraftUnits } from '../draft-units'
import { DRAFT_VISIBLE_TEXT_VERSION, isDraftVisibleTextVersion, splitDraftReply } from '../draft-visible-text'
import planning from './fixtures/planning-final-start.json'
import replies from './fixtures/draft-final-start.json'
import revisions from './fixtures/revision-final-start.json'

const PLANNING = /字数|需要扩展|重写|改写|让我|不足\s*\d|约\s*\d+\s*字/u
const reply = (before: string, after: string) => ({ text: before + after, finalStart: before.length })

describe('一次回复里哪些文字算草稿', () => {
  it.each(replies.marked)('$id：只留标记后的定稿，前面那一遍单独交出来', ({ content }) => {
    const [before, after] = content.split('</think>') as [string, string]
    const { kept, replaced } = splitDraftReply(reply(before, after), 'chapter-draft')
    expect(kept).toBe(after)
    expect(PLANNING.test(kept)).toBe(false)
    expect(replaced).toBe(before)
  })
  it.each(revisions.replies)('修稿 $id 同一条规则：只留标记后的一稿', ({ content }) => {
    const [before, after] = content.split('</think>') as [string, string]
    expect(splitDraftReply(reply(before, after), 'refine-draft')).toEqual({ kept: after, replaced: before.trim() })
  })
  it.each(replies.unmarked)('$id：没有标记，逐字不变', ({ content }) => {
    expect(splitDraftReply({ text: content }, 'chapter-draft')).toEqual({ kept: content })
  })
  it('标记后 299 字留全文，满 300 字只用标记后的', () => {
    const short = reply('先写的一遍。', `${'定'.repeat(299)}。`), enough = reply('先写的一遍。', `${'定'.repeat(300)}。`)
    expect(splitDraftReply(short, 'chapter-draft')).toEqual({ kept: short.text })
    expect(splitDraftReply(enough, 'chapter-draft')).toEqual({ kept: `${'定'.repeat(300)}。`, replaced: '先写的一遍。' })
  })
  it('英文按词数算，满 300 词才换', () => {
    const words = (count: number) => Array.from({ length: count }, () => 'harbor').join(' ')
    expect(countDraftUnits(words(300)), 'chapter-draft').toBe(300)
    expect(splitDraftReply(reply('First pass. ', words(299)), 'chapter-draft').replaced).toBeUndefined()
    expect(splitDraftReply(reply('First pass. ', words(300)), 'chapter-draft').kept).toBe(words(300))
  })
  it.each([['field-writingStyle', 'generate-field-writing-style'], ['outline', 'plot-outline:chapter:1:normal'], ['short-outline', 'chapter-draft-short-outline']] as const)('%s 的真实回复：只留标记后的一遍', (id, purpose) => {
    const [before, after] = planning.marked[id].split('</think>') as [string, string]
    expect(splitDraftReply(reply(before, after), purpose)).toEqual({ kept: after, replaced: before.trim() })
  })
  it.each([['generate-core-seed', 300], ['generate-world-building', 300], ['generate-field-golden-finger', 100], ['analyze-writing-style', 100],
    ['plot-outline:chapter:12:compact', 100], ['generate-field-global-guidance', 40], ['generate-field-global-guidance-replacement', 40], ['generate-global-guidance-replacement', 40]] as const)('%s：少于 %i 字留全文，满了才换', (purpose, minimum) => {
    const short = reply('先写的一遍。', '定'.repeat(minimum - 1)), enough = reply('先写的一遍。', '定'.repeat(minimum))
    expect(splitDraftReply(short, purpose)).toEqual({ kept: short.text })
    expect(splitDraftReply(enough, purpose)).toEqual({ kept: '定'.repeat(minimum), replaced: '先写的一遍。' })
  })
  it('审稿报告不拆', () => {
    const value = reply('先写的一遍。', '定'.repeat(400))
    expect(splitDraftReply(value, 'review-chapter')).toEqual({ kept: value.text })
  })
  it('标记前只有空白，没有东西被换掉', () => {
    const value = reply(' \n\n', '定'.repeat(400))
    expect(splitDraftReply(value, 'chapter-draft')).toEqual({ kept: value.text })
  })
  it.each(['draft-visible-v1', 'draft-visible-v2'] as const)('%s 写下的旧稿不换', version => {
    const value = reply('先写的一遍。', '定'.repeat(400))
    expect(isDraftVisibleTextVersion(version)).toBe(true)
    expect(splitDraftReply(value, 'chapter-draft', version)).toEqual({ kept: value.text })
  })
  it('新写的稿子用 v3', () => {
    expect(DRAFT_VISIBLE_TEXT_VERSION).toBe('draft-visible-v3')
    expect(isDraftVisibleTextVersion('draft-visible-v3')).toBe(true)
  })
})
