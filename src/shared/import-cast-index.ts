import { characterRosterIdentityKey } from './character-roster'
import type { WritingLanguage } from './writing-language'

export interface CastChapterExcerpt {
  chapterNumber: number
  text: string
}

export interface RawCastCandidate {
  rawName: string
  chapters: number[]
  firstChapter: number
  lastChapter: number
  sampleEvents: string[]
  relationHints: string[]
  excerpts: CastChapterExcerpt[]
}

export interface ManuscriptChapterSummary {
  chapterNumber: number
  title: string
  keyEvents: string
  characters: string[]
}

export interface ManuscriptCastIndex {
  candidates: RawCastCandidate[]
  chapterSummaries: ManuscriptChapterSummary[]
}

export interface ManuscriptCastIndexBlueprint {
  chapterNumber: number
  title: string
  keyEvents: string
  characters: readonly string[]
  relationshipHints?: readonly { from: string; to: string; relation: string }[]
}

export interface ManuscriptCastIndexChapterNote {
  chapterNumber: number
  chapterNotes: string
  unresolvedNames?: readonly string[]
}

export interface ManuscriptCastIndexChapter {
  number: number
  title: string
  content: string
}

export interface ManuscriptCastIndexInput {
  blueprints: readonly ManuscriptCastIndexBlueprint[]
  chapterNotes?: readonly ManuscriptCastIndexChapterNote[]
  chapters: readonly ManuscriptCastIndexChapter[]
}

const MAX_EVENTS_PER_CANDIDATE = 3
const MAX_EVENT_CHARS_PER_CANDIDATE = 300
const MAX_RELATIONS_PER_CANDIDATE = 5
const MAX_EXCERPTS_PER_CANDIDATE = 3
const MAX_EXCERPT_CHARS = 220
const MAX_EXCERPT_CHARS_PER_CANDIDATE = 600
const MAX_TOTAL_EXCERPT_CHARS = 120_000
const MAX_CHAPTER_SUMMARY_EVENT_CHARS = 160
const MAX_GLOBAL_PROMPT_CHARS = 16_000
const MAX_BATCH_EVIDENCE_CHARS = 7_500
const MAX_TARGET_EVIDENCE_CHARS = 1_500
const MAX_NOTE_CHARS = 140
const MAX_RELATIONS_LINE_CHARS = 240
const MAX_EVENTS_LINE_CHARS = 380

function compareCodepoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function truncateText(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function representativeChapters(chapters: readonly number[]): number[] {
  if (chapters.length <= 3) return [...chapters]
  const middle = chapters[Math.floor(chapters.length / 2)]!
  return [...new Set([chapters[0]!, middle, chapters[chapters.length - 1]!])]
}

function isAsciiWordChar(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9_]/u.test(char)
}

function findTermMentionIndex(content: string, term: string): number {
  const trimmed = term.trim()
  if (!trimmed) return -1
  const asciiStart = isAsciiWordChar(trimmed[0])
  const asciiEnd = isAsciiWordChar(trimmed[trimmed.length - 1])
  if (!asciiStart && !asciiEnd) return content.indexOf(trimmed)
  const haystack = content.toLocaleLowerCase('en-US')
  const needle = trimmed.toLocaleLowerCase('en-US')
  let offset = 0
  while (offset <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, offset)
    if (index === -1) return -1
    const leftOk = !asciiStart || !isAsciiWordChar(content[index - 1])
    const rightOk = !asciiEnd || !isAsciiWordChar(content[index + needle.length])
    if (leftOk && rightOk) return index
    offset = index + 1
  }
  return -1
}

export function containsCharacterMention(content: string, term: string): boolean {
  return findTermMentionIndex(content, term) !== -1
}

function extractMentionExcerpt(content: string, terms: readonly string[], maxChars = MAX_EXCERPT_CHARS): string | undefined {
  const cleanTerms = terms.map(term => term.trim()).filter(Boolean)
  if (!content.trim() || cleanTerms.length === 0) return undefined
  let matchIndex = -1
  let matchLength = 0
  for (const term of cleanTerms) {
    const index = findTermMentionIndex(content, term)
    if (index !== -1 && (matchIndex === -1 || index < matchIndex)) {
      matchIndex = index
      matchLength = term.length
    }
  }
  if (matchIndex === -1) return undefined
  const before = Math.floor((maxChars - matchLength) * 0.35)
  const start = Math.max(0, matchIndex - before)
  const end = Math.min(content.length, start + maxChars)
  let slice = content.slice(start, end).replace(/\s+/gu, ' ').trim()
  if (start > 0) slice = `…${slice}`
  if (end < content.length) slice = `${slice}…`
  return slice
}

