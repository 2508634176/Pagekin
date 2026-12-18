import { selectCopy } from '../i18n/core'
import type { InterfaceLocale } from '../i18n/types'
import { assertMateriallyCompleteRevision } from './refinement-completeness'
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
  readonly authorReopened?: true
  readonly category: string
  readonly description: string
  readonly quote?: string
}

export type ParagraphEditOp = 'replace' | 'insert_after' | 'delete'

export type ParagraphRevisionEdit =
  | {
      readonly p: number
      readonly op: 'replace' | 'insert_after'
      readonly text: string
      readonly for?: readonly number[]
      readonly linked?: boolean
    }
  | {
      readonly p: number
      readonly op: 'delete'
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
        blocks.push({ start: current[0]!.start, end: current[current.length - 1]!.end, lines: current })
        current = []
      }
    } else {
      current.push(line)
    }
  }
  if (current.length > 0) {
    blocks.push({ start: current[0]!.start, end: current[current.length - 1]!.end, lines: current })
  }

  let mode: 'blank-line' | 'single-line' = 'blank-line'
  let spans: Array<{ start: number; end: number }>
  if (blocks.length === 1 && blocks[0]!.lines.length > 1) {
    mode = 'single-line'
    spans = blocks[0]!.lines.map(line => ({ start: line.start, end: line.end }))
  } else {
    spans = blocks.map(block => ({ start: block.start, end: block.end }))
  }

  const defaultSeparator = mode === 'single-line' ? lineEnding : `${lineEnding}${lineEnding}`
  if (spans.length === 0) {
    return {
      source,
      mode,
      lineEnding,
      defaultSeparator,
      leading: source,
      trailing: '',
      paragraphs: [],
      separators: [],
    }
  }

  const paragraphs: IndexedParagraph[] = spans.map((span, idx) => ({
    index: idx + 1,
    start: span.start,
    end: span.end,
    raw: source.slice(span.start, span.end),
  }))
  const separators: string[] = []
  for (let i = 0; i < spans.length - 1; i++) {
    separators.push(source.slice(spans[i]!.end, spans[i + 1]!.start))
  }

  return {
    source,
    mode,
    lineEnding,
    defaultSeparator,
    leading: source.slice(0, spans[0]!.start),
    trailing: source.slice(spans[spans.length - 1]!.end),
    paragraphs,
    separators,
  }
}

export function formatNumberedParagraphs(doc: ParagraphDocument): string {
  return doc.paragraphs.map(p => `[${p.index}] ${p.raw}`).join('\n\n')
}

export function appliedReviewNotes(snapshot: HumanConfirmedReviewSnapshot): AppliedReviewNote[] {
  const result: AppliedReviewNote[] = []
  for (let itemIndex = 0; itemIndex < snapshot.items.length; itemIndex++) {
    const item = snapshot.items[itemIndex]!
    if (item.decision !== 'apply') continue
    result.push({
      id: result.length + 1,
      itemIndex,
      origin: item.origin,
      ...(item.authorReopened ? { authorReopened: true as const } : {}),
      category: item.category,
      description: item.description,
      ...(item.quote?.trim() ? { quote: item.quote } : {}),
    })
  }
  return result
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function parseEditOp(value: unknown): ParagraphEditOp {
  if (value === 'replace' || value === 'insert_after' || value === 'delete') return value
  throw new ParagraphRevisionError('INVALID_OP', `Unsupported paragraph edit op: ${String(value)}`)
}

function stripEchoedParagraphPrefix(text: string, p: number, original: string): string {
  const prefix = `[${p}]`
  if (original.trimStart().startsWith(prefix)) return text
  const asciiSpaceQuantifier = /^[ \t]/.test(original) ? '[ \\t]?' : '[ \\t]*'
  const match = new RegExp(`^([ \\t\\u3000]*)\\[${p}\\]${asciiSpaceQuantifier}`).exec(text)
  if (!match) return text
  return `${match[1]}${text.slice(match[0].length)}`
}

function normalizeEditText(
  rawText: string,
  op: 'replace' | 'insert_after',
  p: number,
  doc: ParagraphDocument,
): string {
  const lf = rawText.replace(/\r\n?/g, '\n')
  const original = op === 'replace' ? doc.paragraphs[p - 1]!.raw : undefined
  const withoutOuterNewlines = lf.replace(/^\n+|\n+$/g, '')
  const unprefixed = original !== undefined
    ? stripEchoedParagraphPrefix(withoutOuterNewlines, p, original)
    : withoutOuterNewlines
  if (unprefixed.trim().length === 0) {
    throw new ParagraphRevisionError('EMPTY_TEXT', `Edit text for paragraph ${p} is empty`)
  }
  if (original !== undefined && unprefixed.replace(/\n/g, doc.lineEnding) === original) {
    return original
  }
  const withCollapsedBlanks = unprefixed.replace(/\n(?:[ \t]*\n)+/g, '\n\n')
  if (doc.mode === 'single-line') {
    return withCollapsedBlanks.replace(/\n\n/g, '\n').replace(/\n/g, doc.lineEnding)
  }
  return withCollapsedBlanks.replace(/\n/g, doc.lineEnding)
}

interface EditTrackers {
  readonly replaced: Set<number>
  readonly deleted: Set<number>
  readonly insertedAfter: Set<number>
}

function parseEditNoteIds(value: unknown, appliedNotesCount: number): number[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new ParagraphRevisionError('INVALID_FOR', 'Edit for field must be an array')
  }
  const noteIds: number[] = []
  for (const noteId of value) {
    if (typeof noteId !== 'number' || !Number.isSafeInteger(noteId) || noteId < 1 || noteId > appliedNotesCount) {
      throw new ParagraphRevisionError('INVALID_FOR', `Edit for note id ${String(noteId)} is out of range`)
    }
    noteIds.push(noteId)
  }
  return noteIds
}

