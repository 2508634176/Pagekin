import { ignoreFailureSync } from '../../src/shared/ignore-failure'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { titleIsOwnChapterNumber } from '../../src/shared/chapter-number-title'
import { shortenTitleForFileName } from '../../src/shared/chapter-title-limit'
import { stripLeadingDuplicateChapterHeading } from '../../src/shared/manuscript-heading-dedup'
import { retryWhileWindowsFileBusy } from '../utils/windows-file-busy-retry'

const WINDOWS_ILLEGAL_FILE_NAME_CHARS = /[<>:"/\\|?*]/g
const WINDOWS_RESERVED_FILE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

function replaceWindowsControlCharacters(value: string): string {
  return Array.from(value, (character) => {
    const codePoint = character.codePointAt(0)
    return codePoint !== undefined && codePoint <= 0x1f ? '_' : character
  }).join('')
}

export interface ManuscriptTargetInput {
  projectRoot: string
  chapterNumber: number
  chapterTitle: string
  finalizationId: string
  reserved: ReadonlySet<string>
}

export interface ManuscriptTarget {
  fileName: string
  absolutePath: string
}

export interface ManuscriptChapter {
  chapterNumber: number
  chapterTitle: string
  content: string
}

export interface PublishManuscriptInput extends ManuscriptChapter {
  projectRoot: string
  targetFileName: string
}

function sanitizeWindowsFileNamePart(value: string): string {
  const normalized = replaceWindowsControlCharacters(
    value.replace(WINDOWS_ILLEGAL_FILE_NAME_CHARS, '_'),
  )
    .trim()
    .replace(/[. ]+$/g, '')
  if (!normalized) return ''
  return WINDOWS_RESERVED_FILE_NAME.test(normalized)
    ? `${normalized}_`
    : normalized
}

function headerTitle(chapterNumber: number, chapterTitle: string): string {
  return titleIsOwnChapterNumber(chapterNumber, chapterTitle)
    ? ''
    : chapterTitle.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()
}

function chapterHeading(chapterNumber: number, title: string): string {
  return title ? `第${chapterNumber}章 ${title}` : `第${chapterNumber}章`
}

function manuscriptFileName(chapterNumber: number, chapterTitle: string): string {
  const title = sanitizeWindowsFileNamePart(headerTitle(chapterNumber, chapterTitle))
  const shortened = shortenTitleForFileName(chapterNumber, title).replace(/[. ]+$/u, '')
  return `${chapterHeading(chapterNumber, shortened)}.txt`
}

function containedDirectChild(projectRoot: string, fileName: string): ManuscriptTarget {
  const root = path.resolve(projectRoot)
  const absolutePath = path.resolve(root, fileName)
  if (path.dirname(absolutePath) !== root || path.basename(absolutePath) !== fileName) {
    throw new Error('MANUSCRIPT_TARGET_OUTSIDE_PROJECT')
  }
  return { fileName, absolutePath }
}

export function resolveManuscriptTarget(input: ManuscriptTargetInput): ManuscriptTarget {
  if (!Number.isInteger(input.chapterNumber) || input.chapterNumber < 1) {
    throw new Error('MANUSCRIPT_CHAPTER_NUMBER_INVALID')
  }
  const preferred = manuscriptFileName(input.chapterNumber, input.chapterTitle)
  const taken = (target: ManuscriptTarget) => fs.existsSync(target.absolutePath)
    || input.reserved.has(target.fileName.toLowerCase())
  const first = containedDirectChild(input.projectRoot, preferred)
  if (!taken(first)) return first

  const parsed = path.parse(preferred)
  const collisionMarker = sanitizeWindowsFileNamePart(input.finalizationId).slice(0, 12) || 'finalized'
  for (let index = 1; index < 1000; index += 1) {
    const suffix = index === 1 ? ` (${collisionMarker})` : ` (${collisionMarker}-${index})`
    const candidate = containedDirectChild(input.projectRoot, `${parsed.name}${suffix}${parsed.ext}`)
    if (!taken(candidate)) return candidate
  }
  throw new Error('MANUSCRIPT_TARGET_COLLISIONS')
}

function resolveStoredManuscriptTarget(projectRoot: string, targetFileName: string): ManuscriptTarget {
  if (!targetFileName || targetFileName !== path.basename(targetFileName)) {
    throw new Error('MANUSCRIPT_STORED_TARGET_INVALID')
  }
  return containedDirectChild(projectRoot, targetFileName)
}

export function republishTarget(input: PublishManuscriptInput & Pick<ManuscriptTargetInput, 'finalizationId' | 'reserved'>): string {
  let stored: ManuscriptTarget
  try { stored = resolveStoredManuscriptTarget(input.projectRoot, input.targetFileName) }
  catch { return resolveManuscriptTarget(input).fileName }
  if (input.reserved.has(stored.fileName.toLowerCase())) return resolveManuscriptTarget(input).fileName
  if (!fs.existsSync(stored.absolutePath)) return stored.fileName
  const matches = ignoreFailureSync(`Failed to read manuscript target ${stored.absolutePath}`, () =>
    fs.statSync(stored.absolutePath).isFile() && writtenManuscripts(input).includes(fs.readFileSync(stored.absolutePath, 'utf8')))
  if (matches) return stored.fileName
  return resolveManuscriptTarget(input).fileName
}

export function writtenManuscripts({ chapterNumber, chapterTitle, content }: ManuscriptChapter): [current: string, ...earlier: string[]] {
  const currentTitle = headerTitle(chapterNumber, chapterTitle)
  const earlierTitle = sanitizeWindowsFileNamePart(chapterTitle)
  const dedupedBody = stripLeadingDuplicateChapterHeading({ chapterNumber, chapterTitle, content })
  const legacyBody = content.replace(/^#+ .*\r?\n*/u, '')
  const current = `${chapterHeading(chapterNumber, currentTitle)}\n\n${dedupedBody}`
  const legacyForms = [
    `${chapterHeading(chapterNumber, currentTitle)}\n\n${legacyBody}`,
    `${chapterHeading(chapterNumber, earlierTitle)}\n\n${legacyBody}`,
  ].filter((form, index, forms) => form !== current && forms.indexOf(form) === index)
  return [current, ...legacyForms]
}

export async function publishManuscript(input: PublishManuscriptInput): Promise<void> {
  const target = resolveStoredManuscriptTarget(input.projectRoot, input.targetFileName)
  const written = writtenManuscripts(input)
  if (fs.existsSync(target.absolutePath)) {
    if (written.includes(fs.readFileSync(target.absolutePath, 'utf8'))) return
    throw new Error('MANUSCRIPT_TARGET_CONFLICT')
  }

  const temporary = containedDirectChild(input.projectRoot, `.manuscript-${randomUUID()}.tmp`)
  try {
    fs.writeFileSync(temporary.absolutePath, written[0], { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(temporary.absolutePath, target.absolutePath)
  } finally {
    if (fs.existsSync(temporary.absolutePath)) {
      fs.unlinkSync(temporary.absolutePath)
    }
  }
}

export async function removePublishedManuscript(
  projectRoot: string,
  targetFileName: string,
): Promise<void> {
  const target = resolveStoredManuscriptTarget(projectRoot, targetFileName)
  if (!fs.existsSync(target.absolutePath)) return
  fs.unlinkSync(target.absolutePath)
}

export function removeManuscriptIfUnchanged(
  projectRoot: string,
  targetFileName: string,
  published: readonly string[],
): 'removed' | 'missing' | 'changed' {
  const target = resolveStoredManuscriptTarget(projectRoot, targetFileName)
  try {
    return retryWhileWindowsFileBusy(() => {
      if (!fs.lstatSync(target.absolutePath).isFile()) return 'changed'
      if (!published.includes(fs.readFileSync(target.absolutePath, 'utf8'))) return 'changed'
      fs.unlinkSync(target.absolutePath)
      return 'removed'
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw error
  }
}

export const manuscriptPublisher = {
  publish: publishManuscript,
  remove: removePublishedManuscript,
}
