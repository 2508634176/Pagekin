const VETO = /假死|装死|诈死|佯死|诈尸|复活|复生|重生|还魂|死而复|起死回生|死里逃生|生死|下落不明|待确认|苏醒|醒来|醒转|生还|幸存|(?<!未能|没能|没有|无法|未)救[回活]|\b(?:alive|revived?|resurrect\w*|resuscitat\w*|reborn|surviv\w*|undead|missing|unconfirmed)\b/iu

const ZH_TERMS = '已经?死亡?|死亡|身亡|身死|丧命|殒命|毙命|丧生|遇难|遇害|罹难|去世|逝世|离世|过世|辞世|病逝|病故|亡故|已故|身故|牺牲|阵亡|战死|殉职|殉国|同归于尽|断气|气绝|咽气|没了气息|没气|停止呼吸|呼吸停止|已亡|死去|死了|而死|致死|[杀毒勒淹烧冻饿病打摔炸射刺掐]死|杀害'
const ZH_TAIL = '(?:了|多时|状态|[约近数半一二两三四五六七八九十\\d]+个?(?:多)?(?:时辰|小时|[日天年月夜]))?'
const ZH_DEATH = new RegExp(`^(.*?)(?:(?:${ZH_TERMS})${ZH_TAIL}(?=$|后?(?:被|由|遭)|并被)|死[于在])`, 'u')
const ZH_REMAINS = /^(?:其|现)?已?(?:尸体|尸首|尸身|遗体|遗骸|尸骨|骨灰)|^(?:现?已经?被?|被)(?:就地|草草)?(?:安葬|下葬|埋葬|入殓|火化|掩埋|入土)/u
const ZH_DOUBT = /未(?![及能]|得到)|没(?!能|及时)|不(?![治幸敌愈支止及])|险[些遭被]|差点|差一点|几乎|濒|垂死|疑|可能|或许|似|若|以为|误[认传判]|怕|恐怕|担心|目睹|目击|亲眼|看[见到着]|见到|见证|得知|获知|听[说闻到]|传闻|据说|梦|幻|回忆|想|幸免|免于|逃过|躲过|避[免开]|面临|(?:^|[已刚并])[将把]|亲手|曾|自称|宣称|谎称|对外|快要|即将/u
const ZH_KIN = '师父|师傅|师兄|师弟|师姐|师妹|师叔|师伯|父|母|爹|娘|兄长|哥哥|弟弟|姐姐|妹妹|妻子|丈夫|儿子|女儿|朋友|好友|同伴|队友|战友|搭档|他人|别人|对方|众人|敌人|守卫'
const ZH_ROLE = '(?:被|遭|为|替|护|救|与|和|同|随)[^，]{0,4}$'

const EN_DEATH = /^(.*?)\b(?:(?:dead|deceased|died|killed|slain|murdered|perished)(?=$|\s+(?:by|of|from|in|at|on|since|for|during|after|when|instantly)\b)|passed away\b|(?:to|beaten to|bled to) death$)/iu
const EN_REMAINS = /^(?:(?:his|her|their|the)\s+)?(?:corpse|remains)\b|^(?:already |was |has been )*(?:buried|cremated)(?=$|\s+(?:in (?:a|the)\b.*\bgrave|at|by|beside)\b)/iu
const EN_DOUBT = /\b(?:not|never|nearly|almost|half|near|presumed|believed|may|might|feign\w*|pretend\w*|fak\w*|play\w*|saw|see\w*|witness\w*|watch\w*|learn\w*|heard|if|thinks?|thought|once|had|father|mother|brother|sister|friend|wife|husband|master|son|daughter|partner)\b/iu

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

function aboutOthers(prefix: string, otherNames: readonly string[]): boolean {
  const others = [...otherNames.filter(Boolean).map(escaped), ZH_KIN].join('|')
  return [...prefix.matchAll(new RegExp(others, 'gu'))].some(match => !new RegExp(ZH_ROLE, 'u').test(prefix.slice(0, match.index)))
}

function clauseSaysDead(clause: string, otherNames: readonly string[]): boolean {
  if (ZH_REMAINS.test(clause) || EN_REMAINS.test(clause)) return true
  const chinese = ZH_DEATH.exec(clause)
  if (chinese) return !ZH_DOUBT.test(chinese[1]!) && !aboutOthers(chinese[1]!, otherNames)
  const english = EN_DEATH.exec(clause)
  return !!english && !EN_DOUBT.test(english[1]!) && !aboutOthers(english[1]!, otherNames)
}

export function isDeathState(value: string, otherNames: readonly string[] = []): boolean {
  return !VETO.test(value) && value.split(/[，。；、,;.!！?？:：（）()\n]+/u).some(clause => clauseSaysDead(clause.trim(), otherNames))
}
