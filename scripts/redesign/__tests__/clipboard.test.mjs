import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'vitest'
import { REPO_ROOT, repoSourceFiles } from '../../../test/helpers/repo-source-files'

const TOUCHES_CLIPBOARD = [
  /\(\{[^})]*\bclipboard\b[^})]*\}/,
  /\bclipboard\??\.(?:read|write|clear)\w*\(/,
  /press\([^)]*(?:\+(?:Key)?[cxv]|\+Insert|Shift\+Delete)['"`]/i,
]

it('实机场景不读写系统剪贴板：作者可能正在用，丢了找不回来', () => {
  const scripts = repoSourceFiles('scripts/redesign').filter(file => !file.includes('/__tests__/') && /\.(?:mjs|cjs|js)$/.test(file))
  const offenders = scripts.flatMap(file => readFileSync(join(REPO_ROOT, file), 'utf8').split('\n').flatMap((line, index) =>
    TOUCHES_CLIPBOARD.some(pattern => pattern.test(line)) ? [`${file.slice('scripts/redesign/'.length)}:${index + 1}`] : []))
  assert.deepEqual(offenders, [], `输入文字用 page.keyboard.insertText；点「复制」之前先换掉 navigator.clipboard.writeText。碰剪贴板处：${offenders.join('、')}`)
})
