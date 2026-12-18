import type { LocalizedText } from '../../i18n/core'
import type { Locale } from '../../i18n/types'
import type { MainGenerationRunHandle, MainGenerationRunView } from '../../services/generation/generation-runtime'
import type { GenerationBudgetDiagnostic } from '../../services/generation/task-budget-planner'
import { canCommitRecoveredReview, nextReviewPurpose } from '../../services/workflows/commands/review-chapter.command'
import { canCommitRecoveredParagraphRevision, nextParagraphRevisionPurpose } from '../../services/workflows/commands/refine-from-review.command'
import { withoutDraftReconciliationArtifacts } from '../../shared/draft-reconciliation'
import { DRAFT_VISIBLE_TEXT_VERSION, isDraftVisibleTextVersion, splitDraftReply } from '../../shared/draft-visible-text'
import type { EditorInlineRecovery } from '../../shared/editor-inline-generation'
import type { GenerationBatchHistory, GenerationRecoveryContext, GenerationRecoveryList } from '../../shared/generation-owner-contract'
import { plotOutlineSourceInvalidText } from '../../shared/plot-outline-contract'
import { pluralEn } from '../../shared/plural-en'
import { editorCanContinue, reviewCanResume } from '../../shared/recovery-actions'
import type { RecoveryCandidate } from '../../shared/recovery-candidate'
import { buildReviewCycleRecheckReport, recheckCommitPolicy, type ReviewCycleRecheckContext } from '../../shared/review-cycle'
import { buildFrozenReviewReport } from '../../shared/review-follow-up'
import { CURRENT_REVIEW_REPORT_VERSION, parseReviewGenerationResult } from '../../shared/review-generation-report'
import { formatParagraphPatchDigest } from '../../shared/paragraph-revision'
import { REVIEW_REQUESTS_PER_PURPOSE, reviewWordsPerChapter, type ReviewRevisionRecovery } from '../../shared/review-revision-generation'
import { workflowResourceKey, type WorkflowRun } from '../../stores/workflow-store'
import type { NoticeTone } from '../ui/Notice'

export type RecoveryEntry = CandidateEntry | PlanningEntry | EditorEntry | ReviewEntry | BatchEntry | DraftEntry

export interface RecoveryText {
  id: string
  text: string
}

interface Usage {
  budget?: readonly GenerationBudgetDiagnostic[]
  usage?: string
}

export interface CandidateEntry {
  kind: 'candidate'
  key: string
  title: string
  staleNote?: string
  text: string
  canContinue: boolean
  candidate: RecoveryCandidate
}

export interface PlanningEntry {
  kind: 'planning'
  key: string
  title: string
  meta: string
  note: string
  actionLabel: string
  canDismiss: boolean
  earlier: PlanningEntry[]
  labels: { earlier: string }
  recovery: GenerationRecoveryContext
}

export interface EditorEntry extends Usage {
  kind: 'editor'
  key: string
  title: string
  selectedText: string
  instructionNote?: string
  conflictNote?: string
  suggestions: (RecoveryText & { incompleteNote?: string })[]
  tails: RecoveryText[]
  documentText: string
  canContinue: boolean
  labels: { copySuggestion: string; copyTail: string; copyDocument: string; continue: string }
  recovery: EditorInlineRecovery
}

export interface ReviewText extends RecoveryText {
  display: string
}

export interface ReviewEntry extends Usage {
  kind: 'review'
  key: string
  chapterNumber: number
  title: string
  notes: string[]
  artifacts: ReviewText[]
  tails: ReviewText[]
  actionLabel: string
  canAct: boolean
  saved: boolean
  labels: { copy: string; copyTail: string }
  view: MainGenerationRunView
}

export interface BatchEntry {
  kind: 'batch'
  key: string
  title: string
  batchId: string
  batch: Pick<GenerationBatchHistory, 'models' | 'stalled'>
  range: { startChapter: number; endChapter: number }
  handle: MainGenerationRunHandle
}

export interface DraftEntry extends Usage {
  kind: 'draft'
  key: string
  chapterNumber?: number
  title: string
  artifacts: (RecoveryText & { selectable: boolean })[]
  tails: RecoveryText[]
  note: string
  actionLabel: string
  changed: boolean
  needsPick: boolean
  labels: { copy: string; tailLead: string }
  view: MainGenerationRunView
}

