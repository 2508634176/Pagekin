import { buildStructuredReplacementPrompt } from '../../shared/structured-replacement-prompt'
import { composeVisibleContinuation, CONTINUATION_VISIBLE_TAIL_CHARS } from '../../shared/visible-continuation'
import {
  assertMechanicallyCompleteVisibleText,
  visibleProseUnitCount,
} from '../../shared/visible-text-integrity'
import type { LLMFinishReason } from '../../shared/ipc-channels'
import type { WritingLanguage } from '../../shared/writing-language'
import { localize, type Locale, errorLocaleForRun } from '../../i18n/core'
import type { ErrorDisplayLocale } from '../../i18n/types'
import { promptLanguageText } from '../prompt-language'
import type { GenerationAttemptReceipt } from '../generation/generation-harness'
import { networkFailureNote } from '../generation/prompt-budget-failure'
import { failureText, authorError } from '../../i18n/app-errors'
import { AuthorError, note, type AuthorNote, type Failure, type FailureCode } from '../../shared/failure'
import { stripThinkingTags } from './workflow-utils'
import { WorkflowCancelledError } from './workflow-cancellation'
import { currentInterfaceLocale } from '../../stores/locale-store'

const MAX_BOUNDED_CONTINUATIONS = 7
const MAX_STRUCTURED_CONTINUATIONS = 2
const MAX_TEXT_CONTINUATIONS = 3

export type BoundedCompletionMode = 'append-visible-text' | 'replace-structured-output'

export interface BoundedCompletion {
  content: string
  finishReason: LLMFinishReason
  receipt?: Pick<GenerationAttemptReceipt, 'failureCode' | 'diagnostics'>
}

export type BoundedCompletionFailureCode = Exclude<LLMFinishReason, 'stop'>

export class BoundedCompletionFailure extends AuthorError {
  readonly failureCode: BoundedCompletionFailureCode

  constructor(failureCode: BoundedCompletionFailureCode, failure: Failure, message: string) {
    super(failure, message)
    this.name = 'BoundedCompletionFailure'
    this.failureCode = failureCode
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export function getBoundedCompletionFailureCode(
  error: unknown,
): BoundedCompletionFailureCode | undefined {
  return error instanceof BoundedCompletionFailure ? error.failureCode : undefined
}

export interface BoundedCompletionRequest {
  initial: BoundedCompletion
  mode: BoundedCompletionMode
  maxContinuations: number
  originalPrompt: string
  writingLanguage: WritingLanguage
  uiLocale?: Locale
  interfaceLocale: ErrorDisplayLocale
  sourceText?: string
  preserveCompleteStructuredPrompt?: boolean
  requestContinuation: (prompt: string) => Promise<BoundedCompletion>
  isCancelled?: () => boolean
  redactVisibleText?: (text: string) => string
  mergeVisibleText?: (existing: string, addition: string) => string
  onInterrupted?: (content: string) => void
  failureNote?: (receipt: BoundedCompletion['receipt']) => AuthorNote | undefined
}

export function redactVisibleCompletionText(text: string): string {
  return stripThinkingTags(text)
}

function noVisibleContinuationProgressError(uiLocale: Locale): Error {
  return authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('续写没有写出新内容，没有保存。请重试或缩小范围。', 'Nothing new was written, so nothing was saved. Try again or narrow the range.', '新しい内容が生成されず、保存していません。再試行するか範囲を狭めてください。') })
}

export function appendVisibleTextContinuation(
  existing: string,
  addition: string,
  redactVisibleText: (text: string) => string = redactVisibleCompletionText,
): string {
  const visibleExisting = redactVisibleText(existing)
  const visibleAddition = redactVisibleText(addition)
  return redactVisibleText(composeVisibleContinuation(visibleExisting, visibleAddition))
}

const FINISH_REASONS_WITH_OWN_NOTE = new Set<LLMFinishReason>(['length', 'content_filter', 'cancelled'])