interface SpellingStats {
  count: number
  firstChapter: number
  order: number
}

interface MutableCandidate {
  spellings: Map<string, SpellingStats>
  chapters: Set<number>
  eventsByChapter: Map<number, string>
  relationHints: Set<string>
}

function choosePrimarySpelling(spellings: ReadonlyMap<string, SpellingStats>): string {
  const ranked = [...spellings.entries()].sort((left, right) => (
    right[1].count - left[1].count
    || left[1].firstChapter - right[1].firstChapter
    || left[1].order - right[1].order
    || compareCodepoints(left[0], right[0])
  ))
  return ranked[0]![0]
}

function recordCandidateMention(
  candidatesByKey: Map<string, MutableCandidate>,
  rawName: string,
  chapterNumber: number,
  sequence: { next: number },
): MutableCandidate | undefined {
  const trimmed = rawName.trim()
  if (!trimmed) return undefined
  const key = characterRosterIdentityKey(trimmed)
  let entry = candidatesByKey.get(key)
  if (!entry) {
    entry = { spellings: new Map(), chapters: new Set(), eventsByChapter: new Map(), relationHints: new Set() }
    candidatesByKey.set(key, entry)
  }
  const existing = entry.spellings.get(trimmed)
  if (existing) {
    existing.count += 1
    existing.firstChapter = Math.min(existing.firstChapter, chapterNumber)
  } else {
    entry.spellings.set(trimmed, { count: 1, firstChapter: chapterNumber, order: sequence.next++ })
  }
  entry.chapters.add(chapterNumber)
  return entry
}

function collectBlueprintEvidence(
  blueprints: readonly ManuscriptCastIndexBlueprint[],
  candidatesByKey: Map<string, MutableCandidate>,
  sequence: { next: number },
): ManuscriptChapterSummary[] {
  const chapterSummaries: ManuscriptChapterSummary[] = []
  const orderedBlueprints = [...blueprints].sort((left, right) => left.chapterNumber - right.chapterNumber)
  for (const blueprint of orderedBlueprints) {
    const names = [...new Set(blueprint.characters.map(name => name.trim()).filter(Boolean))]
    const keyEvents = blueprint.keyEvents.trim()
    chapterSummaries.push({
      chapterNumber: blueprint.chapterNumber,
      title: blueprint.title.trim(),
      keyEvents: truncateText(keyEvents, MAX_CHAPTER_SUMMARY_EVENT_CHARS),
      characters: names,
    })
    for (const name of names) {
      const candidate = recordCandidateMention(candidatesByKey, name, blueprint.chapterNumber, sequence)
      if (candidate && keyEvents) candidate.eventsByChapter.set(blueprint.chapterNumber, keyEvents)
    }
    for (const hint of blueprint.relationshipHints ?? []) {
      const from = hint.from.trim()
      const to = hint.to.trim()
      const relation = hint.relation.trim()
      if (!from || !to || !relation || characterRosterIdentityKey(from) === characterRosterIdentityKey(to)) continue
      const text = `${from}→${to}: ${relation}`
      for (const endpoint of [from, to]) {
        const candidate = recordCandidateMention(candidatesByKey, endpoint, blueprint.chapterNumber, sequence)
        if (!candidate) continue
        if (keyEvents && !candidate.eventsByChapter.has(blueprint.chapterNumber)) {
          candidate.eventsByChapter.set(blueprint.chapterNumber, keyEvents)
        }
        candidate.relationHints.add(text)
      }
    }
  }
  return chapterSummaries
}

function collectChapterNoteEvidence(
  chapterNotes: readonly ManuscriptCastIndexChapterNote[] | undefined,
  candidatesByKey: Map<string, MutableCandidate>,
  sequence: { next: number },
): void {
  for (const note of chapterNotes ?? []) {
    const summary = note.chapterNotes.trim()
    for (const name of note.unresolvedNames ?? []) {
      const candidate = recordCandidateMention(candidatesByKey, name, note.chapterNumber, sequence)
      if (candidate && summary && !candidate.eventsByChapter.has(note.chapterNumber)) {
        candidate.eventsByChapter.set(note.chapterNumber, summary)
      }
    }
  }
}

