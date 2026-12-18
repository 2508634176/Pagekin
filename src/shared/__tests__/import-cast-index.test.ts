import { describe, expect, it } from 'vitest'

import {
  buildGroundedBatchEvidence,
  buildManuscriptCastIndex,
  formatCastIndexForGlobalPrompt,
  normalizeCharacterAliases,
  sortRecoveryTargetsByFrequency,
} from '../import-cast-index'

describe('import-cast-index', () => {
  it('normalizes aliases by trimming, deduplicating case-insensitively, and excluding primary name', () => {
    expect(normalizeCharacterAliases([' 陈九爷 ', '老陈', '陈九', '老陈', '', '  '], '陈九')).toEqual(['陈九爷', '老陈'])
    expect(normalizeCharacterAliases(['Alice', 'ALICE', '  '], 'alice')).toBeUndefined()
    expect(normalizeCharacterAliases(undefined, '陈九')).toBeUndefined()
  })

  it('aggregates whole-book candidates from blueprints, relationship hints, and chapter notes sorted by appearance frequency', () => {
    const index = buildManuscriptCastIndex({
      blueprints: [
        {
          chapterNumber: 1,
          title: '雨夜启程',
          keyEvents: '林岚与陈九在码头密谈旧案，苏绾带来密信。',
          characters: ['林岚', '陈九', '苏绾'],
          relationshipHints: [{ from: '林岚', to: '陈九', relation: '合作调查' }],
        },
        {
          chapterNumber: 2,
          title: '茶馆风波',
          keyEvents: '林岚在茶馆试探周掌柜。',
          characters: ['林岚', '周掌柜'],
        },
        {
          chapterNumber: 3,
          title: '旧港夜谈',
          keyEvents: '林岚与陈九爷再次接头，追查暗线。',
          characters: ['林岚', '陈九爷'],
        },
      ],
      chapterNotes: [
        { chapterNumber: 2, chapterNotes: '第2章要点：药铺学徒阿福露面。', unresolvedNames: ['阿福'] },
      ],
      chapters: [
        { number: 1, title: '雨夜启程', content: '细雨落下，林岚撑伞走进码头货仓，看见陈九正点着油灯等她，苏绾从后门递来密信。' },
        { number: 2, title: '茶馆风波', content: '茶馆里人声嘈杂，林岚坐到靠窗的桌子，盯着柜台后算账的周掌柜，门外药铺学徒阿福探头张望。' },
        { number: 3, title: '旧港夜谈', content: '潮水退去后，林岚在礁石旁见到陈九爷，两人核对完账册便匆匆分手。' },
      ],
    })

    expect(index.candidates.map(item => [item.rawName, item.chapters])).toEqual([
      ['林岚', [1, 2, 3]],
      ['苏绾', [1]],
      ['陈九', [1]],
      ['周掌柜', [2]],
      ['阿福', [2]],
      ['陈九爷', [3]],
    ])
    expect(index.candidates[0]).toMatchObject({
      rawName: '林岚',
      firstChapter: 1,
      lastChapter: 3,
      relationHints: ['林岚→陈九: 合作调查'],
    })
    expect(index.candidates[0]!.excerpts.map(item => item.chapterNumber)).toEqual([1, 2, 3])
    expect(index.chapterSummaries).toHaveLength(3)
  })

  it('sorts recovery targets by combined chapter frequency across canonical name and aliases', () => {
    const index = buildManuscriptCastIndex({
      blueprints: [
        { chapterNumber: 1, title: 'Ch1', keyEvents: 'E1', characters: ['陈九', '路人甲'] },
        { chapterNumber: 2, title: 'Ch2', keyEvents: 'E2', characters: ['老陈', '苏绾'] },
        { chapterNumber: 3, title: 'Ch3', keyEvents: 'E3', characters: ['陈九爷', '苏绾'] },
      ],
      chapters: [],
    })

    const sorted = sortRecoveryTargetsByFrequency([
      { name: '路人甲' },
      { name: '苏绾' },
      { name: '陈九', aliases: ['老陈', '陈九爷'] },
    ], index)

    expect(sorted.map(item => item.name)).toEqual(['陈九', '苏绾', '路人甲'])
  })

  it('formats global prompt digest and grounded batch evidence without CJK leakage in en-US', () => {
    const index = buildManuscriptCastIndex({
      blueprints: [
        { chapterNumber: 1, title: 'Harbor Fog', keyEvents: 'Mara meets Old Chen at the pier.', characters: ['Mara', 'Old Chen'] },
        { chapterNumber: 2, title: 'Lantern House', keyEvents: 'Chen Jiu hands Mara the ledger.', characters: ['Mara', 'Chen Jiu'] },
      ],
      chapters: [
        { number: 1, title: 'Harbor Fog', content: 'At midnight Mara waited by the pier until Old Chen arrived with a sealed box.' },
        { number: 2, title: 'Lantern House', content: 'Chen Jiu placed the brass ledger on the table before Mara could speak.' },
      ],
    })

    const globalPrompt = formatCastIndexForGlobalPrompt(index, 'en-US')
    expect(globalPrompt).toContain('Mara')
    expect(globalPrompt).toContain('Old Chen')
    expect(globalPrompt).not.toMatch(/[\u3400-\u9FFF]/u)

    const evidence = buildGroundedBatchEvidence(
      [{ name: 'Chen Jiu', aliases: ['Old Chen'], evidenceChapters: [1, 2], note: 'harbor broker' }],
      index,
      [],
      'en-US',
    )
    expect(evidence).toContain('Chen Jiu')
    expect(evidence).toContain('Old Chen')
    expect(evidence).toContain('brass ledger')
    expect(evidence).toContain('sealed box')
    expect(evidence).not.toMatch(/[\u3400-\u9FFF]/u)
  })
})
