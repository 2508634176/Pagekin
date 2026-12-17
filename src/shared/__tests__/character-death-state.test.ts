import { describe, expect, it } from 'vitest'
import corpus from './fixtures/physical-state-values.json'
import { isDeathState } from '../character-death-state'

describe('身体状态写的是不是本人已死', () => {
  it('真实作品库里的全部身体状态：死亡全认出，其余一条都不误认', () => {
    expect(corpus.dead.filter(value => !isDeathState(value))).toEqual([])
    expect(corpus.notDead.filter(value => isDeathState(value))).toEqual([])
    expect(corpus.notDead.length).toBeGreaterThan(160)
  })

  it.each([
    '死亡', '已死', '死了', '已故', '身亡', '已身亡', '已经去世', '已死，尸首暂厝废窑', '已去世。葬在湖边', '已死，据说凶手姓李',
    'Dead', 'deceased', 'Died of blood loss', 'Already dead; buried in a shallow grave',
  ])('算已死：%s', value => expect(isDeathState(value)).toBe(true))

  it.each([
    '', '未死', '没死，重伤', '假死', '装死躲过搜查', '诈死脱身', '濒死', '濒临死亡', '险些身亡', '差点死亡',
    '死里逃生，左臂骨折', '生死不明', '生死未卜', '坠崖后下落不明', '疑似身亡', '可能已死亡', '传闻已死', '（待确认，已病故）',
    '目睹温若死亡，双手发抖', '目睹温若死亡', '因师父去世悲痛过度', '师父去世', '师兄已死，无伤', '得知阿七身亡',
    '亲手埋葬阿七', '埋葬了阿七', '杀死守卫后脱力', '打死了守卫', '背着师兄的尸体', '守着温若的尸首',
    '曾断气，已被救回', '已死亡后复活', '起死回生', '牺牲了左臂', '累得半死', '疲惫得要死', '怕死', '面临死亡威胁',
    '重伤昏迷', '中毒，命悬一线', '心口中箭，昏迷', '被活埋后爬出', '手部割伤未愈',
    '误以为已死亡', '幸免遇难', '逃过一劫，险遭杀害', '已将阿七杀死', '儿子身亡，一夜白头',
    'Not dead', 'nearly died', 'half-dead with fatigue', 'playing dead', 'feigned death and was presumed dead', 'near death',
    'Saw Wen Ruo die', 'His father died', 'dead tired', 'killed a guard, exhausted', 'buried alive, dug out', 'revived after being declared dead',
    'missing, presumed dead', 'body aches',
    'Remains healthy', 'Remains unconscious',
  ])('不算已死：%s', value => expect(isDeathState(value)).toBe(false))

  it.each([
    '心口中箭，当场身亡', '被裴远舟失手杀死', '遗体停在废窑', '已下葬', 'stabbed to death',
    '复活后再次被杀死', '已死，未能复活', '已死后复活', '已死，后被救回', '已死（其实是假死）', '已死？', 'Dead, but later revived',
  ])('拿不准或没直写的不提醒：%s', value => expect(isDeathState(value)).toBe(false))

  it('带本人名字的算本人；别人的死不算', () => {
    expect(isDeathState('王明已死', '王明')).toBe(true)
    expect(isDeathState('王明：已死', '王明')).toBe(true)
    expect(isDeathState('王明已死', '王')).toBe(false)
    expect(isDeathState('温若身亡，右手脱力', '裴远舟')).toBe(false)
  })
})