function materializeCandidate(
  entry: MutableCandidate,
  rawName: string,
  chapters: number[],
  chapterByNumber: ReadonlyMap<number, ManuscriptCastIndexChapter>,
  budget: { totalExcerptChars: number },
): RawCastCandidate {
  const selectedChapters = representativeChapters(chapters)
  const sampleEvents: string[] = []
  let eventChars = 0
  for (const chapterNumber of selectedChapters) {
    if (sampleEvents.length >= MAX_EVENTS_PER_CANDIDATE) break
    const event = entry.eventsByChapter.get(chapterNumber)
    if (!event) continue
    const remaining = MAX_EVENT_CHARS_PER_CANDIDATE - eventChars
    if (remaining < 24) break
    const formatted = `Ch${chapterNumber}: ${truncateText(event, Math.min(110, remaining))}`
    sampleEvents.push(formatted)
    eventChars += formatted.length
  }
  const relationHints = [...entry.relationHints].sort(compareCodepoints).slice(0, MAX_RELATIONS_PER_CANDIDATE)
  const searchSpellings = [rawName, ...[...entry.spellings.keys()].filter(spelling => spelling !== rawName)]
  const excerpts: CastChapterExcerpt[] = []
  let candidateExcerptChars = 0
  for (const chapterNumber of selectedChapters) {
    if (excerpts.length >= MAX_EXCERPTS_PER_CANDIDATE) break
    const remainingTotal = MAX_TOTAL_EXCERPT_CHARS - budget.totalExcerptChars
    const remainingCandidate = MAX_EXCERPT_CHARS_PER_CANDIDATE - candidateExcerptChars
    const limit = Math.min(MAX_EXCERPT_CHARS, remainingCandidate, remainingTotal)
    if (limit < 40) break
    const chapter = chapterByNumber.get(chapterNumber)
    if (!chapter) continue
    const excerpt = extractMentionExcerpt(chapter.content, searchSpellings, limit)
    if (!excerpt) continue
    excerpts.push({ chapterNumber, text: excerpt })
    candidateExcerptChars += excerpt.length
    budget.totalExcerptChars += excerpt.length
  }
  return {
    rawName,
    chapters,
    firstChapter: chapters[0] ?? 1,
    lastChapter: chapters[chapters.length - 1] ?? 1,
    sampleEvents,
    relationHints,
    excerpts,
  }
}

export function buildManuscriptCastIndex(input: ManuscriptCastIndexInput): ManuscriptCastIndex {
  const candidatesByKey = new Map<string, MutableCandidate>()
  const chapterByNumber = new Map(input.chapters.map(chapter => [chapter.number, chapter]))
  const sequence = { next: 0 }

  const chapterSummaries = collectBlueprintEvidence(input.blueprints, candidatesByKey, sequence)
  collectChapterNoteEvidence(input.chapterNotes, candidatesByKey, sequence)

  const rawList = [...candidatesByKey.values()].map(entry => {
    const chapters = [...entry.chapters].sort((left, right) => left - right)
    return {
      entry,
      rawName: choosePrimarySpelling(entry.spellings),
      chapters,
      firstChapter: chapters[0] ?? 1,
    }
  }).sort((left, right) => (
    right.chapters.length - left.chapters.length
    || left.firstChapter - right.firstChapter
    || compareCodepoints(left.rawName, right.rawName)
  ))

  const budget = { totalExcerptChars: 0 }
  const candidates = rawList.map(({ entry, rawName, chapters }) => (
    materializeCandidate(entry, rawName, chapters, chapterByNumber, budget)
  ))

  return { candidates, chapterSummaries }
}

export function indexCandidatesByKey(index?: ManuscriptCastIndex): Map<string, RawCastCandidate> {
  const byKey = new Map<string, RawCastCandidate>()
  for (const candidate of index?.candidates ?? []) {
    const key = characterRosterIdentityKey(candidate.rawName)
    if (!byKey.has(key)) byKey.set(key, candidate)
  }
  return byKey
}

