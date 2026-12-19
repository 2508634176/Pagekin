import { describe, expect, it } from 'vitest'
import { parseBlueprintContinuityCheck } from '../blueprint-continuity-check'
import {
  buildBlueprintStateCheckTask,
  filterStateFindingsForPreflight,
  recaptureStateCheck,
  stateCheckScope,
  stateFindings,
  summarizeStateFindingsAfterChapter,
  type StateCheckMaterial,
  type StateCheckRun,
  type StateFinding,
} from '../blueprint-state-check'
import type { CharacterRelationNode, CharacterStateNode, ContinuityProvenance } from '../character-continuity'
import type { CharacterStateTextField } from '../character-roster'

type Blueprint = Parameters<typeof stateCheckScope>[0]['blueprints'][number]

const finalizedIn = (chapter: number, finalizationId = `定稿${chapter}`): ContinuityProvenance =>
  ({ kind: 'derived', source: { finalizationId, draftId: chapter, chapterNumber: chapter, contentHash: 'h' } })
let order = 0
function state(name: string, aspect: CharacterStateTextField, value: string, chapter: number, provenance = finalizedIn(chapter)): CharacterStateNode {
  order += 1
  const draftId = provenance.kind === 'derived' ? provenance.source.draftId : null
  return { eventId: `${provenance.kind === 'derived' ? provenance.source.finalizationId : 'author'}:${name}:${aspect}:${order}`, subjectId: `id-${name}`, subjectName: name,
    aspect, value, effectiveChapter: chapter, provenance, draftId, seq: order, quote: { start: 0, end: 1, text: value } }
}
function relation(name: string, target: string, value: string, chapter: number): CharacterRelationNode {
  order += 1
  return { eventId: `rel:${name}:${target}:${order}`, subjectId: `id-${name}`, subjectName: name, targetId: `id-${target}`, targetName: target, aspect: 'relation',
    relationshipId: `derived:${JSON.stringify([`id-${name}`, `id-${target}`].sort())}`, value, effectiveChapter: chapter, provenance: finalizedIn(chapter),
    draftId: chapter, seq: order, quote: { start: 0, end: 1, text: value } }
}
const blueprint = (chapterNumber: number, keyEvents: string, characters: string[] = []): Blueprint =>
  ({ chapterNumber, title: `第${chapterNumber}章`, keyEvents, characters } as Blueprint)
const checked = (material: StateCheckMaterial, droppedFindings = 0): StateCheckRun =>
  ({ ...material, result: { checkedThroughChapter: Math.max(0, ...material.chapters.map(c => c.chapterNumber)), findings: [], droppedFindings } })

const scope = (nodes: Parameters<typeof stateCheckScope>[0]['nodes'], blueprints: Blueprint[], history: StateCheckRun[] = [], after = 3, finalized = [1, 2, 3]) =>
  stateCheckScope({ after, blueprints, finalized: new Set(finalized), nodes, history })
const chapters = (material: StateCheckMaterial) => material.chapters.map(chapter => chapter.chapterNumber)
const sent = (material: StateCheckMaterial) => material.nodes.map(node => node.eventId)

