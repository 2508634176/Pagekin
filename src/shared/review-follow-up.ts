import type { Locale } from '../i18n/types'
import { chapterGoalReviewItems, isChapterAvoidGoalId, isChapterGoalCoverageNote, isChapterThreadGoalId, parseChapterGoalReview, threadOutcomeLabel,
  unjudgedChapterGoal, type ChapterGoalEvidence, type ChapterGoalReview, type ChapterGoalReviewItem, type FrozenChapterGoals } from './chapter-goal-review'
import { mergeConsistencyFindingsIntoReview, type ConsistencyFinding, type ReviewLike } from './consistency-preflight'
import { isFollowUpVerdict, type FollowUpItemVerdict, type HumanConfirmedReviewItem } from './human-confirmed-review'
import { computeSegments } from './merge-segments'
import { createQuoteLocator, type LocatedQuote, type QuoteLocator } from './quote-locator'
import { buildReviewGenerationReport, parseReviewJson, type StoredReviewReportRule } from './review-generation-report'
import type { ReviewRevisionMaterials } from './review-revision-generation'
import { writingLanguageText, type WritingLanguage } from './writing-language'

const MAX_NEW_PROBLEMS = 10
const SEVERITIES = ['error', 'warning', 'unknown'] as const

export type FollowUpSeverity = typeof SEVERITIES[number]
export type FollowUpVerdict = FollowUpItemVerdict
export interface FollowUpNote {
  item: number
  category: string
  severity: FollowUpSeverity
  description: string
  quote?: string
  goalId?: string
}
export interface FollowUpAsk extends Omit<FollowUpNote, 'item'> {
  item?: number
  findingId?: string
  skipReason?: string
  kind: 'applied' | 'goal-evidence-changed'
}
export interface ReviewFollowUp {
  version: 1
  cycleId: string
  asked: FollowUpAsk[]
  skipped: FollowUpNote[]
  goals: ChapterGoalReviewItem[]
  changes: Array<{ before: string; after: string }>
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const nonempty = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim())
const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key))
const isSeverity = (value: unknown): value is FollowUpSeverity => SEVERITIES.includes(value as FollowUpSeverity)

function isNote(value: unknown, extraKeys: readonly string[] = []): boolean {
  const note = record(value)
  return !!note && onlyKeys(note, ['item', 'category', 'severity', 'description', 'quote', 'goalId', ...extraKeys])
    && nonempty(note.category) && isSeverity(note.severity) && nonempty(note.description)
    && (note.quote === undefined || typeof note.quote === 'string') && (note.goalId === undefined || nonempty(note.goalId))
}

export function isReviewFollowUp(value: unknown): value is ReviewFollowUp {
  const followUp = record(value)
  return !!followUp && onlyKeys(followUp, ['version', 'cycleId', 'asked', 'skipped', 'goals', 'changes']) && followUp.version === 1
    && nonempty(followUp.cycleId) && Array.isArray(followUp.asked) && Array.isArray(followUp.skipped) && Array.isArray(followUp.changes)
    && followUp.asked.every(ask => isNote(ask, ['kind', 'findingId', 'skipReason']) && (ask.item === undefined || count(ask.item))
      && ['applied', 'goal-evidence-changed'].includes(ask.kind) && (ask.kind !== 'applied' || count(ask.item))
      && (ask.findingId === undefined || nonempty(ask.findingId))
      && (ask.skipReason === undefined || nonempty(ask.skipReason)))
    && followUp.skipped.every(note => isNote(note) && count(note.item))
    && followUp.changes.length > 0 && followUp.changes.every(change => record(change) && onlyKeys(change, ['before', 'after'])
      && typeof change.before === 'string' && typeof change.after === 'string')
    && Array.isArray(followUp.goals) && followUp.goals.every(goal => record(goal)
      && onlyKeys(goal, ['id', 'text', 'status', 'description', 'evidence', 'threadOutcome'])
      && Array.isArray(goal.evidence) && goal.evidence.every((evidence: unknown) => record(evidence) && onlyKeys(evidence as Record<string, unknown>, ['quote', 'start', 'end'])))
    && parseChapterGoalReview({ version: 1, chapterNumber: 1, coverage: 'complete', items: followUp.goals }) !== null
}