function candidateChaptersForTarget(
  target: { name: string; aliases?: readonly string[]; evidenceChapters?: readonly number[] },
  byKey: ReadonlyMap<string, RawCastCandidate>,
): number[] {
  const chapters = new Set<number>()
  for (const label of [target.name, ...(target.aliases ?? [])]) {
    const candidate = byKey.get(characterRosterIdentityKey(label))
    if (!candidate) continue
    for (const chapterNumber of candidate.chapters) chapters.add(chapterNumber)
  }
  for (const chapterNumber of target.evidenceChapters ?? []) {
    if (Number.isSafeInteger(chapterNumber) && chapterNumber >= 1) chapters.add(chapterNumber)
  }
  return [...chapters].sort((left, right) => left - right)
}

export function sortRecoveryTargetsByFrequency<T extends {
  name: string
  aliases?: readonly string[]
  evidenceChapters?: readonly number[]
}>(targets: readonly T[], index?: ManuscriptCastIndex): T[] {
  const byKey = indexCandidatesByKey(index)
  const scored = targets.map((target, position) => {
    const chapters = candidateChaptersForTarget(target, byKey)
    return { target, position, count: chapters.length, firstChapter: chapters[0] ?? Number.MAX_SAFE_INTEGER }
  })
  if (scored.every(item => item.count === 0)) return [...targets]
  return scored
    .sort((left, right) => (
      right.count - left.count
      || left.firstChapter - right.firstChapter
      || left.position - right.position
    ))
    .map(item => item.target)
}

function buildOverflowLine(overflowNames: readonly string[], english: boolean, remainingChars: number): string | undefined {
  if (overflowNames.length === 0 || remainingChars < 24) return undefined
  const prefix = english ? '- Remaining cast names: ' : '- 其余出场名录：'
  const separator = english ? ', ' : '、'
  const omittedSuffix = (count: number) => (english ? ` (+${count} more)` : `（另 ${count} 人）`)
  const full = `${prefix}${overflowNames.join(separator)}`
  if (full.length <= remainingChars) return full
  const included: string[] = []
  let length = prefix.length
  for (let index = 0; index < overflowNames.length; index += 1) {
    const name = overflowNames[index]!
    const added = (included.length > 0 ? separator.length : 0) + name.length
    const remainingAfter = overflowNames.length - (index + 1)
    const reserve = remainingAfter > 0 ? omittedSuffix(remainingAfter).length : 0
    if (length + added + reserve > remainingChars) break
    included.push(name)
    length += added
  }
  if (included.length === 0) return truncateText(full, remainingChars)
  const omitted = overflowNames.length - included.length
  return `${prefix}${included.join(separator)}${omitted > 0 ? omittedSuffix(omitted) : ''}`
}