export interface RecoverySources extends Omit<GenerationRecoveryList, 'partial'> {
  candidates: readonly RecoveryCandidate[]
}

export const EMPTY_RECOVERY_SOURCES: RecoverySources = { candidates: [], planning: [], editors: [], reviews: [], batches: [], drafts: [] }

function lang(locale: Locale) {
  return (zh: string, en: string) => locale === 'en-US' ? en : zh
}

function usageOf(view: Pick<MainGenerationRunView, 'budgetDiagnostics' | 'ledger'>, locale: Locale): Usage {
  const t = lang(locale)
  return {
    budget: view.budgetDiagnostics,
    usage: view.ledger ? t(`已用 ${view.ledger.physicalRequests} 次请求`, `${view.ledger.physicalRequests} ${pluralEn(view.ledger.physicalRequests, 'request')} used`) : undefined,
  }
}

export const hasText = (item: { text: string }) => item.text.trim().length > 0

const texts = (items: readonly { attemptId: string; text: string }[] | undefined): RecoveryText[] =>
  (items ?? []).filter(hasText).map(item => ({ id: item.attemptId, text: item.text }))

export function candidateEntry(candidate: RecoveryCandidate, locale: Locale): CandidateEntry {
  const t = lang(locale)
  return {
    kind: 'candidate',
    key: candidate.candidateId,
    title: t(
      `恢复候选 · 第${candidate.chapterNumber}章 ${candidate.chapterTitle}`,
      `Recovery candidate · Chapter ${candidate.chapterNumber} ${candidate.chapterTitle}`,
    ),
    staleNote: candidate.sourceCurrent ? undefined : t('源章节已变化；可复制或放弃，但不能直接继续。', 'The source chapter changed. You can copy or discard this candidate, but cannot continue it directly.'),
    text: candidate.visibleText,
    canContinue: candidate.sourceCurrent,
    candidate,
  }
}

const chapterSpan = (range: { from: number; to: number }) => range.from === range.to ? `${range.from}` : `${range.from}–${range.to}`

export function planningTitle(recovery: Pick<GenerationRecoveryContext, 'plotOutlineRecovery' | 'plotOutline' | 'planningDraft'>, locale: Locale): string {
  const t = lang(locale)
  const outline = Boolean(recovery.plotOutlineRecovery)
  const range = recovery.planningDraft?.requestedRange ?? (outline ? recovery.plotOutline?.range : undefined)
  if (!range) return outline ? t('大纲恢复稿', 'Outline recovery draft') : t('蓝图恢复稿', 'Blueprint recovery draft')
  const chapters = chapterSpan(range)
  return outline ? t(`大纲恢复稿 · 第 ${chapters} 章`, `Outline recovery draft · ch. ${chapters}`)
    : t(`蓝图恢复稿 · 第 ${chapters} 章`, `Blueprint recovery draft · ch. ${chapters}`)
}

type OutlineRecoverySource = Pick<GenerationRecoveryContext, 'plotOutline' | 'plotOutlineRecovery' | 'planningContinuation'>

export interface OutlineRecoveryGuide {
  kind: 'unavailable' | 'regenerate' | 'continued' | 'saved' | 'waiting' | 'editable'
  tone: NoticeTone
  title: string | null
  note: string | null
  continuable: boolean
  primary: 'save' | 'continue' | null
  showRemaining: boolean
  restart: { from: number; to: number } | null
}

