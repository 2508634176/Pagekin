const DEATH_CLAUSE = /^(?:现?已经?)?(?:死亡|死去|死了|死|身亡|去世|牺牲|阵亡|病逝|遇害)$|^已故$|^(?:is |was )?(?:already |now )?(?:dead|deceased|died(?: (?:of|from) .+)?)$/iu
const UNCERTAIN = /[活生醒救假装诈疑误替似未没不非待但却?？]|\b(?:not|but|alive|reviv\w*|resurrect\w*|revers\w*|fak\w*|feign\w*|presum\w*|believ\w*|return\w*)\b/iu

export function isDeathState(value: string, ownName = ''): boolean {
  const text = value.trim()
  const own = ownName && text.startsWith(ownName) ? text.slice(ownName.length).replace(/^[\s：:，,]+/u, '') : text
  const [first = ''] = own.split(/[，。；、,;.!！：:（(\n]/u)
  return DEATH_CLAUSE.test(first.trim()) && !UNCERTAIN.test(own)
}