export function formatCastIndexForGlobalPrompt(
  index: ManuscriptCastIndex,
  writingLanguage: WritingLanguage,
): string {
  const english = writingLanguage === 'en-US'
  const sections: string[] = []
  let usedChars = 0

  if (index.candidates.length > 0) {
    const header = english
      ? `[Whole-book cast index (${index.candidates.length} raw names, sorted by appearance count)]\nAccount for every name below in characterCards, otherCharacters, or excludedCandidates:`
      : `【全书出场人物原始名录（共 ${index.candidates.length} 个名字，按出场章数降序）】\n请对下面每个名字明确归宿（放入 characterCards、otherCharacters 或 excludedCandidates，合并同人别名/笔名/称呼，排除无独立人格系统界面与无名龙套）：`
    const lines = [header]
    usedChars += header.length
    const prepared = index.candidates.map(candidate => {
      const range = candidate.firstChapter === candidate.lastChapter
        ? (english ? `ch ${candidate.firstChapter}` : `第${candidate.firstChapter}章`)
        : (english ? `ch ${candidate.firstChapter}-${candidate.lastChapter}` : `第${candidate.firstChapter}-${candidate.lastChapter}章`)
      const compact = english
        ? `- ${candidate.rawName} (${candidate.chapters.length} ${candidate.chapters.length === 1 ? 'ch' : 'chs'}, ${range})`
        : `- ${candidate.rawName}（出场 ${candidate.chapters.length} 章，${range}）`
      const extraParts: string[] = []
      if (candidate.relationHints.length > 0) {
        extraParts.push(english
          ? `relations: ${candidate.relationHints.slice(0, 3).join('; ')}`
          : `关系线索：${candidate.relationHints.slice(0, 3).join('；')}`)
      }
      if (candidate.sampleEvents.length > 0) {
        extraParts.push(english
          ? `events: ${candidate.sampleEvents.slice(0, 2).join(' | ')}`
          : `事件：${candidate.sampleEvents.slice(0, 2).join(' | ')}`)
      }
      return {
        rawName: candidate.rawName,
        compact,
        extra: extraParts.length > 0 ? ` | ${extraParts.join(' | ')}` : '',
      }
    })
    const totalCompactChars = prepared.reduce((sum, item) => sum + item.compact.length + 1, 0)
    const minCandidateBudget = Math.floor(MAX_GLOBAL_PROMPT_CHARS * 0.65)
    const maxCandidateBudget = Math.floor(MAX_GLOBAL_PROMPT_CHARS * 0.85)
    const candidateBudget = Math.min(maxCandidateBudget, Math.max(minCandidateBudget, header.length + totalCompactChars))
    let remainingEnrichment = Math.max(0, candidateBudget - header.length - totalCompactChars)
    const overflowNames: string[] = []
    for (const item of prepared) {
      let line = item.compact
      if (item.extra && item.extra.length <= remainingEnrichment) {
        line += item.extra
        remainingEnrichment -= item.extra.length
      }
      if (usedChars + line.length + 1 <= candidateBudget) {
        lines.push(line)
        usedChars += line.length + 1
      } else {
        overflowNames.push(item.rawName)
      }
    }
    const overflowRoom = MAX_GLOBAL_PROMPT_CHARS - usedChars - 1
    const overflowLine = buildOverflowLine(overflowNames, english, overflowRoom)
    if (overflowLine) {
      lines.push(overflowLine)
      usedChars += overflowLine.length + 1
    }
    sections.push(lines.join('\n'))
  }

  if (index.chapterSummaries.length > 0) {
    const separatorChars = sections.length > 0 ? 2 : 0
    const header = english
      ? `[Whole-book chapter blueprint digest (${index.chapterSummaries.length} chapters)]`
      : `【全书分章蓝图摘要（共 ${index.chapterSummaries.length} 章）】`
    const lines = [header]
    let summaryChars = usedChars + separatorChars + header.length
    if (summaryChars < MAX_GLOBAL_PROMPT_CHARS) {
      for (const chapter of index.chapterSummaries) {
        const title = chapter.title ? ` ${chapter.title}` : ''
        const cast = chapter.characters.length > 0
          ? (english ? ` [cast: ${chapter.characters.join(', ')}]` : ` [人物：${chapter.characters.join('、')}]`)
          : ''
        const line = english
          ? `- Ch ${chapter.chapterNumber}${title}: ${chapter.keyEvents}${cast}`
          : `- 第${chapter.chapterNumber}章${title}：${chapter.keyEvents}${cast}`
        if (summaryChars + line.length + 1 > MAX_GLOBAL_PROMPT_CHARS) break
        lines.push(line)
        summaryChars += line.length + 1
      }
    }
    if (lines.length > 1) {
      sections.push(lines.join('\n'))
    }
  }

  return sections.join('\n\n')
}

interface EvidenceTargetInput {
  name: string
  note?: string
  aliases?: readonly string[]
  evidenceChapters?: readonly number[]
}

function selectTargetEvents(
  matchedCandidates: readonly RawCastCandidate[],
  chapters: readonly number[],
  lastChapter: number | undefined,
  summaryByChapter: ReadonlyMap<number, ManuscriptChapterSummary>,
): string[] {
  const allEvents = [...new Set(matchedCandidates.flatMap(candidate => candidate.sampleEvents))]
  const events: string[] = []
  if (allEvents.length <= 3) {
    events.push(...allEvents)
  } else {
    events.push(allEvents[0]!, allEvents[Math.floor(allEvents.length / 2)]!, allEvents[allEvents.length - 1]!)
  }
  if (lastChapter !== undefined) {
    const latestSummary = summaryByChapter.get(lastChapter)
    const latestTag = `Ch${lastChapter}:`
    if (latestSummary?.keyEvents && !events.some(item => item.includes(latestTag) || item.includes(latestSummary.keyEvents))) {
      const latestEvent = `${latestTag} ${latestSummary.keyEvents}`
      if (events.length >= 3) events[events.length - 1] = latestEvent
      else events.push(latestEvent)
    }
  }
  if (events.length === 0 && chapters.length > 0) {
    for (const chapterNumber of representativeChapters(chapters)) {
      const summary = summaryByChapter.get(chapterNumber)
      if (summary?.keyEvents) events.push(`Ch${chapterNumber}: ${summary.keyEvents}`)
    }
  }
  return events
}

