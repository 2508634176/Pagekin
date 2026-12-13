import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const CHECKER = resolve('scripts/check-i18n-coverage.mjs')
const CATALOG = 'src/i18n/messages/zh-CN.ts'
const COMPONENT = 'src/components/Sample.tsx'
const BASELINE = 'scripts/error-copy-length-baseline.json'
const copyOf = (length: number) => '字'.repeat(length)
let root: string

function write(file: string, content: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), content)
}
const catalog = (entries: Record<string, string>) => write(CATALOG, `export const zhCN = ${JSON.stringify(entries)}\n`)
function check(...args: string[]) {
  const result = spawnSync(process.execPath, [CHECKER, ...args], { cwd: root, encoding: 'utf8' })
  return { status: result.status, output: result.stdout + result.stderr }
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'error-copy-length-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('中文报错不超过 30 字', () => {
  it('消息表里 30 字放行，31 字失败并点名', () => {
    catalog({ 'error.short': copyOf(30), 'app.intro': copyOf(80) })
    expect(check()).toMatchObject({ status: 0 })
    catalog({ 'error.short': copyOf(30), 'error.long': copyOf(31) })
    expect(check()).toMatchObject({ status: 1, output: expect.stringContaining('error.long 31 字') })
  })

  it('{变量} 按 1 个字计', () => {
    catalog({ 'error.filled': `${copyOf(29)}{aVeryLongPlaceholderName}` })
    expect(check()).toMatchObject({ status: 0 })
    catalog({ 'error.filled': `${copyOf(30)}{n}` })
    expect(check()).toMatchObject({ status: 1 })
  })

  it.each([
    ['报错说明', `note('${copyOf(31)}', 'Long.', '長い。')`],
    ['错误弹窗', `alertError(text('${copyOf(31)}', 'Long.', '長い。'))`],
    ['语言参数在前的 uiText', `alertError(uiText(locale, '${copyOf(31)}', 'Long.'))`],
    ['语言参数在后的 uiText', `alertError(uiText('${copyOf(31)}', 'Long.', '長い。'))`],
    ['错误弹窗的标题', `alertError(reason, { title: text('${copyOf(31)}', 'Long.', '長い。') })`],
    ['带变量的错误状态', `setSaveError(text(\`${copyOf(30)}\${reason}\`, \`Long \${reason}\`, \`長い\${reason}\`))`],
    ['二选一的错误状态', `setError(failed ? text('短', 'Short.', '短い。') : text('${copyOf(31)}', 'Long.', '長い。'))`],
    ['页面上的错误段落', `<p role="alert">{text('${copyOf(31)}', 'Long.', '長い。')}</p>`],
    ['写成表达式的 role', `<p role={'alert'}>{text('${copyOf(31)}', 'Long.', '長い。')}</p>`],
    ['按状态切换的 role', `<p role={failed ? 'alert' : 'status'}>{text('${copyOf(31)}', 'Long.', '長い。')}</p>`],
    ['警示框', `<Notice tone="warn">{text('${copyOf(31)}', 'Long.', '長い。')}</Notice>`],
  ])('组件里内联写的%s也算', (_, expression) => {
    write(COMPONENT, `export const sample = (reason: string, failed: boolean, locale: string) => ${expression}\n`)
    expect(check()).toMatchObject({ status: 1, output: expect.stringContaining(`${COMPONENT}:1 [error-copy-too-long]`) })
  })

  it.each([
    ['text', "text('HTTP 401', 'HTTP 401', "],
    ['语言参数在后的 uiText', "uiText('HTTP 401', 'HTTP 401', "],
    ['note', "note('HTTP 401', 'HTTP 401', "],
  ])('%s 的中文里没有汉字时，不拿日文去量', (_, call) => {
    write(COMPONENT, `export const sample = () => alertError(${call}'認証に失敗しました。モデル設定で API キーを確認してからもう一度お試しください。'))\n`)
    expect(check().output).not.toContain('[error-copy-too-long]')
  })

  it('普通说明和确认框不管', () => {
    write(COMPONENT, `export const sample = () => [<p>{text('${copyOf(60)}', 'Long.', '長い。')}</p>, confirm(text('${copyOf(60)}', 'Long.', '長い。'))]\n`)
    expect(check().output).not.toContain('[error-copy-too-long]')
  })

  it('名单里的放行，再变长或同文件多一条就失败', () => {
    const inline = `note('${copyOf(31)}', 'Long.', '長い。')`
    catalog({ 'error.old': copyOf(40) })
    write(COMPONENT, `export const a = ${inline}\n`)
    expect(check('--update-baseline')).toMatchObject({ status: 0 })
    expect(check()).toMatchObject({ status: 0 })
    catalog({ 'error.old': copyOf(41) })
    expect(check()).toMatchObject({ status: 1, output: expect.stringContaining('error.old 41 字') })
    catalog({ 'error.old': copyOf(40) })
    write(COMPONENT, `export const a = ${inline}\nexport const b = ${inline}\n`)
    expect(check()).toMatchObject({ status: 1, output: expect.stringContaining(`${COMPONENT}:2`) })
    const before = readFileSync(join(root, BASELINE), 'utf8')
    expect(check('--update-baseline')).toMatchObject({ status: 1 })
    expect(readFileSync(join(root, BASELINE), 'utf8')).toBe(before)
  })

  it('改短以后名单没跟着缩，失败；更新名单后通过', () => {
    catalog({ 'error.old': copyOf(40) })
    check('--update-baseline')
    catalog({ 'error.old': copyOf(20) })
    expect(check()).toMatchObject({ status: 1, output: expect.stringContaining('[error-copy-baseline-stale] error.old（40 → 0）') })
    expect(check('--update-baseline')).toMatchObject({ status: 0 })
    expect(check()).toMatchObject({ status: 0 })
  })
})