describe('stateCheckScope', () => {
  const dead = state('温若', 'physicalState', '已死，被油布盖住。', 3)

  it('窗口是触发章之后最近 5 章还没定稿的蓝图', () => {
    const rows = [2, 4, 5, 6, 7, 8, 9, 10].map(chapter => blueprint(chapter, '温若在船头探水'))
    expect(chapters(scope([dead], rows, [], 3, [1, 2, 3, 5]))).toEqual([4, 6, 7, 8, 9])
  })

  it('只带四栏，位置、心理、近期经历不进检查', () => {
    const nodes = [dead, state('温若', 'location', '船上', 3), state('温若', 'mentalState', '紧张', 3), state('温若', 'recentEvents', '中箭', 3),
      state('温若', 'keyItems', '残纸', 2), state('温若', 'powerLevel', '不会武功', 1)]
    expect(scope(nodes, [blueprint(4, '温若探水')]).nodes.map(node => node.aspect).sort()).toEqual(['keyItems', 'physicalState', 'powerLevel'])
  })

  it('蓝图没提到的人物不带；只在文字里出现的照样带；关系看两个人里任一个', () => {
    const nodes = [dead, state('陆昭', 'keyItems', '刀', 3), state('裴远舟', 'physicalState', '腰侧中刀', 3), relation('霍三娘', '陆昭', '死敌', 3)]
    const material = scope(nodes, [blueprint(4, '温若的尸首停在舱尾', ['陆昭'])])
    expect(material.nodes.map(node => node.subjectName).sort()).toEqual(['温若', '陆昭', '霍三娘'])
  })

  it('英文姓名与空白差异按大小写折叠和去空白匹配', () => {
    const injured = state(' Alice ', 'physicalState', 'Broken leg', 2)
    const item = state('Bob', 'keyItems', 'Lost key', 2)
    const material = scope([injured, item], [blueprint(4, 'ALICE climbs the tower', [' bob '])])
    expect(sent(material)).toEqual([injured.eventId, item.eventId])
  })

  it('滑进窗口的章带上出场人物四栏的全部生效值，包括很早以前定下的', () => {
    const nodes = [state('沈青崖', 'powerLevel', '刀法入门', 5), state('沈青崖', 'powerLevel', '刀法小成', 16), state('沈青崖', 'keyItems', '雁翎刀', 1),
      state('沈青崖', 'physicalState', '右肩擦伤', 33)]
    const material = scope(nodes, [blueprint(37, '沈青崖上岭')], [], 36, [])
    expect(material.nodes.map(node => node.value).sort()).toEqual(['刀法小成', '右肩擦伤', '雁翎刀'])
  })

  it('空值不算变化', () => {
    const nodes = [state('温若', 'keyItems', '残纸', 2), state('温若', 'keyItems', '', 3)]
    const material = scope(nodes, [blueprint(4, '温若翻箱')])
    expect(material).toEqual({ chapters: [], nodes: [] })
  })

  it('读得出结果的检查对过的节点，下次不再带；全都对过就什么也不查', () => {
    const rows = [4, 5].map(chapter => blueprint(chapter, '温若探水'))
    const first = scope([dead], rows)
    expect(chapters(first)).toEqual([4, 5])
    expect(scope([dead], rows, [checked(first)])).toEqual({ chapters: [], nodes: [] })
  })

  it('含丢弃条目的不完整运行不算对过，下次仍带上', () => {
    const rows = [4, 5].map(chapter => blueprint(chapter, '温若探水'))
    const first = scope([dead], rows)
    expect(sent(scope([dead], rows, [checked(first, 1)]))).toEqual([dead.eventId])
  })

  it('带 untilChapter 的节点只算对过了生效章，失效章之后不算对过', () => {
    const oldState = state('温若', 'physicalState', '重伤', 2)
    const healed = state('温若', 'physicalState', '伤愈', 5, { kind: 'author', operationId: '作者改' })
    const rows = [blueprint(4, '温若渡河'), blueprint(5, '温若探水')]
    const first = scope([oldState, healed], rows)
    const frozenOld = first.nodes.find(node => node.eventId === oldState.eventId)!
    expect(frozenOld).toMatchObject({ fromChapter: 3, untilChapter: 5 })
    expect(scope([oldState], rows, [checked(first)])).toMatchObject({ chapters: [{ chapterNumber: 5 }], nodes: [{ eventId: oldState.eventId }] })
  })

  it('采纳节点来源章未定稿时，先隐藏后生效不会误标提前失效，并能通过解析校验', () => {
    const base = state('温若', 'keyItems', '残纸', 2)
    const adopted = state('温若', 'physicalState', '重伤卧床', 4, {
      kind: 'adopted', operationId: '采纳5',
      source: { finalizationId: '定稿5', draftId: 5, chapterNumber: 5, contentHash: 'h' },
    })
    const rows = [4, 5, 6].map(chapter => blueprint(chapter, '温若在船头打斗'))
    const material = scope([base, adopted], rows)
    const frozenAdopted = material.nodes.find(node => node.eventId === adopted.eventId)!
    expect(frozenAdopted.fromChapter).toBe(6)
    expect(frozenAdopted.untilChapter).toBeUndefined()
    const index = material.nodes.findIndex(node => node.eventId === adopted.eventId)
    const parsed = parseBlueprintContinuityCheck(
      JSON.stringify({ findings: [{ chapterNumber: 6, eventIds: [`e${index + 1}`], issue: '重伤卧床却在打斗。', suggestion: '删去打斗。' }] }),
      material.chapters, material.nodes,
    )
    expect(parsed.droppedFindings).toBe(0)
    expect(parsed.findings).toHaveLength(1)
  })

  it('派生关系先被同值作者关系隐藏、后因作者清空重新露出时，生效起章抬到重露章且不误失效', () => {
    const derivedRel = relation('顾南', '秦霜', '死敌', 2)
    const authorSame: CharacterRelationNode = { ...relation('顾南', '秦霜', '死敌', 3), relationshipId: 'author:1',
      provenance: { kind: 'author', operationId: '作者1' }, draftId: null }
    const authorCleared: CharacterRelationNode = { ...relation('顾南', '秦霜', '', 5), relationshipId: 'author:1',
      provenance: { kind: 'author', operationId: '作者2' }, draftId: null }
    const derivedLater = relation('顾南', '秦霜', '和解', 5)
    const rows = [3, 4, 5, 6].map(chapter => blueprint(chapter, '顾南与秦霜同行'))
    const exposed = scope([derivedRel, authorSame, authorCleared], rows, [], 2, [1, 2])
    const frozenRel = exposed.nodes.find(node => node.eventId === derivedRel.eventId)!
    expect(frozenRel.fromChapter).toBe(5)
    expect(frozenRel.untilChapter).toBeUndefined()
    const superseded = scope([derivedRel, authorSame, authorCleared, derivedLater], rows, [], 2, [1, 2])
    const frozenUntil = superseded.nodes.find(node => node.eventId === derivedRel.eventId)!
    expect(frozenUntil.fromChapter).toBe(5)
    expect(frozenUntil.untilChapter).toBe(6)
  })

  it('派生关系先在第 3 章生效、第 4 章被同值作者关系隐藏、第 5 章作者清空后重新生效时，在第 5 章前切分窗口并在下一轮补查', () => {
    const derivedRel = relation('顾南', '秦霜', '死敌', 2)
    const authorSame: CharacterRelationNode = { ...relation('顾南', '秦霜', '死敌', 4), relationshipId: 'author:1',
      provenance: { kind: 'author', operationId: '作者1' }, draftId: null }
    const authorCleared: CharacterRelationNode = { ...relation('顾南', '秦霜', '', 5), relationshipId: 'author:1',
      provenance: { kind: 'author', operationId: '作者2' }, draftId: null }
    const nodes = [derivedRel, authorSame, authorCleared]
    const rows = [3, 4, 5].map(chapter => blueprint(chapter, '顾南与秦霜同行'))
    const first = scope(nodes, rows, [], 2, [1, 2])
    expect(chapters(first)).toEqual([3, 4])
    expect(first.nodes.find(node => node.eventId === derivedRel.eventId)).toMatchObject({ fromChapter: 3, untilChapter: 4 })
    const second = scope(nodes, rows, [checked(first)], 2, [1, 2])
    expect(chapters(second)).toEqual([5])
    const reactivated = second.nodes.find(node => node.eventId === derivedRel.eventId)!
    expect(reactivated.fromChapter).toBe(3)
    expect(reactivated.untilChapter).toBeUndefined()
    const parsed = parseBlueprintContinuityCheck(
      JSON.stringify({ findings: [{ chapterNumber: 5, eventIds: ['e1'], issue: '仍是死敌却同行。', suggestion: '改蓝图。' }] }),
      second.chapters, second.nodes,
    )
    expect(parsed.droppedFindings).toBe(0)
    expect(parsed.findings).toHaveLength(1)
    expect(scope(nodes, rows, [checked(first), checked(second)], 2, [1, 2])).toEqual({ chapters: [], nodes: [] })
  })

  it('新滑进窗口的那一章没和旧状态比过，仍然要查', () => {
    const rows = [4, 5, 6, 7, 8, 9].map(chapter => blueprint(chapter, '温若探水'))
    const first = scope([dead], rows)
    expect(chapters(first)).toEqual([4, 5, 6, 7, 8])
    const next = scope([dead], rows, [checked(first)], 4, [1, 2, 3, 4])
    expect(chapters(next)).toEqual([9])
    expect(sent(next)).toEqual([dead.eventId])
  })

  it('蓝图改过的章，以前对过的不算', () => {
    const first = scope([dead], [blueprint(4, '温若探水')])
    expect(chapters(scope([dead], [blueprint(4, '温若掌舵')], [checked(first)]))).toEqual([4])
  })

  it('重新定稿前面的章，新定稿的节点算新变化', () => {
    const rows = [blueprint(6, '温若探水')]
    const first = scope([dead], rows, [], 5, [1, 2, 3, 4, 5])
    const redone = state('温若', 'physicalState', '已死亡，胸口中箭。', 3, finalizedIn(3, '定稿3重写'))
    const next = scope([redone], rows, [checked(first)], 5, [1, 2, 3, 4, 5])
    expect(sent(next)).toEqual([redone.eventId])
  })

  it('作者采纳或手填的状态没挂在定稿上，下一次照样带上', () => {
    const rows = [blueprint(6, '温若探水')]
    const first = scope([dead], rows, [], 5, [1, 2, 3, 4, 5])
    const adopted = state('温若', 'keyItems', '祖父的残纸', 4, { kind: 'adopted', operationId: '采纳' })
    expect(sent(scope([dead, adopted], rows, [checked(first)], 5, [1, 2, 3, 4, 5]))).toEqual([adopted.eventId])
  })

  it('同一栏后来又变了：带新的那条，旧的不带', () => {
    const healed = state('裴远舟', 'physicalState', '伤已痊愈', 3)
    const material = scope([state('裴远舟', 'physicalState', '腰侧中刀', 2), healed], [blueprint(4, '裴远舟撑篙')])
    expect(sent(material)).toEqual([healed.eventId])
  })

  it('超过模型输入预算时截断后续章，至少保留第一章，未进本次的章下次继续查', () => {
    const rows = [4, 5, 6].map(chapter => blueprint(chapter, `温若${'在船头探水'.repeat(120)}`))
    const first = stateCheckScope({ after: 3, blueprints: rows, finalized: new Set([1, 2, 3]), nodes: [dead], history: [], inputTokens: 1200 })
    expect(chapters(first)).toEqual([4])
    const next = stateCheckScope({ after: 3, blueprints: rows, finalized: new Set([1, 2, 3]), nodes: [dead], history: [checked(first)], inputTokens: 1200 })
    expect(chapters(next)).toEqual([5])
  })
})