export function isFollowUpItem(item: Readonly<Record<string, unknown>>, changes: number): boolean {
  if (item.change !== undefined) return item.follows === undefined && item.verdict === undefined && item.goalId === undefined
    && count(item.change) && item.change >= 1 && item.change <= changes && (item.severity === 'error' || item.severity === 'warning')
  if (item.follows === undefined && item.verdict === undefined) return true
  const follows = record(item.follows)
  return !!follows && onlyKeys(follows, ['item', 'severity']) && count(follows.item) && isSeverity(follows.severity)
    && isFollowUpVerdict(item.verdict) && (item.verdict === 'fixed') === (item.severity === 'pass')
}

const located = (goal: ChapterGoalReviewItem, locator: QuoteLocator): ChapterGoalEvidence[] =>
  goal.evidence.flatMap(evidence => locator.locate(evidence.quote) ?? [])
const needsRecheck = (goal: ChapterGoalReviewItem, locator: QuoteLocator): boolean => goal.status !== 'unknown'
  && (located(goal, locator).length < goal.evidence.length || goal.status === 'completed' && isChapterAvoidGoalId(goal.id))

let lastChanges: { before: string; after: string; changes: ReviewFollowUp['changes'] } | undefined

function changesBetween(before: string, after: string): ReviewFollowUp['changes'] {
  if (before === after) return []
  if (lastChanges?.before !== before || lastChanges.after !== after) lastChanges = { before, after, changes: computeSegments(before, after).flatMap(({ hunk }) => hunk
    ? [{ before: hunk.originalLines.join('\n'), after: hunk.modifiedLines.join('\n') }] : []) }
  return structuredClone(lastChanges.changes)
}

export function hasFollowUpChanges(before: string, after: string): boolean {
  return changesBetween(before, after).length > 0
}

export function planReviewFollowUp(input: {
  cycleId: string
  confirmed: readonly HumanConfirmedReviewItem[]
  previousGoals: readonly ChapterGoalReviewItem[]
  frozenGoals: FrozenChapterGoals
  writingLanguage: WritingLanguage
  before: string
  after: string
  skippedByItemIndex?: ReadonlyMap<number, string>
}): ReviewFollowUp | null {
  const changes = changesBetween(input.before, input.after)
  if (!changes.length) return null
  const locator = createQuoteLocator(input.after)
  const goals = input.frozenGoals.items.flatMap(goal => input.previousGoals.find(previous => previous.id === goal.id && previous.text === goal.text) ?? [])
  const asked: FollowUpAsk[] = [], skipped: FollowUpNote[] = []
  for (const [item, confirmed] of input.confirmed.entries()) {
    const goal = goals.find(candidate => candidate.id === confirmed.goalId)
    const passed = goal ? goal.status === 'completed' : confirmed.severity === 'pass'
    if (confirmed.decision === 'waive' || confirmed.stableFactKey || isChapterGoalCoverageNote(confirmed.description)
      || passed && confirmed.decision === 'ignore') continue
    const note: FollowUpNote = { item, category: confirmed.category, severity: isSeverity(confirmed.severity) ? confirmed.severity : 'warning',
      description: confirmed.description, ...(confirmed.quote?.trim() ? { quote: confirmed.quote } : {}), ...(goal ? { goalId: goal.id } : {}) }
    if (confirmed.decision === 'apply') {
      const skipReason = input.skippedByItemIndex?.get(item)?.trim()
      asked.push({ ...note, kind: 'applied', ...(confirmed.findingId ? { findingId: confirmed.findingId } : {}), ...(skipReason ? { skipReason } : {}) })
    } else if (!goal || !needsRecheck(goal, locator)) skipped.push(note)
  }
  for (const goal of goals) {
    if (!needsRecheck(goal, locator) || asked.some(ask => ask.goalId === goal.id)) continue
    const item = input.confirmed.findIndex(candidate => candidate.goalId === goal.id && candidate.decision === 'ignore' && candidate.severity !== 'pass')
    const [projected] = chapterGoalReviewItems({ version: 1, chapterNumber: input.frozenGoals.chapterNumber, coverage: 'complete', items: [goal] }, input.writingLanguage)
    asked.push({ ...(item < 0 ? {} : { item }), kind: 'goal-evidence-changed', category: String(projected!.category), severity: 'error',
      description: String(projected!.description), quote: goal.evidence.map(evidence => evidence.quote).join('\n'), goalId: goal.id })
  }
  return { version: 1, cycleId: input.cycleId, asked, skipped, goals, changes }
}