export function outlineRecoveryGuide(recovery: OutlineRecoverySource, snapshot: 'pending' | 'saved' | undefined, locale: Locale): OutlineRecoveryGuide {
  const t = lang(locale)
  const candidate = recovery.plotOutlineRecovery, outline = recovery.plotOutline, continuation = recovery.planningContinuation
  const continuable = Boolean(continuation?.remainingRange) && ['ready', 'continued'].includes(continuation?.state ?? '')
  const guide = (kind: OutlineRecoveryGuide['kind'], tone: NoticeTone, title: string | null, note: string | null,
    restart: OutlineRecoveryGuide['restart'] = null): OutlineRecoveryGuide => ({
    kind, tone, title, note, restart, continuable: kind === 'regenerate' ? false : continuable,
    primary: kind === 'regenerate' ? null : continuable ? 'continue' : kind === 'editable' ? 'save' : null,
    showRemaining: kind !== 'regenerate' && kind !== 'unavailable',
  })
  const unavailable = () => guide('unavailable', 'warn', t('恢复内容暂时无法读取', 'Recovery content is unavailable'), t('请重新打开恢复稿。', 'Reopen the recovery draft.'))
  if (!candidate) return unavailable()
  const blocked = candidate.writeState?.kind === 'blocked' ? candidate.writeState.reason : null
  const resendingSave = snapshot === 'pending' && Boolean(candidate.saved)
  const saved = snapshot === 'saved' || snapshot !== 'pending' && Boolean(candidate.saved || blocked === 'author-saved')

  if (continuation?.state === 'continued') {
    const back = t('点「继续生成缺少的章节」回到那一次生成。', 'Click “Generate remaining chapters” to go back to that run.')
    return guide('continued', 'info', saved ? t('本次恢复已保存，也已接着生成过', 'This recovery is saved and was already continued')
      : t('这批大纲已经接着生成过', 'This outline batch was already continued'),
    saved ? continuable ? back : null : continuable ? t(`不能再保存。${back}`, `It can no longer be saved. ${back}`) : t('不能再保存。', 'It can no longer be saved.'))
  }
  if ((blocked === 'source-changed' || blocked === 'source-invalid') && !resendingSave) {
    const remaining = candidate.saved?.remainingRange
    if (saved && remaining) {
      return guide('regenerate', 'warn', t('本次恢复已保存，但不能接着生成', 'This recovery is saved, but generation cannot continue'),
        t(`大纲、设定或模型改过。请从第 ${remaining.from} 章重新生成。`,
          `The outline, settings, or model changed. Generate again from chapter ${remaining.from}.`),
        remaining)
    }
    if (!saved) {
      return guide('regenerate', 'warn', t('不能保存，也不能继续生成', 'This draft cannot be saved or continued'),
        outlineSourceInvalidNote(recovery, locale) ?? outlineSourceChangedNote(recovery, locale), blocked === 'source-changed' ? outline?.range ?? null : null)
    }
  }
  if (saved) {
    return guide('saved', 'ok', t('本次恢复已保存，后续修改仅供复制。', 'This recovery is saved. Further edits can only be copied.'),
      continuable ? t('点「继续生成缺少的章节」接着生成。', 'Click “Generate remaining chapters” to keep going.') : null)
  }
  if (blocked === 'in-flight') {
    return guide('waiting', 'info', t('大纲还在生成', 'The outline is still generating'),
      t('生成结束后才能保存或继续。恢复稿可以先编辑、复制。', 'Save or continue after it finishes. You can edit or copy this draft meanwhile.'))
  }
  return outline ? guide('editable', 'info', null, null) : unavailable()
}

export function outlineRecoveryViewOnly(guide: Pick<OutlineRecoveryGuide, 'kind'> | null): boolean {
  return guide?.kind === 'regenerate' || guide?.kind === 'continued'
}

export function planningMeta(recovery: Pick<GenerationRecoveryContext, 'planningContinuation' | 'planningDraft' | 'plotOutlineRecovery' | 'plotOutline'>, locale: Locale): string {
  const t = lang(locale)
  const regenerate = recovery.plotOutlineRecovery && outlineRecoveryGuide(recovery, undefined, locale).kind === 'regenerate'
  const remaining = regenerate ? undefined : recovery.planningContinuation?.remainingRange
  const createdAt = recovery.planningDraft?.createdAtMs
  return [
    remaining && t(`缺第 ${chapterSpan(remaining)} 章`, `Missing ch. ${chapterSpan(remaining)}`),
    createdAt !== undefined && t(`${planningTime(createdAt, locale)} 生成`, `Generated ${planningTime(createdAt, locale)}`),
  ].filter(Boolean).join(' · ')
}

function planningTime(ms: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms)
}

export function planningRemainingText(range: { from: number; to: number }, target: string, text: LocalizedText): string {
  return range.from === range.to
    ? text(`待完成第 ${range.from} 章，每章目标 ${target}。`, `Chapter ${range.from} remains. Target ${target} per chapter.`, `第${range.from}章が未完了です。1章あたりの目標は${target}です。`)
    : text(`待完成第 ${range.from} 至 ${range.to} 章，每章目标 ${target}。`, `Chapters ${range.from} to ${range.to} remain. Target ${target} per chapter.`, `第${range.from}–${range.to}章が未完了です。1章あたりの目標は${target}です。`)
}

