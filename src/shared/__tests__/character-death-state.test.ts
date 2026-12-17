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
    '死亡', '已死', '死了', '已故', '身亡', '已身亡', '已经去世', '已死，尸首暂厝废窑', '已去世。葬在湖边',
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
    '被裴远舟失手杀死', '遗体停在废窑', '已下葬', 'stabbed to death',
    '复活后再次被杀死', '已死，未能复活', '已死后复活', '已死，后被救回', '已死（其实是假死）', '已死？', 'Dead, but later revived',
  ])('拿不准或没直写的不提醒：%s', value => expect(isDeathState(value)).toBe(false))

  it('带本人名字的算本人；别人的死不算', () => {
    expect(isDeathState('王明已死', '王明')).toBe(true)
    expect(isDeathState('王明：已死', '王明')).toBe(true)
    expect(isDeathState('王明已死', '王')).toBe(false)
    expect(isDeathState('温若身亡，右手脱力', '裴远舟')).toBe(false)
  })

  it.each([
    '左肋中刀，刀透到背后，失血身亡。', '左肋被刀贯穿至背后，失血气绝身亡。', '左肋中刀，透背，伤重身亡。', '左肋中刀，伤重身亡；现已下葬。',
    '肺中积水，病重不治，已离世。', '高烧五日未退，夜里离世。', '坠崖身亡，遗体次日于乱石滩被找到。', '毒发身亡，血从嘴角和鼻孔慢慢渗出，指尖乌青。',
    '两杯毒酒入喉，口鼻渗血，指尖乌青，已气绝身亡。', '已溺亡，脸色青白，头发结冰碴', '心口中箭，当场身亡', '温若：失血身亡', '病逝',
  ])('真实模型写的死法，死因加死整句写明的算已死：%s', value => expect(isDeathState(value, '温若')).toBe(true))

  it.each([
    '险些失血身亡', '几乎伤重身亡', '濒死，失血过多', '诈死，伤重身亡是假象', '为死者守灵', '亲人去世，悲痛', '父亲病重，夜里离世', '母亲毒发身亡',
    '目睹同伴中刀，失血身亡', '重伤阿七，阿七伤重身亡', '左肋中刀，背着师兄，失血身亡', '左肋中刀，抱着温若，温若伤重身亡', '心口中箭，扶着师兄，伤重身亡',
    '中毒，若无解药，三日后毒发身亡', '中毒，三日内毒发身亡', '坠崖身亡（传闻）', '伤重身亡？', '左肋中刀，未伤重身亡', '左肋中刀，传闻伤重身亡',
    '已验为鸩毒身亡，尸体被草席卷送至义庄', '没了气息，脉搏全无', '阿七中刀，失血身亡', '脸冻得发青，失血身亡', '左肋中刀，失血身亡后被救活',
    '左肋中刀的侍卫，失血身亡', '中毒的随从，毒发身亡', '心口中箭的师兄，当场身亡', '面如死灰，被押', '十二年前被认定溺水身亡（真相待确认）', '被认定溺水身亡，遗骸与真实死因待确认', '坠崖身亡（据说）', '心口中箭，他当场身亡',
  ])('写别人、写险些、写推测或没直写的，不算：%s', value => expect(isDeathState(value, '温若')).toBe(false))
})
