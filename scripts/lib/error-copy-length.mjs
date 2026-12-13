import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

export const ERROR_COPY_LIMIT = 30
export const ERROR_COPY_BASELINE_PATH = 'scripts/error-copy-length-baseline.json'
const CATALOG_PATH = 'src/i18n/messages/zh-CN.ts'

const chineseArguments = new Map([
  ['note', [0]], ['t', [0]], ['text', [0]], ['projectText', [0]], ['uiText', [0, 1]],
  ['localize', [1]], ['mainText', [1]], ['selectCopy', [1]], ['workflowUiText', [1]], ['localeText', [1]], ['textForLocale', [1]],
  ['workflowMainProcessError', [2]],
])
const alwaysErrorCopy = new Set(['note', 'workflowMainProcessError'])
const errorCalls = new Set(['alertError', 'toast.error', 'toast.warning'])
const errorSetter = /^set\w*(?:Error|Warning|Failure|Reason)$/u
const errorProperty = /^(?:error|warning|failure|\w+(?:Error|Warning|Failure))$/u
const errorTones = new Set(['error', 'danger', 'warn', 'warning'])
const han = /\p{Script=Han}/u
const testOrDeclarationFile = /\.(?:test|spec)\.tsx?$|\.browser\.tsx?$|\.stories\.tsx?$|\.d\.ts$/u

export function errorCopyLength(copy) {
  return [...copy.replace(/\$?\{[^{}]*\}/gu, 'x')].length
}

const literalText = node => ts.isTemplateExpression(node)
  ? node.head.text + node.templateSpans.map(span => `{x}${span.literal.text}`).join('')
  : node.text

function copiesIn(node) {
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return [literalText(node)]
  if (ts.isParenthesizedExpression(node)) return copiesIn(node.expression)
  if (ts.isConditionalExpression(node)) return [...copiesIn(node.whenTrue), ...copiesIn(node.whenFalse)]
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const rights = copiesIn(node.right)
    return copiesIn(node.left).flatMap(left => rights.map(right => left + right))
  }
  return ['{x}']
}

function attribute(element, name) {
  return element.attributes.properties.find(property => ts.isJsxAttribute(property) && property.name.getText() === name)?.initializer
}

function possibleValues(value) {
  if (!value) return []
  return copiesIn(ts.isJsxExpression(value) && value.expression ? value.expression : value)
}

function showsError(element) {
  return possibleValues(attribute(element, 'role')).includes('alert')
    || /var\(--danger\)|\bstage-set-error\b/u.test(attribute(element, 'className')?.getText() ?? '')
    || possibleValues(attribute(element, 'tone')).some(tone => errorTones.has(tone))
}

