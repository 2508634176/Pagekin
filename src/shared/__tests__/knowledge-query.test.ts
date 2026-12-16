import { describe, expect, it } from 'vitest'
import { textKnowledgeQuery, isKnowledgeQuery, knowledgeQueryText, knowledgeTerms, MAX_KNOWLEDGE_TERMS, writingKnowledgeQuery } from '../knowledge-query'

const lookupTerms = (text: string) => knowledgeTerms(textKnowledgeQuery(text))

const longBlueprint = {
  title: '夜渡',
  keyEvents: '林岚在灯塔里找到父亲留下的旧日志，日志提到沉船当晚有人在码头点灯示警；她决定趁退潮沿北岸礁石搜寻，途中遇见守塔人，两人争执后结伴而行，最终在雾隐渡的石碑下发现暗号。',
  characters: ['林岚', '守塔人'],
}

describe('knowledge query', () => {
  it('keeps the tail of long key events and every character name in the terms', () => {
    const terms = knowledgeTerms(writingKnowledgeQuery(longBlueprint))
    for (const term of ['雾隐', '隐渡', '石碑', '林岚', '守塔', '塔人', '夜渡']) expect(terms).toContain(term)
    expect(terms).not.toContain('守塔人')
    expect(terms.length).toBeLessThanOrEqual(MAX_KNOWLEDGE_TERMS)
  })

  it('gives every field a term before any field gets a second one', () => {
    const keyEvents = Array.from({ length: 80 }, (_, index) => String.fromCodePoint(0x4e00 + index * 7)).join('')
    const terms = knowledgeTerms(writingKnowledgeQuery({ title: '北岸', keyEvents, characters: ['Alice'] }))
    expect(terms.slice(0, 3)).toEqual(['北岸', keyEvents.slice(0, 2), 'Alice'])
    expect(terms).toHaveLength(MAX_KNOWLEDGE_TERMS)
  })

  it('lets a long field use the room short fields leave', () => {
    const keyEvents = Array.from({ length: 60 }, (_, index) => String.fromCodePoint(0x4e00 + index * 7)).join('')
    const terms = knowledgeTerms(writingKnowledgeQuery({ title: '北岸', keyEvents, characters: [] }))
    expect(terms).toHaveLength(MAX_KNOWLEDGE_TERMS)
    expect(terms.filter(term => keyEvents.includes(term))).toHaveLength(MAX_KNOWLEDGE_TERMS - 1)
  })

  it('does not repeat a term shared by two fields', () => {
    const terms = knowledgeTerms(writingKnowledgeQuery({ title: '林岚', keyEvents: '林岚出海', characters: ['林岚'] }))
    expect(terms.filter(term => term === '林岚')).toHaveLength(1)
    expect(terms).toEqual(expect.arrayContaining(['林岚', '岚出', '出海']))
  })

  it('falls back to single characters when no longer term exists', () => {
    expect(knowledgeTerms(writingKnowledgeQuery({ title: '夜', keyEvents: '', characters: ['A'] }))).toEqual(['夜', 'A'])
  })

  it('keeps room for the blueprint when the author hint is very long', () => {
    const knowledgeQueryHint = Array.from({ length: 80 }, (_, index) => String.fromCodePoint(0x6e00 + index * 7)).join('')
    const terms = knowledgeTerms(writingKnowledgeQuery({ ...longBlueprint, knowledgeQueryHint }))
    for (const term of ['夜渡', '林岚', '守塔', '最终']) expect(terms).toContain(term)
  })

  it('reads a paragraph separator pasted into the author hint or the blueprint as a space', () => {
    const draftTerms = (separator: string) => [
      { ...longBlueprint, keyEvents: `林岚出海${separator}${longBlueprint.keyEvents}` },
      { ...longBlueprint, knowledgeQueryHint: `潮汐账簿${separator}玄冰丹方` },
    ].map(chapter => knowledgeTerms(writingKnowledgeQuery(chapter)))
    expect(draftTerms('\u2029')).toEqual(draftTerms(' '))
  })

  it('keeps a later word of the author hint when the hint contains a pasted paragraph separator', () => {
    const keyEvents = Array.from({ length: 60 }, (_, index) => `clue${index}`).join('，')
    const query = writingKnowledgeQuery({ knowledgeQueryHint: 't0\u2029潮汐账簿', title: '夜渡', keyEvents, characters: [] })
    expect(knowledgeTerms(query)).toContain('账簿')
  })

  it('writes the query text the way chapter drafting always has when there is no author hint', () => {
    expect(knowledgeQueryText(writingKnowledgeQuery(longBlueprint))).toBe([longBlueprint.title, longBlueprint.keyEvents, '林岚 守塔人'].join(' '))
    expect(knowledgeQueryText(writingKnowledgeQuery({ title: '夜渡', keyEvents: '', characters: [] }))).toBe('夜渡')
  })
})

describe('free-text search terms', () => {
  it('keeps the same terms as before for a query under the limit', () => {
    expect(lookupTerms('渡口的账本')).toEqual(['渡口', '口的', '的账', '账本'])
    expect(new Set(lookupTerms('Lantern 渡口 账本盐引'))).toEqual(new Set(['Lantern', '渡口', '账本', '本盐', '盐引']))
    expect(lookupTerms('夜')).toEqual(['夜'])
  })

  it('reads a pasted paragraph separator as a space', () => {
    expect(lookupTerms('潮汐账簿\u2029玄冰丹方')).toEqual(lookupTerms('潮汐账簿 玄冰丹方'))
    expect(lookupTerms('潮汐账簿\u2029玄冰丹方')).toEqual(expect.arrayContaining(['账簿', '丹方']))
  })

  it('does bounded work for a long paste of many short words and one long passage', () => {
    const shortWords = Array.from({ length: 20_000 }, (_, index) => `w${index}`)
    const passage = Array.from({ length: 20_000 }, (_, index) => String.fromCodePoint(0x4e00 + index)).join('')
    const started = process.cpuUsage()
    const terms = lookupTerms([passage, ...shortWords].join(' '))
    const spent = process.cpuUsage(started)
    expect(terms).toEqual([passage.slice(0, 2), ...shortWords.slice(0, 47)])
    expect((spent.user + spent.system) / 1000).toBeLessThan(1000)
  })
})

describe('isKnowledgeQuery', () => {
  it.each<[string, unknown, boolean]>([
    ['写章构造的检索词', writingKnowledgeQuery(longBlueprint), true],
    ['没有字段', { version: 2, fields: [] }, true],
    ['纯文本', '夜渡', false],
    ['空', null, false],
    ['旧版本号', { version: 1, fields: [] }, false],
    ['字段为空', { version: 2, fields: [null] }, false],
    ['不认识的字段种类', { version: 2, fields: [{ kind: 'synopsis', text: '夜渡' }] }, false],
  ])('%s', (_name, value, accepted) => {
    expect(isKnowledgeQuery(value)).toBe(accepted)
  })
})

it('检索词只含字母、数字、汉字和连字符，LIKE 的通配符不会混进去', () => {
  const text = String.raw`file_name 100% a_b %雾% C:\渡口 don't e-mail`
  for (const kind of ['author-hint', 'author-request'] as const) {
    const terms = knowledgeTerms({ version: 2, fields: [{ kind, text }] })
    expect(terms).toContain('file')
    expect(terms.filter(term => !/^[\p{L}\p{N}-]+$/u.test(term))).toEqual([])
  }
})
