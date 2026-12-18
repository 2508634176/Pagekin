import { selectCopy } from '../i18n/core'
import type { InterfaceLocale } from '../i18n/types'
import { assertMateriallyCompleteRevision } from '../services/workflows/commands/refinement-completeness'
import type { HumanConfirmedReviewSnapshot } from './human-confirmed-review'
import { pluralEn } from './plural-en'
import { isNoopRevision } from './review-cycle'
import { parseReviewJson } from './review-generation-report'

export type ParagraphRevisionErrorCode =
  | 'INVALID_JSON'
  | 'INVALID_SHAPE'
  | 'INVALID_OP'
  | 'INVALID_PARAGRAPH'
  | 'EMPTY_TEXT'
  | 'DELETE_HAS_TEXT'
  | 'CONFLICTING_EDITS'
  | 'INVALID_FOR'
  | 'INVALID_SKIPPED'
  | 'AUTHOR_NOTE_SKIPPED'
  | 'CONTRADICTORY_SKIP'
  | 'EMPTY_RESULT'
  | 'NOOP_UNCOVERED'

export class ParagraphRevisionError extends Error {
  constructor(
    readonly code: ParagraphRevisionErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'ParagraphRevisionError'
  }
}

export interface IndexedParagraph {
  readonly index: number
  readonly start: number
  readonly end: number
  readonly raw: string
}

export interface ParagraphDocument {
  readonly source: string
  readonly mode: 'blank-line' | 'single-line'
  readonly lineEnding: '\r\n' | '\n'
  readonly defaultSeparator: string
  readonly leading: string
  readonly trailing: string
  readonly paragraphs: readonly IndexedParagraph[]
  readonly separators: readonly string[]
}

export interface AppliedReviewNote {
  readonly id: number
  readonly itemIndex: number
  readonly origin: 'ai' | 'author'
  readonly category: string
  readonly description: string
  readonly quote?: string
}

export type ParagraphEditOp = 'replace' | 'insert_after' | 'delete'

export interface ParagraphRevisionEdit {
  readonly p: number
  readonly op: ParagraphEditOp
  readonly text?: string
  readonly for?: readonly number[]
  readonly linked?: boolean
}

export interface ParagraphRevisionSkip {
  readonly id: number
  readonly reason: string
}

export interface ParagraphRevisionPatch {
  readonly edits: readonly ParagraphRevisionEdit[]
  readonly skipped: readonly ParagraphRevisionSkip[]
}

export interface RevisionSkippedNote {
  readonly id: number
  readonly itemIndex: number
  readonly category: string
  readonly description: string
  readonly quote?: string
  readonly reason: string
}

export type ParagraphRevisionResult =
  | {
      readonly kind: 'patched'
      readonly content: string
      readonly appliedEditCount: number
      readonly skipped: readonly ParagraphRevisionSkip[]
    }
  | {
      readonly kind: 'all-skipped'
      readonly content: string
      readonly appliedEditCount: 0
      readonly skipped: readonly ParagraphRevisionSkip[]
    }

interface LineSpan {
  readonly start: number
  readonly end: number
  readonly blank: boolean
}

function scanLines(source: string): LineSpan[] {
  const lines: LineSpan[] = []
  let start = 0
  for (let i = 0; i <= source.length; i++) {
    const ch = source.charCodeAt(i)
    if (i === source.length || ch === 10 || ch === 13) {
      const end = i
      lines.push({ start, end, blank: source.slice(start, end).trim().length === 0 })
      if (ch === 13 && source.charCodeAt(i + 1) === 10) i += 1
      start = i + 1
    }
  }
  return lines
}