export function outlineSourceInvalidNote(recovery: Pick<GenerationRecoveryContext, 'plotOutline' | 'plotOutlineRecovery'>, locale: Locale): string | null {
  const writeState = recovery.plotOutlineRecovery?.writeState
  if (writeState?.kind !== 'blocked' || writeState.reason !== 'source-invalid') return null
  return plotOutlineSourceInvalidText(recovery.plotOutline?.sourceExpected.synopsis ?? '', locale)
}

function outlineSourceChangedBlocked(recovery: Pick<GenerationRecoveryContext, 'plotOutlineRecovery'>): boolean {
  const writeState = recovery.plotOutlineRecovery?.writeState
  return writeState?.kind === 'blocked' && writeState.reason === 'source-changed'
}

export function outlineSourceChangedNote(recovery: Pick<GenerationRecoveryContext, 'plotOutline' | 'plotOutlineRecovery'>, locale: Locale): string | null {
  if (!outlineSourceChangedBlocked(recovery)) return null
  const t = lang(locale), outline = recovery.plotOutline
  if (recovery.plotOutlineRecovery?.inFormalOutline) {
    return t('设定或模型改过，恢复稿只能查看或复制。',
      'The settings or model changed, so the recovery draft can only be viewed or copied.')
  }
  const from = outline?.range.from
  return from
    ? t(`设定或模型改过，此稿只能查看或复制。请从第 ${from} 章重来。`,
      `The settings or model changed, so the recovery draft can only be viewed or copied. Generate again from chapter ${from}.`)
    : t('设定或模型改过，恢复稿只能查看或复制。请重新生成情节大纲。',
      'The settings or model changed, so the recovery draft can only be viewed or copied. Generate the plot outline again.')
}

function planningEntry(recovery: GenerationRecoveryContext, locale: Locale, earlier: PlanningEntry[] = []): PlanningEntry {
  const t = lang(locale)
  const guide = recovery.plotOutlineRecovery ? outlineRecoveryGuide(recovery, undefined, locale) : null
  return {
    kind: 'planning',
    key: recovery.handle.runId,
    title: planningTitle(recovery, locale),
    meta: planningMeta(recovery, locale),
    note: guide?.note ?? t('自动生成已保留候选。可编辑并本地保存，或明确继续缺少的章节。', 'The candidate is preserved. Edit and save it locally, or explicitly generate the remaining chapters.'),
    actionLabel: outlineRecoveryViewOnly(guide) ? t('查看恢复稿', 'View recovery draft') : t('编辑恢复稿', 'Edit recovery draft'),
    canDismiss: recovery.planningContinuation?.state !== 'in-flight',
    earlier,
    labels: {
      earlier: t(`更早的 ${earlier.length} 份`, `${earlier.length} earlier ${pluralEn(earlier.length, 'draft')}`),
    },
    recovery,
  }
}

function groupPlanning(recoveries: readonly GenerationRecoveryContext[], locale: Locale): PlanningEntry[] {
  const groups = new Map<string, GenerationRecoveryContext[]>()
  for (const recovery of recoveries) {
    const range = recovery.planningDraft?.requestedRange
    const key = range ? `${recovery.plotOutlineRecovery ? 'outline' : 'blueprint'}:${range.from}-${range.to}` : `run:${recovery.handle.runId}`
    groups.set(key, [...groups.get(key) ?? [], recovery])
  }
  const createdAt = (recovery: GenerationRecoveryContext) => recovery.planningDraft?.createdAtMs ?? 0
  return [...groups.values()]
    .map(group => [...group].sort((a, b) => createdAt(b) - createdAt(a)))
    .sort((a, b) => createdAt(b[0]) - createdAt(a[0]))
    .map(([newest, ...earlier]) => planningEntry(newest, locale, earlier.map(recovery => planningEntry(recovery, locale))))
}