describe('buildBlueprintStateCheckTask', () => {
  it('按写作语言选独立提示词并序列化蓝图与时间线', () => {
    const dead = state('温若', 'physicalState', '已死', 3)
    const material = scope([dead], [blueprint(4, '温若探水')])
    const zh = buildBlueprintStateCheckTask({ writingLanguage: 'zh-CN', ...material })
    const en = buildBlueprintStateCheckTask({ writingLanguage: 'en-US', ...material })
    expect(zh).toMatchObject({ purpose: 'blueprint-state-check', reasoningStage: 'planning', output: 'structured-data' })
    expect(zh.messages[0]!.content).toContain('蓝图自己写明这条状态已经变了')
    expect(en.messages[0]!.content).toContain('the blueprint itself says this state has already changed')
    expect(JSON.parse(zh.messages[1]!.content)).toMatchObject({
      chapters: [{ chapterNumber: 4 }],
      timeline: [{ id: 'e1', character: '温若', aspect: 'physicalState', value: '已死', appliesFrom: 4 }],
    })
  })
})

describe('recaptureStateCheck', () => {
  it('来源没变时与冻结的范围逐字相同；后来别的检查读出结果也不影响', () => {
    const nodes = [state('温若', 'physicalState', '已死', 3), state('陆昭', 'keyItems', '刀', 3)]
    const rows = [4, 5].map(chapter => blueprint(chapter, '温若、陆昭渡河'))
    const frozen = scope(nodes, rows)
    expect(recaptureStateCheck(frozen, rows, nodes)).toEqual(frozen)
  })

  it('连续两章按与节点列表相反的顺序提及人物时，重取保持冻结的节点顺序', () => {
    const first = state('温若', 'physicalState', '已死', 3)
    const second = state('陆昭', 'keyItems', '刀', 3)
    const rows = [blueprint(4, '陆昭独自渡河'), blueprint(5, '温若在船头探水')]
    const frozen = scope([first, second], rows)
    expect(frozen.nodes.map(node => node.eventId)).toEqual([second.eventId, first.eventId])
    expect(recaptureStateCheck(frozen, rows, [first, second])).toEqual(frozen)
  })

  it('蓝图改了或节点不再生效，重取的结果就不同', () => {
    const dead = state('温若', 'physicalState', '已死', 3)
    const rows = [blueprint(4, '温若探水')]
    const frozen = scope([dead], rows)
    expect(recaptureStateCheck(frozen, [blueprint(4, '温若掌舵')], [dead])).not.toEqual(frozen)
    expect(recaptureStateCheck(frozen, rows, [dead, state('温若', 'physicalState', '复活了', 3)])).not.toEqual(frozen)
  })
})