function incompleteCompletionNote(finishReason: LLMFinishReason, receipt: BoundedCompletion['receipt'] | undefined): AuthorNote {
  switch (finishReason) {
    case 'length':
      return note(
        '内容太长没写完。请改短一些，或分几次生成。',
        'Too long to finish. Shorten it, or generate it in parts.',
        '長すぎて書き終えられませんでした。短くするか、分けて生成してください。',
      )
    case 'content_filter':
      return note('AI 输出因内容限制而未完成，结果未被保存。', 'AI output was stopped by content restrictions, so the result was not saved.', '内容の制限により AI の生成が途中で止まったため、結果を保存しませんでした。')
    case 'cancelled':
      return note('AI 生成已取消，结果未被保存。', 'AI generation was cancelled, so the result was not saved.', 'AI の生成をキャンセルしたため、結果を保存しませんでした。')
    default:
      return networkFailureNote(receipt)
        ?? note('AI 未正常完成生成，结果未被保存。', 'AI generation did not complete normally, so the result was not saved.', 'AI の生成が正常に完了しなかったため、結果を保存しませんでした。')
  }
}

function failureWithoutFallbackNote(
  finishReason: LLMFinishReason,
  receipt: BoundedCompletion['receipt'] | undefined,
  failure: { code?: FailureCode; note?: AuthorNote },
  fallback: AuthorNote,
): Failure {
  if (!failure.code) return { note: fallback }
  const diagnosed = failure.note ?? (receipt?.diagnostics && !FINISH_REASONS_WITH_OWN_NOTE.has(finishReason) ? networkFailureNote(receipt) : undefined)
  return diagnosed ? { code: failure.code, note: diagnosed } : { code: failure.code }
}

export function createBoundedCompletionError(
  finishReason: LLMFinishReason,
  receipt: BoundedCompletion['receipt'] | undefined,
  interfaceLocale: ErrorDisplayLocale,
  failure: { code?: FailureCode; note?: AuthorNote } = {},
): BoundedCompletionFailure {
  const failureCode: BoundedCompletionFailureCode = finishReason === 'stop' ? 'unknown' : finishReason
  const shown = failure.note ?? incompleteCompletionNote(finishReason, receipt)
  return new BoundedCompletionFailure(failureCode, failureWithoutFallbackNote(finishReason, receipt, failure, shown), failureText(interfaceLocale, { note: shown }))
}

function continuationLimitExceededError(maxContinuations: number, uiLocale: Locale): Error {
  const locale = errorLocaleForRun(uiLocale, currentInterfaceLocale())
  if (maxContinuations === 0) return authorError(locale, { note: incompleteCompletionNote('length', undefined) })
  return authorError(locale, { note: maxContinuations === 1
    ? note('续写 {count} 次还没写完。请改短一些，或分几次生成。',
      'Still unfinished after {count} continuation. Shorten it, or generate it in parts.',
      '{count} 回続けても書き終わりませんでした。短くするか、分けて生成してください。', { count: maxContinuations })
    : note('续写 {count} 次还没写完。请改短一些，或分几次生成。',
      'Still unfinished after {count} continuations. Shorten it, or generate it in parts.',
      '{count} 回続けても書き終わりませんでした。短くするか、分けて生成してください。', { count: maxContinuations }) })
}

function assertNotCancelled(uiLocale: Locale, isCancelled?: () => boolean): void {
  if (isCancelled?.()) throw new WorkflowCancelledError(localize(uiLocale, '工作流已取消', 'Workflow was cancelled.'))
}

function modeContinuationLimit(mode: BoundedCompletionMode): number {
  return mode === 'replace-structured-output'
    ? MAX_STRUCTURED_CONTINUATIONS
    : MAX_TEXT_CONTINUATIONS
}

function assertValidContinuationLimit(
  mode: BoundedCompletionMode,
  maxContinuations: number,
  uiLocale: Locale,
): void {
  if (
    !Number.isSafeInteger(maxContinuations)
    || maxContinuations < 0
    || maxContinuations > MAX_BOUNDED_CONTINUATIONS
  ) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('自动续写次数只能是 0 到 {MAX_BOUNDED_CONTINUATIONS} 的整数。', 'Automatic continuations must be a whole number from 0 to {MAX_BOUNDED_CONTINUATIONS}.', '自動継続の回数は 0 から {MAX_BOUNDED_CONTINUATIONS} の整数にしてください。', { MAX_BOUNDED_CONTINUATIONS }) })
  }
  const modeLimit = modeContinuationLimit(mode)
  if (maxContinuations > modeLimit) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(
      '这类内容最多自动续写 {modeLimit} 次。请分几次生成。',
      'This can continue at most {modeLimit} times. Generate it in parts.',
      'この種類の自動継続は最大 {modeLimit} 回です。分けて生成してください。',
      { modeLimit },
    ) })
  }
}

