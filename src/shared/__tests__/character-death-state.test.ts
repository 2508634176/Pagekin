import { describe, expect, it } from 'vitest'
import { isDeathState } from '../character-death-state'

describe('身体状态写的是不是本人已死', () => {
  it.each([
    '已死，被油布盖住。',
    '已死亡，胸口有焦黑破洞，被埋入浅坑',
    '死亡', '已死', '死了', '已故', '身亡', '已身亡',
    '心口中箭，当场身亡', '中箭而死', '死于箭伤', '坠崖身亡', '被毒死', '被陆昭杀死', '被杀害',
    '失血过多死亡', '因失血过多死亡', '不治身亡', '不幸去世', '抢救无效，宣告死亡', '流血不止身亡',
    '为保护妹妹牺牲', '替师父挡箭身亡', '战死', '病逝', '已断气', '没了气息', '已病故',
    '失去知觉后死亡', '死亡三日', '死去多时', '身亡后被就地掩埋', '未能救回，已死亡',
    '遗体停在废窑', '尸首暂厝芦荡废窑，压石为记', '已下葬', '已安葬在湖边',
    '中子弹身亡', '脖子中箭身亡', '逃亡途中身亡', '躲避不及，被箭射死', '误食毒药身亡', '探险途中遇难', '被将军杀死', '求援途中被杀害', '未及救治身亡',
    'Dead', 'deceased', 'Died of blood loss', 'Shot in the heart and killed', 'stabbed to death',
    'Killed by a drone strike', 'Already dead; buried in a shallow grave', 'His corpse lies in the kiln',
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
  ])('不算已死：%s', value => expect(isDeathState(value)).toBe(false))

  it('写的是别的人物死了，不算本人已死；被别的人物杀死仍算', () => {
    expect(isDeathState('温若身亡，右手脱力', ['温若', '裴远舟'])).toBe(false)
    expect(isDeathState('被裴远舟失手杀死', ['温若', '裴远舟'])).toBe(true)
  })
})
