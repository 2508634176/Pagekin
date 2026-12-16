import { BaseWorkflowCommand, injectWritingSkillIntoTask, type CommandExecuteParams, type WorkflowGenerationRuntimeDependencies } from './base-command'
import type { MainGenerationRunHandle } from '../../generation/generation-runtime'
import { DEFAULT_MATERIAL_ADMISSION, type GenerationAuthorInput, type MaterialAdmission, type MaterialDecisionDraft } from '../../../shared/generation-owner-contract'
import { reviewWordsPerChapter, type PreparedReviewRevisionContext, type ReviewRevisionContext, type ReviewRevisionOperation,
  type ReviewRevisionRecovery, type ReviewRevisionCommitReceipt } from '../../../shared/review-revision-generation'
import type { FrozenDraftSourceIdentity } from '../chapter-workflow'
import { hashAuthorText } from '../../../shared/source-ref'
import type { DraftStatus } from '../../../shared/draft-status'
import { formatResourceUri } from '../../../shared/project-paths'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../../shared/project-session-context'
import { useProjectStore } from '../../../stores/project-store'
import { ipc } from '../../ipc-client'
import { readWorkflowDraftMeta } from '../workflow-draft-meta'
import { requireWorkflowProjectSession, workflowUiLocale, workflowUiText } from '../workflow-project-session'
import { assertMateriallyCompleteRevision } from './refinement-completeness'
import { countDraftUnits, DRAFT_UNIT_NAMES, draftTargetUnitRange } from '../../../shared/draft-units'
import { throwIfSourceDraftChanged } from '../source-draft-changed'
import { pluralEn } from '../../../shared/plural-en'
import { authorError, errorCodeOf } from '../../../i18n/app-errors'
import { note, type AuthorNote } from '../../../shared/failure'
import { describeKnowledgeUse, knowledgeUseText, type KnowledgeUse } from '../../../shared/knowledge-use'
import type { GenerationKnowledgeSnapshotV2 } from '../../../shared/generation-knowledge'
import { selectCopy } from '../../../i18n/core'
import { ignoreFailure } from '../../../shared/ignore-failure'
import type { BoundedCompletion } from '../bounded-completion'
import { splitDraftReply } from '../../../shared/draft-visible-text'
import { VISIBLE_CONTINUATION_VERSION } from '../../../shared/visible-continuation'

const REVISION_TOO_SLOW = note(
  '模型太慢，满 1 小时没写完，没有保存。请换模型，再点修稿。',
  'The model ran for 1 hour without finishing, so nothing was saved. Change the model, then revise again.',
  'モデルが遅く、1 時間で書き終わらず保存していません。モデルを替えて、もう一度改稿してください。',
)
const RECHECK_TOO_SLOW = note(
  '模型太慢，1 小时没复验完。换模型后点正文上方「重新审稿」。',
  'The model ran for 1 hour without finishing the recheck. Change the model, then choose Review again above the text.',
  'モデルが遅く、1 時間で再確認が終わりませんでした。モデルを替えて本文の上の「もう一度レビュー」を押してください。',
)
const REVIEW_BLOCKED = {
  GENERATION_STORAGE_FAILED: note(
    '没存下来。查磁盘空间、文件夹权限，再点正文上方「重新审稿」。',
    'The text was not saved. Check disk space and folder permissions, then choose Review again above the text.',
    '内容を保存できませんでした。ディスクの空きとフォルダーの権限を確認し、本文の上の「もう一度レビュー」を押してください。',
  ),
  GENERATION_LEDGER_UNREADABLE: note(
    '正文没受影响，但审稿记录坏了。请点正文上方「重新审稿」。',
    'Your manuscript is unaffected, but this review record is damaged. Choose Review again above the text.',
    '本文は影響を受けていませんが、このレビューの記録が破損しています。本文の上の「もう一度レビュー」を押してください。',
  ),
}

export interface ReviewRevisionCommandSource {
  draftPath: string
  draftContent: string
  sourceDraft?: FrozenDraftSourceIdentity
  chapterNumber: number
  recoveryHandle?: MainGenerationRunHandle
}

