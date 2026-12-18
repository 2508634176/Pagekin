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

function compareCodepoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function aliasKey(name: string): string {
  return name.trim().toLocaleLowerCase('en-US')
}

export function normalizeCharacterAliases(raw: unknown, primaryName: string): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const primaryKey = aliasKey(primaryName)
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    const key = aliasKey(trimmed)
    if (key === primaryKey || seen.has(key)) continue
    seen.add(key)
    normalized.push(trimmed)
  }
  return normalized.length > 0 ? normalized : undefined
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

function extractMentionExcerpt(content: string, terms: readonly string[], maxChars = MAX_EXCERPT_CHARS): string | undefined {
  const cleanTerms = terms.map(term => term.trim()).filter(Boolean)
  if (!content.trim() || cleanTerms.length === 0) return undefined
  let matchIndex = -1
  let matchLength = 0
  for (const term of cleanTerms) {
    const index = content.indexOf(term)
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

interface MutableCandidate {
  rawName: string
  chapters: Set<number>
  eventsByChapter: Map<number, string>
  relationHints: Set<string>
}

export function buildManuscriptCastIndex(input: ManuscriptCastIndexInput): ManuscriptCastIndex {
  const candidatesByName = new Map<string, MutableCandidate>()
  const chapterByNumber = new Map(input.chapters.map(chapter => [chapter.number, chapter]))
  const chapterSummaries: ManuscriptChapterSummary[] = []

  const ensureCandidate = (rawName: string): MutableCandidate | undefined => {
    const trimmed = rawName.trim()
    if (!trimmed) return undefined
    let entry = candidatesByName.get(trimmed)
    if (!entry) {
      entry = { rawName: trimmed, chapters: new Set(), eventsByChapter: new Map(), relationHints: new Set() }
      candidatesByName.set(trimmed, entry)
    }
    return entry
  }

  const orderedBlueprints = [...input.blueprints].sort((left, right) => left.chapterNumber - right.chapterNumber)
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
      const candidate = ensureCandidate(name)
      if (!candidate) continue
      candidate.chapters.add(blueprint.chapterNumber)
      if (keyEvents) candidate.eventsByChapter.set(blueprint.chapterNumber, keyEvents)
    }
    for (const hint of blueprint.relationshipHints ?? []) {
      const from = hint.from.trim()
      const to = hint.to.trim()
      const relation = hint.relation.trim()
      if (!from || !to || !relation || from === to) continue
      const text = `${from}→${to}: ${relation}`
      for (const endpoint of [from, to]) {
        const candidate = ensureCandidate(endpoint)
        if (!candidate) continue
        candidate.chapters.add(blueprint.chapterNumber)
        if (keyEvents && !candidate.eventsByChapter.has(blueprint.chapterNumber)) {
          candidate.eventsByChapter.set(blueprint.chapterNumber, keyEvents)
        }
        candidate.relationHints.add(text)
      }
    }
  }

  for (const note of input.chapterNotes ?? []) {
    const summary = note.chapterNotes.trim()
    for (const name of note.unresolvedNames ?? []) {
      const candidate = ensureCandidate(name)
      if (!candidate) continue
      candidate.chapters.add(note.chapterNumber)
      if (summary && !candidate.eventsByChapter.has(note.chapterNumber)) {
        candidate.eventsByChapter.set(note.chapterNumber, summary)
      }
    }
  }

  const rawList = [...candidatesByName.values()].map(entry => {
    const chapters = [...entry.chapters].sort((left, right) => left - right)
    return {
      entry,
      chapters,
      firstChapter: chapters[0] ?? 1,
      lastChapter: chapters[chapters.length - 1] ?? 1,
    }
  }).sort((left, right) => (
    right.chapters.length - left.chapters.length
    || left.firstChapter - right.firstChapter
    || compareCodepoints(left.entry.rawName, right.entry.rawName)
  ))

  let totalExcerptChars = 0
  const candidates: RawCastCandidate[] = rawList.map(({ entry, chapters, firstChapter, lastChapter }) => {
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
    const excerpts: CastChapterExcerpt[] = []
    let candidateExcerptChars = 0
    for (const chapterNumber of selectedChapters) {
      if (excerpts.length >= MAX_EXCERPTS_PER_CANDIDATE) break
      const remainingTotal = MAX_TOTAL_EXCERPT_CHARS - totalExcerptChars
      const remainingCandidate = MAX_EXCERPT_CHARS_PER_CANDIDATE - candidateExcerptChars
      const limit = Math.min(MAX_EXCERPT_CHARS, remainingCandidate, remainingTotal)
      if (limit < 40) break
      const chapter = chapterByNumber.get(chapterNumber)
      if (!chapter) continue
      const excerpt = extractMentionExcerpt(chapter.content, [entry.rawName], limit)
      if (!excerpt) continue
      excerpts.push({ chapterNumber, text: excerpt })
      candidateExcerptChars += excerpt.length
      totalExcerptChars += excerpt.length
    }
    return {
      rawName: entry.rawName,
      chapters,
      firstChapter,
      lastChapter,
      sampleEvents,
      relationHints,
      excerpts,
    }
  })

  return { candidates, chapterSummaries }
}

