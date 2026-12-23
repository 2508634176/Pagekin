import { diff_match_patch, DIFF_DELETE, DIFF_EQUAL, DIFF_INSERT } from 'diff-match-patch'
import { countDraftUnits } from '../../../shared/draft-units'

export type DiffKind = 'same' | 'added' | 'removed'

export interface DiffSegment {
  kind: DiffKind
  text: string
}

export interface ProseDiff {
  paragraphs: DiffSegment[][]
  added: number
  removed: number
  changedParagraphCount: number
  addedUnits: number
  removedUnits: number
}

const KIND: Record<number, DiffKind> = { [DIFF_INSERT]: 'added', [DIFF_DELETE]: 'removed' }
const MAX_ENCODED_PARAGRAPHS = 0xd7ff

function splitNaturalParagraphs(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return []
  return normalized.split(/\n\s*\n+/).map(part => part.trim()).filter(Boolean)
}

function encodeParagraphs(
  paragraphs: readonly string[],
  table: Map<string, string>,
): string | null {
  let encoded = ''
  for (const paragraph of paragraphs) {
    let symbol = table.get(paragraph)
    if (symbol === undefined) {
      if (table.size >= MAX_ENCODED_PARAGRAPHS) return null
      symbol = String.fromCharCode(table.size + 1)
      table.set(paragraph, symbol)
    }
    encoded += symbol
  }
  return encoded
}

function countChangedParagraphs(older: string, current: string, engine: InstanceType<typeof diff_match_patch>): number {
  const oldParagraphs = splitNaturalParagraphs(older)
  const curParagraphs = splitNaturalParagraphs(current)
  let prefix = 0
  const minLength = Math.min(oldParagraphs.length, curParagraphs.length)
  while (prefix < minLength && oldParagraphs[prefix] === curParagraphs[prefix]) prefix += 1
  let oldEnd = oldParagraphs.length
  let curEnd = curParagraphs.length
  while (oldEnd > prefix && curEnd > prefix && oldParagraphs[oldEnd - 1] === curParagraphs[curEnd - 1]) {
    oldEnd -= 1
    curEnd -= 1
  }
  const oldMid = oldParagraphs.slice(prefix, oldEnd)
  const curMid = curParagraphs.slice(prefix, curEnd)
  if (oldMid.length === 0 || curMid.length === 0) return Math.max(oldMid.length, curMid.length)
  const table = new Map<string, string>()
  const oldEncoded = encodeParagraphs(oldMid, table)
  const curEncoded = encodeParagraphs(curMid, table)
  if (oldEncoded === null || curEncoded === null) return Math.max(oldMid.length, curMid.length)
  const ops = engine.diff_main(oldEncoded, curEncoded, false)
  let changed = 0
  let removedInHunk = 0
  let addedInHunk = 0
  for (const [operation, text] of ops) {
    if (operation === DIFF_EQUAL) {
      changed += Math.max(removedInHunk, addedInHunk)
      removedInHunk = 0
      addedInHunk = 0
    } else if (operation === DIFF_DELETE) {
      removedInHunk += text.length
    } else if (operation === DIFF_INSERT) {
      addedInHunk += text.length
    }
  }
  return changed + Math.max(removedInHunk, addedInHunk)
}

export function diffProse(older: string, current: string): ProseDiff {
  const engine = new diff_match_patch()
  const diffs = engine.diff_main(older, current)
  engine.diff_cleanupSemantic(diffs)
  const paragraphs: DiffSegment[][] = [[]]
  let added = 0
  let removed = 0
  let addedUnits = 0
  let removedUnits = 0
  for (const [operation, text] of diffs) {
    const kind = KIND[operation] ?? 'same'
    if (kind === 'added') {
      added += 1
      addedUnits += countDraftUnits(text)
    }
    if (kind === 'removed') {
      removed += 1
      removedUnits += countDraftUnits(text)
    }
    text.split('\n').forEach((piece, index) => {
      if (index > 0) paragraphs.push([])
      if (piece) paragraphs[paragraphs.length - 1].push({ kind, text: piece })
    })
  }
  const changedParagraphCount = added + removed === 0 ? 0 : countChangedParagraphs(older, current, engine)
  return {
    paragraphs: paragraphs.filter(paragraph => paragraph.length > 0),
    added,
    removed,
    changedParagraphCount,
    addedUnits,
    removedUnits,
  }
}