export abstract class ReviewRevisionCommand extends BaseWorkflowCommand<string> {
  private openedHandle?: MainGenerationRunHandle
  protected recovery?: ReviewRevisionRecovery
  private knowledgeSnapshot?: GenerationKnowledgeSnapshotV2
  private replacedReplies: readonly string[] = []
  private writtenToEnd = false

  constructor(
    protected readonly operation: ReviewRevisionOperation,
    protected readonly sourceParams: ReviewRevisionCommandSource,
    private readonly authorInputs: GenerationAuthorInput[],
    private readonly confirmation: { reviewSourceId?: number; confirmedReviewContent?: string;
      reviewCycleId?: string; expectedMergedHash?: string },
    dependencies?: WorkflowGenerationRuntimeDependencies,
  ) { super(dependencies) }

  async execute(params: CommandExecuteParams): Promise<string> {
    try { return await this.executePrepared(this.showingReplacedReplies(params)) } catch (error) {
      params.callbacks.setReplacedReplies?.(this.writtenToEnd ? [] : this.replacedReplies)
      if (error instanceof Error && (['SOURCE_DRAFT_CHANGED', 'GENERATION_SOURCE_CHANGED', 'GENERATION_REVIEW_SOURCE_CHANGED'].some(code => error.message.includes(code))
        || 'code' in error && ['SOURCE_DRAFT_CHANGED', 'GENERATION_SOURCE_CHANGED', 'GENERATION_REVIEW_SOURCE_CHANGED'].includes(String(error.code)))) {
        throwIfSourceDraftChanged({ errorCode: 'SOURCE_DRAFT_CHANGED' }, workflowUiLocale(params.context), this.operation === 'review-chapter' ? 'review' : 'refine')
      }
      throw await this.stoppedReviewError(error, params)
    }
  }

  private showingReplacedReplies(params: CommandExecuteParams): CommandExecuteParams {
    const { callbacks } = params, replaceText = callbacks.replaceText
    if (this.operation === 'review-chapter' || !replaceText) return params
    let shown: readonly string[] = []
    callbacks.setReplacedReplies?.(undefined)
    this.replacedReplies = []
    this.writtenToEnd = false
    return { ...params, callbacks: { ...callbacks, replaceText: (text, finalStart) => {
      const { kept, replaced } = splitDraftReply({ text, finalStart }, VISIBLE_CONTINUATION_VERSION)
      const replies = replaced ? [...this.replacedReplies, replaced] : this.replacedReplies
      if (replies.length !== shown.length || replies.some((reply, index) => reply !== shown[index])) {
        shown = replies
        callbacks.setReplacedReplies?.(replies)
      }
      replaceText(kept)
    } } }
  }

  private get isRecheck(): boolean {
    return this.confirmation.reviewCycleId !== undefined || Boolean(this.recovery?.context.recheck)
  }

  protected tooSlowNote(code: string | null | undefined): AuthorNote | undefined {
    if (code !== 'ROOT_BUDGET_EXHAUSTED') return undefined
    if (this.operation === 'review-chapter') return this.isRecheck ? RECHECK_TOO_SLOW : undefined
    return REVISION_TOO_SLOW
  }

  protected override readonly receiptFailureNote = (receipt: BoundedCompletion['receipt']) => this.tooSlowNote(receipt?.failureCode)