function candidateChaptersForTarget(
  target: { name: string; aliases?: readonly string[]; evidenceChapters?: readonly number[] },
  byKey: ReadonlyMap<string, RawCastCandidate>,
): number[] {
  const chapters = new Set<number>()
  for (const label of [target.name, ...(target.aliases ?? [])]) {
    const candidate = byKey.get(aliasKey(label))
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
  const byKey = new Map<string, RawCastCandidate>()
  for (const candidate of index?.candidates ?? []) byKey.set(aliasKey(candidate.rawName), candidate)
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
    if (overflowNames.length > 0) {
      const overflowLine = english
        ? `- Remaining cast names: ${overflowNames.join(', ')}`
        : `- 其余出场名录：${overflowNames.join('、')}`
      lines.push(overflowLine)
      usedChars += overflowLine.length + 1
    }
    sections.push(lines.join('\n'))
  }

  if (index.chapterSummaries.length > 0) {
    const header = english
      ? `[Whole-book chapter blueprint digest (${index.chapterSummaries.length} chapters)]`
      : `【全书分章蓝图摘要（共 ${index.chapterSummaries.length} 章）】`
    const lines = [header]
    usedChars += header.length
    for (const chapter of index.chapterSummaries) {
      const title = chapter.title ? ` ${chapter.title}` : ''
      const cast = chapter.characters.length > 0
        ? (english ? ` [cast: ${chapter.characters.join(', ')}]` : ` [人物：${chapter.characters.join('、')}]`)
        : ''
      const line = english
        ? `- Ch ${chapter.chapterNumber}${title}: ${chapter.keyEvents}${cast}`
        : `- 第${chapter.chapterNumber}章${title}：${chapter.keyEvents}${cast}`
      if (usedChars + line.length + 1 > MAX_GLOBAL_PROMPT_CHARS) break
      lines.push(line)
      usedChars += line.length + 1
    }
    sections.push(lines.join('\n'))
  }

  return sections.join('\n\n')
}

