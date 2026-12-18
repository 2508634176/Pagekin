import { describe, expect, it } from 'vitest'

import {
  buildGroundedBatchEvidence,
  buildManuscriptCastIndex,
  formatCastIndexForGlobalPrompt,
  sortRecoveryTargetsByFrequency,
} from '../import-cast-index'
import { normalizeCharacterAliases } from '../character-roster'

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

  it('keeps every raw candidate name in global prompt even when verbose evidence exceeds the budget', () => {
    const blueprints = Array.from({ length: 85 }, (_, index) => {
      const chapterNumber = index + 1
      const name = `角色${chapterNumber}`
      return {
        chapterNumber,
        title: `第${chapterNumber}章`,
        keyEvents: `${name}在旧港码头追查沉船线索并遭遇埋伏，${'详细冲突记录'.repeat(30)}`,
        characters: [name],
        relationshipHints: [{ from: name, to: '林岚', relation: '合作调查旧港走私案' }],
      }
    })
    const index = buildManuscriptCastIndex({ blueprints, chapters: [] })
    const prompt = formatCastIndexForGlobalPrompt(index, 'zh-CN')

    expect(index.candidates.length).toBeGreaterThanOrEqual(85)
    for (let i = 1; i <= 85; i += 1) {
      expect(prompt).toContain(`角色${i}`)
    }
  })

  it('retains the latest appearance excerpt and event across canonical name and aliases', () => {
    const index = buildManuscriptCastIndex({
      blueprints: [
        { chapterNumber: 1, title: '第一章', keyEvents: '陈九在码头接人', characters: ['陈九'] },
        { chapterNumber: 2, title: '第二章', keyEvents: '陈九在当铺核账', characters: ['陈九'] },
        { chapterNumber: 3, title: '第三章', keyEvents: '陈九赴茶楼赴约', characters: ['陈九'] },
        { chapterNumber: 20, title: '第二十章', keyEvents: '老陈负伤藏身南湾密室', characters: ['老陈'] },
      ],
      chapters: [
        { number: 1, title: '第一章', content: '陈九站在码头油灯下等候来客。' },
        { number: 2, title: '第二章', content: '陈九翻开当铺柜台里的账本。' },
        { number: 3, title: '第三章', content: '陈九在茶楼二层低声交代计划。' },
        { number: 20, title: '第二十章', content: '夜雨里老陈捂着右肩伤口退入南湾密室。' },
      ],
    })

    const evidence = buildGroundedBatchEvidence(
      [{ name: '陈九', aliases: ['老陈'], evidenceChapters: [1, 2, 3, 20] }],
      index,
      [],
      'zh-CN',
    )

    expect(evidence).toContain('末见第20章')
    expect(evidence).toContain('原文片段（第20章）')
    expect(evidence).toContain('南湾密室')
    expect(evidence).toContain('Ch20: 老陈负伤藏身南湾密室')
  })

  it('aggregates case-variant spellings into one candidate preserving high-frequency display name and chapter counts', () => {
    const index = buildManuscriptCastIndex({
      blueprints: [
        { chapterNumber: 1, title: 'Ch1', keyEvents: 'Alice arrives', characters: ['Alice'] },
        { chapterNumber: 2, title: 'Ch2', keyEvents: 'Alice investigates', characters: ['Alice'] },
        { chapterNumber: 3, title: 'Ch3', keyEvents: 'Alice confronts the guard', characters: ['Alice'] },
        { chapterNumber: 4, title: 'Ch4', keyEvents: 'alice leaves the harbor', characters: ['alice'] },
      ],
      chapters: [
        { number: 1, title: 'Ch1', content: 'Alice stepped onto the wet pier.' },
        { number: 4, title: 'Ch4', content: 'At dawn alice slipped out of the harbor.' },
      ],
    })

    expect(index.candidates).toHaveLength(1)
    expect(index.candidates[0]).toMatchObject({
      rawName: 'Alice',
      chapters: [1, 2, 3, 4],
      firstChapter: 1,
      lastChapter: 4,
    })
    const sorted = sortRecoveryTargetsByFrequency([{ name: 'Bob' }, { name: 'ALICE' }], index)
    expect(sorted.map(item => item.name)).toEqual(['ALICE', 'Bob'])
  })

  it('enforces ASCII word boundaries so Ann does not match Anna in excerpts', () => {
    const index = buildManuscriptCastIndex({
      blueprints: [
        { chapterNumber: 1, title: 'Ch1', keyEvents: 'Ann appears later', characters: ['Ann'] },
      ],
      chapters: [
        { number: 1, title: 'Ch1', content: 'Anna opened the door while Ann waited quietly outside the gate.' },
      ],
    })

    expect(index.candidates[0]?.excerpts[0]?.text).toContain('Ann waited quietly')
    const noMatchIndex = buildManuscriptCastIndex({
      blueprints: [
        { chapterNumber: 1, title: 'Ch1', keyEvents: 'Ann only in title', characters: ['Ann'] },
      ],
      chapters: [
        { number: 1, title: 'Ch1', content: 'Anna and Hannah discussed the ledger all evening.' },
      ],
    })
    expect(noMatchIndex.candidates[0]?.excerpts).toEqual([])
  })

  it('caps global prompt overflow within MAX_GLOBAL_PROMPT_CHARS and omits empty chapter digest headers', () => {
    const blueprints = Array.from({ length: 650 }, (_, index) => ({
      chapterNumber: index + 1,
      title: `第${index + 1}章`,
      keyEvents: `角色名较长候选人物_${index + 1}在旧港码头追查线索`,
      characters: [`角色名较长候选人物_${index + 1}`],
    }))
    const index = buildManuscriptCastIndex({ blueprints, chapters: [] })
    const prompt = formatCastIndexForGlobalPrompt(index, 'zh-CN')

    expect(prompt.length).toBeLessThanOrEqual(16_000)
    expect(prompt).not.toMatch(/【全书分章蓝图摘要（共 \d+ 章）】$/u)
  })

  it('preserves multi-line formatting and retains latest-chapter excerpt under tight targetBudget', () => {
    const longEvent = '在旧港码头与各方势力反复周旋并搜集沉船账册证据'.repeat(8)
    const index = buildManuscriptCastIndex({
      blueprints: [
        { chapterNumber: 1, title: '第1章', keyEvents: longEvent, characters: ['陈九'], relationshipHints: [
          { from: '陈九', to: '陆沉', relation: '旧识与线人' },
          { from: '陈九', to: '林岚', relation: '调查同盟' },
          { from: '陈九', to: '顾怀安', relation: '敌对商业对手' },
          { from: '陈九', to: '白薇', relation: '医患与暗线' },
        ] },
        { chapterNumber: 10, title: '第10章', keyEvents: longEvent, characters: ['陈九'] },
        { chapterNumber: 20, title: '第20章', keyEvents: '老陈负伤退入北塔密室', characters: ['老陈'] },
      ],
      chapters: [
        { number: 1, title: '第1章', content: `陈九${'站在旧港码头油灯下清点沉船旧账与铜牌线索，'.repeat(8)}` },
        { number: 10, title: '第10章', content: `陈九${'在当铺暗格中核对十年前的走私货单并安排接应，'.repeat(8)}` },
        { number: 20, title: '第20章', content: '暴雨夜里老陈右肩中刀，紧握青铜账簿退入北塔密室。' },
      ],
    })

    const evidence = buildGroundedBatchEvidence(
      [{ name: '陈九', aliases: ['老陈'], note: '旧港当铺掌柜'.repeat(25), evidenceChapters: [1, 10, 20] }],
      index,
      [],
      'zh-CN',
    )

    expect(evidence.split('\n').length).toBeGreaterThanOrEqual(3)
    expect(evidence.length).toBeLessThanOrEqual(1_500)
    expect(evidence).toContain('原文片段（第20章）')
    expect(evidence).toContain('北塔密室')
  })
})