export function indexParagraphs(source: string): ParagraphDocument {
  const lineEnding: '\r\n' | '\n' = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = scanLines(source)
  const blocks: Array<{ start: number; end: number; lines: LineSpan[] }> = []
  let current: LineSpan[] = []
  for (const line of lines) {
    if (line.blank) {
      if (current.length > 0) {
        blocks.push({ start: current[0]!.start, end: current.at(-1)!.end, lines: current })
        current = []
      }
    } else {
      current.push(line)
    }
  }
  if (current.length > 0) {
    blocks.push({ start: current[0]!.start, end: current.at(-1)!.end, lines: current })
  }

  const singleLineFallback = blocks.length === 1 && blocks[0]!.lines.length >= 2
  const mode: 'blank-line' | 'single-line' = singleLineFallback ? 'single-line' : 'blank-line'
  const spans = singleLineFallback ? blocks[0]!.lines : blocks
  const paragraphs: IndexedParagraph[] = spans.map((span, index) => ({
    index: index + 1,
    start: span.start,
    end: span.end,
    raw: source.slice(span.start, span.end),
  }))
  const leading = paragraphs.length > 0 ? source.slice(0, paragraphs[0]!.start) : source
  const trailing = paragraphs.length > 0 ? source.slice(paragraphs.at(-1)!.end) : ''
  const separators: string[] = []
  for (let i = 0; i < paragraphs.length - 1; i++) {
    separators.push(source.slice(paragraphs[i]!.end, paragraphs[i + 1]!.start))
  }
  return {
    source,
    mode,
    lineEnding,
    defaultSeparator: mode === 'single-line' ? lineEnding : `${lineEnding}${lineEnding}`,
    leading,
    trailing,
    paragraphs,
    separators,
  }
}

export function formatNumberedParagraphs(doc: ParagraphDocument): string {
  return doc.paragraphs.map(paragraph => `[${paragraph.index}] ${paragraph.raw}`).join(doc.defaultSeparator)
}

export function appliedReviewNotes(snapshot: HumanConfirmedReviewSnapshot): AppliedReviewNote[] {
  const notes: AppliedReviewNote[] = []
  for (const [itemIndex, item] of snapshot.items.entries()) {
    if (item.decision !== 'apply') continue
    notes.push({
      id: notes.length + 1,
      itemIndex,
      origin: item.origin,
      category: item.category,
      description: item.description,
      ...(item.quote?.trim() ? { quote: item.quote } : {}),
    })
  }
  return notes
}

export function resolveSkippedNotes(
  appliedNotes: readonly AppliedReviewNote[],
  skipped: readonly ParagraphRevisionSkip[],
): RevisionSkippedNote[] {
  return skipped.flatMap(entry => {
    const matched = appliedNotes[entry.id - 1]
    if (!matched) return []
    return [{
      id: entry.id,
      itemIndex: matched.itemIndex,
      category: matched.category,
      description: matched.description,
      ...(matched.quote ? { quote: matched.quote } : {}),
      reason: entry.reason,
    }]
  })
}

const ROOT_KEYS = new Set(['edits', 'skipped'])
const EDIT_KEYS = new Set(['p', 'op', 'text', 'for', 'linked'])
const SKIP_KEYS = new Set(['id', 'reason'])
const EDIT_OPS = new Set<ParagraphEditOp>(['replace', 'insert_after', 'delete'])

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function normalizeEditText(
  rawText: string,
  op: 'replace' | 'insert_after',
  p: number,
  doc: ParagraphDocument,
): string {
  let normalized = rawText.replace(/\r\n/g, '\n').trim()
  if (op === 'replace') {
    const original = doc.paragraphs[p - 1]!.raw
    const prefix = `[${p}]`
    if (!original.startsWith(prefix)) {
      normalized = normalized.replace(new RegExp(`^\\[${p}\\][ \\t]*`), '').trim()
    }
  }
  if (!normalized) {
    throw new ParagraphRevisionError('EMPTY_TEXT', `Edit text for paragraph ${p} is empty`)
  }
  const withCollapsedBlanks = normalized.replace(/\n[ \t]*\n+/g, '\n\n')
  if (doc.mode === 'single-line') {
    return withCollapsedBlanks.replace(/\n\n/g, '\n').replace(/\n/g, doc.lineEnding)
  }
  return withCollapsedBlanks.replace(/\n/g, doc.lineEnding)
}