  private async stoppedReviewError(error: unknown, params: CommandExecuteParams): Promise<unknown> {
    if (this.operation !== 'refine-from-review' && !this.isRecheck) return error
    const code = errorCodeOf(error), locale = params.context.interfaceLocale
    if (code === 'GENERATION_STORAGE_FAILED' || code === 'GENERATION_LEDGER_UNREADABLE') {
      return authorError(locale, { code, note: REVIEW_BLOCKED[code] }, { cause: error })
    }
    const handle = this.openedHandle ?? this.sourceParams.recoveryHandle
    if (!handle || code !== 'ROOT_BUDGET_EXHAUSTED' && code !== 'GENERATION_RESUME_REFUSED') return error
    const ledger = (await ignoreFailure('review ledger unavailable after a stopped run', () =>
      ipc.invokeWithProjectSession(requireWorkflowProjectSession(params.context), 'generation:read', handle)))?.ledger
    if (!ledger) return error
    if (ledger.blockedCode === 'GENERATION_STORAGE_FAILED') {
      return authorError(locale, { code: ledger.blockedCode, note: REVIEW_BLOCKED[ledger.blockedCode] }, { cause: error })
    }
    if (ledger.physicalRequests >= ledger.policy.maxPhysicalRequests) {
      return authorError(locale, { code: 'GENERATION_REVIEW_REQUESTS_EXHAUSTED' }, { cause: error })
    }
    const tooSlow = this.tooSlowNote(code === 'GENERATION_RESUME_REFUSED' ? ledger.blockedCode : code)
    return tooSlow ? authorError(locale, { code, note: tooSlow }, { cause: error }) : error
  }

  private async executePrepared(params: CommandExecuteParams): Promise<string> {
    this.assertNotCancelled(params.context)
    this.assertSession(params)
    const session = requireWorkflowProjectSession(params.context)
    params.callbacks.setKnowledgeUse?.(undefined)
    const recoveryHandle = this.openedHandle ?? this.sourceParams.recoveryHandle
    let prepared: PreparedReviewRevisionContext
    if (recoveryHandle) {
      this.recovery = await ipc.invokeWithProjectSession(session, 'review-revision:read-recovery', { handle: recoveryHandle })
      if (this.recovery.context.operation !== this.operation) throw new Error('GENERATION_REVIEW_REVISION_OPERATION_MISMATCH')
      this.replacedReplies = this.recovery.composition?.replacedReplies ?? []
      this.writtenToEnd = this.recovery.lastCompositionFinishReason === 'stop'
      if (this.recovery.saved) return this.openReceipt(this.recovery.saved, this.recovery.context, params)
      if (this.recovery.sourceStatus !== 'current') throw new Error('SOURCE_DRAFT_CHANGED')
      if (!this.recovery.canResume) throw new Error('GENERATION_REVIEW_RECOVERY_COPY_ONLY')
      if (!this.recovery.contextId || !this.recovery.materials) throw new Error('SOURCE_DRAFT_CHANGED')
      prepared = { contextId: this.recovery.contextId, context: this.recovery.context, materials: this.recovery.materials, modelId: this.recovery.modelId,
        knowledgeSnapshot: this.recovery.knowledgeSnapshot }
    } else {
      const source = this.sourceParams.sourceDraft ?? await this.readSelectedSource(params)
      if (source.chapterNumber !== this.sourceParams.chapterNumber || !this.sourceParams.draftContent) throw new Error('SOURCE_DRAFT_CHANGED')
      const contentHash = await hashAuthorText(this.sourceParams.draftContent)
      if (!this.isRecheck) params.callbacks.setActivityText?.(selectCopy(params.context.interfaceLocale, '正在查资料', 'Looking up reference material', '資料を調べています'))
      prepared = await ipc.invokeWithProjectSession(session, 'review-revision:prepare', {
        operation: this.operation,
        draftId: source.id,
        expectedDraft: { chapterNumber: source.chapterNumber, version: source.version, status: source.status, contentHash },
        authorInputs: this.authorInputs,
        ...this.confirmation,
        uiLocale: workflowUiLocale(params.context),
      }).finally(() => params.callbacks.setActivityText?.(undefined))
      if (prepared.context.source.content !== this.sourceParams.draftContent) throw new Error('SOURCE_DRAFT_CHANGED')
    }
    this.knowledgeSnapshot = prepared.knowledgeSnapshot
    if (prepared.context.operation !== this.operation) throw new Error('GENERATION_REVIEW_REVISION_OPERATION_MISMATCH')
    this.assertSession(params)
    this.assertNotCancelled(params.context)
    params.context.writingLanguage = prepared.context.writingLanguage
    params.context.uiLocale = prepared.context.uiLocale
    if (prepared.modelId && (this.recovery || !prepared.context.confirmation || !params.context.generationModelId?.trim())) {
      params.context.generationModelId = prepared.modelId
    }
    const finalized = prepared.context.source.status === 'finalized'
    const restart = this.operation === 'refine-draft' && !this.openedHandle && this.recovery?.boundPrompt?.dispatched === false
    return this.executeWithGenerationRuntime('text', params, async () => {
      const receipt = await this.generateAndCommit(prepared, params)
      return this.openReceipt(receipt, prepared.context, params)
    }, {
      operation: this.operation,
      chapterNumber: prepared.context.source.chapterNumber,
      promptKeys: [this.operation === 'review-chapter' ? 'consistency_check' : this.operation === 'refine-draft' ? 'refine_chapter' : 'refine_from_review'],
      skillStages: [this.operation === 'review-chapter' ? 'review' : 'refinement'],
      output: this.operation === 'review-chapter' ? 'structured-data' : 'visible-text',
      reviewRevisionContextId: prepared.contextId,
      selectedDraftIds: finalized ? [] : [prepared.context.source.id],
      selectedFinalizedDraftIds: finalized ? [prepared.context.source.id] : [],
      selectedBlueprintChapterNumbers: prepared.materials.blueprints.map(blueprint => blueprint.chapterNumber),
      authorInputs: [{ id: 'review-revision-context', text: JSON.stringify(prepared.context) }],
      ...(prepared.parentRootActionId ? { parentRootActionId: prepared.parentRootActionId } : {}),
      ...(this.recovery ? restart ? { restartHandle: this.recovery.handle } : { resumeHandle: this.recovery.handle } : {}),
      onRunOpened: async handle => { this.openedHandle = handle },
    })
  }