function selectTargetExcerpts(
  matchedCandidates: readonly RawCastCandidate[],
  target: EvidenceTargetInput,
  searchNames: readonly string[],
  fallbackChapters: readonly { number: number; title: string; content: string }[],
): CastChapterExcerpt[] {
  const byChapterExcerpt = new Map<number, CastChapterExcerpt>()
  for (const candidate of matchedCandidates) {
    for (const excerpt of candidate.excerpts) {
      if (!byChapterExcerpt.has(excerpt.chapterNumber)) byChapterExcerpt.set(excerpt.chapterNumber, excerpt)
    }
  }
  const uniqueExcerpts = [...byChapterExcerpt.values()].sort((left, right) => left.chapterNumber - right.chapterNumber)
  if (uniqueExcerpts.length > 0) {
    if (uniqueExcerpts.length <= 3) return uniqueExcerpts
    const latestExcerpt = uniqueExcerpts[uniqueExcerpts.length - 1]!
    const preferredChapters = new Set(target.evidenceChapters ?? [])
    const earlier = uniqueExcerpts.slice(0, -1).sort((left, right) => {
      const leftPreferred = preferredChapters.has(left.chapterNumber) ? 0 : 1
      const rightPreferred = preferredChapters.has(right.chapterNumber) ? 0 : 1
      return leftPreferred - rightPreferred || left.chapterNumber - right.chapterNumber
    })
    return [...earlier.slice(0, 2), latestExcerpt].sort((left, right) => left.chapterNumber - right.chapterNumber)
  }
  const fallbackMatches: CastChapterExcerpt[] = []
  for (const chapter of fallbackChapters) {
    const found = extractMentionExcerpt(chapter.content, searchNames)
    if (found) fallbackMatches.push({ chapterNumber: chapter.number, text: found })
  }
  if (fallbackMatches.length <= 2) return fallbackMatches
  return [fallbackMatches[0]!, fallbackMatches[fallbackMatches.length - 1]!]
}

