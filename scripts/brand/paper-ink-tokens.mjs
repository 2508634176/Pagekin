import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const TOKEN_FILE = 'src/styles/paper-ink/tokens.css'
const BRAND_FILE = 'docs/brand/README.md'
const DESIGN_FILE = 'DESIGN.md'
const THEME_RULES = /^[ \t\n\r\f]*\.paper-ink[ \t\n\r\f]*\{([^{}]*)\}[ \t\n\r\f]*(?:\.paper-ink:lang\(en\)[ \t\n\r\f]*\{([^{}]*)\}[ \t\n\r\f]*)?\.paper-ink\[data-theme="dark"\],[ \t\n\r\f]*\[data-theme="dark"\] \.paper-ink[ \t\n\r\f]*\{([^{}]*)\}[ \t\n\r\f]*$/

const CATEGORIES = [
  { title: '表面', tokens: { frame: '应用底（外框）', sunken: '凹陷输入', surface: '悬浮面板', 'surface-2': '悬停与选中', paper: '正文纸面' } },
  { title: '墨色', tokens: { ink: '正文与标题', 'ink-2': '次要文字', 'ink-3': '说明文字与禁用', 'ink-4': '占位图标、分隔与装饰，不用来写字' } },
  { title: '线', tokens: { rule: '分隔线', 'rule-strong': '卡片与选项的边框', track: '进度轨道' } },
  { title: '强调（黛蓝）', purpose: '主操作、当前位置或选中项、键盘焦点', match: /^accent(-(hover|ink|soft|line|track))?$/ },
  { title: '语义', purpose: '完成、提醒、危险，与强调色色相不同', match: /^(ok|warn|danger)(-(soft|ink|line))?$/ },
  { title: '焦点环、阴影与遮罩', purpose: '焦点环、按钮与面板投影、模态遮罩', match: /^(focus-ring|shadow-(button|panel|pop|seg)|scrim)$/ },
  { title: '浮层', purpose: '菜单、弹层、通知、对话框共用的浮笺', match: /^(layer|shadow-dialog)$/ },
  {
    title: '材质',
    purpose: '按钮与输入框的受光、边线、投影、内凹与薄雾，从基础令牌用 color-mix 派生',
    match: /^(accent-(edge|press|base|top|hover-top)|hi|paper-(hi|top|foot|edge|press)|edge(-strong)?|lift(-soft|-accent)?|sink|wash(-strong)?|danger-(edge|hover|press))$/,
  },
  { title: '字体', tokens: { 'font-ui': '界面无衬线', 'font-display': '标题衬线', 'font-prose': '正文衬线', 'font-num': '章节号与统计数字', 'font-mono': '诊断等宽' } },
  { title: '字号', purpose: '9 级字号阶梯；正文字号、行高与行宽', match: /^(fs-\d+|prose-(size|lh|measure))$/ },
  { title: '间距', purpose: '4px 的倍数', match: /^s-\d+$/ },
  { title: '圆角', purpose: '控件、面板与胶囊的圆角', match: /^radius(-(sm|control|lg|panel|pill))?$/ },
  { title: '布局', purpose: '侧页宽度与内容区最小宽度', match: /^(sheet-w(-wide)?|content-min-w)$/ },
  { title: '动效', purpose: '只用于状态变化', match: /^(ease|dur(-fast)?)$/ },
  { title: '层级', purpose: '侧页、弹层、遮罩、对话框、命令式弹窗、提示栈的叠放顺序', match: /^z-[a-z]+$/ },
]