  protected abstract generateAndCommit(prepared: PreparedReviewRevisionContext, params: CommandExecuteParams): Promise<ReviewRevisionCommitReceipt>

  private promptWithSkill(params: CommandExecuteParams, prompt: string): string {
    return injectWritingSkillIntoTask({ purpose: this.operation, output: 'visible-text',
      messages: [{ role: 'user', content: prompt }] }, params.context, this.operation === 'review-chapter' ? 'review' : 'refinement').task.messages[0]!.content
  }

  protected promptHash(params: CommandExecuteParams, prompt: string): Promise<string> {
    return hashAuthorText(this.promptWithSkill(params, prompt))
  }

  protected async bindMaterialDecision(params: CommandExecuteParams, decision: MaterialDecisionDraft, prompt: string): Promise<void> {
    const handle = params.context.mainGenerationRunHandle
    if (!handle) throw new Error('GENERATION_REVIEW_REVISION_HANDLE_REQUIRED')
    await ipc.invokeWithProjectSession(requireWorkflowProjectSession(params.context), 'generation:bind-material-decision', {
      handle,
      materialDecision: { ...decision, promptHash: await this.promptHash(params, prompt) },
    })
    this.reportKnowledgeUse(params, describeKnowledgeUse(this.knowledgeSnapshot, decision))
  }

  protected reportKnowledgeUse(params: CommandExecuteParams, use: KnowledgeUse | undefined): void {
    params.callbacks.setKnowledgeUse?.(use)
    if (use) params.callbacks.log(`  ${knowledgeUseText(use, (zh, en) => workflowUiText(params.context, zh, en))}`)
  }

  protected nonMaterialUnits(params: CommandExecuteParams, prompt: string, systemRole: string): number {
    return new TextEncoder().encode(this.promptWithSkill(params, prompt) + systemRole).length
  }

  protected async materialAdmission(params: CommandExecuteParams): Promise<MaterialAdmission> {
    const handle = params.context.mainGenerationRunHandle
    if (!handle) throw new Error('GENERATION_REVIEW_REVISION_HANDLE_REQUIRED')
    const context = await ipc.invokeWithProjectSession(requireWorkflowProjectSession(params.context), 'generation:read-context', { handle })
    return context.materialAdmission ?? DEFAULT_MATERIAL_ADMISSION
  }

  private assertSession(params: CommandExecuteParams): void {
    if (!sameProjectSessionContext(requireWorkflowProjectSession(params.context), projectSessionContextFromProject(useProjectStore.getState().currentProject))) {
      throw authorError(params.context.interfaceLocale, { note: note('当前项目已切换，结果未保存', 'The project changed, so the result was not saved.', 'プロジェクトが切り替わったため、結果を保存しませんでした。') })
    }
  }