export function parseParagraphRevisionPatch(
  rawOutput: string,
  doc: ParagraphDocument,
  appliedNotesCount: number,
): ParagraphRevisionPatch {
  let parsed: unknown
  try {
    parsed = parseReviewJson(rawOutput)
  } catch (error) {
    throw new ParagraphRevisionError('INVALID_JSON', 'Paragraph revision output is not valid JSON', { cause: error })
  }
  const root = asRecord(parsed)
  if (!root || Object.keys(root).some(key => !ROOT_KEYS.has(key)) || !Array.isArray(root.edits)) {
    throw new ParagraphRevisionError('INVALID_SHAPE', 'Paragraph revision root must contain edits array and optional skipped array')
  }
  if (root.skipped !== undefined && !Array.isArray(root.skipped)) {
    throw new ParagraphRevisionError('INVALID_SHAPE', 'Paragraph revision skipped field must be an array')
  }

  const maxParagraph = doc.paragraphs.length
  const replaced = new Set<number>()
  const deleted = new Set<number>()
  const insertedAfter = new Set<number>()
  const edits: ParagraphRevisionEdit[] = []

  for (const item of root.edits) {
    const edit = asRecord(item)
    if (!edit || Object.keys(edit).some(key => !EDIT_KEYS.has(key))) {
      throw new ParagraphRevisionError('INVALID_SHAPE', 'Paragraph revision edit contains invalid keys')
    }
    if (typeof edit.op !== 'string' || !EDIT_OPS.has(edit.op as ParagraphEditOp)) {
      throw new ParagraphRevisionError('INVALID_OP', `Unsupported paragraph edit op: ${String(edit.op)}`)
    }
    const op = edit.op as ParagraphEditOp
    if (typeof edit.p !== 'number' || !Number.isSafeInteger(edit.p)) {
      throw new ParagraphRevisionError('INVALID_PARAGRAPH', 'Paragraph index must be a safe integer')
    }
    const minP = op === 'insert_after' ? 0 : 1
    if (edit.p < minP || edit.p > maxParagraph) {
      throw new ParagraphRevisionError('INVALID_PARAGRAPH', `Paragraph index ${edit.p} is out of range ${minP}..${maxParagraph}`)
    }

    let noteIds: number[] | undefined
    if (edit.for !== undefined) {
      if (!Array.isArray(edit.for)) {
        throw new ParagraphRevisionError('INVALID_FOR', 'Edit for field must be an array')
      }
      noteIds = []
      for (const noteId of edit.for) {
        if (typeof noteId !== 'number' || !Number.isSafeInteger(noteId) || noteId < 1 || noteId > appliedNotesCount) {
          throw new ParagraphRevisionError('INVALID_FOR', `Edit for note id ${String(noteId)} is out of range`)
        }
        noteIds.push(noteId)
      }
    }

    if (edit.linked !== undefined && typeof edit.linked !== 'boolean') {
      throw new ParagraphRevisionError('INVALID_SHAPE', 'Edit linked field must be a boolean')
    }

    let normalizedText: string | undefined
    if (op === 'delete') {
      if (edit.text !== undefined && (typeof edit.text !== 'string' || edit.text.trim().length > 0)) {
        throw new ParagraphRevisionError('DELETE_HAS_TEXT', `Delete edit for paragraph ${edit.p} must not carry text`)
      }
      if (deleted.has(edit.p) || replaced.has(edit.p) || insertedAfter.has(edit.p)) {
        throw new ParagraphRevisionError('CONFLICTING_EDITS', `Conflicting delete edit on paragraph ${edit.p}`)
      }
      deleted.add(edit.p)
    } else {
      if (typeof edit.text !== 'string') {
        throw new ParagraphRevisionError('EMPTY_TEXT', `Edit for paragraph ${edit.p} requires text`)
      }
      normalizedText = normalizeEditText(edit.text, op, edit.p, doc)
      if (op === 'replace') {
        if (replaced.has(edit.p) || deleted.has(edit.p)) {
          throw new ParagraphRevisionError('CONFLICTING_EDITS', `Conflicting replace edit on paragraph ${edit.p}`)
        }
        replaced.add(edit.p)
      } else {
        if (deleted.has(edit.p)) {
          throw new ParagraphRevisionError('CONFLICTING_EDITS', `Cannot insert_after deleted paragraph ${edit.p}`)
        }
        insertedAfter.add(edit.p)
      }
    }

    edits.push({
      p: edit.p,
      op,
      ...(normalizedText !== undefined ? { text: normalizedText } : {}),
      ...(noteIds !== undefined ? { for: noteIds } : {}),
      ...(edit.linked !== undefined ? { linked: edit.linked } : {}),
    })
  }

  const seenSkipped = new Set<number>()
  const skipped: ParagraphRevisionSkip[] = []
  for (const item of root.skipped ?? []) {
    const entry = asRecord(item)
    if (!entry || Object.keys(entry).some(key => !SKIP_KEYS.has(key))) {
      throw new ParagraphRevisionError('INVALID_SKIPPED', 'Skipped entry contains invalid keys')
    }
    if (typeof entry.id !== 'number' || !Number.isSafeInteger(entry.id) || entry.id < 1 || entry.id > appliedNotesCount || seenSkipped.has(entry.id)) {
      throw new ParagraphRevisionError('INVALID_SKIPPED', `Invalid or duplicate skipped note id: ${String(entry.id)}`)
    }
    if (typeof entry.reason !== 'string' || !entry.reason.trim()) {
      throw new ParagraphRevisionError('INVALID_SKIPPED', `Skipped note ${entry.id} requires a non-empty reason`)
    }
    seenSkipped.add(entry.id)
    skipped.push({ id: entry.id, reason: entry.reason.trim() })
  }

  return { edits, skipped }
}