interface FollowUpAnswer { status: unknown; quote: string; removed: boolean; reason: string; outcome: unknown }
export interface FollowUpResult {
  previous: ReadonlyMap<number, FollowUpAnswer>
  items: readonly Record<string, unknown>[]
}

export function parseFollowUpResult(content: string, followUp: ReviewFollowUp): FollowUpResult {
  const parsed = record(parseReviewJson(content))
  if (!parsed || !Array.isArray(parsed.items) || !Array.isArray(parsed.checks) || !parsed.checks.length || !(Array.isArray(parsed.previous) || parsed.previous === undefined && !followUp.asked.length))
    throw new Error('invalid follow-up contract')
  const previous = new Map<number, FollowUpAnswer>(), repeated = new Set<number>()
  for (const value of Array.isArray(parsed.previous) ? parsed.previous : []) {
    const answer = record(value), id = Number(answer?.id)
    if (!answer || !Number.isSafeInteger(id)) continue
    if (previous.has(id)) repeated.add(id)
    previous.set(id, { status: answer.status, quote: typeof answer.quote === 'string' ? answer.quote : '',
      removed: answer.removed === true, reason: typeof answer.description === 'string' ? answer.description.trim() : '', outcome: answer.outcome })
  }
  for (const id of repeated) previous.delete(id)
  return { previous, items: parsed.items.map(record).filter(item => item !== null) }
}

interface Judged { verdict: Exclude<FollowUpVerdict, 'skipped'>; quote: LocatedQuote | null; reason: string; answer?: FollowUpAnswer }

function judge(ask: FollowUpAsk, answer: FollowUpAnswer | undefined, locator: QuoteLocator): Judged {
  const quote = answer ? locator.locate(answer.quote) : null, reason = answer?.reason ?? ''
  if (answer?.status === 'open') return { verdict: 'open', quote, reason, answer }
  const lines = ask.quote?.split('\n').filter(line => line.trim()) ?? []
  const originalGone = lines.every(line => !locator.includes(line))
  const proven = ask.goalId && isChapterAvoidGoalId(ask.goalId) ? originalGone
    : quote !== null || !ask.goalId && answer?.removed === true && !answer.quote.trim() && lines.length > 0 && originalGone
  return { verdict: answer?.status === 'fixed' && proven ? 'fixed' : 'unsure', quote, reason, answer }
}

function judgedGoal(goal: ChapterGoalReviewItem, judged: Judged, locator: QuoteLocator, language: WritingLanguage): ChapterGoalReviewItem {
  const unjudged = unjudgedChapterGoal(goal, language), thread = isChapterThreadGoalId(goal.id)
  const description = judged.reason || unjudged.description
  if (judged.verdict === 'fixed') {
    const stated = judged.answer?.outcome
    const threadOutcome = !thread ? undefined : stated === 'resolved' || stated === 'advanced' ? stated
      : goal.threadOutcome === 'resolved' ? 'resolved' as const : 'advanced' as const
    return { id: goal.id, text: goal.text, status: 'completed', evidence: isChapterAvoidGoalId(goal.id) ? [] : [judged.quote!],
      description: `${threadOutcome ? threadOutcomeLabel(threadOutcome, language) : ''}${description}`, ...(threadOutcome ? { threadOutcome } : {}) }
  }
  if (judged.verdict === 'unsure') return judged.answer?.status === 'unsure' ? { ...unjudged, description } : unjudged
  if (thread) return { ...unjudged, description: `${threadOutcomeLabel('unaddressed', language)}${description}`, threadOutcome: 'unaddressed' }
  const evidence = judged.quote ? [judged.quote] : goal.status === 'unmet' ? located(goal, locator) : []
  return { ...unjudged, description, ...(evidence.length && goal.status !== 'unknown' ? { status: 'unmet' as const, evidence } : {}) }
}

