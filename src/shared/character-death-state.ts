const DEATH_CLAUSE = /^(?:现?已经?)?(?:死亡|死去|死了|死|身亡|去世|牺牲|阵亡|病逝|遇害)$|^已故$|^(?:is |was )?(?:already |now )?(?:dead|deceased|died(?: (?:of|from) .+)?)$/iu
const UNCERTAIN = /[活生醒救假装诈疑误替似未没不非待但却?？]|\b(?:not|but|alive|reviv\w*|resurrect\w*|revers\w*|fak\w*|feign\w*|presum\w*|believ\w*|return\w*)\b/iu

export function isDeathState(value: string, ownName = ''): boolean {
  const text = value.trim()
  const own = ownName && text.startsWith(ownName) ? text.slice(ownName.length).replace(/^[\s：:，,]+/u, '') : text
  const [first = ''] = own.split(/[，。；、,;.!！：:（(\n]/u)
  return DEATH_CLAUSE.test(first.trim()) && !UNCERTAIN.test(own)
}

const ALIVE = /活着|复活|救活|存活|幸存|生还|复生|醒|\b(?:alive|awake\w*|awoke|reviv\w*|resurrect\w*|surviv\w*)\b/iu
const DENIED = /[不没未难无]|\b(?:not|never|no)\b|n't\b/iu
const DYING = /[死亡逝]|\b(?:dead|deceased|died|dies)\b/iu

export function isAliveState(value: string): boolean {
  if (DYING.test(value.replaceAll('假死', ''))) return false
  return value.split(/[，。；、,;.!！：:（(\n]/u).some(clause => ALIVE.test(clause) && !DENIED.test(clause))
}
