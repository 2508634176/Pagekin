import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'vitest'
import { markdownAnchors } from '../../test/helpers/markdown-anchors'
import { docProblems, linkProblems, parseTokens } from '../brand/paper-ink-tokens.mjs'

const read = file => fs.readFileSync(path.resolve(import.meta.dirname, '../..', file), 'utf8')
const TOKENS = 'src/styles/paper-ink/tokens.css'
const DOCS = ['docs/brand/README.md', 'DESIGN.md']

const theme = (light, dark, english = '') => `.paper-ink {\n${light}\n}\n${english}\n.paper-ink[data-theme="dark"],\n[data-theme="dark"] .paper-ink {\n${dark}\n}\n`

test('块里最后一条声明省略分号时照样读出', () => {
  const { dark } = parseTokens(theme('--frame: #EEEDE8; --danger-press: red;', '  --frame: #111113;\n  --danger-press: color-mix(in srgb, var(--danger) 80%, var(--frame))'))
  assert.deepEqual([...dark], [
    ['frame', '#111113'],
    ['danger-press', 'color-mix(in srgb, var(--danger) 80%, var(--frame))'],
  ])
})

test('深色块里相邻声明之间没有空白时两条都读出', () => {
  const { dark } = parseTokens(theme('--a: red; --b: blue;', '--a: red;--b: blue;'))
  assert.deepEqual([...dark], [['a', 'red'], ['b', 'blue']])
})

test('tokens.css 出现两条主题规则以外的块时报错', () => {
  assert.throws(() => parseTokens(theme('--a: red;', '--a: blue;') + '@media (min-width: 1px) { .paper-ink { --a: green; } }'), /只支持/)
})

test('带标题的行内链接指向不存在的文件时报坏链接', () => {
  const doc = '[在](../assets/brand/pagekin-icon.svg "预览") [缺](../assets/brand/missing.svg "预览")'
  assert.deepEqual(linkProblems(doc), ['链接到不存在的文件：../assets/brand/missing.svg'])
})

test('出现尖括号链接目标时直接失败', () => {
  assert.deepEqual(linkProblems('[图](<../assets/brand/pagekin-icon.svg missing>)'), ['出现尖括号链接目标，请使用不带尖括号的行内链接'])
})

test('浅色规则的选择器不是 .paper-ink 时报错', () => {
  assert.throws(() => parseTokens(theme('--a: red;', '--a: blue;').replace('.paper-ink {', '.other {')), /只支持/)
})

test('img src 指向不存在的文件时报坏链接', () => {
  assert.deepEqual(linkProblems('<img src="../gone.png" />'), ['链接到不存在的文件：../gone.png'])
})

test('出现引用式链接定义时直接失败', () => {
  assert.deepEqual(linkProblems('[x][id]\n\n  [id]: ../assets/brand/pagekin-icon.svg\n'), ['出现引用式链接定义，请使用行内链接'])
})

test('令牌值里有被分号截断的引号或 url( 时报错，成对引号的字体值照常读出', () => {
  assert.throws(() => parseTokens(theme('--a: url("data:image/png;base64,AAAA");', '--a: red;')), /不支持的写法/)
  assert.throws(() => parseTokens(theme('--a: red;', '--a: "x;y";')), /不支持的写法/)
  const { light } = parseTokens(theme('--font-ui: "Inter", system-ui;', '--font-ui: "Inter", system-ui;'))
  assert.equal(light.get('font-ui'), '"Inter", system-ui')
})

test('选择器后的不换行空格不算空白，结构校验失败', () => {
  assert.throws(() => parseTokens(theme('--a: red;', '--a: blue;').replace('.paper-ink {', '.paper-ink {')), /只支持/)
})

test('双引号里的单引号合法，引号内的空白原样保留', () => {
  const { light } = parseTokens(theme('--font-ui: "O\'Brien  Sans",\n    sans-serif;', '--a: red;'.replace('--a', '--font-ui')))
  assert.equal(light.get('font-ui'), '"O\'Brien  Sans", sans-serif')
})

test('声明里出现反斜杠转义时报错，不静默跳过', () => {
  assert.throws(() => parseTokens(theme('--frame: red;', '--frame: red; --\\66 rame: blue;')), /转义/)
})