  private async readSelectedSource(params: CommandExecuteParams): Promise<Pick<FrozenDraftSourceIdentity, 'id' | 'chapterNumber' | 'version' | 'status'>> {
    const session = requireWorkflowProjectSession(params.context)
    const meta = await readWorkflowDraftMeta(this.sourceParams.draftPath, params.context.projectPath, session)
    const full = meta ? await ipc.invokeWithProjectSession(session, 'db:draft-get-full', meta.id, params.context.projectPath) : null
    if (!full || full.content !== this.sourceParams.draftContent || full.chapterNumber !== this.sourceParams.chapterNumber
      || !['draft', 'revised', 'reviewed', 'finalized', 'archived'].includes(full.status)) throw new Error('SOURCE_DRAFT_CHANGED')
    return { id: full.id, chapterNumber: full.chapterNumber, version: full.version, status: full.status as DraftStatus }
  }

  protected async readRecovery(params: CommandExecuteParams): Promise<ReviewRevisionRecovery> {
    const handle = params.context.mainGenerationRunHandle
    if (!handle) throw new Error('GENERATION_REVIEW_REVISION_HANDLE_REQUIRED')
    const recovery = await ipc.invokeWithProjectSession(requireWorkflowProjectSession(params.context), 'review-revision:read-recovery', { handle })
    if (recovery.context.operation !== this.operation) throw new Error('GENERATION_REVIEW_REVISION_OPERATION_MISMATCH')
    if (recovery.sourceStatus !== 'current' && !recovery.saved) throw new Error('SOURCE_DRAFT_CHANGED')
    if (!recovery.saved && !recovery.canResume) throw new Error('GENERATION_REVIEW_RECOVERY_COPY_ONLY')
    return recovery
  }

  protected async generateRevision(prepared: PreparedReviewRevisionContext, params: CommandExecuteParams,
    taskPrompt: string, systemPrompt: string): Promise<ReviewRevisionCommitReceipt> {
    const frozen = prepared.materials
    let composition = this.recovery?.composition
    if (!composition || this.recovery?.lastCompositionFinishReason !== 'stop') {
      const priorAttempts = this.recovery?.attemptedPurposes.filter(purpose => purpose === this.operation || purpose.startsWith(`${this.operation}-`)).length ?? 0
      const remainingRequests = 4 - priorAttempts
      if (remainingRequests <= 0) throw this.createIncompleteCompletionError(params.context, 'length')
      await this.callLLMWithAppendContinuation({
        taskPrompt, systemPrompt, callbacks: params.callbacks, context: params.context,
        sourceText: frozen.source.content,
        llmOptions: { purpose: this.operation, reasoningStage: 'review', writingSkillStage: 'refinement' },
        seedText: composition?.text,
        maxContinuations: composition?.text ? remainingRequests : remainingRequests - 1,
        onComposed: (receipt, finishReason) => {
          this.replacedReplies = receipt.replacedReplies ?? []
          this.writtenToEnd = finishReason === 'stop'
        },
      })
      composition = (await this.readMainVisibleComposition()) ?? undefined
    } else this.reportKnowledgeUse(params, this.recovery.knowledgeUse)
    if (!composition) throw new Error('GENERATION_COMPOSITION_REQUIRED')
    assertMateriallyCompleteRevision(frozen.source.content, composition.text, frozen.config.wordsPerChapter, params.context.interfaceLocale)
    this.assertSession(params)
    this.assertNotCancelled(params.context)
    const handle = params.context.mainGenerationRunHandle
    if (!handle) throw new Error('GENERATION_REVIEW_REVISION_HANDLE_REQUIRED')
    return ipc.invokeWithProjectSession(requireWorkflowProjectSession(params.context), 'review-revision:commit-revision', {
      contextId: prepared.contextId, handle, expectedCompositionHash: composition.textHash,
    })
  }

