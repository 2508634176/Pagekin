const CLAUSE_BREAK = /[，。；、,;.!！：:（(\n]/u
const DEATH_CLAUSE = /^(?:现?已经?)?(?:死亡|死去|死了|死|身亡|去世|牺牲|阵亡|病逝|遇害)$|^已故$|^(?:is |was )?(?:already |now )?(?:dead|deceased|died(?: (?:of|from) .+)?)$/iu
const DEATH_BY_CAUSE = /^(?:已经?)?(?:当场|夜里|当夜|昨夜|深夜|半夜|当晚|凌晨|清晨)?(?:失血|伤重|毒发|坠崖|溺水)?(?:气绝)?(?:身亡|离世|去世|气绝|溺亡)$/u
const OWN_INJURY = /^(?:[左右]?(?:肋|胸|腹|肩|臂|腿)|心口|后心|后背|肺|喉|颈|口鼻|嘴角|指尖|七窍|伤口|中(?:毒|刀|箭|剑|枪)|身中|(?:[一两三]杯)?毒酒|高烧|[刀剑箭枪]透|透背|(?:身受)?重伤$|病重(?:不治)?$|毒发$|失血过多$|流血不止$)/u
const NOT_DOUBT = /不治|未退|不退|不止/u
const OTHER_PERSON = /[着抱护扶替为见闻睹与和同把给让叫他她的]/u
const UNCERTAIN = /[活生醒救假装诈疑误替似未没不非待但却?？]|传闻|据说|据传|谣传|\b(?:not|but|alive|reviv\w*|resurrect\w*|revers\w*|fak\w*|feign\w*|presum\w*|believ\w*|return\w*)\b/iu

function withoutOwnName(value: string, ownName: string): string {
  const text = value.trim()
  return ownName && text.startsWith(ownName) ? text.slice(ownName.length).replace(/^[\s：:，,]+/u, '') : text
}

export function statesDeathOutright(value: string, ownName = ''): boolean {
  const own = withoutOwnName(value, ownName)
  const [first = ''] = own.split(CLAUSE_BREAK)
  return DEATH_CLAUSE.test(first.trim()) && !UNCERTAIN.test(own)
}

export function isDeathState(value: string, ownName = ''): boolean {
  const own = withoutOwnName(value, ownName)
  if (UNCERTAIN.test(own.split(NOT_DOUBT).join(''))) return false
  const clauses = own.split(CLAUSE_BREAK).map(clause => clause.trim())
  if (DEATH_CLAUSE.test(clauses[0])) return true
  const death = clauses.findIndex(clause => DEATH_BY_CAUSE.test(clause))
  return death >= 0 && clauses.slice(0, death).every(clause => OWN_INJURY.test(clause) && !OTHER_PERSON.test(clause))
}

const ALIVE_CLAUSE = new RegExp([
  '^(?:现|仍然|依然|依旧|仍|还|终于|侥幸|已经?|从假死中|假死后?|被)*(?:活着|复活|复生|救活|存活|幸存|生还|苏醒|醒)(?:了?过来|来|转)?(?:了?$|后)',
  '^(?:(?:is|was|has|been|still|now|already|again|barely|finally) )*(?:(?:alive(?: and well)?|awake(?:ned)?|awoken?|revived|resurrected)(?:$| (?:by|with|after|from|the)\\b)|survived(?:$| (?:with|after|from|the)\\b))',
].join('|'), 'iu')
const DENIED = /[不没未难无]|\b(?:not|never|no)\b|n't\b/iu
const DEATH_WORDS = '[死亡逝]|去世|离世|牺牲|遇害|阵亡|气绝|丧命'
const DYING = new RegExp(`${DEATH_WORDS}|\\b(?:dead|deceased|died|dies)\\b`, 'iu')
const NEAR_DEATH = new RegExp(`(?:险些|差点|差一点|几乎)(?:被[^，。；、,;\\s]{0,3}?)?(?:${DEATH_WORDS})了?|牺牲了?[左右]?[手臂腿脚眼耳指]`, 'gu')

export function isAliveState(value: string, ownName = ''): boolean {
  const own = withoutOwnName(value, ownName)
  if (DYING.test(own.replaceAll('假死', '').replace(NEAR_DEATH, ''))) return false
  return own.split(CLAUSE_BREAK).some(clause => ALIVE_CLAUSE.test(clause.trim()) && !DENIED.test(clause))
}