export function buildGroundedBatchEvidence(
  targets: readonly { name: string; note?: string; aliases?: readonly string[]; evidenceChapters?: readonly number[] }[],
  index: ManuscriptCastIndex | undefined,
  fallbackChapters: readonly { number: number; title: string; content: string }[],
  writingLanguage: WritingLanguage,
): string {
  const english = writingLanguage === 'en-US'
  const byKey = new Map<string, RawCastCandidate>()
  for (const candidate of index?.candidates ?? []) byKey.set(aliasKey(candidate.rawName), candidate)
  const summaryByChapter = new Map<number, ManuscriptChapterSummary>()
  for (const summary of index?.chapterSummaries ?? []) summaryByChapter.set(summary.chapterNumber, summary)

  const blocks: string[] = []
  let totalChars = 0

  for (const target of targets) {
    if (totalChars >= MAX_BATCH_EVIDENCE_CHARS) break
    const searchNames = [target.name, ...(target.aliases ?? [])]
    const matchedCandidates: RawCastCandidate[] = []
    const seenRaw = new Set<string>()
    for (const label of searchNames) {
      const found = byKey.get(aliasKey(label))
      if (found && !seenRaw.has(found.rawName)) {
        seenRaw.add(found.rawName)
        matchedCandidates.push(found)
      }
    }

    const chapters = candidateChaptersForTarget(target, byKey)
    const lastChapter = chapters.at(-1)
    const headerParts = [target.name]
    if (target.aliases?.length) {
      headerParts.push(english ? `aliases: ${target.aliases.join(', ')}` : `别名：${target.aliases.join('、')}`)
    }
    if (target.note) headerParts.push(target.note)
    if (chapters.length > 0) {
      headerParts.push(english
        ? `chapters: ${chapters.slice(0, 8).join(', ')}${chapters.length > 8 ? ` ... (latest ch ${lastChapter})` : ` (latest ch ${lastChapter})`}`
        : `出场章：${chapters.slice(0, 8).join('、')}${chapters.length > 8 ? `…（末见第${lastChapter}章）` : `（末见第${lastChapter}章）`}`)
    }
    const lines: string[] = [`- ${headerParts.join(' | ')}`]

    const relations = [...new Set(matchedCandidates.flatMap(candidate => candidate.relationHints))].slice(0, 4)
    if (relations.length > 0) {
      lines.push(english ? `  Relations: ${relations.join('; ')}` : `  关系线索：${relations.join('；')}`)
    }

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
    if (events.length > 0) {
      lines.push(english ? `  Events: ${events.join(' | ')}` : `  情节摘要：${events.join(' | ')}`)
    }

    const byChapterExcerpt = new Map<number, CastChapterExcerpt>()
    for (const candidate of matchedCandidates) {
      for (const excerpt of candidate.excerpts) {
        if (!byChapterExcerpt.has(excerpt.chapterNumber)) byChapterExcerpt.set(excerpt.chapterNumber, excerpt)
      }
    }
    const uniqueExcerpts = [...byChapterExcerpt.values()].sort((left, right) => left.chapterNumber - right.chapterNumber)
    const excerpts: CastChapterExcerpt[] = []
    if (uniqueExcerpts.length <= 3) {
      excerpts.push(...uniqueExcerpts)
    } else {
      const latestExcerpt = uniqueExcerpts[uniqueExcerpts.length - 1]!
      const preferredChapters = new Set(target.evidenceChapters ?? [])
      const earlier = uniqueExcerpts.slice(0, -1).sort((left, right) => {
        const leftPreferred = preferredChapters.has(left.chapterNumber) ? 0 : 1
        const rightPreferred = preferredChapters.has(right.chapterNumber) ? 0 : 1
        return leftPreferred - rightPreferred || left.chapterNumber - right.chapterNumber
      })
      excerpts.push(...earlier.slice(0, 2), latestExcerpt)
      excerpts.sort((left, right) => left.chapterNumber - right.chapterNumber)
    }
    if (excerpts.length === 0) {
      const fallbackMatches: CastChapterExcerpt[] = []
      for (const chapter of fallbackChapters) {
        const found = extractMentionExcerpt(chapter.content, searchNames)
        if (found) fallbackMatches.push({ chapterNumber: chapter.number, text: found })
      }
      if (fallbackMatches.length <= 2) excerpts.push(...fallbackMatches)
      else excerpts.push(fallbackMatches[0]!, fallbackMatches[fallbackMatches.length - 1]!)
    }
    for (const excerpt of excerpts) {
      lines.push(english
        ? `  Excerpt (ch ${excerpt.chapterNumber}): ${excerpt.text}`
        : `  原文片段（第${excerpt.chapterNumber}章）：${excerpt.text}`)
    }

    const targetBudget = Math.min(MAX_TARGET_EVIDENCE_CHARS, MAX_BATCH_EVIDENCE_CHARS - totalChars)
    const block = truncateText(lines.join('\n'), targetBudget)
    blocks.push(block)
    totalChars += block.length + 1
  }

  return blocks.join('\n')
}