export function buildParagraphRevision(input: {
  source: string
  rawOutput: string
  appliedNotesCount: number
  appliedNotes?: readonly Pick<AppliedReviewNote, 'id' | 'origin'>[]
  authorGuidance?: string
  wordsPerChapter: number
  uiLocale: InterfaceLocale
}): ParagraphRevisionResult {
  const doc = indexParagraphs(input.source)
  const patch = parseParagraphRevisionPatch(input.rawOutput, doc, input.appliedNotesCount)
  const authorNoteIds = new Set(
    (input.appliedNotes ?? []).filter(item => item.origin === 'author').map(item => item.id),
  )
  for (const skip of patch.skipped) {
    if (authorNoteIds.has(skip.id)) {
      throw new ParagraphRevisionError('AUTHOR_NOTE_SKIPPED', `Author note ${skip.id} cannot be placed in skipped`)
    }
  }

  const slots = doc.paragraphs.map(paragraph => ({
    text: paragraph.raw,
    deleted: false,
  }))
  const insertions: string[][] = Array.from({ length: doc.paragraphs.length + 1 }, () => [])
  let appliedEditCount = 0
  const effectiveForIds = new Set<number>()

  for (const edit of patch.edits) {
    let effective = false
    if (edit.op === 'replace') {
      const slot = slots[edit.p - 1]!
      if (edit.text! !== slot.text) {
        slot.text = edit.text!
        effective = true
      }
    } else if (edit.op === 'delete') {
      slots[edit.p - 1]!.deleted = true
      effective = true
    } else {
      insertions[edit.p]!.push(edit.text!)
      effective = true
    }
    if (effective) {
      appliedEditCount += 1
      for (const noteId of edit.for ?? []) effectiveForIds.add(noteId)
    }
  }

  for (const skip of patch.skipped) {
    if (effectiveForIds.has(skip.id)) {
      throw new ParagraphRevisionError('CONTRADICTORY_SKIP', `Note ${skip.id} appears in both applied edits and skipped`)
    }
  }

  const emitted: Array<{ text: string; originalIndex: number | null }> = []
  for (const text of insertions[0]!) emitted.push({ text, originalIndex: null })
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]!
    if (!slot.deleted) emitted.push({ text: slot.text, originalIndex: i })
    for (const text of insertions[i + 1]!) emitted.push({ text, originalIndex: null })
  }

  if (emitted.length === 0) {
    throw new ParagraphRevisionError('EMPTY_RESULT', 'Paragraph revision deleted every paragraph')
  }

  let content = doc.leading + emitted[0]!.text
  for (let i = 1; i < emitted.length; i++) {
    const prev = emitted[i - 1]!
    const curr = emitted[i]!
    const separator = prev.originalIndex !== null && curr.originalIndex !== null && curr.originalIndex === prev.originalIndex + 1
      ? doc.separators[prev.originalIndex]!
      : doc.defaultSeparator
    content += separator + curr.text
  }
  content += doc.trailing

  if (appliedEditCount === 0) {
    const hasAuthorGuidance = Boolean(input.authorGuidance?.trim())
    if (!hasAuthorGuidance && input.appliedNotesCount > 0 && patch.skipped.length === input.appliedNotesCount) {
      return {
        kind: 'all-skipped',
        content: input.source,
        appliedEditCount: 0,
        skipped: patch.skipped,
      }
    }
    throw new ParagraphRevisionError('NOOP_UNCOVERED', 'Paragraph revision produced no edits without skipping all notes')
  }

  if (isNoopRevision(input.source, content)) {
    throw new ParagraphRevisionError('NOOP_UNCOVERED', 'Paragraph revision produced no visible text changes')
  }

  assertMateriallyCompleteRevision(input.source, content, input.wordsPerChapter, input.uiLocale)
  return {
    kind: 'patched',
    content,
    appliedEditCount,
    skipped: patch.skipped,
  }
}

