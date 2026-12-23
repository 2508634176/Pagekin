import type { WritingLanguage } from './writing-language'

export const WRITING_SKILL_STAGES = ['planning', 'drafting', 'review', 'refinement'] as const
export type WritingSkillStage = typeof WRITING_SKILL_STAGES[number]
export type WritingSkillLanguage = WritingLanguage | 'bilingual'
export type WritingSkillSource = 'builtin' | 'user' | 'project'
export type WritingSkillCompatibilityReason =
  | 'relative-reference'
  | 'script-dependency'
  | 'hook-dependency'
  | 'subagent-dependency'
  | 'tool-dependency'
  | 'content-too-large'
  | 'bundle-damaged'
  | 'invalid-directory-name'
  | 'language-mismatch'

export interface WritingSkillMetadata {
  name: string
  displayName?: string
  description: string
  version?: string
  language: WritingSkillLanguage
  stage?: WritingSkillStage
}

export interface WritingSkillInspection {
  metadata: WritingSkillMetadata
  content: string
  compatible: boolean
  reasons: WritingSkillCompatibilityReason[]
  suggestedStage: WritingSkillStage
  utf8Bytes: number
}

export interface WritingSkillPackageInspection extends WritingSkillInspection {
  content: string
  bundledFiles: string[]
  unbundledReferences: string[]
}

export type WritingSkillFileReader = (relativePath: string) => string | undefined

export interface LocalWritingSkillInspectOptions {
  readFile?: WritingSkillFileReader
  fallbackName?: string
}

export interface WritingSkillBundledFile {
  path: string
  content: string
}

export type InstalledWritingSkillBundle =
  | { status: 'none' }
  | { status: 'intact'; files: WritingSkillBundledFile[] }
  | { status: 'damaged' }

export interface GitHubWritingSkillLocation {
  owner: string
  repo: string
  ref?: string
  path: string
  sourceUrl: string
}

export interface RemoteWritingSkillInspection extends Omit<WritingSkillInspection, 'content'> {
  sourceUrl: string
  resolvedUrl: string
  contentSha256: string
}

export type LocalWritingSkillSourceKind = 'file' | 'folder'

export interface LocalWritingSkillInspection extends Omit<WritingSkillPackageInspection, 'content'> {
  candidateId: string
  sourceKind: LocalWritingSkillSourceKind
  sourceName: string
  contentSha256: string
  skippedFiles: string[]
}

export interface InstalledWritingSkill {
  name: string
  source: 'user'
  version?: string
  language: WritingSkillLanguage
  compatible: true
  utf8Bytes: number
}