function insideErrorDisplay(node) {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isJsxElement(parent) && showsError(parent.openingElement)) return true
    if (ts.isJsxOpeningLikeElement(parent) && showsError(parent)) return true
    if (ts.isNewExpression(parent) && /Error$/u.test(parent.expression.getText())) return true
    if (ts.isCallExpression(parent)) {
      const name = parent.expression.getText()
      if (errorCalls.has(name) || errorSetter.test(name)) return true
      if ((name === 'addLog' || name.endsWith('.addLog')) && parent.arguments[0]?.getText().replace(/["']/gu, '') === 'error') return true
    }
    if (ts.isPropertyAssignment(parent) && parent.initializer === child && errorProperty.test(parent.name.getText())) return true
    if (ts.isObjectLiteralExpression(parent) && parent.properties.some(property => ts.isPropertyAssignment(property)
      && ['type', 'tone'].includes(property.name.getText()) && errorTones.has(property.initializer.getText().replace(/["']/gu, '')))) return true
    if (ts.isFunctionLike(parent) && !ts.isArrowFunction(parent)) return false
  }
  return false
}

function sourceFilesIn(directory) {
  if (!fs.existsSync(directory)) return []
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFilesIn(target)
    return /\.tsx?$/u.test(entry.name) && !testOrDeclarationFile.test(entry.name) ? [target] : []
  })
}

function parse(root, relative) {
  return ts.createSourceFile(relative, fs.readFileSync(path.join(root, relative), 'utf8'), ts.ScriptTarget.Latest, true,
    relative.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

const lineOf = (sourceFile, node) => sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1

function collectCatalogCopy(root) {
  if (!fs.existsSync(path.join(root, CATALOG_PATH))) return []
  const sourceFile = parse(root, CATALOG_PATH)
  const found = []
  const visit = node => {
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && node.name.text.startsWith('error.')) {
      for (const copy of copiesIn(node.initializer)) found.push({ file: CATALOG_PATH, line: lineOf(sourceFile, node), key: node.name.text, copy })
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return found
}

function collectInlineCopy(root) {
  return ['src', 'electron'].flatMap(directory => sourceFilesIn(path.join(root, directory))).flatMap(target => {
    const file = path.relative(root, target).replaceAll('\\', '/')
    const sourceFile = parse(root, file)
    const found = []
    const visit = node => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sourceFile)
        const name = callee.endsWith('.text') ? 'text' : callee
        if (chineseArguments.has(name) && (alwaysErrorCopy.has(name) || insideErrorDisplay(node))) {
          const chinese = chineseArguments.get(name).map(index => node.arguments[index]).filter(Boolean).map(copiesIn)
            .find(copies => copies.some(copy => han.test(copy))) ?? []
          for (const copy of chinese) if (han.test(copy)) found.push({ file, line: lineOf(sourceFile, node), copy })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
    return found
  })
}

export function collectLongErrorCopy(root) {
  return [...collectCatalogCopy(root), ...collectInlineCopy(root)]
    .map(site => ({ ...site, length: errorCopyLength(site.copy) }))
    .filter(site => site.length > ERROR_COPY_LIMIT)
}

function summarize(sites) {
  const catalog = {}
  const inline = {}
  for (const { key, file, length } of sites) {
    if (key) catalog[key] = Math.max(catalog[key] ?? 0, length)
    else inline[file] = (inline[file] ?? 0) + 1
  }
  return { catalog, inline }
}

function readBaseline(root) {
  const file = path.join(root, ERROR_COPY_BASELINE_PATH)
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { catalog: {}, inline: {} }
}

export function errorCopyViolations(root, sites = collectLongErrorCopy(root)) {
  const current = summarize(sites)
  const allowed = readBaseline(root)
  const tooLong = sites.filter(({ key, file, length }) => key ? length > (allowed.catalog[key] ?? 0) : current.inline[file] > (allowed.inline[file] ?? 0))
    .map(({ key, file, line, length, copy }) => `${file}:${line} [error-copy-too-long] ${key ? `${key} ` : ''}${length} 字：${copy.replace(/\s+/gu, ' ')}`)
  const stale = ['catalog', 'inline'].flatMap(kind => Object.entries(allowed[kind])
    .filter(([name, count]) => (current[kind][name] ?? 0) < count)
    .map(([name, count]) => `${ERROR_COPY_BASELINE_PATH} [error-copy-baseline-stale] ${name}（${count} → ${current[kind][name] ?? 0}）`))
  return [...tooLong, ...stale]
}

export function writeErrorCopyBaseline(root) {
  const sites = collectLongErrorCopy(root)
  const growing = errorCopyViolations(root, sites).filter(violation => violation.includes('[error-copy-too-long]'))
  const target = path.join(root, ERROR_COPY_BASELINE_PATH)
  if (growing.length > 0 && fs.existsSync(target)) return growing
  const { catalog, inline } = summarize(sites)
  const sorted = counts => Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a < b ? -1 : 1))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, `${JSON.stringify({
    description: `中文超过 ${ERROR_COPY_LIMIT} 字的现有报错（#1271）。catalog 按键记字数，inline 按文件记条数，只减不增；改短后跑 node scripts/check-i18n-coverage.mjs --update-baseline。`,
    catalog: sorted(catalog),
    inline: sorted(inline),
  }, null, 2)}\n`)
  return []
}