export function formatAllSkippedSummary(
  skippedNotes: readonly RevisionSkippedNote[],
  locale: InterfaceLocale,
): string {
  const heading = selectCopy(
    locale,
    '核对设定与原文后，以下意见均未修改正文：',
    'After checking the settings and manuscript, none of the selected notes were applied:',
    '設定と本文を確認した結果、次の指摘はいずれも本文を修正しませんでした：',
  )
  const lines = skippedNotes.map((item, index) => selectCopy(
    locale,
    `${index + 1}. 【${item.category}】${item.description}\n   理由：${item.reason}`,
    `${index + 1}. [${item.category}] ${item.description}\n   Reason: ${item.reason}`,
    `${index + 1}. 【${item.category}】${item.description}\n   理由：${item.reason}`,
  ))
  return [heading, ...lines].join('\n\n')
}

export function formatParagraphPatchDigest(input: {
  source: string
  rawOutput: string
  snapshot: HumanConfirmedReviewSnapshot | undefined
  wordsPerChapter: number
  locale: InterfaceLocale
}): { display: string; assembledText: string; parsed: boolean; allSkipped: boolean } {
  const notes = input.snapshot ? appliedReviewNotes(input.snapshot) : []
  try {
    const result = buildParagraphRevision({
      source: input.source,
      rawOutput: input.rawOutput,
      appliedNotesCount: notes.length,
      appliedNotes: notes,
      authorGuidance: input.snapshot?.authorGuidance,
      wordsPerChapter: input.wordsPerChapter,
      uiLocale: input.locale,
    })
    const skippedNotes = resolveSkippedNotes(notes, result.skipped)
    if (result.kind === 'all-skipped') {
      return {
        display: formatAllSkippedSummary(skippedNotes, input.locale),
        assembledText: formatAllSkippedSummary(skippedNotes, input.locale),
        parsed: true,
        allSkipped: true,
      }
    }
    const editedPart = selectCopy(
      input.locale,
      `已修改 ${result.appliedEditCount} 处`,
      `Revised ${result.appliedEditCount} ${pluralEn(result.appliedEditCount, 'place')}`,
      `${result.appliedEditCount} か所を修正`,
    )
    const skippedPart = skippedNotes.length > 0
      ? selectCopy(
          input.locale,
          `，未改 ${skippedNotes.length} 条意见`,
          `, ${skippedNotes.length} ${pluralEn(skippedNotes.length, 'note')} skipped`,
          `、未修正 ${skippedNotes.length} 件`,
        )
      : ''
    const summaryLines = skippedNotes.slice(0, 2).map(item => selectCopy(
      input.locale,
      `未改 · ${item.category}：${item.reason}`,
      `Skipped · ${item.category}: ${item.reason}`,
      `未修正 · ${item.category}：${item.reason}`,
    ))
    return {
      display: [`${editedPart}${skippedPart}`, ...summaryLines].join('\n'),
      assembledText: result.content,
      parsed: true,
      allSkipped: false,
    }
  } catch {
    return {
      display: selectCopy(
        input.locale,
        '这是按段修稿的结构化结果，未能整理成摘要；复制可得到原文。',
        'This is a structured paragraph-revision result that could not be summarized. Copy it to get the original output.',
        '段落単位の改稿データですが要約できませんでした。コピーすると元の出力を取得できます。',
      ),
      assembledText: input.rawOutput,
      parsed: false,
      allSkipped: false,
    }
  }
}