function formatTargetEvidenceBlock(
  target: EvidenceTargetInput,
  chapters: readonly number[],
  relations: readonly string[],
  events: readonly string[],
  excerpts: readonly CastChapterExcerpt[],
  english: boolean,
  targetBudget: number,
): string {
  const lastChapter = chapters.at(-1)
  const headerParts = [target.name]
  if (target.aliases?.length) {
    headerParts.push(english ? `aliases: ${target.aliases.join(', ')}` : `别名：${target.aliases.join('、')}`)
  }
  if (target.note) headerParts.push(truncateText(target.note, MAX_NOTE_CHARS))
  if (chapters.length > 0) {
    headerParts.push(english
      ? `chapters: ${chapters.slice(0, 8).join(', ')}${chapters.length > 8 ? ` ... (latest ch ${lastChapter})` : ` (latest ch ${lastChapter})`}`
      : `出场章：${chapters.slice(0, 8).join('、')}${chapters.length > 8 ? `…（末见第${lastChapter}章）` : `（末见第${lastChapter}章）`}`)
  }
  const headerLine = truncateText(`- ${headerParts.join(' | ')}`, Math.min(360, targetBudget))
  let remaining = targetBudget - headerLine.length

  const formatIndentedLine = (prefix: string, body: string, maxChars: number) => {
    const allowedBody = Math.max(1, maxChars - prefix.length)
    return `${prefix}${truncateText(body, allowedBody)}`
  }

  const selectedExcerpts: CastChapterExcerpt[] = []
  const latestExcerpt = excerpts.at(-1)
  if (latestExcerpt && remaining > 24) {
    const prefix = english ? `  Excerpt (ch ${latestExcerpt.chapterNumber}): ` : `  原文片段（第${latestExcerpt.chapterNumber}章）：`
    const line = formatIndentedLine(prefix, latestExcerpt.text, remaining - 1)
    selectedExcerpts.push({ chapterNumber: latestExcerpt.chapterNumber, text: line })
    remaining -= line.length + 1
  }

  let eventsLine: string | undefined
  if (events.length > 0 && remaining > 24) {
    const prefix = english ? '  Events: ' : '  情节摘要：'
    const cap = Math.min(MAX_EVENTS_LINE_CHARS, remaining - 1)
    eventsLine = formatIndentedLine(prefix, events.join(' | '), cap)
    remaining -= eventsLine.length + 1
  }

  for (const excerpt of excerpts.slice(0, -1)) {
    if (remaining <= 48) break
    const prefix = english ? `  Excerpt (ch ${excerpt.chapterNumber}): ` : `  原文片段（第${excerpt.chapterNumber}章）：`
    const full = `${prefix}${truncateText(excerpt.text, MAX_EXCERPT_CHARS)}`
    if (full.length + 1 <= remaining) {
      selectedExcerpts.push({ chapterNumber: excerpt.chapterNumber, text: full })
      remaining -= full.length + 1
    } else if (remaining > 80) {
      const clipped = formatIndentedLine(prefix, excerpt.text, remaining - 1)
      selectedExcerpts.push({ chapterNumber: excerpt.chapterNumber, text: clipped })
      remaining -= clipped.length + 1
    }
  }

  let relationsLine: string | undefined
  if (relations.length > 0 && remaining > 24) {
    const prefix = english ? '  Relations: ' : '  关系线索：'
    const cap = Math.min(MAX_RELATIONS_LINE_CHARS, remaining - 1)
    relationsLine = formatIndentedLine(prefix, relations.join(english ? '; ' : '；'), cap)
  }

  selectedExcerpts.sort((left, right) => left.chapterNumber - right.chapterNumber)
  const lines = [headerLine]
  if (relationsLine) lines.push(relationsLine)
  if (eventsLine) lines.push(eventsLine)
  for (const excerpt of selectedExcerpts) lines.push(excerpt.text)
  return lines.join('\n')
}

export function buildGroundedBatchEvidence(
  targets: readonly EvidenceTargetInput[],
  index: ManuscriptCastIndex | undefined,
  fallbackChapters: readonly { number: number; title: string; content: string }[],
  writingLanguage: WritingLanguage,
): string {
  const english = writingLanguage === 'en-US'
  const byKey = indexCandidatesByKey(index)
  const summaryByChapter = new Map<number, ManuscriptChapterSummary>()
  for (const summary of index?.chapterSummaries ?? []) summaryByChapter.set(summary.chapterNumber, summary)

  const blocks: string[] = []
  let totalChars = 0

  for (const target of targets) {
    const remainingBatch = MAX_BATCH_EVIDENCE_CHARS - totalChars - (blocks.length > 0 ? 1 : 0)
    if (remainingBatch < 64) break
    const searchNames = [target.name, ...(target.aliases ?? [])]
    const matchedCandidates: RawCastCandidate[] = []
    const seenKeys = new Set<string>()
    for (const label of searchNames) {
      const key = characterRosterIdentityKey(label)
      const found = byKey.get(key)
      if (found && !seenKeys.has(key)) {
        seenKeys.add(key)
        matchedCandidates.push(found)
      }
    }

    const chapters = candidateChaptersForTarget(target, byKey)
    const relations = [...new Set(matchedCandidates.flatMap(candidate => candidate.relationHints))].slice(0, 4)
    const events = selectTargetEvents(matchedCandidates, chapters, chapters.at(-1), summaryByChapter)
    const excerpts = selectTargetExcerpts(matchedCandidates, target, searchNames, fallbackChapters)
    const targetBudget = Math.min(MAX_TARGET_EVIDENCE_CHARS, remainingBatch)
    const block = formatTargetEvidenceBlock(target, chapters, relations, events, excerpts, english, targetBudget)
    blocks.push(block)
    totalChars += block.length + (blocks.length > 1 ? 1 : 0)
  }

  return blocks.join('\n')
}
