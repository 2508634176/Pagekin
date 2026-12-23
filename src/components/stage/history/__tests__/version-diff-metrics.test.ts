import { describe, expect, it } from 'vitest'
import { diffProse } from '../version-diff'

describe('diffProse paragraph and unit metrics', () => {
  it('counts changed natural paragraphs and units across a large multi-paragraph rewrite instead of collapsing to 1/1', () => {
    const older = Array.from({ length: 50 }, (_, index) => `旧章第${index + 1}段：海风吹过灯塔的石阶，铁门吱呀作响。`).join('\n\n')
    const current = Array.from({ length: 500 }, (_, index) => `新章第${index + 1}段：列车驶入雨夜站台，站牌上的白字被水汽浸湿，旅客纷纷低头前行。`).join('\n\n')

    const diff = diffProse(older, current)

    expect(diff.changedParagraphCount).toBe(500)
    expect(diff.addedUnits).toBeGreaterThan(10_000)
    expect(diff.removedUnits).toBeGreaterThan(500)
  })

  it('counts only the edited paragraph when surrounding paragraphs stay identical', () => {
    const older = [
      '第一段保持原样。',
      '第二段原本写着灰色的信封。',
      '第三段也保持原样。',
      '第四段同样没有变化。',
    ].join('\n\n')
    const current = [
      '第一段保持原样。',
      '第二段现在改成了没有署名的信封。',
      '第三段也保持原样。',
      '第四段同样没有变化。',
    ].join('\n\n')

    const diff = diffProse(older, current)

    expect(diff.changedParagraphCount).toBe(1)
    expect(diff.addedUnits).toBe(9)
    expect(diff.removedUnits).toBe(6)
  })

  it('aligns inserted and deleted paragraphs without shifting unchanged tails', () => {
    const base = ['第一段。', '第二段。', '第三段。', '第四段。']
    const inserted = ['第一段。', '第二段。', '新插入的一整段文字。', '第三段。', '第四段。']
    const deleted = ['第一段。', '第三段。', '第四段。']

    const afterInsert = diffProse(base.join('\n\n'), inserted.join('\n\n'))
    expect(afterInsert.changedParagraphCount).toBe(1)
    expect(afterInsert.addedUnits).toBe(9)
    expect(afterInsert.removedUnits).toBe(0)

    const afterDelete = diffProse(base.join('\n\n'), deleted.join('\n\n'))
    expect(afterDelete.changedParagraphCount).toBe(1)
    expect(afterDelete.addedUnits).toBe(0)
    expect(afterDelete.removedUnits).toBe(3)
  })

  it('counts replacement hunks by the larger side of changed natural paragraphs', () => {
    const older = ['开场。', '旧中段甲。', '旧中段乙。', '结尾。'].join('\n\n')
    const current = ['开场。', '新中段一。', '新中段二。', '新中段三。', '结尾。'].join('\n\n')

    const diff = diffProse(older, current)

    expect(diff.changedParagraphCount).toBe(3)
    expect(diff.addedUnits).toBeGreaterThan(0)
    expect(diff.removedUnits).toBeGreaterThan(0)
  })

  it('counts English words rather than characters for English prose diffs', () => {
    const older = 'The quiet station stood empty.\n\nRain tapped against the dark window.'
    const current = 'The silent old station stood empty.\n\nRain tapped against the dark window.'

    const diff = diffProse(older, current)

    expect(diff.changedParagraphCount).toBe(1)
    expect(diff.addedUnits).toBe(2)
    expect(diff.removedUnits).toBe(1)
  })

  it('handles CRLF paragraph breaks, punctuation-only edits, and identical drafts', () => {
    const crlf = diffProse('甲段。\r\n\r\n乙段。', '甲段。\r\n\r\n乙段改动。')
    expect(crlf.changedParagraphCount).toBe(1)
    expect(crlf.addedUnits).toBe(2)
    expect(crlf.removedUnits).toBe(0)

    const punctuation = diffProse('林舟推门。', '林舟推门！')
    expect(punctuation.changedParagraphCount).toBe(1)
    expect(punctuation.addedUnits).toBe(0)
    expect(punctuation.removedUnits).toBe(0)
    expect(punctuation.added + punctuation.removed).toBeGreaterThan(0)

    const identical = diffProse('同一段正文。\n\n第二段正文。', '同一段正文。\n\n第二段正文。')
    expect(identical.changedParagraphCount).toBe(0)
    expect(identical.addedUnits).toBe(0)
    expect(identical.removedUnits).toBe(0)
    expect(identical.added + identical.removed).toBe(0)
  })
})