function editorEntry(recovery: EditorInlineRecovery, locale: Locale): EditorEntry {
  const t = lang(locale)
  const { view } = recovery
  const suggestions = (view.candidates ?? view.artifacts).filter(hasText).map(artifact => ({
    id: artifact.artifactId,
    text: artifact.text,
    incompleteNote: artifact.status === 'completed' ? undefined : t('生成未完整完成，保留的文字仅供参考。', 'Generation is incomplete; the saved text is for reference.'),
  }))
  const tails = texts(view.unsavedTails)
  return {
    kind: 'editor',
    key: view.handle.runId,
    title: recovery.context.action === 'batch-instruct' ? t('批注修改建议', 'Annotation revision') : t('编辑器选区建议', 'Editor selection suggestion'),
    selectedText: recovery.context.selectedText,
    instructionNote: recovery.context.action === 'instruct'
      ? t(`作者意见：${recovery.context.instruction}`, `Author note: ${recovery.context.instruction}`)
      : recovery.context.action === 'batch-instruct'
        ? t(`作者批注 ${recovery.context.annotations.length} 条`, `${recovery.context.annotations.length} author ${pluralEn(recovery.context.annotations.length, 'annotation')}`)
        : undefined,
    ...usageOf(view, locale),
    conflictNote: recovery.sourceStatus === 'conflict' ? t('来源已变化；原建议仍可复制。', 'Sources changed; the original suggestion can still be copied.') : undefined,
    suggestions,
    tails,
    documentText: recovery.context.documentText,
    canContinue: editorCanContinue(recovery),
    labels: {
      copySuggestion: t('复制建议', 'Copy suggestion'),
      copyTail: t('复制未保存文字', 'Copy unsaved text'),
      copyDocument: t('复制原文稿', 'Copy original manuscript'),
      continue: t('继续原选区任务', 'Continue original selection task'),
    },
    recovery,
  }
}

const SEVERITY_ORDER = { error: 0, warning: 1, pass: 2 } as const

function reviewDigest(text: string, locale: Locale): string {
  const t = lang(locale)
  let report: ReturnType<typeof parseReviewGenerationResult>
  try {
    report = parseReviewGenerationResult(text)
  } catch {
    return t('这是审稿的结构化结果，未能整理成摘要；复制可得到原文。', 'This is a structured review result that could not be summarized. Copy it to get the original text.')
  }
  const passed = report.items.filter(item => item.severity === 'pass').length
  const notes = report.items.length - passed
  const counted = t(`${notes} 条意见`, `${notes} ${pluralEn(notes, 'note')}`)
  const countLabel = passed === 0
    ? t(`（${counted}）`, ` (${counted})`)
    : t(`（${counted}，${passed} 项通过）`, ` (${counted}, ${passed} passed)`)
  const label = { error: t('问题', 'Issue'), warning: t('建议', 'Suggestion'), pass: t('通过', 'Pass') }
  const points = [...report.items].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]).slice(0, 2)
    .map(item => t(`${label[item.severity]} · ${item.category}：${item.description}`, `${label[item.severity]} · ${item.category}: ${item.description}`))
  return [`${report.summary}${countLabel}`, ...points].join('\n')
}

const FOLLOW_UP_ORDER: Record<string, number> = { error: 0, warning: 1, unknown: 2 }

function followUpDigest(text: string, context: ReviewRevisionRecovery['context'], locale: Locale): string {
  const t = lang(locale)
  try {
    const report = buildFrozenReviewReport({ ...context, uiLocale: locale }, text, { reportVersion: CURRENT_REVIEW_REPORT_VERSION })
    const label: Record<string, string> = { error: t('问题', 'Issue'), warning: t('建议', 'Suggestion'), unknown: t('待核实', 'Needs verification') }
    const points = (report.items as RecheckItems).filter(item => item.severity !== 'pass' && item.verdict !== 'skipped' && (item.verdict ?? item.change ?? item.goalId) !== undefined)
      .sort((a, b) => (FOLLOW_UP_ORDER[String(a.severity)] ?? 3) - (FOLLOW_UP_ORDER[String(b.severity)] ?? 3)).slice(0, 2)
      .map(item => t(`${label[String(item.severity)]} · ${item.category}：${item.description}`, `${label[String(item.severity)]} · ${item.category}: ${item.description}`))
    return [report.summary, ...points].join('\n')
  } catch {
    return t('这是复查的结构化结果，未能整理成摘要；复制可得到原文。', 'This is a structured follow-up result that could not be summarized. Copy it to get the original text.')
  }
}