const leftUnjudged = (goal: ChapterGoalReviewItem, judged: Judged, result: ChapterGoalReviewItem): boolean =>
  result.status === 'unknown' && !isChapterThreadGoalId(goal.id) && judged.answer?.status !== 'unsure'
    && !(judged.verdict === 'open' && goal.status === 'unknown')

export function buildFollowUpReport(input: {
  content: string
  sourceContent: string
  frozenGoals: FrozenChapterGoals
  writingLanguage: WritingLanguage
  uiLocale: Locale
  preflightFindings: readonly ConsistencyFinding[]
  followUp: ReviewFollowUp
}): ReviewLike & { items: Array<Record<string, unknown>> } {
  const { followUp, writingLanguage } = input, locator = createQuoteLocator(input.sourceContent)
  const result = parseFollowUpResult(input.content, followUp)
  const judged = followUp.asked.map((ask, index) => ({ ask, ...judge(ask, result.previous.get(index + 1), locator) }))
  const severityOf = (verdict: Judged['verdict'], original: FollowUpSeverity) =>
    verdict === 'fixed' ? 'pass' : verdict === 'open' ? original : 'unknown'

  let incomplete = input.frozenGoals.items.length > followUp.goals.length
  const goals = input.frozenGoals.items.map((goal): ChapterGoalReviewItem => {
    const previous = followUp.goals.find(candidate => candidate.id === goal.id)
    if (!previous) return unjudgedChapterGoal(goal, writingLanguage)
    const answer = judged.find(({ ask }) => ask.goalId === goal.id)
    if (!answer) {
      incomplete ||= !isChapterThreadGoalId(goal.id) && previous.description === unjudgedChapterGoal(goal, writingLanguage).description
      return { ...previous, evidence: located(previous, locator) }
    }
    const next = judgedGoal(previous, answer, locator, writingLanguage)
    incomplete ||= leftUnjudged(previous, answer, next)
    return next
  })
  incomplete ||= input.frozenGoals.coverage === 'complete' && goals.length > 0 && goals.every(goal => isChapterThreadGoalId(goal.id) && !goal.threadOutcome)
  const goalReview: ChapterGoalReview = { version: 1, chapterNumber: input.frozenGoals.chapterNumber, items: goals,
    coverage: incomplete ? 'unknown' : input.frozenGoals.coverage }
  const goalItems = chapterGoalReviewItems(goalReview, writingLanguage).map(item => {
    const answer = judged.find(({ ask }) => ask.goalId !== undefined && ask.goalId === item.goalId)
    const skipped = followUp.skipped.find(note => note.goalId !== undefined && note.goalId === item.goalId)
    if (skipped) return { ...item, follows: { item: skipped.item, severity: skipped.severity }, verdict: 'skipped' }
    if (answer?.ask.item === undefined) return item
    const follows = { item: answer.ask.item, severity: answer.ask.severity }
    if (answer.ask.kind === 'applied') return { ...item, follows, verdict: answer.verdict }
    return answer.verdict === 'fixed' ? item : { ...item, follows, verdict: 'skipped' }
  })

  const answered = judged.filter(({ ask }) => !ask.goalId).map(({ ask, verdict, quote }) => {
    const shown = verdict === 'fixed' ? quote?.quote : verdict === 'open' ? quote?.quote ?? ask.quote : ask.quote
    return { category: ask.category, severity: severityOf(verdict, ask.severity), description: ask.description,
      ...(shown ? { quote: shown } : {}), follows: { item: ask.item, severity: ask.severity }, verdict }
  })
  const problems = result.items.flatMap(item => {
    const quote = typeof item.quote === 'string' ? locator.locate(item.quote) : null
    return quote && count(item.change) && item.change >= 1 && item.change <= followUp.changes.length
      && (item.severity === 'error' || item.severity === 'warning') && nonempty(item.category) && nonempty(item.description)
      ? [{ category: item.category.trim(), severity: item.severity, description: item.description.trim(), quote: quote.quote, change: item.change }] : []
  }).slice(0, MAX_NEW_PROBLEMS)
  const kept = followUp.skipped.filter(note => !note.goalId).map(({ item, severity, ...note }) =>
    ({ category: note.category, severity, description: note.description, ...(note.quote ? { quote: note.quote } : {}), follows: { item, severity }, verdict: 'skipped' }))

  const ticked = judged.filter(({ ask }) => ask.kind === 'applied')
  const tally = (verdict: Judged['verdict']) => ticked.filter(answer => answer.verdict === verdict).length
  const summary = input.uiLocale === 'en-US'
    ? `Of ${ticked.length} selected: ${tally('fixed')} fixed, ${tally('open')} not fixed, ${tally('unsure')} unclear. New issues in the changes: ${problems.length}.`
    : `上次勾选 ${ticked.length} 条：已改好 ${tally('fixed')}，没改好 ${tally('open')}，说不准 ${tally('unsure')}。改动处新问题 ${problems.length} 条。`
  return mergeConsistencyFindingsIntoReview({ summary, items: [...answered, ...problems, ...kept, ...goalItems], goalReview,
    followUp: { cycleId: followUp.cycleId, changes: followUp.changes.length } } as ReviewLike, input.preflightFindings, input.uiLocale)
}