export const MAX_WRITING_SKILL_BYTES = 64 * 1024
export const WRITING_SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const WRITING_SKILL_ID_PATTERN = /^(?:builtin|user|project):[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const WRITING_SKILL_TEXT_EXTENSIONS = ['.md', '.markdown', '.txt'] as const
export const MAX_WRITING_SKILL_BUNDLED_FILES = 16
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/

export function isValidWritingSkillDirectoryName(name: string): boolean {
  return WRITING_SKILL_NAME_PATTERN.test(name) && name !== '.' && name !== '..'
}

export function isValidWritingSkillId(skillId: string): boolean {
  return WRITING_SKILL_ID_PATTERN.test(skillId)
}

export function parseWritingSkillId(skillId: string): { source: WritingSkillSource; name: string } | null {
  if (!WRITING_SKILL_ID_PATTERN.test(skillId)) return null
  const separator = skillId.indexOf(':')
  const source = skillId.slice(0, separator) as WritingSkillSource
  const name = skillId.slice(separator + 1)
  if (!isValidWritingSkillDirectoryName(name)) return null
  return { source, name }
}

export function writingSkillSupportsLanguage(
  skillLanguage: WritingSkillLanguage,
  writingLanguage: WritingLanguage,
): boolean {
  return skillLanguage === 'bilingual' || skillLanguage === writingLanguage
}

export type LegacyFrontmatterResolution<T> =
  | { readonly status: 'matched'; readonly item: T }
  | { readonly status: 'ambiguous'; readonly matches: readonly T[] }
  | { readonly status: 'missing' }

export function resolveUniqueLegacyFrontmatterMatch<T>(
  candidates: readonly T[],
  frontmatterNameOf: (candidate: T) => string,
  targetName: string,
): LegacyFrontmatterResolution<T> {
  const matches = candidates.filter(candidate => frontmatterNameOf(candidate) === targetName)
  if (matches.length === 1) return { status: 'matched', item: matches[0] }
  if (matches.length > 1) return { status: 'ambiguous', matches }
  return { status: 'missing' }
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (
    trimmed.length >= 2
    && ((trimmed.startsWith('"') && trimmed.endsWith('"'))
      || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) return trimmed.slice(1, -1)
  return trimmed
}

function parseFrontmatter(raw: string, blockScalars: boolean): { fields: Record<string, string>; content: string } {
  const match = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/)
  if (!match) return { fields: {}, content: raw.trim() }
  const fields: Record<string, string> = {}
  const lines = match[1].split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const field = lines[index].match(/^\s*([^:#][^:]*):\s*(.*?)\s*$/)
    if (!field) continue
    const key = field[1].trim().toLowerCase()
    const blockStyle = blockScalars ? field[2].match(/^([>|])[+-]?$/)?.[1] : undefined
    if (!blockStyle) {
      fields[key] = unquote(field[2])
      continue
    }
    const block: string[] = []
    while (index + 1 < lines.length && (/^\s+\S/.test(lines[index + 1]) || !lines[index + 1].trim())) {
      block.push(lines[++index].trim())
    }
    fields[key] = blockStyle === '>'
      ? block.filter(Boolean).join(' ')
      : block.join('\n').trim()
  }
  return { fields, content: raw.slice(match[0].length).trim() }
}

const LINK_TARGET = /\]\(\s*(<?)([^)\s>]+)/g
const LINK_DEFINITION = /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(<?)([^\s>]+)/gm
const BARE_REFERENCE = /(?:^|[\s`'"(])((?:\$\{skill_dir\}[/\\])?(?:references?|assets?)[/\\][^\s`'")]+)/gim
const SKILL_DIR_REFERENCE = /\$\{skill_dir\}(?:[/\\][^\s`'")]+)?/gi

const DIRECTORY_REFERENCE = /^(?:\.\.?[/\\]|(?:references?|assets?)[/\\])|\$\{skill_dir\}/i

interface SkillReference {
  path: string
  blocking: boolean
}

function referencedPaths(text: string): SkillReference[] {
  const found: Array<SkillReference & { at: number }> = []
  for (const match of [...text.matchAll(LINK_TARGET), ...text.matchAll(LINK_DEFINITION)]) {
    const [, angled, path] = match
    if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(path)) continue
    const blocking = angled ? /\$\{skill_dir\}/i.test(path) : DIRECTORY_REFERENCE.test(path)
    found.push({ at: match.index, path, blocking })
  }
  for (const match of text.matchAll(BARE_REFERENCE)) found.push({ at: match.index, path: match[1], blocking: true })
  for (const match of text.matchAll(SKILL_DIR_REFERENCE)) found.push({ at: match.index, path: match[0], blocking: true })
  return found.sort((left, right) => left.at - right.at).map(({ path, blocking }) => ({ path, blocking }))
}

function resolveReference(reference: string, baseSegments: string[]): string | null {
  const fromRoot = /^\$\{skill_dir\}/i.test(reference)
  const cleaned = reference
    .replace(/^\$\{skill_dir\}[/\\]?/i, '')
    .match(/^[A-Za-z0-9._/\\-]*/)![0]
    .replace(/[.]+$/, '')
    .replace(/\\/g, '/')
  if (!cleaned) return null
  const segments = fromRoot ? [] : [...baseSegments]
  for (const part of cleaned.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!segments.length) return null
      segments.pop()
      continue
    }
    if (!SAFE_SEGMENT.test(part)) return null
    segments.push(part)
  }
  const resolved = segments.join('/')
  return WRITING_SKILL_TEXT_EXTENSIONS.some(extension => resolved.toLowerCase().endsWith(extension)) ? resolved : null
}

function bundleReferencedFiles(body: string, readFile: WritingSkillFileReader | undefined): {
  files: WritingSkillBundledFile[]
  blocked: boolean
  unbundled: string[]
} {
  const files: WritingSkillBundledFile[] = []
  const unbundled = new Set<string>()
  const included = new Set(['skill.md'])
  const queue = referencedPaths(body).map(reference => ({ ...reference, base: [] as string[] }))
  let blocked = false
  while (queue.length) {
    const { path: reference, blocking, base } = queue.shift()!
    const explicit = /^\.\.?[/\\]/.test(reference)
    const candidates = [...new Set([resolveReference(reference, base), explicit ? null : resolveReference(reference, [])])]
      .filter((candidate): candidate is string => candidate !== null)
    let bundled: WritingSkillBundledFile | undefined
    let alreadyIncluded = false
    for (const path of candidates) {
      if (included.has(path.toLowerCase())) {
        alreadyIncluded = true
        break
      }
      const content = readFile?.(path)
      if (content !== undefined) {
        bundled = { path, content }
        break
      }
    }
    if (alreadyIncluded) continue
    if (!bundled || files.length >= MAX_WRITING_SKILL_BUNDLED_FILES) {
      const shown = reference.replace(/[#?].*$/, '')
      if (blocking) blocked = true
      else if (shown) unbundled.add(shown)
      continue
    }
    files.push({ path: bundled.path, content: bundled.content.trim() })
    included.add(bundled.path.toLowerCase())
    const directory = bundled.path.split('/').slice(0, -1)
    queue.push(...referencedPaths(bundled.content).map(reference => ({ ...reference, base: directory })))
  }
  return { files, blocked, unbundled: [...unbundled] }
}

function normalizedLanguage(value: string | undefined): WritingSkillLanguage {
  const normalized = value?.toLowerCase()
  if (normalized === 'en-us' || normalized === 'en' || normalized === 'english') return 'en-US'
  if (normalized === 'zh-cn' || normalized === 'zh' || normalized === 'chinese') return 'zh-CN'
  return 'bilingual'
}

function normalizedStage(value: string | undefined): WritingSkillStage | undefined {
  return WRITING_SKILL_STAGES.find(stage => stage === value?.toLowerCase())
}

function suggestedStage(fields: Record<string, string>, content: string): WritingSkillStage {
  const explicit = normalizedStage(fields.stage)
  if (explicit) return explicit
  const searchable = `${fields.name ?? ''} ${fields.description ?? ''} ${content.slice(0, 1000)}`.toLowerCase()
  if (/review|critique|审稿|审阅|检查/.test(searchable)) return 'review'
  if (/refin|polish|prose|润色|修稿|改写/.test(searchable)) return 'refinement'
  if (/plan|outline|architect|规划|大纲|设定/.test(searchable)) return 'planning'
  return 'drafting'
}

function citesSkillDirectory(content: string): boolean {
  return /\]\(\s*(?:\.\.?[/\\]|(?:references?|assets?)[/\\])/i.test(content)
    || /(?:^|[\s`'"(])(?:references?|assets?)[/\\][^\s`'")]+/im.test(content)
    || /\$\{skill_dir\}/i.test(content)
}

function inspectSkill(raw: string, parsed: {
  fields: Record<string, string>
  body: string
  files: WritingSkillBundledFile[]
  relativeReference: boolean
  fallbackName?: string
}): WritingSkillInspection {
  const { fields, body: skillBody, files } = parsed
  const name = fields.name?.trim() || parsed.fallbackName || 'unnamed-writing-skill'
  const reasons = new Set<WritingSkillCompatibilityReason>()
  const content = [skillBody, ...files.map(file => `---\n\n## ${file.path}\n\n${file.content}`)].join('\n\n')
  const utf8Bytes = new TextEncoder().encode(content).byteLength
  const body = content.toLowerCase()
  const declaredCapabilities = Object.keys(fields).join(' ')

  if (new TextEncoder().encode(raw).byteLength > MAX_WRITING_SKILL_BYTES || utf8Bytes > MAX_WRITING_SKILL_BYTES) {
    reasons.add('content-too-large')
  }
  if (parsed.relativeReference) reasons.add('relative-reference')
  if (/(?:^|[\s`'"(])scripts?[/\\][^\s`'")]+/im.test(content)
    || /\b(?:run|execute)\s+(?:the\s+)?script\b/i.test(content)
    || /运行.{0,12}脚本/.test(content)) reasons.add('script-dependency')
  if (/(?:^|[\s`'"(])hooks?[/\\][^\s`'")]+/im.test(content)
    || /\b(?:install|run|execute)\s+(?:the\s+)?hook\b/i.test(content)
    || /安装.{0,12}钩子/.test(content)) reasons.add('hook-dependency')
  if (/\bsub-?agents?\b|\bdelegate\b.{0,30}\bagents?\b|子代理|子智能体/.test(body)) {
    reasons.add('subagent-dependency')
  }
  if (/\ballowed[-_ ]?tools?\b|\btools?\b|\bmcp\b|\bhooks?\b|\bscripts?\b|\bsub-?agents?\b/.test(declaredCapabilities)
    || /\b(?:use|call|invoke)\s+(?:the\s+)?[a-z0-9_-]+\s+tools?\b/i.test(content)
    || /(?:使用|调用).{0,24}工具/.test(content)) reasons.add('tool-dependency')

  const stage = suggestedStage(fields, content)
  return {
    metadata: {
      name,
      displayName: fields.display_name || fields['display-name'],
      description: fields.description || `Writing skill: ${name}`,
      version: fields.version,
      language: normalizedLanguage(fields.language),
      stage: normalizedStage(fields.stage),
    },
    content,
    compatible: reasons.size === 0,
    reasons: [...reasons],
    suggestedStage: stage,
    utf8Bytes,
  }
}

export function inspectWritingSkillMarkdown(raw: string): WritingSkillInspection {
  if (typeof raw !== 'string') throw new Error('SKILL.md content must be text')
  const { fields, content } = parseFrontmatter(raw, false)
  return inspectSkill(raw, { fields, body: content, files: [], relativeReference: citesSkillDirectory(content) })
}

export function inspectLocalWritingSkill(raw: string, options: LocalWritingSkillInspectOptions = {}): WritingSkillPackageInspection {
  if (typeof raw !== 'string') throw new Error('SKILL.md content must be text')
  const { fields, content: body } = parseFrontmatter(raw, true)
  const bundle = bundleReferencedFiles(body, options.readFile)
  return {
    ...inspectSkill(raw, { fields, body, files: bundle.files, relativeReference: bundle.blocked, fallbackName: options.fallbackName }),
    bundledFiles: bundle.files.map(file => file.path),
    unbundledReferences: bundle.unbundled,
  }
}

export function inspectInstalledWritingSkill(raw: string, bundle: InstalledWritingSkillBundle, fallbackName?: string): WritingSkillInspection {
  if (bundle.status === 'none') return inspectWritingSkillMarkdown(raw)
  if (typeof raw !== 'string') throw new Error('SKILL.md content must be text')
  const { fields, content: body } = parseFrontmatter(raw, true)
  const files = bundle.status === 'intact' ? bundle.files.map(file => ({ path: file.path, content: file.content.trim() })) : []
  const listed = new Map(files.map(file => [file.path.toLowerCase(), file.content]))
  const references = bundleReferencedFiles(body, relativePath => listed.get(relativePath.toLowerCase()))
  const inspection: WritingSkillPackageInspection = {
    ...inspectSkill(raw, { fields, body, files, relativeReference: references.blocked, fallbackName }),
    bundledFiles: files.map(file => file.path),
    unbundledReferences: references.unbundled,
  }
  return bundle.status === 'damaged'
    ? { ...inspection, compatible: false, reasons: [...inspection.reasons, 'bundle-damaged'] }
    : inspection
}

export type GitHubSkillUrlProblem = 'paste-skill' | 'not-url' | 'https-only' | 'github-only' | 'not-skill-md' | UrlPart
type UrlPart = 'owner' | 'repository' | 'branch' | 'path'
type Reject = (problem: GitHubSkillUrlProblem) => Error

function decodeUriPart(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

function safePart(value: string, part: UrlPart, reject: Reject): string {
  const decoded = decodeUriPart(value)
  if (decoded === null || !SAFE_SEGMENT.test(decoded) || decoded === '.' || decoded === '..') throw reject(part)
  return decoded
}

function safePath(parts: string[], reject: Reject): string {
  const decoded = parts.map(part => safePart(part, 'path', reject)).join('/')
  if (!decoded || !decoded.toLowerCase().endsWith('skill.md')) throw reject('not-skill-md')
  return decoded
}

export function parseGitHubWritingSkillUrl(value: string, reject: Reject): GitHubWritingSkillLocation {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw reject('not-url')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw reject('https-only')
  const parts = url.pathname.split('/').filter(Boolean)

  if (url.hostname === 'raw.githubusercontent.com') {
    if (parts.length < 4) throw reject('paste-skill')
    return {
      owner: safePart(parts[0], 'owner', reject),
      repo: safePart(parts[1].replace(/\.git$/i, ''), 'repository', reject),
      ref: safePart(parts[2], 'branch', reject),
      path: safePath(parts.slice(3), reject),
      sourceUrl: url.toString(),
    }
  }
  if (url.hostname !== 'github.com') throw reject('github-only')
  if (parts.length < 2) throw reject('paste-skill')

  const owner = safePart(parts[0], 'owner', reject)
  const repo = safePart(parts[1].replace(/\.git$/i, ''), 'repository', reject)
  if (parts.length === 2) return { owner, repo, path: 'SKILL.md', sourceUrl: url.toString() }

  const kind = parts[2]
  if ((kind !== 'tree' && kind !== 'blob') || parts.length < 4) throw reject('paste-skill')
  const ref = safePart(parts[3], 'branch', reject)
  const targetParts = parts.slice(4)
  if (kind === 'tree') targetParts.push('SKILL.md')
  return { owner, repo, ref, path: safePath(targetParts, reject), sourceUrl: url.toString() }
}