type RecheckItems = readonly Record<string, unknown>[]

function recheckItems(item: RecoveryText, recovery: ReviewRevisionRecovery, recheck: ReviewCycleRecheckContext, locale: Locale): RecheckItems | null {
  if (recovery.saved && item.id === recovery.latestArtifact?.artifactId) return (JSON.parse(recovery.saved.content) as { items: RecheckItems }).items
  const report = buildReviewCycleRecheckReport(item.text, recovery.context.source.content, recheckCommitPolicy(recheck), locale)
  return report.validModelOutput ? report.items : null
}

function recheckDigest(items: RecheckItems | null, locale: Locale): string {
  const t = lang(locale)
  if (!items) return t('这是复核的结构化结果，未能整理成摘要；复制可得到原文。', 'This is a structured recheck result that could not be summarized. Copy it to get the original text.')
  const count = items.length
  const conclusion = count > 0 && items.every(item => item.severity === 'pass')
    ? t('复核确认全部意见已解决', 'The recheck confirmed that every note is resolved')
    : t('复核未能确认全部意见已解决', 'The recheck could not confirm that every note is resolved')
  const order = { warning: 0, unknown: 1, pass: 2 } as const
  const label = { warning: t('未解决', 'Unresolved'), unknown: t('待核实', 'Needs verification'), pass: t('已解决', 'Resolved') }
  const points = items.map(item => ({ severity: item.severity as keyof typeof order, category: String(item.category), description: String(item.description) }))
    .sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 2)
    .map(item => t(`${label[item.severity]} · ${item.category}：${item.description}`, `${label[item.severity]} · ${item.category}: ${item.description}`))
  return [t(`${conclusion}（${count} 条意见）`, `${conclusion} (${count} ${pluralEn(count, 'item')})`), ...points].join('\n')
}

