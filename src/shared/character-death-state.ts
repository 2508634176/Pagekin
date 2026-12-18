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

const NAME_SEP = /^[\s：:，,]+/u
const MAJOR_CLAUSE_BREAK = /[，。；,;.!！：:（(\n]/u
const CAUSED_DEATH_END = /(?:身亡|毙命|气绝|丧命|殒命|离世|去世|病逝|溺亡|死亡)$/u
const DOUBTED_DEATH_SOURCE = [
  '险些|差点|差一点|几乎|濒|传闻|据说|据传|谣传|认定|可能|或许|也许|看样子',
  '(?<![全身表积占达近逾超至约有])八成(?!(?:烧伤|灼伤|烫伤|冻伤|擦伤|挫伤|割伤|裂伤|创伤|毁损|损毁|坏死|糜烂|残废|面积|皮肤|肌骨|血肉|脏器|把握|胜算|功力|内力|兵力|人马))',
  '(?<![惊惶])恐(?![怖吓慌])|似乎|大概|估计|预计|预估|预料|预测|预期|推算|推测',
  '临床|一度|仿佛|宛如|如同|犹如|恢复|复苏|脱险|转危为安|化险为夷|好转|痊愈|康复',
  '(?:^|[，。；、,;.!！：:（(\\s])(?:若|倘)|若无|若是|若非|如无|如非|如若|倘若|如果|假如|假设|万一|一旦|除非|否则|不然',
].join('|')
const DOUBTED_DEATH = new RegExp(DOUBTED_DEATH_SOURCE, 'u')
const LEADING_DOUBT = new RegExp(`^(?:${DOUBTED_DEATH_SOURCE})`, 'u')
const NON_FACTUAL_CLAUSE = new RegExp([
  '[一二三四五六七八九十百千万两\\d几数半][日天月年]内',
  '(?<![宴大集商帮教协约机误体领理学开赴])会',
  '(?<![大老主副偏战猛名残败敌叛降中上少女小武悍宿守])将(?![军领士官近])',
  '(?<![主重必次首紧关机纲提])要(?![害点塞道紧求])',
  '随时|迟早|早晚|害怕|畏惧|恐惧|担心|担忧|忧虑',
  '避免|幸免|免于|免遭|免受|免死|免得|逃过|躲过|避开|躲避|逃避|逃脱|摆脱|防止|阻止|制止',
  '面临|临近|逼近|接近|等待|走向|步向|迈向|滑向|坠向',
].join('|'), 'u')
const CAUSE_WORDS = new RegExp([
  '(?<![再若倘如拒终永毫决绝从])不治(?![疗愈好罪之])',
  '(?<![再若倘如])(?:流血|血流)不止',
  '(?<![再若倘如])(?:高烧|高热)(?:持续|连日|数日|多日|[一二三四五六七八九十百千万两\\d]{1,4}[日天夜周月]|[几数半][日天夜周月])?[未不]退(?![缩步让却])',
].join('|'), 'gu')

function stripAuthorName(raw: string, ownName: string): string {
  if (!ownName || !raw.startsWith(ownName)) return raw
  const rest = raw.slice(ownName.length)
  if (NAME_SEP.test(rest)) return rest.replace(NAME_SEP, '')
  if (ownName.length < 2 || (LEADING_DOUBT.exec(raw)?.[0].length ?? 0) > ownName.length) return raw
  return rest
}

export function writesCausedDeath(value: string, ownName = ''): boolean {
  const stripped = stripAuthorName(value.trim(), ownName)
  if (UNCERTAIN.test(stripped.replace(CAUSE_WORDS, ' ')) || DOUBTED_DEATH.test(stripped)) return false
  return stripped.split(MAJOR_CLAUSE_BREAK).some(major => {
    for (const rawPart of major.split('、')) {
      const part = rawPart.trim()
      if (!part) continue
      if (NON_FACTUAL_CLAUSE.test(part)) return false
      if (CAUSED_DEATH_END.test(part)) return true
    }
    return false
  })
}
