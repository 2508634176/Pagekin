import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import type { ContinuityNode, ContinuityProvenance } from '../character-continuity'
import { continuityStableFactKey, findBlueprintContinuityRisks, mergeConsistencyFindingsIntoReview, type BlueprintForPreflight } from '../consistency-preflight'
import { buildFinalizedContinuityFacts } from '../finalized-continuity-facts'

it('本章候选名单超过八人时仍识别后续事实中的角色', () => {
  const names = [...Array.from({ length: 8 }, (_, index) => `无关${index}`), '顾舟']
  const facts = buildFinalizedContinuityFacts(1, '顾舟已经死亡。', '顾舟已经死亡。', names)
  expect(facts[0]?.entities).toEqual(['顾舟'])
  expect(findBlueprintContinuityRisks([{ draftId: 1, chapterNumber: 1, chapterTitle: '', chapterNotes: '', sourceStatus: 'current', facts }], {
    chapterNumber: 2, title: '归来', role: '', purpose: '', keyEvents: '顾舟出现', characters: ['顾舟'], suspenseHook: '', userGuidance: '', notes: '',
  }, [])).toHaveLength(1)
})

describe('findBlueprintContinuityRisks', () => {
  const projection = [{
    draftId: 7,
    chapterNumber: 1,
    chapterTitle: '午夜怀表',
    chapterNotes: '银色怀表仍待调查。',
    sourceStatus: 'current' as const,
    facts: [{
      category: 'character-state' as const,
      entities: ['顾舟'],
      statement: '顾舟已经死亡。',
      sourceChapter: 1,
      evidence: '表盖内侧刻着一组陌生坐标。',
    }],
  }]

  it.each(['stale', 'legacy', undefined] as const)(
    'does not promote a %s projection to a deterministic finding',
    (sourceStatus) => {
      const findings = findBlueprintContinuityRisks([{ ...projection[0]!, sourceStatus }], {
        chapterNumber: 2, title: '重逢', role: '发展', purpose: '顾舟归来', keyEvents: '顾舟敲门',
        characters: ['顾舟'], suspenseHook: '', userGuidance: '', notes: '',
      }, [])
      expect(findings).toEqual([])
    },
  )

  it('returns a stable sourced finding when a terminal character is scheduled to appear', () => {
    const findings = findBlueprintContinuityRisks(projection, {
      chapterNumber: 2,
      title: '新的清晨',
      role: '发展',
      purpose: '主角拜访证人',
      keyEvents: '主角前往车站。',
      characters: ['林岚', '顾舟'],
      suspenseHook: '证人突然失踪。',
      userGuidance: '',
      notes: '',
    }, [])

    expect(findings).toEqual([expect.objectContaining({
      stableFactKey: expect.stringMatching(/^fact:[0-9a-f]{16}$/u),
      severity: 'warning',
      sourceChapter: 1,
      evidence: '表盖内侧刻着一组陌生坐标。',
    })])
    expect(findings[0]?.issue.zhCN).toContain('顾舟')
    expect(findings[0]?.issue.enUS).toContain('顾舟')
  })

  it('reports the named terminal subject instead of another entity or a witness', () => {
    const findings = findBlueprintContinuityRisks([{
      ...projection[0]!,
      chapterNumber: 4,
      facts: [{
        category: 'character-state' as const,
        entities: ['林舟', '林海'],
        statement: '[结果] 林海死亡，U盘与证据落入林舟手中',
        sourceChapter: 4,
        evidence: '林海留下证据后死亡。',
      }, {
        category: 'character-state' as const,
        entities: ['林舟'],
        statement: '| 林舟 | 接收U盘与钥匙，目睹父亲死亡后逃脱 |',
        sourceChapter: 4,
        evidence: '林舟目睹父亲死亡。',
      }],
    }], {
      chapterNumber: 5,
      title: '回声中的证人',
      role: '收束',
      purpose: '出席听证会',
      keyEvents: '林海亲自现身。',
      characters: ['林舟', '苏遥', '林海'],
      suspenseHook: '',
      userGuidance: '',
      notes: '',
    }, [])

    expect(findings).toHaveLength(1)
    expect(findings[0]?.issue.zhCN).toContain('林海')
    expect(findings[0]?.issue.zhCN).not.toContain('“林舟”')
  })

  it('does not report an omitted open thread and suppresses only active stable-key exemptions', () => {
    const openThreadProjection = [{ ...projection[0]!, facts: [{
      category: 'open-thread' as const, entities: ['银色怀表'], statement: '坐标尚未解释。',
      sourceChapter: 1, evidence: '表盖内侧刻着坐标。',
    }] }]
    const continued = findBlueprintContinuityRisks(openThreadProjection, {
      chapterNumber: 2,
      title: '怀表坐标',
      role: '发展',
      purpose: '调查银色怀表',
      keyEvents: '林岚解读坐标。',
      characters: ['林岚'],
      suspenseHook: '坐标指向旧码头。',
      userGuidance: '',
      notes: '',
    }, [])
    expect(continued).toEqual([])

    const ignored = findBlueprintContinuityRisks(projection, {
      chapterNumber: 2,
      title: '新的清晨', role: '发展', purpose: '拜访证人', keyEvents: '前往车站',
      characters: ['林岚', '顾舟'], suspenseHook: '证人失踪', userGuidance: '', notes: '',
    }, [{ stableFactKey: findBlueprintContinuityRisks(projection, {
      chapterNumber: 2, title: '重逢', role: '发展', purpose: '顾舟归来', keyEvents: '顾舟敲门',
      characters: ['顾舟'], suspenseHook: '', userGuidance: '', notes: '',
    }, [])[0]!.stableFactKey, reason: '回忆场景', revoked: false, chapterNumber: null }])
    expect(ignored).toEqual([])
  })

  it('maps deterministic findings into the existing review item shape', () => {
    const finding = findBlueprintContinuityRisks(projection, {
      chapterNumber: 2, title: '重逢', role: '发展', purpose: '顾舟归来', keyEvents: '顾舟敲门',
      characters: ['顾舟'], suspenseHook: '他为何归来', userGuidance: '', notes: '',
    }, [])[0]!
    const review = mergeConsistencyFindingsIntoReview({ summary: 'AI summary', items: [] }, [finding], 'en-US')
    expect(review.items).toEqual([expect.objectContaining({
      category: 'Deterministic continuity preflight', severity: 'warning',
      quote: '表盖内侧刻着一组陌生坐标。',
    })])
    expect(review.items[0]?.description).toContain('顾舟')
  })
})