function declarations(body) {
  const result = new Map()
  for (const [, name, value] of body.matchAll(/(?:^|[;{ \t\n\r\f])--([\w-]+)[ \t\n\r\f]*:[ \t\n\r\f]*([^;]+)(?=;|$)/g)) {
    const normalized = normalizeValue(value)
    if (normalized === null) throw new Error(`--${name} 的值是不支持的写法：引号必须闭合，不能含反斜杠转义或 url(`)
    result.set(name, normalized)
  }
  return result
}

function normalizeValue(value) {
  if (/url\(/i.test(value) || value.includes('\\')) return null
  let out = ''
  let quote = null
  for (const char of value) {
    if (quote) {
      out += char
      if (char === quote) quote = null
    } else if (char === '"' || char === "'") {
      quote = char
      out += char
    } else if (' \t\n\r\f'.includes(char)) {
      if (!out.endsWith(' ')) out += ' '
    } else {
      out += char
    }
  }
  return quote ? null : out.replace(/^ | $/g, '')
}

export function parseTokens(css) {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').match(THEME_RULES)
  if (!rules) throw new Error(`${TOKEN_FILE} 的结构不受支持：只支持浅色 .paper-ink、可选的英文 .paper-ink:lang(en) 与深色三条规则`)
  if (rules[0].includes('\\')) throw new Error(`${TOKEN_FILE} 出现反斜杠转义，脚本不解析转义写法`)
  const light = declarations(rules[1])
  const english = declarations(rules[2] ?? '')
  const dark = declarations(rules[3])
  for (const [title, overrides] of [['英文', english], ['深色', dark]]) {
    const orphans = [...overrides.keys()].filter(name => !light.has(name))
    if (orphans.length) throw new Error(`只在${title}里声明的令牌：${orphans.join(', ')}`)
  }
  return { light, english, dark }
}

function categorize(name) {
  const hits = CATEGORIES.filter(category => (category.tokens ? name in category.tokens : category.match.test(name)))
  if (hits.length !== 1) throw new Error(`--${name} 落进 ${hits.length} 个分类，要恰好 1 个：在 CATEGORIES 里补上或改正`)
  return hits[0]
}

const cell = value => '`' + value + '`'

function renderBrand({ light, english, dark }) {
  const rows = new Map(CATEGORIES.map(category => [category, []]))
  for (const [name, value] of light) {
    const category = categorize(name)
    const purpose = category.tokens ? ` ${category.tokens[name]} |` : ''
    rows.get(category).push(`| ${cell(`--${name}`)} | ${cell(value)} | ${dark.has(name) ? cell(dark.get(name)) : '同浅色'} |${purpose}`)
  }
  const lines = [
    `共 ${light.size} 个令牌，其中 ${dark.size} 个在深色主题里改了值。「同浅色」表示深色沿用左列的写法；写法里引用的令牌按深色的值计算。`,
    '',
  ]
  for (const [category, categoryRows] of rows) {
    if (!categoryRows.length) continue
    const header = category.tokens ? ['| 令牌 | 浅色 | 深色 | 用途 |', '| --- | --- | --- | --- |'] : [`用途：${category.purpose}。`, '', '| 令牌 | 浅色 | 深色 |', '| --- | --- | --- |']
    lines.push(`### ${category.title}`, '', ...header, ...categoryRows, '')
  }
  if (english.size) {
    lines.push('### 英文界面', '', '界面语言是英文时，下列令牌改用这里的值，深浅两套主题相同。', '', '| 令牌 | 英文界面 |', '| --- | --- |')
    for (const [name, value] of english) lines.push(`| ${cell(`--${name}`)} | ${cell(value)} |`)
  }
  return lines.join('\n').trimEnd()
}

const DESIGN_COLORS = [
  'frame', 'sunken', 'surface', 'surface-2', 'paper', 'layer', 'scrim',
  'ink', 'ink-2', 'ink-3', 'ink-4', 'rule', 'rule-strong', 'track', 'edge', 'edge-strong', 'wash', 'wash-strong', 'paper-press',
  'accent', 'accent-hover', 'accent-press', 'accent-ink', 'accent-soft', 'accent-line',
  'ok', 'ok-soft', 'warn', 'warn-soft', 'danger', 'danger-hover', 'danger-press', 'danger-ink', 'danger-soft', 'danger-line',
]
const DESIGN_TYPOGRAPHY = {
  'headline-lg': ['font-display', 'fs-36'],
  'headline-md': ['font-display', 'fs-30'],
  'headline-sm': ['font-display', 'fs-24'],
  'dialog-title': ['font-display', 'fs-20'],
  'popover-title': ['font-display', 'fs-16'],
  'notice-title': ['font-display', 'fs-14'],
  prose: ['font-prose', 'prose-size', 'prose-lh'],
  ui: ['font-ui', 'fs-13'],
  'ui-sm': ['font-ui', 'fs-12'],
  'ui-xs': ['font-ui', 'fs-11'],
  stat: ['font-num', 'fs-30'],
  mono: ['font-mono', 'fs-12'],
}
const DESIGN_MOTION = { 'state-change': 'dur-fast', 'surface-enter': 'dur', 'surface-exit': 'dur-fast' }

function designTokens({ light, dark }) {
  const resolve = (name, theme) => {
    const value = theme.get(name) ?? light.get(name)
    if (value === undefined) throw new Error(`${TOKEN_FILE} 里没有 --${name}`)
    return value.replace(/var\(--([\w-]+)\)/g, (_, inner) => resolve(inner, theme))
  }
  const value = name => resolve(name, light)
  const pick = pattern => Object.fromEntries([...light.keys()].filter(name => pattern.test(name)).map(name => [name, value(name)]))
  const palette = (group, theme) => ({
    primary: `{colors.${group}.accent}`,
    ...Object.fromEntries(DESIGN_COLORS.map(name => [name, resolve(name, theme)])),
  })
  return {
    colors: { light: palette('light', light), dark: palette('dark', dark) },
    typography: Object.fromEntries(Object.entries(DESIGN_TYPOGRAPHY).map(([role, [family, size, lineHeight]]) =>
      [role, { fontFamily: value(family), fontSize: value(size), ...(lineHeight && { lineHeight: value(lineHeight) }) }])),
    rounded: pick(/^radius/),
    spacing: pick(/^(s-\d+|sheet-w(-wide)?|content-min-w|prose-measure)$/),
    motion: Object.fromEntries(Object.entries(DESIGN_MOTION).map(([purpose, duration]) =>
      [purpose, { duration: value(duration), timingFunction: value('ease') }])),
  }
}

const yaml = (node, indent = '') => Object.entries(node).map(([key, value]) =>
  typeof value === 'object' ? `${indent}${key}:\n${yaml(value, `${indent}  `)}` : `${indent}${key}: '${value.replaceAll("'", "''")}'`).join('\n')

const GENERATED = {
  [BRAND_FILE]: { start: '<!-- paper-ink-tokens:start -->\n\n', end: '\n\n<!-- paper-ink-tokens:end -->', render: renderBrand },
  [DESIGN_FILE]: { start: '# paper-ink-tokens:start\n', end: '\n# paper-ink-tokens:end', render: tokens => yaml(designTokens(tokens)) },
}

function regenerate(tokens, file, doc) {
  const { start, end, render } = GENERATED[file]
  const from = doc.indexOf(start)
  const to = doc.indexOf(end, from)
  if (from < 0 || to < 0) throw new Error(`${file} 里缺少标记 ${start.trim()} 与 ${end.trim()}`)
  return doc.slice(0, from + start.length) + render(tokens) + doc.slice(to)
}

const COMPOSITE_GROUPS = ['typography', 'motion']

function isToken(tree, reference) {
  const keys = reference.split('.')
  const value = keys.reduce((node, key) => typeof node === 'object' && Object.hasOwn(node, key) ? node[key] : undefined, tree)
  return typeof value === 'string' || (value !== undefined && COMPOSITE_GROUPS.includes(keys[0]))
}

function referenceProblems(tokens, doc) {
  const tree = designTokens(tokens)
  return [...doc.matchAll(/\{([\w-]+(?:\.[\w-]+)+)\}/g)]
    .filter(([, reference]) => !isToken(tree, reference))
    .map(([whole]) => `引用了不存在的令牌：${whole}`)
}

export function docProblems(css, file, doc) {
  const tokens = parseTokens(css)
  const stale = regenerate(tokens, file, doc) === doc ? [] : [`生成的数值与 ${TOKEN_FILE} 不一致，运行 --write 重新生成`]
  const references = file === DESIGN_FILE ? referenceProblems(tokens, doc) : []
  return [...stale, ...linkProblems(doc, file), ...references].map(problem => `${file} ${problem}`)
}

export function linkProblems(doc, file = BRAND_FILE) {
  if (/^\s*\[[^\]]+\]:\s*\S/m.test(doc)) return ['出现引用式链接定义，请使用行内链接']
  if (doc.includes('](<')) return ['出现尖括号链接目标，请使用不带尖括号的行内链接']
  if (/\]\([ \t\r\n]|\s(?:src|href)[ \t\r\n]*=[ \t\r\n]*(?!["'][^ \t\r\n])|\s(?:src|href)[ \t\r\n]+=/.test(doc)) return ['链接目标或 src、href 的等号两侧带空白，请写成紧凑形式']
  const exists = (dir, target) => fs.existsSync(path.resolve(root, dir, target.split('#')[0]))
  const links = [...doc.matchAll(/\]\(([^\s)]+)|\s(?:src|href)=["']([^"']+)["']/g)]
    .map(match => match[1] ?? match[2])
    .filter(target => !/^(https?:|mailto:|#)/.test(target))
    .filter(target => !exists(path.dirname(file), target))
  const references = [...doc.matchAll(/`@([^\s`#]+\.\w+)(?:#[^\s`]*)?`/g)]
    .map(match => match[1])
    .filter(target => !exists('.', target))
  return [...links, ...references].map(target => `链接到不存在的文件：${target}`)
}

function main(mode) {
  const read = file => fs.readFileSync(path.join(root, file), 'utf8')
  const css = read(TOKEN_FILE)
  if (!mode) {
    console.log(renderBrand(parseTokens(css)))
    return 0
  }
  const files = Object.keys(GENERATED)
  if (mode === '--write') {
    for (const file of files) fs.writeFileSync(path.join(root, file), regenerate(parseTokens(css), file, read(file)))
    console.log(`已写入 ${files.join('、')}`)
    return 0
  }
  if (mode !== '--check') throw new Error(`不认识的参数 ${mode}`)
  const problems = files.flatMap(file => docProblems(css, file, read(file)))
  for (const problem of problems) console.error(problem)
  if (!problems.length) console.log(`paper-ink-tokens: ${files.join('、')} 与 ${TOKEN_FILE} 一致，链接都能解析`)
  return problems.length ? 1 : 0
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main(process.argv[2])
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