function reviewEntry({ view, recovery }: RecoverySources['reviews'][number], locale: Locale): ReviewEntry {
  const t = lang(locale)
  const review = recovery.context.operation === 'review-chapter'
  const patchRevision = recovery.context.operation === 'refine-from-review' && recovery.outputContract === 'structured-data'
  const { recheck, followUp } = recovery.context
  const digest = (item: RecoveryText) => followUp ? followUpDigest(item.text, recovery.context, locale) : recheck ? recheckDigest(recheckItems(item, recovery, recheck, locale), locale) : reviewDigest(item.text, locale)
  const shown = (item: RecoveryText): ReviewText => {
    if (review) return { ...item, display: digest(item) }
    if (patchRevision) {
      const built = formatParagraphPatchDigest({
        source: recovery.context.source.content,
        rawOutput: item.text,
        snapshot: recovery.context.confirmation?.snapshot,
        wordsPerChapter: reviewWordsPerChapter(recovery.context),
        locale,
      })
      return { ...item, display: built.display, text: built.assembledText }
    }
    return { ...item, display: item.text }
  }
  const requestsReview = review && !recovery.saved && !canCommitRecoveredReview(recovery)
  const requestsPatchRevision = patchRevision && !recovery.saved && !recovery.allSkipped && !canCommitRecoveredParagraphRevision(recovery)
  const nextPurpose = requestsReview ? nextReviewPurpose(recovery) : requestsPatchRevision ? nextParagraphRevisionPurpose(recovery) : undefined
  const exhausted = nextPurpose !== undefined && recovery.attemptedPurposes.filter(purpose => purpose === nextPurpose).length >= REVIEW_REQUESTS_PER_PURPOSE
  const canResume = reviewCanResume(view, recovery) && !exhausted
  const current = recovery.sourceStatus === 'current'
  const live = view.status !== 'cancelled'
  const notes = [
    recovery.sourceStatus === 'conflict' && !recovery.saved && (recovery.context.version === 1
      ? t('这次运行来自旧版本；候选仍可复制，不能直接保存。', 'This run is from an older version; copy the candidate to preserve it. Direct saving is unavailable.')
      : t('来源已变化；候选仍可复制，不能直接保存。', 'Sources changed; copy the candidate to preserve it. Direct saving is unavailable.')),
    recovery.allSkipped && !recovery.saved
      && t('核对后未修改正文；以下为模型给出的不改理由，看完后可点「不再恢复」收起。', 'No changes were needed after verification. Review the skip reasons below, then dismiss this entry.'),
    current && !recovery.saved && !recovery.allSkipped && (!recovery.canResume || exhausted) && !review
      && t('候选未通过保存校验；可复制保留，请从原稿重新发起任务。', 'The candidate failed save validation. Copy it if needed, then start a new action from the source draft.'),
    current && live && !recovery.saved && (!recovery.canResume || exhausted) && review
      && (followUp ? t('这次复查的请求次数已用尽。原稿保留，可在审稿侧页重新复查。', 'This follow-up review has used all its attempts. The source draft is preserved. Retry it from the review panel.')
        : t('当前任务的审稿请求次数已用尽。原稿保留，可从原稿发起新的审稿任务。', 'This task has used all review attempts. The source draft is preserved. Start a new review task from the source draft.')),
    requestsReview && canResume
      && (followUp ? t('尚无完整复查结果。重新复查会重新调用模型；原稿保留。', 'No complete follow-up result is available. Trying again sends a new model request; the source draft is preserved.')
        : t('尚无完整审稿报告。重新审稿会重新调用模型；原稿保留。', 'No complete review report is available. Reviewing again sends a new model request; the source draft is preserved.')),
    requestsPatchRevision && canResume
      && t('尚无可用的修稿补丁。恢复后会重新调用模型；原稿保留。', 'No usable revision patch is available yet. Recovering sends a new model request; the source draft is preserved.'),
  ].filter((note): note is string => Boolean(note))
  const composed = !review && !patchRevision && reviewCanResume(view, recovery) ? recovery.composition?.artifactIds : undefined
  const artifacts = (view.candidates ?? view.artifacts).filter(hasText).map(artifact => shown({ id: artifact.artifactId,
    text: composed?.includes(artifact.artifactId) ? splitDraftReply(artifact, recovery.context.operation).kept : artifact.text }))
  const tails = texts(view.unsavedTails).map(shown)
  return {
    kind: 'review',
    key: view.handle.runId,
    chapterNumber: recovery.context.source.chapterNumber,
    title: t(`第${recovery.context.source.chapterNumber}章${followUp ? '复查' : review ? '审稿' : '修稿'}候选`,
      `Chapter ${recovery.context.source.chapterNumber} ${followUp ? 'follow-up' : review ? 'review' : 'revision'} candidate`),
    ...usageOf(view, locale),
    notes,
    artifacts,
    tails,
    actionLabel: recovery.saved ? t('打开已保存结果', 'Open saved result')
      : requestsReview ? followUp ? t('重新复查', 'Check again') : t('重新审稿', 'Review again') : t('恢复此审修任务', 'Recover this review or revision'),
    canAct: Boolean(recovery.saved) || canResume,
    saved: Boolean(recovery.saved),
    labels: { copy: t('复制', 'Copy'), copyTail: t('复制未保存文字', 'Copy unsaved text') },
    view,
  }
}

function batchEntry(batch: GenerationBatchHistory, locale: Locale): BatchEntry {
  const t = lang(locale)
  return {
    kind: 'batch',
    key: batch.batchId,
    title: t(`批量正文：已保存 ${batch.completedChapters.length} 章，下一章 ${batch.nextChapterNumber}`,
      `Batch drafts: ${batch.completedChapters.length} saved; next chapter ${batch.nextChapterNumber}`),
    batchId: batch.batchId,
    batch,
    range: batch.range,
    handle: batch.rootHandle,
  }
}