function buildTextContinuationPrompt(
  originalPrompt: string,
  visibleText: string,
  writingLanguage: WritingLanguage,
): string {
  const visibleTail = visibleText.slice(-CONTINUATION_VISIBLE_TAIL_CHARS)
  return promptLanguageText(
    writingLanguage,
    `上一轮文本因长度限制而中断。请继续完成原始任务。\n\n`
      + `【原始任务】\n${originalPrompt}\n\n`
      + `【已完成可见文本末尾】\n${visibleTail || '（没有可用输出）'}\n\n`
      + `【硬性要求】\n`
      + `- 只输出新增的可见文本，不要复述、总结、解释、Markdown 或思考过程。\n`
      + `- 从已完成文本的末尾自然续写，完成原始任务。`,
    `The previous text stopped at the length limit. Continue and complete the original task.\n\n`
      + `[Original task]\n${originalPrompt}\n\n`
      + `[End of the completed visible text]\n${visibleTail || '(no visible output)'}\n\n`
      + `[Requirements]\n`
      + `- Output only new visible prose. Do not repeat, summarize, explain, use Markdown, or reveal reasoning.\n`
      + `- Continue naturally from the end of the completed text and finish the original task.`,
  )
}

export async function completeBoundedCompletion(request: BoundedCompletionRequest): Promise<string> {
  const uiLocale = request.uiLocale ?? 'zh-CN'
  assertValidContinuationLimit(request.mode, request.maxContinuations, uiLocale)
  const redact = request.redactVisibleText ?? redactVisibleCompletionText
  const merge = request.mergeVisibleText ?? appendVisibleTextContinuation
  let content = redact(request.initial.content)
  let finishReason = request.initial.finishReason
  let receipt = request.initial.receipt
  let continuationCount = 0

  while (finishReason !== 'stop') {
    assertNotCancelled(uiLocale, request.isCancelled)
    if (finishReason !== 'length') throw createBoundedCompletionError(finishReason, receipt, request.interfaceLocale, { note: request.failureNote?.(receipt) })
    if (continuationCount >= request.maxContinuations) {
      request.onInterrupted?.(content)
      throw continuationLimitExceededError(request.maxContinuations, uiLocale)
    }

    let continuationPrompt: string
    let next: BoundedCompletion
    try {
      continuationPrompt = request.mode === 'replace-structured-output'
        ? buildStructuredReplacementPrompt(
            request.originalPrompt,
            content,
            request.writingLanguage,
          )
        : buildTextContinuationPrompt(
            request.originalPrompt,
            content,
            request.writingLanguage,
          )
      next = await request.requestContinuation(continuationPrompt)
    } catch (error) {
      request.onInterrupted?.(content)
      throw error
    }
    assertNotCancelled(uiLocale, request.isCancelled)
    continuationCount += 1
    const nextVisible = redact(next.content)
    if (request.mode === 'replace-structured-output') {
      content = nextVisible
    } else {
      const merged = merge(content, nextVisible)
      if (visibleProseUnitCount(merged) <= visibleProseUnitCount(content)) {
        request.onInterrupted?.(content)
        throw next.finishReason === 'stop' || next.finishReason === 'length'
          ? noVisibleContinuationProgressError(uiLocale)
          : createBoundedCompletionError(next.finishReason, next.receipt, request.interfaceLocale, { note: request.failureNote?.(next.receipt) })
      }
      content = merged
    }
    finishReason = next.finishReason
    receipt = next.receipt
  }

  assertNotCancelled(uiLocale, request.isCancelled)
  if (request.mode === 'append-visible-text') {
    try {
      assertMechanicallyCompleteVisibleText(content, request.interfaceLocale, request.sourceText)
    } catch (error) {
      request.onInterrupted?.(content)
      throw error
    }
  }
  return content
}