function parseEditItem(
  item: unknown,
  doc: ParagraphDocument,
  appliedNotesCount: number,
  trackers: EditTrackers,
): ParagraphRevisionEdit {
  const edit = asRecord(item)
  if (!edit || Object.keys(edit).some(key => !EDIT_KEYS.has(key))) {
    throw new ParagraphRevisionError('INVALID_SHAPE', 'Paragraph revision edit contains invalid keys')
  }
  const op = parseEditOp(edit.op)
  if (typeof edit.p !== 'number' || !Number.isSafeInteger(edit.p)) {
    throw new ParagraphRevisionError('INVALID_PARAGRAPH', 'Paragraph index must be a safe integer')
  }
  const minP = op === 'insert_after' ? 0 : 1
  if (edit.p < minP || edit.p > doc.paragraphs.length) {
    throw new ParagraphRevisionError('INVALID_PARAGRAPH', `Paragraph index ${edit.p} is out of range ${minP}..${doc.paragraphs.length}`)
  }
  const noteIds = parseEditNoteIds(edit.for, appliedNotesCount)
  if (edit.linked !== undefined && typeof edit.linked !== 'boolean') {
    throw new ParagraphRevisionError('INVALID_SHAPE', 'Edit linked field must be a boolean')
  }

  const meta = {
    ...(noteIds !== undefined ? { for: noteIds } : {}),
    ...(edit.linked !== undefined ? { linked: edit.linked } : {}),
  }

  if (op === 'delete') {
    if (edit.text !== undefined && (typeof edit.text !== 'string' || edit.text.trim().length > 0)) {
      throw new ParagraphRevisionError('DELETE_HAS_TEXT', `Delete edit for paragraph ${edit.p} must not carry text`)
    }
    if (trackers.deleted.has(edit.p) || trackers.replaced.has(edit.p) || trackers.insertedAfter.has(edit.p)) {
      throw new ParagraphRevisionError('CONFLICTING_EDITS', `Conflicting delete edit on paragraph ${edit.p}`)
    }
    trackers.deleted.add(edit.p)
    return { p: edit.p, op, ...meta }
  }

  if (typeof edit.text !== 'string') {
    throw new ParagraphRevisionError('EMPTY_TEXT', `Edit for paragraph ${edit.p} requires text`)
  }
  const normalizedText = normalizeEditText(edit.text, op, edit.p, doc)
  if (op === 'replace') {
    if (trackers.replaced.has(edit.p) || trackers.deleted.has(edit.p)) {
      throw new ParagraphRevisionError('CONFLICTING_EDITS', `Conflicting replace edit on paragraph ${edit.p}`)
    }
    trackers.replaced.add(edit.p)
  } else {
    if (trackers.deleted.has(edit.p)) {
      throw new ParagraphRevisionError('CONFLICTING_EDITS', `Cannot insert_after deleted paragraph ${edit.p}`)
    }
    trackers.insertedAfter.add(edit.p)
  }
  return { p: edit.p, op, text: normalizedText, ...meta }
}

