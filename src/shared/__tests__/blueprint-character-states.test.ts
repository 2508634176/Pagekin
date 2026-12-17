import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blueprintCharacterStates, blueprintCharacterStatesFor } from '../blueprint-character-states'
import type { ContinuityNode, ContinuityProvenance } from '../character-continuity'

const wuxia = (JSON.parse(readFileSync(new URL('./fixtures/finalized-death-books.json', import.meta.url), 'utf8')) as { wuxia: { nodes: ContinuityNode[] } }).wuxia
const derived = (chapterNumber: number): ContinuityProvenance => ({ kind: 'derived', source: { draftId: chapterNumber, finalizationId: `f${chapterNumber}`, chapterNumber, contentHash: 'a'.repeat(64) } })
const author: ContinuityProvenance = { kind: 'author', operationId: 'op' }
const adoptedFrom = (chapterNumber: number): ContinuityProvenance => ({ kind: 'adopted', operationId: 'op', source: { draftId: chapterNumber, finalizationId: `f${chapterNumber}`, chapterNumber, contentHash: 'a'.repeat(64) } })
let seq = 0
const state = (subjectName: string, aspect: 'physicalState' | 'keyItems' | 'powerLevel' | 'location', value: string, effectiveChapter: number, provenance = derived(effectiveChapter)): ContinuityNode =>
  ({ eventId: `e${seq += 1}`, subjectId: subjectName, subjectName, aspect, value, effectiveChapter, provenance, draftId: null, seq, quote: null })
const relation = (from: string, to: string, value: string, effectiveChapter: number, provenance = derived(effectiveChapter)): ContinuityNode =>
  ({ eventId: `e${seq += 1}`, subjectId: from, subjectName: from, targetId: to, targetName: to, relationshipId: `${from}-${to}-${provenance.kind}`, aspect: 'relation', value, effectiveChapter, provenance, draftId: null, seq, quote: null })
const textAt = (nodes: readonly ContinuityNode[], chapter: number, options: Partial<Parameters<typeof blueprintCharacterStates>[0]> = {}) =>
  blueprintCharacterStatesFor(blueprintCharacterStates({ nodes, startChapter: chapter, endChapter: chapter, firstFinalizedChapter: 1, outline: '', batchChapters: 5, language: 'zh-CN', ...options }), [chapter], options.language ?? 'zh-CN')

