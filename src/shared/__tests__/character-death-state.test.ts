import { describe, expect, it } from 'vitest'
import corpus from './fixtures/physical-state-values.json'
import afterDeath from './fixtures/after-death-states.json'
import { isDeathState, writesCausedDeath } from '../character-death-state'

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

describe('写入保护认作者写的死因加死', () => {
  it('真实模型写的死法只漏没写死字的那条；真实身体状态里不是死亡的、复活后的一条都不认', () => {
    const named = afterDeath.filter(item => item.death !== null)
    expect(named.length).toBeGreaterThan(12)
    expect(named.filter(item => !isDeathState(item.death!) && !writesCausedDeath(item.death!)).map(item => item.death)).toEqual(
      ['服下黑色药丸后倒地不动，被摸不到脉搏、羽毛试探也无气息，身子发凉，垂下的手冰凉、指甲发青'])
    expect(corpus.notDead.filter(value => writesCausedDeath(value))).toEqual([])
    expect(afterDeath.flatMap(item => item.revived && item.after ? [item.after] : []).filter(value => writesCausedDeath(value))).toEqual([])
  })

  it.each([
    '左肋中刀，失血身亡', '左肋中刀，已经失血身亡', '左肋中刀，透背，伤重身亡', '心口中箭，当场身亡', '心口中箭、当场身亡',
    '肺中积水，病重不治，已离世。', '高烧五日未退，夜里离世。', '重伤，三日后因失血身亡', '流血不止，失血身亡', '逃跑时坠崖身亡',
    '伤重不治身亡', '将军中箭身亡', '要害中箭身亡', '伤重不治而身亡', '因伤重不治当场身亡', '因伤重不治而失血身亡', '一剑穿心，不治身亡',
    '全身八成烧伤，感染身亡',
    '左肋中刀，失血身亡，遗体三日内下葬', '左肋中刀，失血身亡，遗体即将下葬', '左肋中刀，失血身亡、遗体三日内下葬',
  ])('认：%s', value =>
    expect(writesCausedDeath(value)).toBe(true))

  it.each([
    '险些失血身亡', '几乎伤重身亡', '坠崖身亡（传闻）', '伤重身亡？', '左肋中刀，失血身亡后被救活', '十二年前被认定溺水身亡（真相待确认）',
    '左肋中刀，或许已经失血身亡', '左肋中刀，看样子已经失血身亡', '左肋中刀，八成已经失血身亡',
    '中毒，若无解药，三日后毒发身亡', '中毒，如无解药，三日后毒发身亡', '中毒，三日内毒发身亡', '中毒，若不治疗会身亡', '中毒，即将身亡',
    '失血过多，面临死亡', '伤口仍在流血，再不止血就会失血身亡', '中毒，再不治，就会身亡', '及时止血，避免了失血身亡', '及时止血，避免失血过多、失血身亡',
    '中毒，随时会死亡', '重伤，幸免于死亡', '重伤，恐将毙命', '重伤，逃过死亡', '重伤，走向死亡',
    '中毒，将于三日后毒发身亡', '中毒，将因失血身亡', '中毒，恐在三日后毒发身亡', '中毒，要在今夜身亡',
    '高烧若不退，三日后身亡', '若不治身亡', '中毒，不治疗身亡', '（若中毒）毒发身亡', '中毒：若发作，三日后毒发身亡', '中毒，如高烧不退，三日后身亡', '重伤，老不治将身亡',
    '中毒，预计三日后毒发身亡', '重伤，处于临床死亡，现已恢复心跳', '已复活，左肩有伤', '左肩有伤',
  ])('不认：%s', value =>
    expect(writesCausedDeath(value)).toBe(false))

  it('先去掉本人名字再判死因加死', () => {
    expect(writesCausedDeath('陆长生：心口中箭，当场身亡', '陆长生')).toBe(true)
    expect(writesCausedDeath('张不凡心口中箭身亡', '张不凡')).toBe(true)
    expect(writesCausedDeath('若兰心口中箭，当场身亡', '若兰')).toBe(true)
    expect(writesCausedDeath('若兰：心口中箭，当场身亡', '若兰')).toBe(true)
    expect(writesCausedDeath('陈康复仇时中箭身亡', '陈康')).toBe(true)
    expect(writesCausedDeath('温若无外伤，毒发身亡', '温若')).toBe(true)
    expect(writesCausedDeath('可：心口中箭，当场身亡', '可')).toBe(true)
    expect(writesCausedDeath('张心口中箭身亡', '张')).toBe(true)
    expect(writesCausedDeath('温若：心口中箭，当场身亡', '裴远舟')).toBe(true)
    expect(writesCausedDeath('可能中毒身亡', '可')).toBe(false)
    expect(writesCausedDeath('若中毒身亡', '若')).toBe(false)
    expect(writesCausedDeath('未曾身亡', '未')).toBe(false)
    expect(writesCausedDeath('不曾身亡', '不')).toBe(false)
    expect(writesCausedDeath('避免失血身亡', '避')).toBe(false)
    expect(writesCausedDeath('将于三日后毒发身亡', '将')).toBe(false)
  })

  it('超长数字串与顿号并列串保持线性耗时', () => {
    const digits = '1'.repeat(20_000)
    const startDigits = performance.now()
    expect(writesCausedDeath(`${digits}身亡`)).toBe(true)
    expect(performance.now() - startDigits).toBeLessThan(100)
    const startFever = performance.now()
    expect(writesCausedDeath(`高烧${digits}身亡`)).toBe(true)
    expect(performance.now() - startFever).toBeLessThan(100)
    const startAvoidList = performance.now()
    expect(writesCausedDeath(`${'避免死亡、'.repeat(8_000)}失血身亡`)).toBe(false)
    expect(performance.now() - startAvoidList).toBeLessThan(50)
    const startInjuryList = performance.now()
    expect(writesCausedDeath(`${'左肋中刀、'.repeat(8_000)}失血身亡`)).toBe(true)
    expect(performance.now() - startInjuryList).toBeLessThan(50)
  })
})