function parseSkippedItems(rawSkipped: readonly unknown[], appliedNotesCount: number): ParagraphRevisionSkip[] {
  const seenSkipped = new Set<number>()
  const skipped: ParagraphRevisionSkip[] = []
  for (const item of rawSkipped) {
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
  return skipped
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

  const trackers: EditTrackers = {
    replaced: new Set<number>(),
    deleted: new Set<number>(),
    insertedAfter: new Set<number>(),
  }
  const edits = root.edits.map(item => parseEditItem(item, doc, appliedNotesCount, trackers))
  const skipped = parseSkippedItems(root.skipped ?? [], appliedNotesCount)
  return { edits, skipped }
}

interface ParagraphSlot {
  text: string
  deleted: boolean
}

function applyPatchEdits(doc: ParagraphDocument, edits: readonly ParagraphRevisionEdit[]): {
  slots: ParagraphSlot[]
  insertions: string[][]
  appliedEditCount: number
  effectiveForIds: Set<number>
} {
  const slots: ParagraphSlot[] = doc.paragraphs.map(paragraph => ({
    text: paragraph.raw,
    deleted: false,
  }))
  const insertions: string[][] = Array.from({ length: doc.paragraphs.length + 1 }, () => [])
  let appliedEditCount = 0
  const effectiveForIds = new Set<number>()

  for (const edit of edits) {
    let effective = false
    if (edit.op === 'replace') {
      const slot = slots[edit.p - 1]!
      if (edit.text !== slot.text) {
        slot.text = edit.text
        effective = true
      }
    } else if (edit.op === 'delete') {
      slots[edit.p - 1]!.deleted = true
      effective = true
    } else {
      insertions[edit.p]!.push(edit.text)
      effective = true
    }
    if (effective) {
      appliedEditCount += 1
      for (const noteId of edit.for ?? []) effectiveForIds.add(noteId)
    }
  }

  return { slots, insertions, appliedEditCount, effectiveForIds }
}

function assembleParagraphs(
  doc: ParagraphDocument,
  slots: readonly ParagraphSlot[],
  insertions: readonly (readonly string[])[],
): string {
  const emitted: Array<{ text: string; originalIndex: number | null; afterIndex: number }> = []
  for (const text of insertions[0]!) emitted.push({ text, originalIndex: null, afterIndex: -1 })
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]!
    if (!slot.deleted) emitted.push({ text: slot.text, originalIndex: i, afterIndex: i })
    for (const text of insertions[i + 1]!) emitted.push({ text, originalIndex: null, afterIndex: i })
  }

  if (emitted.length === 0) {
    throw new ParagraphRevisionError('EMPTY_RESULT', 'Paragraph revision deleted every paragraph')
  }

  let content = doc.leading + emitted[0]!.text
  for (let i = 1; i < emitted.length; i++) {
    const prev = emitted[i - 1]!
    const curr = emitted[i]!
    const separator = curr.originalIndex !== null && prev.afterIndex >= 0 && curr.originalIndex === prev.afterIndex + 1
      ? doc.separators[prev.afterIndex]!
      : doc.defaultSeparator
    content += separator + curr.text
  }
  return content + doc.trailing
}

export function buildParagraphRevision(input: {
  source: string
  rawOutput: string
  appliedNotes: readonly Pick<AppliedReviewNote, 'id' | 'origin' | 'authorReopened'>[]
  authorGuidance?: string
  wordsPerChapter: number
  uiLocale: InterfaceLocale
}): ParagraphRevisionResult {
  const doc = indexParagraphs(input.source)
  const patch = parseParagraphRevisionPatch(input.rawOutput, doc, input.appliedNotes.length)
  const nonSkippableNoteIds = new Set(
    input.appliedNotes.filter(item => item.origin === 'author' || item.authorReopened === true).map(item => item.id),
  )
  for (const skip of patch.skipped) {
    if (nonSkippableNoteIds.has(skip.id)) {
      throw new ParagraphRevisionError('AUTHOR_NOTE_SKIPPED', `Author note ${skip.id} cannot be placed in skipped`)
    }
  }

  const { slots, insertions, appliedEditCount, effectiveForIds } = applyPatchEdits(doc, patch.edits)
  for (const skip of patch.skipped) {
    if (effectiveForIds.has(skip.id)) {
      throw new ParagraphRevisionError('CONTRADICTORY_SKIP', `Note ${skip.id} appears in both applied edits and skipped`)
    }
  }

  const content = assembleParagraphs(doc, slots, insertions)

  if (appliedEditCount === 0) {
    const hasAuthorGuidance = Boolean(input.authorGuidance?.trim())
    if (!hasAuthorGuidance && input.appliedNotes.length > 0 && patch.skipped.length === input.appliedNotes.length) {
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

export function buildParagraphRevisionFromSnapshot(input: {
  source: string
  rawOutput: string
  snapshot: HumanConfirmedReviewSnapshot
  wordsPerChapter: number
  uiLocale: InterfaceLocale
}): ParagraphRevisionResult {
  return buildParagraphRevision({
    source: input.source,
    rawOutput: input.rawOutput,
    appliedNotes: appliedReviewNotes(input.snapshot),
    authorGuidance: input.snapshot.authorGuidance,
    wordsPerChapter: input.wordsPerChapter,
    uiLocale: input.uiLocale,
  })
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
}): { display: string; assembledText: string } {
  const notes = input.snapshot ? appliedReviewNotes(input.snapshot) : []
  try {
    const result = buildParagraphRevision({
      source: input.source,
      rawOutput: input.rawOutput,
      appliedNotes: notes,
      authorGuidance: input.snapshot?.authorGuidance,
      wordsPerChapter: input.wordsPerChapter,
      uiLocale: input.locale,
    })
    const skippedNotes = resolveSkippedNotes(notes, result.skipped)
    if (result.kind === 'all-skipped') {
      const summary = formatAllSkippedSummary(skippedNotes, input.locale)
      return {
        display: summary,
        assembledText: summary,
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
    }
  } catch {
    return {
      display: selectCopy(
        input.locale,
        '这是按段修稿的结构化结果，未能整理成摘要；复制可得到原文。',
        'This structured paragraph patch could not be summarized; copying copies the raw output.',
        '段落修正の構造化結果を要約できませんでした。コピーすると元の出力を取得できます。',
      ),
      assembledText: input.rawOutput,
    }
  }
}