describe('蓝图提示词里的定稿后人物状态', () => {
  it('真实武侠样本：第 6 章的蓝图拿到温若已死、残纸易手，并写明来自第几章定稿', () => {
    const text = textAt(wuxia.nodes, 6)
    expect(text).toContain('- 温若：身体状态（第3章定稿）：已死，被油布盖住；关键物品（第3章定稿）：无（残纸已被陆昭取走）')
    expect(text).toContain('陆昭：关键物品（第3章定稿）：油布裹紧的引票旧账纸包（背面有细划痕）；刀；温若祖父的残纸')
    expect(text).not.toContain('老漕渠船上')
  })

  it('只取目标章之前的值：重生成第 3 章时看不到第 3 章定稿后的死亡', () => {
    expect(textAt(wuxia.nodes, 3)).not.toContain('已死，被油布盖住')
    expect(textAt(wuxia.nodes, 3)).toContain('祖父留下的验尸簿子')
  })

  it('同一次生成里，每章开始的批次各取自己之前的值', () => {
    const segments = blueprintCharacterStates({ nodes: wuxia.nodes, startChapter: 2, endChapter: 8, firstFinalizedChapter: 1, outline: '', batchChapters: 5, language: 'zh-CN' })
    expect(segments.map(item => item.fromChapter)).toEqual([2, 3, 4, 5, 6, 7, 8])
    expect(blueprintCharacterStatesFor(segments, [2, 3], 'zh-CN')).not.toContain('已死，被油布盖住')
    expect(blueprintCharacterStatesFor(segments, [4], 'zh-CN')).toContain('已死，被油布盖住')
  })

  it('一批里中途又有变化时，变化单列在后面，写明从第几章起；批里没有变化时不加这一段', () => {
    const segments = blueprintCharacterStates({ nodes: wuxia.nodes, startChapter: 1, endChapter: 8, firstFinalizedChapter: 1, outline: '', batchChapters: 5, language: 'zh-CN' })
    const text = blueprintCharacterStatesFor(segments, [1, 2, 3, 4, 5], 'zh-CN')
    const [before, after] = text.split('第4章开始之前又有变化')
    expect(before).toContain('第2章开始之前')
    expect(before).toContain('从第2章起才成立')
    expect(before).not.toContain('已死，被油布盖住')
    expect(after).toContain('只用于第4章及以后')
    expect(after).toContain('- 温若：身体状态（第3章定稿）：已死，被油布盖住')
    expect(blueprintCharacterStatesFor(segments, [4, 5], 'zh-CN')).not.toContain('又有变化')
  })

  it('目标章之前没有定稿章，或没有任何状态时，什么都不加', () => {
    expect(textAt(wuxia.nodes, 6, { firstFinalizedChapter: null })).toBe('')
    expect(textAt(wuxia.nodes, 1)).toBe('')
    expect(textAt([], 6)).toBe('')
    expect(textAt([state('温若', 'location', '船上', 1)], 6)).toBe('')
  })

  it('作者设定标明是作者设定；定稿与作者设定的关系冲突时两条都列出', () => {
    const text = textAt([
      state('陆昭', 'physicalState', '左肩旧伤', 2, author),
      relation('陆昭', '裴远舟', '师兄妹，互相信任', 1, author), relation('陆昭', '裴远舟', '已决裂', 3),
      relation('温若', '谢停云', '盟友', 2), relation('谢停云', '温若', '仇敌', 3),
    ], 6)
    expect(text).toContain('身体状态（作者设定，第2章起）：左肩旧伤')
    expect(text).toContain('与裴远舟的关系（第3章定稿）：已决裂')
    expect(text).toContain('与裴远舟的关系（作者设定，第1章起）：师兄妹，互相信任')
    expect(text).toContain('与谢停云的关系（第2章定稿，几种说法并存，未裁定）：盟友')
    expect(text).toContain('同一项既有「作者设定」又有「定稿」记录时，以「作者设定」为准')
  })

  it('一个人物的关系太多时，先保住作者设定的关系', () => {
    const text = textAt([relation('陆昭', '裴远舟', '师兄妹', 1, author), ...Array.from({ length: 6 }, (_, index) => relation('陆昭', `路人${index}`, '仇敌', 3))], 6)
    expect(text).toContain('与裴远舟的关系（作者设定，第1章起）：师兄妹')
    expect(text.match(/的关系/gu)).toHaveLength(5)
  })

  it('来历不明的升级前状态不当成定稿记录给模型', () => {
    expect(textAt([state('温若', 'physicalState', '右臂中毒', 3, { kind: 'legacy' })], 6)).toBe('')
    expect(textAt([state('温若', 'physicalState', '右臂中毒', 3, { kind: 'legacy', authorChapter: 2 })], 6)).toContain('作者设定，第2章起')
  })

  it('人物很多时最多列 20 人，本批大纲里出现的排在前面，其余如实说明没列', () => {
    const nodes = Array.from({ length: 25 }, (_, index) => state(`角色${String(index + 1).padStart(2, '0')}`, 'physicalState', '无伤', index < 1 ? 1 : 3))
    const text = textAt(nodes, 6, { outline: '## 第5章：旧路\n角色02出场\n## 第6章：新路\n角色01回到渡口\n## 第12章：收束\n角色25出场' })
    const listed = text.split('\n').filter(line => /^- 角色/u.test(line))
    expect(listed).toHaveLength(20)
    expect(listed[0]).toContain('角色01')
    expect(text).toContain('另有 5 个人物的状态没有列出')
  })

  it('英文写作用英文说明', () => {
    const text = textAt([state('Wen Ruo', 'physicalState', 'Dead', 3)], 6, { language: 'en-US' })
    expect(text).toContain('[Character states after finalized chapters]')
    expect(text).toContain('- Wen Ruo: physical state (finalized chapter 3): Dead')
    expect(text).not.toMatch(/[一-鿿]/u)
  })

  it('从第 3 章定稿采纳的状态，重新生成第 3 章蓝图时还不知道，第 4 章起才写进提示词', () => {
    const nodes = [state('温若', 'physicalState', '左肩旧伤', 1), state('温若', 'physicalState', '已死', 3, adoptedFrom(3))]
    expect(textAt(nodes, 3)).toContain('左肩旧伤')
    expect(textAt(nodes, 3)).not.toContain('已死（')
    expect(textAt(nodes, 3)).not.toContain('身体状态（作者设定')
    expect(textAt(nodes, 4)).toContain('- 温若：身体状态（作者设定，第3章起）：已死')
  })

  it('作者手填「从第 3 章起」的状态，以及采用生成结果得来的关系，第 3 章蓝图就知道', () => {
    const text = textAt([state('温若', 'physicalState', '右臂中毒', 3, author), relation('温若', '陆昭', '盟友', 3, { kind: 'adopted', operationId: 'op' })], 3)
    expect(text).toContain('身体状态（作者设定，第3章起）：右臂中毒')
    expect(text).toContain('与陆昭的关系（作者设定，第3章起）：盟友')
  })

  describe('作者在一批中间清空了状态', () => {
    const segmentsOf = (nodes: readonly ContinuityNode[], startChapter = 4, endChapter = 8) =>
      JSON.parse(JSON.stringify(blueprintCharacterStates({ nodes, startChapter, endChapter, firstFinalizedChapter: 1, outline: '', batchChapters: 5, language: 'zh-CN' }))) as ReturnType<typeof blueprintCharacterStates>
    const removal = (chapter: number) => `从第${chapter}章开头起，下列旧状态已经不成立`
    const wounded = state('陆昭', 'physicalState', '右臂断了', 3)

    it('清掉某人最后一项时，写明从哪一章起不再有', () => {
      const text = blueprintCharacterStatesFor(segmentsOf([wounded, state('温若', 'keyItems', '残纸', 2), state('陆昭', 'physicalState', '', 6, author)]), [4, 5, 6, 7, 8], 'zh-CN')
      const [before, after] = text.split(removal(6))
      expect(before).toContain('右臂断了')
      expect(after).toContain('- 陆昭：身体状态（原为：右臂断了）')
      expect(after).not.toContain('温若')
    })

    it('全书只剩这一项也写明；清掉之后又有新状态时照新的写', () => {
      const nodes = [wounded, state('陆昭', 'physicalState', '', 5, author)]
      expect(blueprintCharacterStatesFor(segmentsOf(nodes), [4, 5, 6, 7, 8], 'zh-CN')).toContain(removal(5))
      const again = blueprintCharacterStatesFor(segmentsOf([...nodes, state('陆昭', 'physicalState', '左腿中箭', 6)]), [4, 5, 6, 7, 8], 'zh-CN')
      expect(again.split(removal(5))[1]).toContain('陆昭：身体状态（第6章定稿）：左腿中箭')
    })

    it('清空的那一章正好是一批的开头，也写明；之后的批不再重复', () => {
      const segments = segmentsOf([wounded, state('陆昭', 'physicalState', '', 5, author)])
      expect(blueprintCharacterStatesFor(segments, [5, 6], 'zh-CN')).toContain(removal(5))
      expect(blueprintCharacterStatesFor(segments, [6, 7], 'zh-CN')).toBe('')
    })

    describe('关系按单独一条算', () => {
      const bond = relation('陆昭', '裴远舟', '师兄妹', 2, author)
      const ended = { ...bond, eventId: 'end', value: '', effectiveChapter: 6, seq: 900 }
      const whole = '- 陆昭：与裴远舟的关系（原为：师兄妹）'
      const onlyThisOne = '- 陆昭：与裴远舟的关系中「师兄妹」这一条（两人另有关系仍成立）'
      const textOf = (nodes: readonly ContinuityNode[]) => blueprintCharacterStatesFor(segmentsOf(nodes), [4, 5, 6, 7], 'zh-CN')

      it('两人之间全都解除时，写明关系不再成立', () => {
        expect(textOf([bond, ended]).split(removal(6))[1]).toContain(whole)
      })

      it('两人之间两条不同的关系同时解除时，两条原来的写法都写出', () => {
        const back = relation('裴远舟', '陆昭', '仰慕', 2, author)
        const after = textOf([bond, back, ended, { ...back, eventId: 'end-back', value: '', effectiveChapter: 6, seq: 901 }]).split(removal(6))[1]
        expect(after).toContain(whole)
        expect(after).toContain('- 裴远舟：与陆昭的关系（原为：仰慕）')
      })

      it('甲对乙解除、乙对甲还在时，只说结束的是哪一条', () => {
        const after = textOf([bond, relation('裴远舟', '陆昭', '仰慕', 2, author), ended]).split(removal(6))[1]
        expect(after).toContain(onlyThisOne)
        expect(after).not.toContain('仰慕')
      })

      it('两个方向写着同样的话，清掉其中一个方向也写明', () => {
        expect(textOf([bond, relation('裴远舟', '陆昭', '师兄妹', 2, author), ended]).split(removal(6))[1]).toContain(onlyThisOne)
      })

      it('定稿那条被作者反方向的同一句话盖住，不算结束', () => {
        expect(textOf([relation('裴远舟', '陆昭', '师兄妹', 3), { ...bond, effectiveChapter: 5 }])).not.toContain('已经不成立')
      })

      it('作者那一条解除、定稿的另一种说法还在时，同样只说作者那一条', () => {
        expect(textOf([bond, relation('陆昭', '裴远舟', '已决裂', 3), ended]).split(removal(6))[1]).toContain(onlyThisOne)
      })

      it('作者写下与定稿相同的关系，定稿那条被盖住，不算结束；作者再去掉自己那条，定稿的仍在，也不算', () => {
        const found = relation('陆昭', '裴远舟', '师兄妹', 3)
        const same = { ...bond, effectiveChapter: 5 }
        expect(textOf([found, same])).not.toContain('已经不成立')
        expect(textOf([found, same, ended])).not.toContain('已经不成立')
      })

      it('作者把关系改成另一种时，旧的写明结束，新的照常列出', () => {
        const text = textOf([bond, ended, { ...relation('陆昭', '裴远舟', '仇敌', 6, author), relationshipId: 'foe' } as ContinuityNode])
        expect(text).toContain('与裴远舟的关系（作者设定，第6章起）：仇敌')
        expect(text.split(removal(6))[1]).toContain(onlyThisOne)
      })
    })

    it('一章里清掉很多项时只列一部分，大纲里写到的人物优先，并写明还有几项', () => {
      const names = Array.from({ length: 50 }, (_, index) => `路人${String(index).padStart(2, '0')}`)
      const nodes = names.flatMap(name => [state(name, 'physicalState', '左肩有伤', 3), state(name, 'physicalState', '', 5)])
      const [, segment] = blueprintCharacterStates({ nodes, startChapter: 5, endChapter: 6, firstFinalizedChapter: 1, outline: '## 第6章\n路人49出城', batchChapters: 5, language: 'zh-CN' })
      expect(segment!.removed).toHaveLength(41)
      expect(segment!.removed![0]).toContain('路人49')
      expect(segment!.removed!.at(-1)).toBe('（另有 10 项没有列出。）')
    })

    it('状态还在、只是因人数上限没列出的人，不说成没有', () => {
      const crowd = [...Array.from({ length: 20 }, (_, index) => state(`甲${index}`, 'physicalState', '无伤', 1)), ...Array.from({ length: 20 }, (_, index) => state(`乙${index}`, 'physicalState', '轻伤', 5))]
      expect(blueprintCharacterStatesFor(segmentsOf(crowd), [4, 5, 6, 7, 8], 'zh-CN')).not.toContain('已经不成立')
    })

    it('英文写作用英文说明', () => {
      const nodes = [state('Lu Zhao', 'physicalState', 'Broken arm', 3), state('Lu Zhao', 'physicalState', '', 6, author)]
      const text = blueprintCharacterStatesFor(blueprintCharacterStates({ nodes, startChapter: 4, endChapter: 8, firstFinalizedChapter: 1, outline: '', batchChapters: 5, language: 'en-US' }), [4, 5, 6, 7, 8], 'en-US')
      expect(text).toContain('From the start of chapter 6, the old states below no longer hold')
      expect(text).toContain('- Lu Zhao: physical state (was: Broken arm)')
      expect(text).not.toMatch(/[一-鿿]/u)
    })
  })
})