function draftEntry({ view, recovery }: RecoverySources['drafts'][number], locale: Locale): DraftEntry {
  const t = lang(locale)
  const unique = [...new Map([...view.artifacts, ...(view.candidates ?? [])].map(item => [item.artifactId, item])).values()]
  const changed = recovery.draftSave.kind === 'changed'
  const outlineOnly = !recovery.composition && recovery.attemptedPurposes.every(purpose => purpose === 'chapter-draft-short-outline')
    && Boolean(recovery.draftShortOutline?.completedOutput || recovery.draftShortOutline?.retry?.kind === 'available')
  const stored = recovery.composition?.algorithm, algorithm = isDraftVisibleTextVersion(stored) ? stored : DRAFT_VISIBLE_TEXT_VERSION
  const artifacts = withoutDraftReconciliationArtifacts(unique, recovery).filter(hasText).map(artifact => {
    const selectable = !changed && artifact.compositionEligible === true
    return { id: artifact.artifactId, text: selectable ? splitDraftReply(artifact, 'chapter-draft', algorithm).kept : artifact.text, selectable }
  })
  const tails = texts(view.unsavedTails)
  return {
    kind: 'draft',
    key: view.handle.runId,
    chapterNumber: recovery.chapterNumber,
    title: changed ? t(`第${recovery.chapterNumber}章生成记录`, `Chapter ${recovery.chapterNumber} generation history`)
      : t(`第${recovery.chapterNumber}章候选`, `Chapter ${recovery.chapterNumber} candidate`),
    ...usageOf(view, locale),
    artifacts,
    tails,
    note: changed ? t(`草稿已保存，之后又改过。在「正文」打开第 ${recovery.chapterNumber} 章看当前稿；原生成文字仍可复制。`,
      `The draft was saved and later edited. Open Chapter ${recovery.chapterNumber} in Manuscript to see the current text. The original generated text can still be copied.`)
      : t('勾选顺序决定续接顺序；未完成或来源冲突的片段仍可复制。', 'Selection order determines continuation order. Incomplete or conflicted text can still be copied.'),
    actionLabel: changed ? t('已保存，正文已修改', 'Saved, then edited')
      : outlineOnly ? recovery.draftShortOutline?.retry?.kind === 'available'
        ? t('重做一次细纲并继续写稿', 'Retry outline once and continue drafting')
        : t('沿原细纲继续写稿', 'Continue drafting with the saved outline')
        : t('确认继续已选正文', 'Confirm selected draft continuation'),
    changed,
    needsPick: !recovery.composition && !outlineOnly,
    labels: { copy: t('复制', 'Copy'), tailLead: t('尚未落盘的正文，可先复制保留：', 'Text not yet saved; copy it to preserve it:') },
    view,
  }
}

export function isInFlight(entry: RecoveryEntry, leaseId: string | undefined, liveRuns: readonly Pick<WorkflowRun, 'type' | 'resourceKeys'>[]): boolean {
  if (entry.kind === 'batch') return liveRuns.some(run => run.type === 'batch_generate' && sameChapters(run.resourceKeys, entry.range))
  if (entry.kind === 'editor') {
    const { view } = entry.recovery
    return view.status === 'running' && view.handle.epoch === leaseId && !(view.candidates ?? view.artifacts).some(item => item.status === 'completed')
  }
  if ((entry.kind !== 'draft' && entry.kind !== 'review') || entry.chapterNumber === undefined) return false
  const chapter = workflowResourceKey('chapter', entry.chapterNumber)
  return entry.view.status === 'running' && entry.view.handle.epoch === leaseId
    && liveRuns.some(run => run.type !== 'batch_generate' && run.resourceKeys?.includes(chapter))
}

function sameChapters(keys: readonly string[] | undefined, range: BatchEntry['range']): boolean {
  const chapters = (keys ?? []).flatMap(key => /^chapter:(\d+)$/.exec(key)?.[1] ?? []).map(Number)
  return chapters.length === range.endChapter - range.startChapter + 1
    && chapters.every((chapter, index) => chapter === range.startChapter + index)
}

export function canResumeDraft(entry: DraftEntry, picked: readonly string[]): boolean {
  return !entry.changed && (picked.length > 0 || !entry.needsPick)
}

export function abandonHandle(entry: RecoveryEntry): MainGenerationRunHandle | undefined {
  switch (entry.kind) {
    case 'planning': return entry.canDismiss ? entry.recovery.handle : undefined
    case 'editor': return entry.recovery.view.handle
    case 'review': case 'draft': return entry.view.handle
    case 'batch': return entry.handle
    case 'candidate': return undefined
  }
}

export function buildRecoveryEntries(sources: RecoverySources, locale: Locale): RecoveryEntry[] {
  return [
    ...groupPlanning(sources.planning, locale),
    ...sources.editors.map(recovery => editorEntry(recovery, locale)),
    ...sources.reviews.map(item => reviewEntry(item, locale)),
    ...sources.batches.map(batch => batchEntry(batch, locale)),
    ...sources.drafts.map(item => draftEntry(item, locale)),
    ...sources.candidates.map(candidate => candidateEntry(candidate, locale)),
  ]
}
