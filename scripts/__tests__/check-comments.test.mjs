import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, test } from 'vitest'
import { scanFiles } from '../check-comments.mjs'

const script = fileURLToPath(new URL('../check-comments.mjs', import.meta.url))
const roots = []

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-comments-'))
  roots.push(root)
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), content)
  }
  return root
}

function found(files) {
  const { comments } = scanFiles(fixture(files), Object.keys(files))
  return comments.map(({ file, line, text, kept }) => `${file}:${line}:${kept ?? '说明'}:${text}`)
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

test('各种文件里的说明性注释都报出来', () => {
  assert.deepEqual(found({
    'a.ts': 'const a = 1 // 尾注\n/** 说明 */\nexport { a }\n',
    'b.tsx': 'export const B = () => <p>{/* 子节点注释 */}</p>\n',
    'b.jsx': 'export const B = () => <p>{/* 子节点注释 */}</p>\n',
    'c.cjs': 'try { run() } catch { /* 忽略 */ }\n',
    'd.css': '/* 分组 */\n.a { color: var(--ink); }\n',
    'e.cs': 'class A { } // 说明\n',
    'f.m': '// 说明\nint main(void) { return 0; }\n',
    'g.sql': '-- 说明\nSELECT 1;\n',
    'h.html': '<!-- 说明 --><script>\nrun() // 内联脚本\n</script>\n<style>\n/* 内联样式 */\n</style>\n',
    'i.sh': 'echo 1 # 说明\n',
    'j.yml': 'jobs:\n  a:\n    run: |\n      # 步骤说明\n      echo 1\n',
    'k.json5': '{\n  // 说明\n  a: 1,\n}\n',
    'tsconfig.json': '{\n  /* 说明 */\n  "files": []\n}\n',
    '.gitignore': '# 说明\ndist\n',
    '.npmrc': '; 说明\na=1\n',
  }), [
    'a.ts:1:说明:// 尾注',
    'a.ts:2:说明:/** 说明 */',
    'b.tsx:1:说明:/* 子节点注释 */',
    'b.jsx:1:说明:/* 子节点注释 */',
    'c.cjs:1:说明:/* 忽略 */',
    'd.css:1:说明:/* 分组 */',
    'e.cs:1:说明:// 说明',
    'f.m:1:说明:// 说明',
    'g.sql:1:说明:-- 说明',
    'h.html:1:说明:<!-- 说明 -->',
    'h.html:2:说明:// 内联脚本',
    'h.html:5:说明:/* 内联样式 */',
    'i.sh:1:说明:# 说明',
    'j.yml:4:说明:# 步骤说明',
    'k.json5:2:说明:// 说明',
    'tsconfig.json:2:说明:/* 说明 */',
    '.gitignore:1:说明:# 说明',
    '.npmrc:1:说明:; 说明',
  ])
})

test('字符串、正则、模板和正文里像注释的内容不算', () => {
  assert.deepEqual(found({
    'a.ts': [
      "const url = 'https://example.com/a'",
      'const pattern = /\\/\\/ 不是注释/u',
      'const prompt = `',
      '// 提示词里的一行',
      '/* 也是正文 */',
      '${url} // 还是正文',
      '`',
      'export { pattern, prompt }',
      '',
    ].join('\n'),
    'b.tsx': 'export const B = () => <p>http://example.com // 正文</p>\n',
    'c.css': '.a { background: url(https://example.com/a.png); content: "/* 正文 */"; }\n',
    'd.cs': 'class A { string a = "http://a"; string b = @"C:\\// ""x"""; }\n',
    'e.sql': "SELECT '-- 正文', \"/* 列名 */\";\n",
    'f.sh': "echo '# 正文' \"# 正文\" a#b ${#list}\ncat <<'EOF'\n# 正文\nEOF\n",
    'g.yml': "a: 'x # y'\nb: \"# 正文\"\nc: a#b\nd: |\n  # 多行文本\n",
    'h.json5': '{ a: "http://example.com" }\n',
    'i.html': '<script>const url = "http://example.com/<!-- 正文 -->"</script><p>// 正文</p>\n',
    '.gitignore': '\\#file\n',
  }), [])
})

const hasPowerShell = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0

test.skipIf(!hasPowerShell)('PowerShell 与内嵌的 C# 按语法识别', () => {
  assert.deepEqual(found({
    'a.ps1': [
      '<# 块注释 #>',
      "$a = '# 正文'",
      '$b = "http://example.com/#x"',
      '$source = @"',
      'using System;',
      'class A { string u = "http://a"; } // 内嵌说明',
      '"@',
      "$text = @'",
      '# 普通文本',
      "'@",
      'Write-Output $a # 尾注',
      '',
    ].join('\r\n'),
  }), [
    'a.ps1:1:说明:<# 块注释 #>',
    'a.ps1:6:说明:// 内嵌说明',
    'a.ps1:11:说明:# 尾注',
  ])
}, 120_000)

test('有功能的指令和文件开头的许可证保留', () => {
  const comments = found({
    'a.mjs': '#!/usr/bin/env node\nexport {}\n',
    'c.ts': '// SPDX-License-Identifier: GPL-3.0-only\nexport {}\n',
    'b.ts': [
      '/// <reference types="vite/client" />',
      `// @${'vitest'}-environment jsdom`,
      '// eslint-disable-next-line no-console',
      'console.log(1)',
      '// @ts-expect-error 断言写法必须报错',
      'const a: string = 1',
      '// i18n-exempt: 只进日志',
      'await import(/* @vite-ignore */ a)',
      '',
    ].join('\n'),
  })
  assert.deepEqual(comments.map(entry => entry.split(':')[2]), [
    'shebang', 'license', 'reference', 'vitest-environment', 'eslint', 'ts-expect-error', 'i18n-exempt', 'vite-ignore',
  ])
})

test('长得像指令的说明照样报', () => {
  assert.deepEqual(found({
    'a.ts': '// 参见 eslint-disable 的用法\n// i18n-exempt:\n// 换语言后刷新 Copyright 对话框\ntry { run() } catch { /* 忽略 */ }\nexport {}\n',
  }).map(entry => entry.split(':')[2]), ['说明', '说明', '说明', '说明'])
})

test('排除归档、插件、快照和历史夹具', () => {
  assert.deepEqual(found({
    'docs/research/a.mjs': '// 说明\n',
    'plugins/a/b.ts': '// 说明\n',
    'src/__snapshots__/a.ts': '// 说明\n',
    'test/fixtures/legacy-v1.sql': '-- 说明\n',
  }), [])
})

test('命令行有注释时列出位置并退出 1，没有时退出 0', () => {
  const root = fixture({ 'dirty.ts': 'export {}\n// 说明\n', 'clean.ts': 'export {}\n' })
  const run = file => spawnSync(process.execPath, [script, file], { cwd: root, encoding: 'utf8' })
  const dirty = run('dirty.ts')
  assert.equal(dirty.status, 1)
  assert.match(dirty.stderr, /^dirty\.ts:2: \/\/ 说明$/mu)
  assert.match(dirty.stderr, /docs\/agents\/implementation-notes\.md/u)
  const clean = run('clean.ts')
  assert.equal(clean.status, 0)
  assert.match(clean.stdout, /扫描 1 个文件，说明性注释 0 处/u)
})
