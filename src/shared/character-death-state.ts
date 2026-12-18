const CLAUSE_BREAK = /[，。；、,;.!！：:（(\n]/u
const DEATH_CLAUSE = /^(?:现?已经?)?(?:死亡|死去|死了|死|身亡|去世|牺牲|阵亡|病逝|遇害)$|^已故$|^(?:is |was )?(?:already |now )?(?:dead|deceased|died(?: (?:of|from) .+)?)$/iu
const UNCERTAIN = /[活生醒救假装诈疑误替似未没不非待但却?？]|\b(?:not|but|alive|reviv\w*|resurrect\w*|revers\w*|fak\w*|feign\w*|presum\w*|believ\w*|return\w*)\b/iu

function withoutOwnName(value: string, ownName: string): string {
  const text = value.trim()
  return ownName && text.startsWith(ownName) ? text.slice(ownName.length).replace(/^[\s：:，,]+/u, '') : text
}

export function isDeathState(value: string, ownName = ''): boolean {
  const own = withoutOwnName(value, ownName)
  const [first = ''] = own.split(CLAUSE_BREAK)
  return DEATH_CLAUSE.test(first.trim()) && !UNCERTAIN.test(own)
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

const CAUSED_DEATH_END = /(?:身亡|毙命|气绝|丧命|殒命|离世|去世|病逝|溺亡|死亡)$/u
const DOUBTED_DEATH = /险些|差点|差一点|几乎|濒|传闻|据说|据传|谣传|认定|可能|或许|(?:^|[，。；、,;.!！\s])(?:若|倘)|若无|若是|若非|如若|倘若|如果|假如|万一|一旦|除非|(?:[一二三四五六七八九十百千万两\d]+|数)[日天月年][后内]|即将|快要|将要|将会|面临|恐/u
const CAUSE_WORDS = /不治(?=[，。；、,;.!！\s]|$)|未退|不退|不止/gu

export function writesCausedDeath(value: string, ownName = ''): boolean {
  const text = withoutOwnName(value, ownName).replace(CAUSE_WORDS, '')
  return !UNCERTAIN.test(text) && !DOUBTED_DEATH.test(text) && text.split(CLAUSE_BREAK).some(clause => CAUSED_DEATH_END.test(clause.trim()))
}