export function buildFrozenReviewReport(context: Pick<ReviewRevisionMaterials, 'source' | 'frozenGoals' | 'writingLanguage' | 'uiLocale'
  | 'preflightFindings' | 'followUp'>, content: string, rule: StoredReviewReportRule): ReturnType<typeof buildReviewGenerationReport> {
  const input = { content, sourceContent: context.source.content, frozenGoals: context.frozenGoals, writingLanguage: context.writingLanguage,
    uiLocale: context.uiLocale, preflightFindings: context.preflightFindings }
  return context.followUp ? buildFollowUpReport({ ...input, followUp: context.followUp })
    : buildReviewGenerationReport({ ...input, reportVersion: rule.reportVersion ?? 1, previousChapterItems: rule.previousChapterItems })
}

export function followUpPrompt(followUp: ReviewFollowUp, goals: FrozenChapterGoals, language: WritingLanguage): string {
  const text = (zh: string, en: string) => writingLanguageText(language, zh, en)
  const notes = followUp.asked.map((ask, index) => {
    const kept = followUp.goals.find(goal => goal.id === ask.goalId && goal.status === 'completed' && isChapterAvoidGoalId(goal.id))
    const note = ask.kind === 'applied' ? ask.description : kept ? text(
      `上次核对时，正文没有写这件事。改稿可能把它写了进来，请通读现在的正文：仍没有写判 fixed，quote 写空字符串；写了判 open，quote 取写了它的那一句。目标：${kept.text}`,
      `The chapter did not contain this at the last check. The revision may have added it, so read the whole current text: fixed if it is still absent, with an empty quote; open if it is there, quoting the sentence that contains it. Goal: ${kept.text}`) : text(
      `改稿后，这个目标原来依据的原句有变动，请按现在的正文重新核对。已做到判 fixed，没做到判 open。目标和上次的判断：${ask.description}`,
      `The sentences this goal relied on changed. Check the goal against the current text: fixed if it is met, open if it is not. Goal and last judgment: ${ask.description}`)
    const outcome = ask.goalId && isChapterThreadGoalId(ask.goalId) ? text(
      '（这是线索目标：判 fixed 时另加 "outcome"，正文明确交代了结果、真相或收束填 resolved，只是有实质新进展填 advanced。）',
      ' (This is a thread goal: for fixed, also add "outcome": resolved if the text explicitly settles its outcome, truth or closure; advanced if it only gives a substantive new development.)') : ''
    const skipNote = ask.skipReason
      ? text(
          `\n修稿未改理由：${ask.skipReason}（请独立对照原文与作者设定核实后再判 open / unsure / fixed。）`,
          `\nRevision skip reason: ${ask.skipReason} (Verify independently against the manuscript and author settings before deciding open / unsure / fixed.)`,
        )
      : ''
    return language === 'en-US' ? { id: index + 1, category: ask.category, note: note + outcome + skipNote, original_quote: ask.quote ?? '' }
      : { id: index + 1, 类别: ask.category, 意见: note + outcome + skipNote, 原引文: ask.quote ?? '' }
  })
  const changes = followUp.changes.map(({ before, after }, index) => text(
    `改动${index + 1}\n原文：${before || '（新增段落）'}\n现在：${after || '（已删除）'}`,
    `Change ${index + 1}\nBefore: ${before || '(new paragraph)'}\nNow: ${after || '(deleted)'}`)).join('\n\n')
  return text(`【本次任务改为：修稿后的复查（以本段的任务和返回格式为准，取代前面的返回格式）】
待审章节是按上一轮意见修改后的正文。做两件事：
一、逐条核对上一轮意见，每条都要答，id 不能漏：fixed（原来的问题已经不存在）、open（问题还在，或只是换了说法）、unsure（判断不了，或这条意见对照作者设定本来就不成立）。description 一句话写依据。判 fixed 时 quote 必须是待审章节现在的逐字原文，取能说明问题已解决的那一句，不要改标点，不要拼接；如果问题是靠删掉内容解决的、没有可引的句子，quote 写空字符串并把 removed 设为 true。判 open 时 quote 取问题仍在的那一句逐字原文。
二、逐处检查下面列出的改动。先在 checks 里写出每处改动改掉或新增了哪些事实（谁、数量、日期、时间先后、谁欠谁、东西在哪、谁知道什么），再拿这些事实去对照三处：本章没有改动的其他段落（别处提到同一事实的句子是否还和它一致）、上一章结尾已经发生的事、作者设定和本章目标。对不上的写进 items。没有改动的段落自己跟自己的问题不要提；但「改动后的段落与没改的段落对不上」要提，quote 取任意一边的原文。没有问题就返回空数组。
只返回 JSON：{"previous":[{"id":1,"status":"fixed|open|unsure","quote":"现在正文里的逐字原文","removed":false,"description":"依据"}],"checks":[{"change":1,"facts":"改了哪些事实","against":"对照到的其他句子或设定","ok":true}],"items":[{"change":1,"category":"类别","quote":"现在正文里的逐字原文","description":"问题","severity":"error|warning"}],"summary":"一句话"}

【本章目标】
${goals.items.map(goal => `- ${goal.text}`).join('\n')}

【上一轮意见】
${JSON.stringify(notes)}

【本轮改动】
${changes}`, `[Task changed: follow-up after a revision (this section's task and output format replace those above)]
The chapter under review has been revised from the previous notes. Do two things:
1. Judge every previous note; never skip an id: fixed (the original problem no longer exists), open (it is still there, or only reworded), unsure (cannot tell, or the note was never valid against the author's settings). Give the basis in one sentence in description. For fixed, quote must be verbatim current text: the one sentence that shows the problem is solved, with punctuation unchanged and nothing spliced. If the problem was solved by deleting content and there is nothing to quote, use an empty quote and set removed to true. For open, quote the sentence where the problem remains.
2. Check each change listed below. First write in checks which facts each change altered or added (who, amounts, dates, order of events, who owes whom, where things are, who knows what). Then compare those facts with: other unchanged paragraphs in this chapter that mention the same fact, what already happened at the end of the previous chapter, and the author's settings and chapter goals. Put mismatches in items. Do not report problems between unchanged paragraphs; do report a changed paragraph that contradicts an unchanged one, quoting either side. Return an empty array when there is none.
Return JSON only: {"previous":[{"id":1,"status":"fixed|open|unsure","quote":"verbatim current text","removed":false,"description":"basis"}],"checks":[{"change":1,"facts":"facts changed","against":"other sentence or setting compared","ok":true}],"items":[{"change":1,"category":"category","quote":"verbatim current text","description":"problem","severity":"error|warning"}],"summary":"one sentence"}

[Chapter goals]
${goals.items.map(goal => `- ${goal.text}`).join('\n')}

[Previous notes]
${JSON.stringify(notes)}

[Changes]
${changes}`)
}

export const followUpContract = (language: WritingLanguage): string => writingLanguageText(language,
  '【硬性要求】只重新输出一个完整 JSON，根字段为 previous、checks、items、summary，格式以上方「修稿后的复查」为准。previous 对上一轮意见逐条作答，id 不能漏；items 最多 10 条，没有问题就是空数组。不输出 Markdown、解释或思考过程。',
  '[Hard requirement] Output one complete JSON with root fields previous, checks, items and summary, in the format of the follow-up task above. previous answers every note without skipping an id; items has at most 10 entries and is an empty array when there is no problem. No Markdown, explanation or reasoning.')