describe('定稿后已死的人物还排在出场人物里', () => {
  type Book = { nodes: ContinuityNode[]; blueprints: BlueprintForPreflight[] }
  const books = JSON.parse(readFileSync(new URL('./fixtures/finalized-death-books.json', import.meta.url), 'utf8')) as Record<'wuxia' | 'doom', Book>
  const hits = ({ nodes, blueprints }: Book) => blueprints.flatMap(item => findBlueprintContinuityRisks([], item, [], nodes).map(finding => [item.chapterNumber, finding.issue.zhCN]))
  const adoptedFrom = (chapterNumber: number): ContinuityProvenance => ({ kind: 'adopted', operationId: 'op', source: { draftId: chapterNumber, finalizationId: `f${chapterNumber}`, chapterNumber, contentHash: 'a'.repeat(64) } })
  const derived = (chapterNumber: number): ContinuityProvenance => ({ kind: 'derived', source: { draftId: chapterNumber, finalizationId: `f${chapterNumber}`, chapterNumber, contentHash: 'a'.repeat(64) } })
  let seq = 0
  const body = (value: string, effectiveChapter: number, provenance = derived(effectiveChapter)): ContinuityNode => ({ eventId: `e${seq += 1}`, subjectId: 'wen', subjectName: '温若',
    aspect: 'physicalState', value, effectiveChapter, provenance, draftId: null, seq, quote: { start: 0, end: 4, text: '原文句子' } })
  const blueprint = (chapterNumber: number, characters = ['陆昭', '温若']): BlueprintForPreflight => ({ chapterNumber, title: '', role: '', purpose: '', keyEvents: '', characters, suspenseHook: '', userGuidance: '', notes: '' })
  const oldFact = { category: 'character-state' as const, entities: ['温若'], statement: '温若已经死亡。', sourceChapter: 3, evidence: '温若倒下了。' }
  const projection = [{ draftId: 3, chapterNumber: 3, chapterTitle: '', chapterNotes: '', sourceStatus: 'current' as const, facts: [oldFact, { ...oldFact, statement: '温若死亡，残纸被取走' }] }]

  it('真实武侠书第 6、7、8 章各报一条，第 4、5 章不报；末日书全书不报', () => {
    const sentence = '温若第 3 章已死，这一章仍安排其出场。'
    expect(hits(books.wuxia)).toEqual([[6, sentence], [7, sentence], [8, sentence]])
    expect(hits(books.doom)).toEqual([])
  })

  it('三种界面语言各有一句，键按人物和死在哪章固定，之后的身体状态再更新也不换键', () => {
    const [finding] = findBlueprintContinuityRisks([], blueprint(8), [], [body('已死', 3), body('已死，葬在湖边', 5)])
    expect(finding).toMatchObject({ stableFactKey: 'death:3:wen', sourceChapter: 3, evidence: '原文句子', issue: {
      zhCN: '温若第 3 章已死，这一章仍安排其出场。',
      enUS: '温若 died in chapter 3 but is still cast in this chapter.',
      jaJP: '温若は第3章で死亡していますが、この章にまだ登場します。',
    } })
  })

  it('最新一条身体状态说了算：后来复活、作者清掉或改回就不报，死在本章也不报', () => {
    expect(findBlueprintContinuityRisks([], blueprint(8), [], [body('已死', 3), body('被救活，左肩有伤', 6)])).toEqual([])
    expect(findBlueprintContinuityRisks([], blueprint(8), [], [body('已死', 3), body('', 4, { kind: 'author', operationId: 'op' })])).toEqual([])
    expect(findBlueprintContinuityRisks([], blueprint(3), [], [body('已死', 3)])).toEqual([])
    expect(findBlueprintContinuityRisks([], blueprint(8), [], [body('已死', 3), body('左肩有伤', 5)])).toEqual([expect.objectContaining({ stableFactKey: 'death:3:wen' })])
    expect(findBlueprintContinuityRisks([], blueprint(4, ['陆昭']), [], [body('已死', 3)])).toEqual([])
  })

  it('作者手写的状态从生效章开头就算数：第 3 章写死、AI 没提取到，手改已死从第 4 章起，第 4 章就提醒；从本章起改回活着的不提醒', () => {
    const author = { kind: 'author', operationId: 'op' } as const
    const missed = [body('左肩有伤', 3), body('已死', 4, author)]
    const issue = { zhCN: '温若已死，这一章仍安排其出场。', enUS: '温若 is already dead but is still cast in this chapter.', jaJP: '温若はすでに死亡していますが、この章にまだ登場します。' }
    for (const chapter of [4, 5]) {
      const findings = findBlueprintContinuityRisks([], blueprint(chapter), [], missed)
      expect(findings).toEqual([expect.objectContaining({ stableFactKey: 'death:4:wen', sourceChapter: 4, authorSetting: true, issue })])
      const exemptions = [{ stableFactKey: findings[0]!.stableFactKey, reason: '作者确认是有意安排', revoked: false, chapterNumber: chapter }]
      expect(findBlueprintContinuityRisks([], blueprint(chapter), exemptions, missed)).toEqual([])
    }
    expect(findBlueprintContinuityRisks([], blueprint(3), [], missed)).toEqual([])
    expect(findBlueprintContinuityRisks([], blueprint(4), [], [body('已死', 3), body('已死', 4, author)])).toEqual([expect.objectContaining({ sourceChapter: 3 })])
    expect(findBlueprintContinuityRisks([], blueprint(4), [], [body('已死', 2), body('活着', 4, author)])).toEqual([])
  })

  it('采纳第 3 章的含糊状态、存到第 6 章时，第 4 章记下的死亡照样提醒', () => {
    const nodes = [body('左肩有伤', 2), body('已死', 4), body('左肩有伤', 6, adoptedFrom(3))]
    for (const chapter of [5, 6, 7, 8]) expect(findBlueprintContinuityRisks([], blueprint(chapter), [], nodes), `第${chapter}章`).toEqual([expect.objectContaining({ stableFactKey: 'death:4:wen' })])
  })

  it('采纳第 3 章的死亡、存到第 5 章时，第 4 章起提醒，键一直是第 3 章', () => {
    const nodes = [body('左肩有伤', 5, { kind: 'author', operationId: 'op' }), body('已死', 5, adoptedFrom(3))]
    expect(findBlueprintContinuityRisks([], blueprint(3), [], nodes)).toEqual([])
    for (const chapter of [4, 5, 6]) expect(findBlueprintContinuityRisks([], blueprint(chapter), [], nodes), `第${chapter}章`).toEqual([expect.objectContaining({ stableFactKey: 'death:3:wen' })])
  })

  it('采纳第 4 章写明的复活、存到第 6 章时，重写第 4 章仍提醒，第 5 章起不提醒', () => {
    const nodes = [body('已死', 3), body('左肩有伤', 6, { kind: 'author', operationId: 'op' }), body('被救活，左肩有伤', 6, adoptedFrom(4))]
    expect(findBlueprintContinuityRisks([], blueprint(4), [], nodes)).toEqual([expect.objectContaining({ stableFactKey: 'death:3:wen' })])
    for (const chapter of [5, 7]) expect(findBlueprintContinuityRisks([], blueprint(chapter), [], nodes), `第${chapter}章`).toEqual([])
  })

  it('从第 3 章定稿采纳的死亡，重写第 3 章时不提醒，第 4 章起提醒', () => {
    const adopted = [body('已死', 3, adoptedFrom(3))]
    expect(findBlueprintContinuityRisks([], blueprint(3), [], adopted)).toEqual([])
    expect(findBlueprintContinuityRisks([], blueprint(4), [], adopted)).toEqual([expect.objectContaining({ sourceChapter: 3 })])
  })

  it('身体状态停在更早的章时，之后定稿写明的死亡照样提醒', () => {
    expect(findBlueprintContinuityRisks(projection, blueprint(6), [], [body('左臂擦伤', 1)])).toEqual([
      expect.objectContaining({ stableFactKey: 'death:3:wen', sourceChapter: 3 })])
  })

  it('对旧死亡点过有意安排，人物复活后再次死亡时仍提醒', () => {
    const exemptions = [{ stableFactKey: continuityStableFactKey(oldFact), reason: '作者确认是有意安排', revoked: false, chapterNumber: null }]
    expect(findBlueprintContinuityRisks(projection, blueprint(8), exemptions, [body('已死', 3), body('被救活，左肩有伤', 5), body('已死', 7)])).toEqual([
      expect.objectContaining({ stableFactKey: 'death:7:wen', sourceChapter: 7 })])
  })

  it('同场有名字互相包含的人物时，按完整名字认本人', () => {
    const named = (subjectId: string, subjectName: string, value: string) => ({ ...body(value, 3), subjectId, subjectName })
    const cast = blueprint(6, ['王', '王明'])
    expect(findBlueprintContinuityRisks([], cast, [], [named('ming', '王明', '王明已死'), named('wang', '王', '左肩有伤')]).map(item => item.stableFactKey)).toEqual(['death:3:ming'])
    expect(findBlueprintContinuityRisks([], cast, [], [named('ming', '王明', '左肩有伤'), named('wang', '王', '王明已死，悲痛')])).toEqual([])
  })

  it('作者自己写的死亡注明是作者设定；升级前不知道哪一章的不编章号', () => {
    expect(findBlueprintContinuityRisks([], blueprint(8), [], [body('已死', 3, { kind: 'author', operationId: 'op' })])[0]).toMatchObject({ sourceChapter: 3, authorSetting: true })
    const [finding] = findBlueprintContinuityRisks([], blueprint(8), [], [body('已死', 3, { kind: 'legacy' })])
    expect(finding).toMatchObject({ sourceChapter: 0, issue: { zhCN: '温若已死，这一章仍安排其出场。' } })
  })

  it('同一人物同时有身体状态和定稿事实时只报一条；只有定稿事实时也只报一条，用新文案', () => {
    expect(findBlueprintContinuityRisks(projection, blueprint(6), [], [body('已死', 3)])).toHaveLength(1)
    const findings = findBlueprintContinuityRisks(projection, blueprint(6), [])
    expect(findings).toEqual([expect.objectContaining({ stableFactKey: continuityStableFactKey(oldFact), issue: expect.objectContaining({ zhCN: '温若第 3 章已死，这一章仍安排其出场。' }) })])
  })

  it('身体状态后来写明活着时，旧的死亡事实不再报', () => {
    expect(findBlueprintContinuityRisks(projection, blueprint(8), [], [body('被救活，左肩有伤', 6)])).toEqual([])
  })

  it('定稿写明已死时，同一章采纳、手写或整理出的状态没有写明活着，之后各章照样提醒', () => {
    const author = { kind: 'author', operationId: 'op' } as const
    for (const provenance of [adoptedFrom(3), author, derived(3)]) {
      expect(findBlueprintContinuityRisks(projection, blueprint(6), [], [body('心口中箭，倒地不起', 3, provenance)])).toEqual([
        expect.objectContaining({ stableFactKey: 'death:3:wen', sourceChapter: 3 })])
    }
    expect(findBlueprintContinuityRisks([], blueprint(6), [], [body('已死', 3), body('心口中箭，倒地不起', 3, author)])).toEqual([])
    const corrected = [body('已死', 3), body('左肋中刀，昏迷', 3, author)]
    expect(findBlueprintContinuityRisks([], blueprint(6), [], corrected)).toEqual([])
    expect(findBlueprintContinuityRisks(projection, blueprint(6), [], corrected)).toEqual([expect.objectContaining({ stableFactKey: 'death:3:wen' })])
    expect(findBlueprintContinuityRisks(projection, blueprint(6), [], [body('被救活，左肩有伤', 3, author)])).toEqual([])
    expect(findBlueprintContinuityRisks([], blueprint(6), [], [body('已死', 3), body('左肋中刀，昏迷', 3)])).toEqual([])
  })

  it('真实模型整理的后事不取消死亡，假死醒来和复活会取消', () => {
    const samples = JSON.parse(readFileSync(new URL('./fixtures/after-death-states.json', import.meta.url), 'utf8')) as { case: string; revived: boolean; death: string; after: string | null }[]
    for (const { case: name, revived, death, after } of samples) {
      const nodes = [body(death, 3), ...after === null ? [] : [body(after, 5)]]
      expect(findBlueprintContinuityRisks(projection, blueprint(8), [], nodes), `${name} ${after}`).toHaveLength(revived ? 0 : 1)
      if (revived) expect(findBlueprintContinuityRisks([], blueprint(8), [], nodes), `${name} ${after}`).toEqual([])
    }
  })

  it('说没醒来、没救活，或醒来后又死去的，不算活着', () => {
    for (const value of ['昏迷后再没醒来', '未能复活，尸身已凉', '短暂醒来，随后身亡', '被活活烧伤，面目难辨', 'never awoke', 'was not revived']) {
      expect(findBlueprintContinuityRisks(projection, blueprint(8), [], [body(value, 5)]), value).toHaveLength(1)
    }
    for (const value of ['活着，右腿不便', 'Alive, left arm broken', 'Revived by the jade']) {
      expect(findBlueprintContinuityRisks(projection, blueprint(8), [], [body(value, 5)]), value).toEqual([])
    }
  })

  it('升级前作者手填的死亡也是作者设定，不写章号', () => {
    const [finding] = findBlueprintContinuityRisks([], blueprint(8), [], [body('已死', 3, { kind: 'legacy', authorChapter: 3 })])
    expect(finding).toMatchObject({ stableFactKey: 'death:3:wen', sourceChapter: 3, authorSetting: true, issue: { zhCN: '温若已死，这一章仍安排其出场。' } })
  })

  it('升级前对旧提醒点过「这是有意安排」的，按原来的章或全书范围继续不提示', () => {
    const exemption = (chapterNumber: number | null) => [{ stableFactKey: continuityStableFactKey(oldFact), reason: '作者确认是有意安排', revoked: false, chapterNumber }]
    const nodes = [body('已死', 3)]
    expect(findBlueprintContinuityRisks(projection, blueprint(6), exemption(6), nodes)).toEqual([])
    expect(findBlueprintContinuityRisks(projection, blueprint(7), exemption(6), nodes)).toHaveLength(1)
    expect(findBlueprintContinuityRisks(projection, blueprint(7), exemption(null), nodes)).toEqual([])
    expect(findBlueprintContinuityRisks(projection, blueprint(6), exemption(6))).toEqual([])
  })

  it('新提醒点过「这是有意安排」后不再出现', () => {
    const nodes = [body('已死', 3)]
    const exemptions = [{ stableFactKey: 'death:3:wen', reason: '作者确认是有意安排', revoked: false, chapterNumber: 6 }]
    expect(findBlueprintContinuityRisks([], blueprint(6), exemptions, nodes)).toEqual([])
    expect(findBlueprintContinuityRisks([], blueprint(7), exemptions, nodes)).toHaveLength(1)
  })
})