describe('stateFindings', () => {
  const dead = state('温若', 'physicalState', '已死', 3)
  const rows = [4, 5].map(chapter => blueprint(chapter, '温若探水'))
  const frozen = scope([dead], rows)
  const run = (material: StateCheckMaterial, chapterNumber = 5, eventIds = [dead.eventId], issue = '温若已死却在探水'): StateCheckRun =>
    ({ ...material, result: { checkedThroughChapter: 5, droppedFindings: 0, findings: [{ chapterNumber, eventIds, points: [{ issue, suggestion: '改成别人' }] }] } })
  const current = { blueprints: rows, finalized: new Set([1, 2, 3]), nodes: [dead] }

  it('蓝图、节点、章都没变时显示，带人物编号、栏目、来源章和豁免键', () => {
    expect(stateFindings([run(frozen)], current)).toEqual([{ chapterNumber: 5, eventIds: [dead.eventId], subjects: [{ subjectId: 'id-温若', aspect: 'physicalState' }],
      sourceChapter: 3, issue: '温若已死却在探水', stableFactKeys: ['state:id-温若:physicalState'] }])
  })

  it('关系的豁免键带上对方编号', () => {
    const enemy = relation('顾南', '秦霜', '死敌', 3)
    const both = [blueprint(4, '顾南与秦霜搭档')]
    const material = scope([enemy], both)
    expect(stateFindings([run(material, 4, [enemy.eventId])], { ...current, blueprints: both, nodes: [enemy] })[0]!.stableFactKeys)
      .toEqual(['state:id-顾南:relation:id-秦霜'])
  })

  it('蓝图改了不显示', () => {
    expect(stateFindings([run(frozen)], { ...current, blueprints: [rows[0]!, blueprint(5, '陆昭探水')] })).toEqual([])
  })

  it('依据的节点不再生效不显示', () => {
    expect(stateFindings([run(frozen)], { ...current, nodes: [dead, state('温若', 'physicalState', '从假死中醒来', 4)] })).toEqual([])
  })

  it('那一章定稿了不显示', () => {
    expect(stateFindings([run(frozen)], { ...current, finalized: new Set([1, 2, 3, 4, 5]) })).toEqual([])
  })

  it('依据的那章被删（节点读不到了）不显示', () => {
    expect(stateFindings([run(frozen)], { ...current, nodes: [] })).toEqual([])
  })

  it('同一章同一个人同一栏只留最新一条运行里的那条', () => {
    const shown = stateFindings([run(frozen, 5, [dead.eventId], '新的说法'), run(frozen, 5, [dead.eventId], '旧的说法')], current)
    expect(shown.map(finding => finding.issue)).toEqual(['新的说法'])
  })

  it('同一条发现合并多个 points 时保留全部问题句', () => {
    const multi: StateCheckRun = {
      ...frozen,
      result: {
        checkedThroughChapter: 5,
        droppedFindings: 0,
        findings: [{ chapterNumber: 5, eventIds: [dead.eventId], points: [
          { issue: '温若已死却在探水。', suggestion: '删去探水。' },
          { issue: '温若已死却在呼喊同伴。', suggestion: '改成陆昭呼喊。' },
        ] }],
      },
    }
    expect(stateFindings([multi], current)[0]!.issue).toBe('温若已死却在探水。 温若已死却在呼喊同伴。')
  })

  it('同一条提醒引用同对人物多条关系节点时，subjects 与 stableFactKeys 一一去重', () => {
    const first: CharacterRelationNode = { ...relation('顾南', '秦霜', '昔日同僚', 1), relationshipId: 'author:1',
      provenance: { kind: 'author', operationId: '作者1' }, draftId: null }
    const second = relation('顾南', '秦霜', '死敌', 3)
    const both = [blueprint(4, '顾南与秦霜搭档')]
    const material = scope([first, second], both)
    const shown = stateFindings([run(material, 4, [first.eventId, second.eventId])], { ...current, blueprints: both, nodes: [first, second] })
    expect(shown[0]!.stableFactKeys).toEqual(['state:id-顾南:relation:id-秦霜'])
    expect(shown[0]!.subjects).toEqual([{ subjectId: 'id-顾南', aspect: 'relation', targetId: 'id-秦霜' }])
  })

  it('旧的死亡豁免不会隐藏重定稿改为重伤后的身体状态提醒，节点缺失时也不误隐藏', () => {
    const injured = state('温若', 'physicalState', '右腿骨折卧床', 1)
    const deadCh1 = state('温若', 'physicalState', '已死', 1)
    const deathExemption = [{ stableFactKey: 'death:1:id-温若', reason: '作者确认是有意安排', revoked: false, chapterNumber: 2 }]
    const injuredFinding: StateFinding = {
      chapterNumber: 2,
      eventIds: [injured.eventId],
      subjects: [{ subjectId: 'id-温若', aspect: 'physicalState' }],
      sourceChapter: 1,
      issue: '温若右腿骨折卧床，第 2 章仍写她奔跑。',
      stableFactKeys: ['state:id-温若:physicalState'],
    }
    const deadFinding: StateFinding = {
      chapterNumber: 2,
      eventIds: [deadCh1.eventId],
      subjects: [{ subjectId: 'id-温若', aspect: 'physicalState' }],
      sourceChapter: 1,
      issue: '温若已死，第 2 章仍写她出场。',
      stableFactKeys: ['state:id-温若:physicalState'],
    }
    expect(filterStateFindingsForPreflight([injuredFinding], [], deathExemption, { nodes: [injured] })).toEqual([injuredFinding])
    expect(filterStateFindingsForPreflight([deadFinding], [], deathExemption, { nodes: [deadCh1] })).toEqual([])
    expect(filterStateFindingsForPreflight([deadFinding], [], deathExemption, { nodes: [] })).toEqual([deadFinding])
    expect(filterStateFindingsForPreflight([injuredFinding], [{ chapterNumber: 2, stableFactKey: 'death:1:id-温若' }], [], { nodes: [injured] })).toEqual([injuredFinding])
    expect(filterStateFindingsForPreflight([deadFinding], [{ chapterNumber: 2, stableFactKey: 'death:1:id-温若' }], [])).toEqual([deadFinding])
    expect(filterStateFindingsForPreflight([deadFinding], [], deathExemption)).toEqual([deadFinding])
    const partialUnresolved: StateFinding = {
      ...deadFinding,
      eventIds: [deadCh1.eventId, 'missing-event-id'],
    }
    expect(filterStateFindingsForPreflight([partialUnresolved], [], deathExemption, { nodes: [deadCh1] })).toEqual([partialUnresolved])
  })
})

describe('summarizeStateFindingsAfterChapter', () => {
  it('按去重后的后续受影响章号计数，并取最早受影响章号', () => {
    expect(summarizeStateFindingsAfterChapter([
      { chapterNumber: 6, sourceChapter: 3 },
      { chapterNumber: 4, sourceChapter: 3 },
      { chapterNumber: 4, sourceChapter: 2 },
      { chapterNumber: 5, sourceChapter: 1 },
    ], 3)).toEqual({ affectedChapterCount: 3, firstAffectedChapter: 4 })
  })

  it('忽略不晚于当前章的发现与来源晚于当前章的发现', () => {
    expect(summarizeStateFindingsAfterChapter([
      { chapterNumber: 2, sourceChapter: 1 },
      { chapterNumber: 3, sourceChapter: 1 },
      { chapterNumber: 5, sourceChapter: 4 },
    ], 3)).toBeNull()
  })

  it('作者手填状态（sourceChapter 为 0）影响后续章时也会计入', () => {
    expect(summarizeStateFindingsAfterChapter([
      { chapterNumber: 7, sourceChapter: 0 },
    ], 3)).toEqual({ affectedChapterCount: 1, firstAffectedChapter: 7 })
  })
})
