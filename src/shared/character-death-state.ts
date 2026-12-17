const CLAUSE_BREAK = /[，。；、,;.!！：:（(\n]/u
const DEATH_CLAUSE = /^(?:现?已经?)?(?:死亡|死去|死了|死|身亡|去世|牺牲|阵亡|病逝|遇害)$|^已故$|^(?:is |was )?(?:already |now )?(?:dead|deceased|died(?: (?:of|from) .+)?)$/iu
const UNCERTAIN = /[活生醒救假装诈疑误替似未没不非待但却?？]|\b(?:not|but|alive|reviv\w*|resurrect\w*|revers\w*|fak\w*|feign\w*|presum\w*|believ\w*|return\w*)\b/iu

function withoutOwnName(value: string, ownName: string): string {
  const text = value.trim()
  return ownName && text.startsWith(ownName) ? text.slice(ownName.length).replace(/^[\s：:，,]+/u, '') : text
}

export function isDeathState(value: string, ownName = ''): boolean {
  const own = withoutOwnName(value, ownName)
  return DEATH_CLAUSE.test(firstClause(own).trim()) && !UNCERTAIN.test(own)
}

const firstClause = (text: string) => text.split(CLAUSE_BREAK)[0] ?? ''

const ALIVE_CLAUSE = new RegExp([
  '^(?:现|仍|还|终于|侥幸|已经?|从假死中|假死后?|被)*(?:活着|复活|复生|救活|存活|幸存|生还|苏醒|醒)(?:了?过来|来|转)?(?:了?$|后)',
  '^(?:(?:is|was|has|been|still|now|already|again|barely|finally) )*(?:alive(?: and well)?|awake(?:ned)?|awoken?|revived|resurrected|survived)(?:$| (?:by|with|after|from|the)\\b)',
].join('|'), 'iu')
const DENIED = /[不没未难无]|\b(?:not|never|no)\b|n't\b/iu
const DYING = /[死亡逝]|\b(?:dead|deceased|died|dies)\b/iu

export function isAliveState(value: string, ownName = ''): boolean {
  const own = withoutOwnName(value, ownName)
  if (DYING.test(own.replaceAll('假死', ''))) return false
  return own.split(CLAUSE_BREAK).some(clause => ALIVE_CLAUSE.test(clause.trim()) && !DENIED.test(clause))
}

export function opensWithAlive(value: string, ownName = ''): boolean {
  return isAliveState(firstClause(withoutOwnName(value, ownName))) && isAliveState(value, ownName)
}