test('链接目标或属性等号两侧带空白时直接失败', () => {
  assert.equal(linkProblems('[坏]( ../does-not-exist.png)').length, 1)
  assert.equal(linkProblems('<img src = "../does-not-exist.png" />').length, 1)
})

test('英文界面的规则块单独读出，不混进浅色和深色', () => {
  const { light, english, dark } = parseTokens(theme('--font-ui: "A"; --a: red;', '--a: blue;', '.paper-ink:lang(en) { --font-ui: "B"; }'))
  assert.equal(light.get('font-ui'), '"A"')
  assert.deepEqual([...english], [['font-ui', '"B"']])
  assert.deepEqual([...dark], [['a', 'blue']])
})

test('英文规则块里出现浅色没有的令牌时报错', () => {
  assert.throws(() => parseTokens(theme('--a: red;', '--a: blue;', '.paper-ink:lang(en) { --b: green; }')), /只在英文里声明/)
})

test('英文以外的语言规则块照旧报错', () => {
  assert.throws(() => parseTokens(theme('--a: red;', '--a: blue;', '.paper-ink:lang(ja) { --a: green; }')), /只支持/)
})

for (const file of DOCS) {
  test(`${file} 的数值与 tokens.css 一致，源码改错一个数就报它`, () => {
    const css = read(TOKENS)
    assert.deepEqual(docProblems(css, file, read(file)), [])
    for (const [from, to] of [['--accent: #2C4A8C', '--accent: #2C4A8D'], ['--s-4: 16px', '--s-4: 17px'], ['--dur-fast: 140ms', '--dur-fast: 150ms']]) {
      assert.ok(css.includes(from))
      assert.match(docProblems(css.replace(from, to), file, read(file)).join('\n'), /不一致/)
    }
  })

  test(`${file} 里手改一个生成的数值时报它`, () => {
    const doc = read(file)
    const edited = doc.replace('#A9BEF0', '#A9BEF1')
    assert.notEqual(edited, doc)
    assert.match(docProblems(read(TOKENS), file, edited).join('\n'), /不一致/)
  })
}

test('DESIGN.md 的 @ 引用指向不存在的文件时报它，代码片段里的包名不算引用', () => {
  const doc = read('DESIGN.md')
  assert.deepEqual(docProblems(read(TOKENS), 'DESIGN.md', `${doc}\n\`@docs/gone.md#x\` \`@media\` \`@scope/package\`\n`), ['DESIGN.md 链接到不存在的文件：docs/gone.md'])
})

test('DESIGN.md 引用了没有生成的令牌时报它', () => {
  const doc = read('DESIGN.md')
  assert.deepEqual(docProblems(read(TOKENS), 'DESIGN.md', `${doc}\n{colors.light.gone} {spacing.s-4}\n`), ['DESIGN.md 引用了不存在的令牌：{colors.light.gone}'])
})

for (const reference of ['{spacing.s-4.length}', '{colors.light.toString}', '{colors.light}', '{colours.light.ink}']) {
  test(`DESIGN.md 引用 ${reference} 这种不是令牌的路径时报它`, () => {
    const doc = read('DESIGN.md')
    assert.deepEqual(docProblems(read(TOKENS), 'DESIGN.md', `${doc}\n${reference} {typography.ui} {motion.state-change}\n`), [`DESIGN.md 引用了不存在的令牌：${reference}`])
  })
}

test('品牌页和 DESIGN.md 里带 # 的链接都指到现有标题', () => {
  const links = DOCS.flatMap(file => [...read(file).matchAll(/\]\((?!https?:)([^\s)#]*)#([^\s)]+)\)|`@([^\s`#]+)#([^\s`]+)`/g)]
    .map(([, link, anchor, reference, referenceAnchor]) => ({
      target: reference ?? (link ? path.posix.join(path.posix.dirname(file), link) : file),
      anchor: anchor ?? referenceAnchor,
    })))
  assert.ok(links.length > 0)
  assert.deepEqual(links.filter(({ target, anchor }) => !markdownAnchors(read(target)).includes(anchor)), [])
})
