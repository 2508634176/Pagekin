import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const EXCLUDED = [
  /^(?:docs|plugins)\//u,
  /(?:^|\/)__snapshots__\//u,
  /(?:^|\/)legacy-[^/]+\.sql$/u,
  /^pnpm-lock\.yaml$/u,
]

const KEPT = [
  ['shebang', /^#!/u],
  ['reference', /^\/\/\/\s*<reference\s/u],
  ['eslint', /^(?:\/\/|\/\*)\s*eslint-(?:disable|enable)(?:-next-line|-line)?(?:\s|$)/u],
  ['ts-expect-error', /^\/\/\s*@ts-expect-error(?:\s|$)/u],
  ['vite-ignore', /^\/\*\s*@vite-ignore\s*\*\/$/u],
  ['vitest-environment', /^(?:\/\/|\/\*\*?)\s*@vitest-environment\s/u],
  ['i18n-exempt', /^\/\/\s*i18n-exempt:\s*\S/u],
]

const LICENSE = /\b(?:SPDX-License-Identifier|Copyright|GPL-3\.0)\b/u

const SCRIPT_KINDS = {
  '.ts': ts.ScriptKind.TS, '.mts': ts.ScriptKind.TS, '.cts': ts.ScriptKind.TS, '.tsx': ts.ScriptKind.TSX,
  '.js': ts.ScriptKind.JS, '.jsx': ts.ScriptKind.JSX, '.mjs': ts.ScriptKind.JS, '.cjs': ts.ScriptKind.JS,
  '.json5': ts.ScriptKind.JSON, '.jsonc': ts.ScriptKind.JSON,
}

const PATTERNS = {
  css: /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\(\s*[^"'\s)][^)]*\)|(?<comment>\/\*[\s\S]*?\*\/)/gu,
  csharp: /@"(?:[^"]|"")*"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+'|(?<comment>\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)/gu,
  objc: /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+'|(?<comment>\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)/gu,
  sql: /'(?:[^']|'')*'|"(?:[^"]|"")*"|(?<comment>--[^\r\n]*|\/\*[\s\S]*?\*\/)/gu,
  markup: /<(?<tag>script|style)\b[^>]*>(?<body>[\s\S]*?)<\/\k<tag>>|(?<comment><!--[\s\S]*?-->)/giu,
  shell: /\\[\s\S]|<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n[ \t]*\2(?=\s|$)|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|[\s;&|()])(?<comment>#[^\r\n]*)/gu,
  hashLine: /^(?<comment>#[^\r\n]*)/gmu,
  npmrc: /^(?<comment>[#;][^\r\n]*)/gmu,
  yamlLine: /(?<=^|[\s:[{,-])(?:"(?:\\.|[^"\\])*"|'(?:[^']|'')*')|(?<=^|\s)(?<comment>#[^\r\n]*)/gu,
}

const PATTERN_BY_EXTENSION = {
  '.css': 'css', '.cs': 'csharp', '.m': 'objc', '.sql': 'sql', '.html': 'markup', '.svg': 'markup', '.sh': 'shell',
}
const PATTERN_BY_NAME = { '.gitignore': 'hashLine', '.gitattributes': 'hashLine', '.npmrc': 'npmrc' }
const YAML = new Set(['.yml', '.yaml', '.cff'])

const matchComments = (pattern, text, offset = 0) => [...text.matchAll(PATTERNS[pattern])]
  .filter(match => match.groups.comment !== undefined)
  .map(match => ({ start: offset + match.index, end: offset + match.index + match[0].length }))

function scriptComments(text, scriptKind) {
  const source = ts.createSourceFile('source', text, ts.ScriptTarget.Latest, true, scriptKind)
  const found = new Map()
  const shebang = ts.getShebang(text)
  if (shebang) found.set(0, { start: 0, end: shebang.length })
  const jsxText = []
  const visit = node => {
    if (ts.isJsxText(node)) {
      jsxText.push([node.pos, node.end])
      return
    }
    const children = node.getChildren(source)
    if (children.length > 0) {
      children.forEach(visit)
      return
    }
    for (const range of [...ts.getLeadingCommentRanges(text, node.pos) ?? [], ...ts.getTrailingCommentRanges(text, node.end) ?? []]) {
      found.set(range.pos, { start: range.pos, end: range.end })
    }
  }
  visit(source)
  return [...found.values()].filter(({ start }) => !jsxText.some(([from, to]) => start >= from && start < to))
}

function markupComments(text) {
  return [...text.matchAll(PATTERNS.markup)].flatMap(({ 0: whole, index, groups: { tag, body, comment } }) => {
    if (comment !== undefined) return [{ start: index, end: index + whole.length }]
    const offset = index + whole.indexOf('>') + 1
    return tag.toLowerCase() === 'style'
      ? matchComments('css', body, offset)
      : scriptComments(body, ts.ScriptKind.JS).map(({ start, end }) => ({ start: offset + start, end: offset + end }))
  })
}

function yamlComments(text) {
  const comments = []
  const lines = text.split('\n')
  let offset = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    comments.push(...matchComments('yamlLine', line, offset))
    offset += line.length + 1
    const block = /^(\s*)(?:- )?([\w-]+):\s*[|>][+\-\d]*\s*(?:#.*)?$/u.exec(line)
    if (!block) continue
    const bodyStart = offset
    while (index + 1 < lines.length && (lines[index + 1].trim() === '' || /^\s*/u.exec(lines[index + 1])[0].length > block[1].length)) {
      index += 1
      offset += lines[index].length + 1
    }
    if (block[2] === 'run') comments.push(...matchComments('shell', text.slice(bodyStart, offset), bodyStart))
  }
  return comments
}

const POWERSHELL_TOKENS = `
$ErrorActionPreference = 'Stop'
$result = @(foreach ($path in ($env:CHECK_COMMENTS_FILES | ConvertFrom-Json)) {
  $tokens = $null; $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseInput([System.IO.File]::ReadAllText($path), [ref]$tokens, [ref]$errors)
  if ($errors.Count -gt 0) { throw "$path : $($errors[0].Message)" }
  ,@($tokens | Where-Object { $_.Kind -in 'Comment', 'HereStringLiteral', 'HereStringExpandable' } | ForEach-Object {
    @{ kind = [string]$_.Kind; start = $_.Extent.StartOffset; end = $_.Extent.EndOffset }
  })
})
ConvertTo-Json -InputObject $result -Depth 4 -Compress
`

function powershellComments(root, files, texts) {
  if (files.length === 0) return []
  const run = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_TOKENS], {
    encoding: 'utf8',
    env: { ...process.env, CHECK_COMMENTS_FILES: JSON.stringify(files.map(file => path.resolve(root, file))) },
  })
  if (run.error || run.status !== 0) throw new Error(`扫描 .ps1 需要 PowerShell 7（pwsh）：${run.error?.message ?? run.stderr}`)
  return JSON.parse(run.stdout).map((tokens, index) => {
    const text = texts[index]
    const bom = text.startsWith('\uFEFF') ? 1 : 0
    return tokens.flatMap(({ kind, start, end }) => {
      if (kind === 'Comment') return [{ start: start + bom, end: end + bom }]
      const bodyStart = start + bom + 2
      const body = text.slice(bodyStart, end + bom - 2)
      return /^\s*using System\b/mu.test(body) ? matchComments('csharp', body, bodyStart) : []
    })
  })
}

function textComments(file, text) {
  const extension = path.extname(file)
  const name = path.basename(file)
  if (extension in SCRIPT_KINDS) return scriptComments(text, SCRIPT_KINDS[extension])
  if (/^tsconfig.*\.json$/u.test(name)) return scriptComments(text, ts.ScriptKind.JSON)
  if (YAML.has(extension)) return yamlComments(text)
  const pattern = PATTERN_BY_NAME[name] ?? PATTERN_BY_EXTENSION[extension]
  if (pattern === 'markup') return markupComments(text)
  return pattern ? matchComments(pattern, text) : undefined
}

const keptAs = (text, start) => KEPT.find(([, pattern]) => pattern.test(text))?.[0]
  ?? (start === 0 && LICENSE.test(text) ? 'license' : undefined)

export function scanFiles(root, files) {
  const scanned = []
  const powershell = []
  for (const file of files) {
    if (EXCLUDED.some(pattern => pattern.test(file))) continue
    const read = () => readFileSync(path.join(root, file), 'utf8')
    if (path.extname(file) === '.ps1') powershell.push({ file, text: read() })
    else if (textComments(file, '') !== undefined) {
      const text = read()
      scanned.push({ file, text, ranges: textComments(file, text) })
    }
  }
  const ranges = powershellComments(root, powershell.map(({ file }) => file), powershell.map(({ text }) => text))
  powershell.forEach((entry, index) => scanned.push({ ...entry, ranges: ranges[index] }))
  const comments = scanned.flatMap(({ file, text, ranges: found }) => found.map(({ start, end }) => {
    const body = text.slice(start, end)
    return { file, line: text.slice(0, start).split('\n').length, start, end, text: body, kept: keptAs(body, start) }
  }))
  return { fileCount: scanned.length, comments }
}

export function trackedFiles(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(file => file && existsSync(path.join(root, file)))
}

function main() {
  const root = process.cwd()
  const requested = process.argv.slice(2).map(file => file.replaceAll('\\', '/'))
  const { fileCount, comments } = scanFiles(root, requested.length > 0 ? requested : trackedFiles(root))
  const violations = comments.filter(({ kept }) => !kept)
  const counts = Object.entries(Object.groupBy(comments.filter(({ kept }) => kept), ({ kept }) => kept))
    .map(([name, entries]) => `${name} ${entries.length}`)
  for (const { file, line, text } of violations) console.error(`${file}:${line}: ${text.split(/\r?\n/u)[0].slice(0, 120)}`)
  console.log(`扫描 ${fileCount} 个文件，说明性注释 ${violations.length} 处。保留：${counts.join('，') || '无'}。`)
  if (violations.length === 0) return
  console.error('删掉上面列出的注释。值得留的原因写进 docs/agents/implementation-notes.md，不可逆的设计决定写进 docs/adr/。')
  console.error('Delete the comments listed above. Record reasons worth keeping in docs/agents/implementation-notes.md, or in docs/adr/ for irreversible design decisions.')
  process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main()
