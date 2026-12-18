import { describe, expect, it } from 'vitest'
import { recaptureStateCheck, stateCheckScope, stateFindings, type StateCheckMaterial, type StateCheckRun } from '../blueprint-state-check'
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

const scope = (nodes: Parameters<typeof stateCheckScope>[0]['nodes'], blueprints: Blueprint[], history: StateCheckMaterial[] = [], after = 3, finalized = [1, 2, 3]) =>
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
    expect(scope([dead], rows, [first])).toEqual({ chapters: [], nodes: [] })
  })

  it('新滑进窗口的那一章没和旧状态比过，仍然要查', () => {
    const rows = [4, 5, 6, 7, 8, 9].map(chapter => blueprint(chapter, '温若探水'))
    const first = scope([dead], rows)
    expect(chapters(first)).toEqual([4, 5, 6, 7, 8])
    const next = scope([dead], rows, [first], 4, [1, 2, 3, 4])
    expect(chapters(next)).toEqual([9])
    expect(sent(next)).toEqual([dead.eventId])
  })

  it('蓝图改过的章，以前对过的不算', () => {
    const first = scope([dead], [blueprint(4, '温若探水')])
    expect(chapters(scope([dead], [blueprint(4, '温若掌舵')], [first]))).toEqual([4])
  })

  it('重新定稿前面的章，新定稿的节点算新变化', () => {
    const rows = [blueprint(6, '温若探水')]
    const first = scope([dead], rows, [], 5, [1, 2, 3, 4, 5])
    const redone = state('温若', 'physicalState', '已死亡，胸口中箭。', 3, finalizedIn(3, '定稿3重写'))
    const next = scope([redone], rows, [first], 5, [1, 2, 3, 4, 5])
    expect(sent(next)).toEqual([redone.eventId])
  })

  it('作者采纳或手填的状态没挂在定稿上，下一次照样带上', () => {
    const rows = [blueprint(6, '温若探水')]
    const first = scope([dead], rows, [], 5, [1, 2, 3, 4, 5])
    const adopted = state('温若', 'keyItems', '祖父的残纸', 4, { kind: 'adopted', operationId: '采纳' })
    expect(sent(scope([dead, adopted], rows, [first], 5, [1, 2, 3, 4, 5]))).toEqual([adopted.eventId])
  })

  it('同一栏后来又变了：带新的那条，旧的不带', () => {
    const healed = state('裴远舟', 'physicalState', '伤已痊愈', 3)
    const material = scope([state('裴远舟', 'physicalState', '腰侧中刀', 2), healed], [blueprint(4, '裴远舟撑篙')])
    expect(sent(material)).toEqual([healed.eventId])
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
})