  private async openReceipt(receipt: ReviewRevisionCommitReceipt, frozen: ReviewRevisionContext, params: CommandExecuteParams): Promise<string> {
    this.assertSession(params)
    this.assertNotCancelled(params.context)
    const expectedKind = this.operation === 'review-chapter' ? 'review' : 'revision'
    if (!receipt.success || receipt.kind !== expectedKind || !Number.isSafeInteger(receipt.id) || receipt.id <= 0
      || await hashAuthorText(receipt.content) !== receipt.contentHash
      || receipt.source.id !== frozen.source.id || receipt.source.chapterNumber !== frozen.source.chapterNumber
      || receipt.source.version !== frozen.source.version || receipt.source.status !== frozen.source.status
      || receipt.source.content !== frozen.source.content) throw new Error('GENERATION_REVIEW_REVISION_RECEIPT_MISMATCH')
    this.assertSession(params)
    const { context, callbacks } = params
    const text = (zh: string, en: string) => workflowUiText({ ...context, uiLocale: frozen.uiLocale }, zh, en)
    const sourcePath = formatResourceUri({ kind: 'draft', id: receipt.source.id })
    const chapter = receipt.source.chapterNumber
    const { useEditorStore } = await import('../../../stores/editor-store')
    this.assertSession(params)
    this.assertNotCancelled(context)
    if (receipt.kind === 'review') {
      useEditorStore.getState().openFile({
        id: `review-${sourcePath}-${receipt.index}`, name: text(`审稿报告：第${chapter}章`, `Review report: Chapter ${chapter}`),
        type: 'review-report', content: receipt.content, filePath: sourcePath,
        reportPath: `ai-novel://draft/ch${chapter}/v${receipt.source.version}/review${receipt.index}`,
        reviewReport: receipt.content, chapterNumber: chapter, chapterDir: `ai-novel://draft/ch${chapter}`,
        reviewId: receipt.id, projectKey: context.projectPath,
      })
      callbacks.log(text(`审查完成，已生成审稿报告 r${receipt.index}`, `Review complete; created review report r${receipt.index}`))
    } else {
      const pending = receipt.revisionStatus === 'pending'
      const revisionPath = formatResourceUri({ kind: 'revision', id: receipt.id })
      useEditorStore.getState().openFile({
        id: `diff-${sourcePath}-${receipt.id}`,
        name: this.operation === 'refine-from-review'
          ? text(`审稿修复：第${chapter}章`, `Review fix: Chapter ${chapter}`)
          : text(`修稿合并：第${chapter}章`, `Revision merge: Chapter ${chapter}`),
        type: pending ? 'diff' : 'chapter', filePath: pending ? sourcePath : revisionPath,
        ...(!pending ? { draftStatus: 'archived' as const } : {}),
        originalContent: receipt.source.content, content: receipt.content, revisionPath,
        chapterNumber: chapter, chapterDir: `ai-novel://draft/ch${chapter}`, projectKey: context.projectPath,
      })
      context.data.refined = receipt.content
      context.data.refinedPath = sourcePath
      const units = countDraftUnits(receipt.content), target = reviewWordsPerChapter(frozen), unit = DRAFT_UNIT_NAMES[frozen.writingLanguage]
      callbacks.log(this.operation === 'refine-from-review'
        ? text(`审稿修复完成（${units} ${unit.zh}），修订稿版本 r${receipt.index}`,
          `Review-based revision complete (${units} ${pluralEn(units, unit.en)}); revision r${receipt.index} is ready.`)
        : text(`修稿完成（${units} ${unit.zh}），修订稿版本 r${receipt.index}`,
          `Revision complete (${units} ${pluralEn(units, unit.en)}); revision r${receipt.index} is ready.`))
      const sourceUnits = countDraftUnits(frozen.source.content)
      const targetMaximum = draftTargetUnitRange(target).maximum
      const sourceMaximum = draftTargetUnitRange(sourceUnits).maximum
      if (units > targetMaximum || units > sourceMaximum) callbacks.log(text(
        `第${chapter}章${unit.zh}数超过约定`,
        `Chapter ${chapter} exceeds the agreed length.`,
      ))
    }
    callbacks.replaceText?.(receipt.content)
    return receipt.content
  }
}
