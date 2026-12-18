import type { CommandExecuteParams, WorkflowGenerationRuntimeDependencies } from './base-command'
import {
  REVIEW_REQUESTS_PER_PURPOSE,
  reviewWordsPerChapter,
  type PreparedReviewRevisionContext,
  type ReviewRevisionRecovery,
} from '../../../shared/review-revision-generation'
import {
  ReviewRevisionCommand,
  type ReviewRevisionCommandSource,
  type ReviewRevisionExecutionOutcome,
} from './review-revision-command'
import {
  hasIncludedReviewItems,
  parseHumanConfirmedReviewSnapshot,
  type HumanConfirmedReviewSnapshot,
} from '../../../shared/human-confirmed-review'
import {
  appliedReviewNotes,
  buildParagraphRevision,
  formatAllSkippedSummary,
  formatNumberedParagraphs,
  indexParagraphs,
  ParagraphRevisionError,
  resolveSkippedNotes,
  type AppliedReviewNote,
} from '../../../shared/paragraph-revision'
import { resolvePromptTemplate } from '../../prompt-templates'
import { ChapterPromptBuilder } from '../../prompts/prompt-builder'
import {
  ChapterMaterialCapacityError,
  type ReviewRevisionMaterialAdmission,
} from '../chapter-materials'
import { requireWorkflowProjectSession, workflowUiText } from '../workflow-project-session'
import { countDraftUnits, draftTargetUnitRange } from '../../../shared/draft-units'
import { selectFrozenReviewRevisionMaterials } from './review-revision-materials'
import { promptLanguageText } from '../../prompt-language'
import { reviewTimeContinuity } from '../../../shared/chapter-time-continuity'
import { authorError } from '../../../i18n/app-errors'
import { AuthorError, note } from '../../../shared/failure'
import { selectCopy } from '../../../i18n/core'
import { ignoreFailure } from '../../../shared/ignore-failure'
import { redactVisibleCompletionText } from '../bounded-completion'
import { ipc } from '../../ipc-client'

function appendLegacyCompleteRevisionContract(prompt: string, source: string, writingLanguage: 'zh-CN' | 'en-US'): string {
  const sourceUnits = countDraftUnits(source)
  const range = draftTargetUnitRange(sourceUnits)
  const contract = writingLanguage === 'en-US'
    ? `[Complete revision task contract]
Confirming an AI finding selects the scope, not its factual claims or proposed replacement. Check each selected issue and proposed factual change against author facts, predecessor prose and the manuscript for the same subject, time and conditions. Resolve the selected issues established by the sources, using the smallest source-supported remedy; do not copy unsupported or conflicting replacements. If the facts remain uncertain, preserve that uncertainty rather than inventing a replacement fact. Explicit author-written requests remain author guidance. Do not polish or rewrite unrelated material; preserve the manuscript's voice and pacing.

The frozen source contains ${sourceUnits} prose units. Output the complete revised chapter. Aim for ${range.minimum}-${range.maximum} prose units (70%-130% of the source); the upper value is guidance. Completeness and author facts take priority. A longer complete revision is saved with a notice. Preserve every unaffected paragraph or line in full. Do not summarize, excerpt, collapse repeated passages, or use placeholders. If an established issue or explicit author request requires an action or result to occur in this chapter, the added action or result must itself satisfy that requirement's target meaning and must already have happened in the prose. For a cost or loss, show the concrete consequence already lost, spent, or endured; signing, accepting responsibility, or saying that a character will pay later remains a promise and is not the cost itself. Merely reversing a negation, or stating an abstract decision, plan, promise, or commitment, does not count. Reconcile later paragraphs so they do not preserve a state that contradicts the new event.

Output the complete revised chapter as plain prose only, without a preface, explanation, Markdown, analysis, or screenplay formatting. Leave one blank line between paragraphs.`
    : `【完整修稿任务合同】
确认 AI 意见只确定处理范围，不确认其事实判断或替换方案。先按作者事实、前驱原文和正文的对象、时点及条件核对所选问题及拟修改的事实。解决经来源核实后成立的问题，采用来源支持的最小修法；不得照搬无依据或与来源冲突的替换。仍无法确定时保留不确定性，不编造替换事实。作者亲写的明确要求仍按作者指导执行。不要润色或改写无关内容，保留原文风格和节奏。

冻结源稿共 ${sourceUnits} 个正文单位。必须输出修订后的完整章节，建议保持 ${range.minimum}-${range.maximum} 个正文单位（源稿的 70%-130%），其中上限仅作指导。完整性和作者事实优先，完整修稿仍超长时保存全文并提示。所有未受影响的段落或行必须完整保留；不得摘要、节选、合并重复段落或使用占位符。若成立的问题或作者明确要求当章发生动作或结果，新增动作或结果本身必须满足该要求的目标语义，并且已经在正文中发生。对于代价或损失，必须写出已经失去、消耗或承受的具体后果；签字、认责或声称以后负责仍只是承诺，不是代价本身。简单否定翻转，或抽象的决定、计划、承诺、保证，均不算完成。必须同步修正后文，不得保留与新增事件相反的状态。

最终只输出修订后完整正文，使用纯文本，不得包含开场白、解释、Markdown、分析或剧本式格式。段落之间保留一个空行。`
  return `${prompt}\n\n${reviewTimeContinuity(writingLanguage)}\n\n${contract}`
}

function appendParagraphRevisionContract(
  prompt: string,
  paragraphCount: number,
  notes: readonly AppliedReviewNote[],
  authorGuidance: string,
  writingLanguage: 'zh-CN' | 'en-US',
): string {
  const noteList = JSON.stringify(notes.map(item => (
    writingLanguage === 'en-US'
      ? { id: item.id, origin: item.origin, category: item.category, note: item.description, ...(item.quote ? { quote: item.quote } : {}) }
      : { id: item.id, 来源: item.origin === 'author' ? '作者' : '审稿', 类别: item.category, 意见: item.description, ...(item.quote ? { 引文: item.quote } : {}) }
  )))
  const guidanceBlock = authorGuidance.trim()
    ? writingLanguage === 'en-US'
      ? `\n\n[Overall author guidance | global constraint, not numbered in 1..${notes.length} and cannot be placed in skipped]\n${authorGuidance.trim()}`
      : `\n\n【作者总体修稿指导｜全局约束，不编入 1..${notes.length}，不可放进 skipped】\n${authorGuidance.trim()}`
    : ''
  const contract = writingLanguage === 'en-US'
    ? `[Paragraph-scoped revision contract]
Confirming an AI finding selects the scope, not its factual claims or proposed replacement. Check each selected note and proposed factual change against author facts, predecessor prose, and the manuscript for the same subject, time, and conditions.
- Resolve the selected issues established by the sources, using the smallest source-supported remedy; do not copy unsupported or conflicting replacements. If facts remain uncertain, preserve that uncertainty rather than inventing a replacement fact.
- If a note does not hold after checking author settings, earlier chapters, and the manuscript, do not edit the manuscript for it; place its id in skipped with an evidence-based reason.
- Explicit author-written requests and overall author guidance must be followed and must not be placed in skipped.
- If an established issue or explicit author request requires an action or result in this chapter, the added action or result must itself satisfy that target meaning and must already have happened in the prose. For a cost or loss, show the concrete consequence already lost, spent, or endured; signing, accepting responsibility, planning, promising, or reversing a negation does not count.

The draft above is numbered by paragraph [1]..[${paragraphCount}].
- Return edits ONLY for paragraphs that must change to address the selected notes or author guidance. Never mention untouched paragraphs and do not polish or rewrite unrelated text.
- Change one sentence instead of rewriting a whole paragraph whenever possible; preserve the manuscript's voice and pacing.
- Reconcile any linked contradiction in other paragraphs of this chapter and mark those linked edits with "linked": true.
- Operations: "replace" (p: 1..${paragraphCount}, full revised text of that paragraph without echoing the [p] prefix; separate split paragraphs with a blank line), "insert_after" (p: 0..${paragraphCount}, p=0 inserts before paragraph 1), "delete" (p: 1..${paragraphCount}, omit text). Do not emit conflicting edits for the same paragraph or put the same note id in both an edit's "for" and "skipped".

Return one complete JSON object only, without Markdown, preface, explanation, or reasoning:
{"edits":[{"p":1,"op":"replace|insert_after|delete","text":"full revised paragraph text (omit for delete)","for":[1],"linked":false}],"skipped":[{"id":1,"reason":"basis from settings or manuscript"}]}

[Selected notes (unique IDs 1..${notes.length}; use these IDs in edits[].for and skipped[].id)]
${noteList}${guidanceBlock}`
    : `【按段修稿任务合同】
确认 AI 意见只确定处理范围，不确认其事实判断或替换方案。先按作者事实、前驱原文和正文的对象、时点及条件核对所选问题及拟修改的事实：
- 只解决经来源核实后成立的问题，采用来源支持的最小修法；不得照搬无依据或与来源冲突的替换。仍无法确定时保留不确定性，不编造替换事实。
- 对照作者设定、前章和正文后认为某条意见不成立的，不要改正文，将其序号放进 skipped 并写明核对依据。
- 作者亲写的明确要求与总体修稿指导必须按作者指导执行，不得放入 skipped。
- 若成立的问题或作者明确要求当章发生动作或结果，新增动作或结果本身必须满足该要求的目标语义，并且已经在正文中发生。对于代价或损失，必须写出已经失去、消耗或承受的具体后果；签字、认责、计划、承诺或简单否定翻转均不算完成。

上方待修正文已按段编号为 [1]..[${paragraphCount}]。
- 只改解决所选意见（或作者总体指导）必须动的段落，其他段落不要提，也不要润色或改写无关内容。
- 能改一句就不改一段，保留原稿风格与节奏。
- 改动引起的连带矛盾（本章其他段落提到同一事实）必须一并改，并在该条编辑中标明 "linked": true。
- 操作类型："replace"（p 为 1..${paragraphCount}，text 为该段改后的完整文字，不要回抄 [p] 编号前缀；拆成多段时在 text 内用空行分隔）、"insert_after"（p 为 0..${paragraphCount}，0 表示插在第 1 段之前）、"delete"（p 为 1..${paragraphCount}，省略 text）。同一段不可出现冲突操作，同一意见序号不可同时出现在有效编辑的 for 与 skipped 中。

最终只返回一个完整 JSON 对象，不得包含 Markdown、开场白、解释或思考过程：
{"edits":[{"p":1,"op":"replace|insert_after|delete","text":"这一段改后的完整文字（delete 省略）","for":[1],"linked":false}],"skipped":[{"id":1,"reason":"核对原稿/设定/前章后的不改依据"}]}

【所选意见唯一编号清单（1..${notes.length}，edits[].for 与 skipped[].id 只能取自此清单）】
${noteList}${guidanceBlock}`
  return `${prompt}\n\n${reviewTimeContinuity(writingLanguage)}\n\n${contract}`
}

function paragraphPatchFailureDetail(error: unknown, text: (zh: string, en: string) => string): string {
  if (error instanceof AuthorError) {
    return text('装配后的正文未通过完整性检查', 'the assembled revision failed completeness checks')
  }
  if (error instanceof ParagraphRevisionError) {
    switch (error.code) {
      case 'INVALID_JSON':
        return text('输出不是完整 JSON（可能被模型输出上限截断）', 'the output is not complete JSON (it may be truncated by the output limit)')
      case 'INVALID_PARAGRAPH':
        return text('段落编号越界或无效', 'paragraph index is invalid or out of range')
      case 'CONFLICTING_EDITS':
        return text('同一段落存在互相冲突的编辑操作', 'conflicting edits target the same paragraph')
      case 'CONTRADICTORY_SKIP':
        return text('同一意见同时出现在已修改与未修改清单中', 'the same note appears in both applied edits and skipped')
      case 'NOOP_UNCOVERED':
        return text('未产生有效修改且未说明全部未改理由', 'no edits were produced without skipping every selected note')
      default:
        return text('输出不符合按段修稿 JSON 合同', 'the output does not match the paragraph-revision JSON contract')
    }
  }
  return text('输出不符合按段修稿 JSON 合同', 'the output does not match the paragraph-revision JSON contract')
}

function validatePatchOutput(
  source: string,
  rawOutput: string,
  snapshot: HumanConfirmedReviewSnapshot,
  wordsPerChapter: number,
  uiLocale: 'zh-CN' | 'en-US',
) {
  return buildParagraphRevision({
    source,
    rawOutput,
    appliedNotesCount: appliedReviewNotes(snapshot).length,
    authorGuidance: snapshot.authorGuidance,
    wordsPerChapter,
    uiLocale,
  })
}

export function canCommitRecoveredParagraphRevision(recovery: ReviewRevisionRecovery | undefined): boolean {
  if (!recovery || recovery.context.operation !== 'refine-from-review' || recovery.outputContract !== 'structured-data') return false
  if (!recovery.latestArtifact || recovery.latestArtifactFinishReason !== 'stop') return false
  const snapshot = recovery.context.confirmation?.snapshot
  if (!snapshot) return false
  try {
    const built = validatePatchOutput(
      recovery.context.source.content,
      redactVisibleCompletionText(recovery.latestArtifact.text),
      snapshot,
      reviewWordsPerChapter(recovery.context),
      recovery.context.uiLocale,
    )
    return built.kind === 'patched'
  } catch {
    return false
  }
}

export function nextParagraphRevisionPurpose(recovery: ReviewRevisionRecovery): 'refine-from-review' | 'refine-from-review-rebuild' {
  const stopped = Boolean(recovery.latestArtifact && recovery.latestArtifactFinishReason === 'stop')
  return recovery.attemptedPurposes.includes('refine-from-review-rebuild')
    || stopped && !canCommitRecoveredParagraphRevision(recovery) && !recovery.allSkipped
    ? 'refine-from-review-rebuild'
    : 'refine-from-review'
}

export interface RefineFromReviewParams extends ReviewRevisionCommandSource {
  confirmedReviewContent?: string
  reviewSourceId?: number
  reviewReport?: string
  reviewFileName?: string
  userRefinePrompt?: string
}

export class RefineFromReviewCommand extends ReviewRevisionCommand {
  private readonly requested: RefineFromReviewParams
  constructor(params: RefineFromReviewParams, dependencies?: WorkflowGenerationRuntimeDependencies) {
    super('refine-from-review', params, [], {
      reviewSourceId: params.reviewSourceId, confirmedReviewContent: params.confirmedReviewContent,
    }, dependencies)
    this.requested = params
  }

  override execute(params: CommandExecuteParams): Promise<string> {
    if (!this.requested.recoveryHandle) {
      if (!Number.isSafeInteger(this.requested.reviewSourceId) || (this.requested.reviewSourceId ?? 0) <= 0) {
        return Promise.reject(authorError(params.context.interfaceLocale, { note: note('审稿修稿需要已保存的人工确认快照，未调用模型。', 'Review-based revision requires a saved human-confirmed review snapshot. The model was not called.', '確認済みのレビューが保存されていないため、モデルに改稿を依頼しませんでした。') }))
      }
      if (!parseHumanConfirmedReviewSnapshot(this.requested.confirmedReviewContent ?? '')) {
        return Promise.reject(authorError(params.context.interfaceLocale, { note: note('审稿修稿需要有效的人工确认快照，未调用模型。', 'Review-based revision requires a valid human-confirmed review snapshot. The model was not called.', '確認済みのレビューの記録が無効なため、モデルに改稿を依頼しませんでした。') }))
      }
    }
    return super.execute(params)
  }

  protected async generateAndCommit(
    prepared: PreparedReviewRevisionContext,
    params: CommandExecuteParams,
  ): Promise<ReviewRevisionExecutionOutcome> {
    if (!this.isStructuredOutput) {
      return this.generateLegacyVisibleRevision(prepared, params)
    }
    if (canCommitRecoveredParagraphRevision(this.recovery)) {
      this.reportKnowledgeUse(params, this.recovery?.knowledgeUse)
      return this.commitPatchRevision(prepared, params)
    }
    const frozen = prepared.materials
    const confirmation = frozen.confirmation?.snapshot
    if (!confirmation?.sourceDraft || !hasIncludedReviewItems(confirmation)) {
      throw authorError(params.context.interfaceLocale, { note: note('缺少有效的已确认审稿清单，请重新确认。', 'A valid confirmed review checklist is required. Confirm the review again.', '有効な確認済みレビューチェックリストがありません。もう一度確認してください。') })
    }
    const text = (zh: string, en: string) => workflowUiText(params.context, zh, en)
    params.callbacks.log(text('正在根据已确认的审稿项精准修复...', 'Revising from the confirmed review checklist...'))
    const projectSession = requireWorkflowProjectSession(params.context)
    const template = await resolvePromptTemplate('refine_from_review', projectSession, frozen.writingLanguage)
    if (!template) {
      throw authorError(params.context.interfaceLocale, { note: note('未找到审稿修复模板', 'The review-based revision template was not found.', 'レビューに基づく改稿用のテンプレートが見つかりません。') })
    }
    const current = { projectId: projectSession.projectId, epoch: projectSession.leaseId }
    const aiReviewSourceId = `review:confirmed:${frozen.confirmation!.reviewSourceId}`
    const doc = indexParagraphs(frozen.source.content)
    const numberedDraft = formatNumberedParagraphs(doc)
    const notes = appliedReviewNotes(confirmation)
    const render = (admitted: ReviewRevisionMaterialAdmission['admitted']) => {
      const basis = admitted.filter(material => material.identity.sourceId !== aiReviewSourceId)
        .map(material => material.text).join('\n\n')
      const builder = new ChapterPromptBuilder(template, frozen.writingLanguage)
        .withReviewReport(admitted.filter(material => material.identity.sourceId === aiReviewSourceId)
          .map(material => material.text).join('\n\n'))
        .withDraftContent(numberedDraft)
        .withGlobalGuidance(frozen.config.globalGuidance || '')
        .withUserRefinePrompt('')
      return {
        systemRole: builder.getSystemRole(),
        prompt: appendParagraphRevisionContract(
          [
            promptLanguageText(frozen.writingLanguage, '【修稿依据｜作者材料与前驱原文】', '[Revision sources | author material and predecessor prose]'),
            basis,
            builder.build(),
          ].join('\n\n'),
          doc.paragraphs.length,
          notes,
          confirmation.authorGuidance,
          frozen.writingLanguage,
        ),
      }
    }
    const bare = render([])
    let admission: ReviewRevisionMaterialAdmission
    try {
      admission = await selectFrozenReviewRevisionMaterials(
        frozen,
        current,
        await this.materialAdmission(params),
        this.nonMaterialUnits(params, bare.prompt, bare.systemRole),
        1,
        prepared.knowledgeSnapshot,
      )
    } catch (error) {
      if (!(error instanceof ChapterMaterialCapacityError)) throw error
      throw authorError(params.context.interfaceLocale, { note: note('内容太长，没有修稿。请少选几条意见，或精简设定、前一章。', 'Too long, so nothing was revised. Select fewer review notes, or shorten the settings or the previous chapter.', '長すぎて改稿できませんでした。選ぶ指摘を減らすか、設定か前の章を短くしてください。') })
    }
    const { prompt, systemRole } = render(admission.admitted)
    await this.bindMaterialDecision(params, admission.decision, prompt)

    const attempts = this.recovery?.attemptedPurposes ?? []
    let result: ReturnType<typeof buildParagraphRevision> | undefined
    let parseFailure: unknown
    let needsRebuild = attempts.includes('refine-from-review-rebuild')

    if (this.recovery?.latestArtifact && this.recovery.latestArtifactFinishReason === 'stop') {
      const raw = this.stripThinkingTags(this.recovery.latestArtifact.text)
      try {
        result = validatePatchOutput(frozen.source.content, raw, confirmation, frozen.config.wordsPerChapter, frozen.uiLocale)
      } catch (error) {
        parseFailure = error
        needsRebuild = true
      }
    }

    const generate = async (purpose: 'refine-from-review' | 'refine-from-review-rebuild', taskPrompt: string) => {
      const used = attempts.filter(item => item === purpose).length
      if (used >= REVIEW_REQUESTS_PER_PURPOSE) throw new Error('GENERATION_REVIEW_REPLACEMENT_LIMIT')
      return this.callLLMWithBoundedCompletion(
        taskPrompt,
        systemRole,
        params.callbacks,
        { mode: 'replace-structured-output', maxContinuations: REVIEW_REQUESTS_PER_PURPOSE - 1 - used },
        { responseFormat: { type: 'json_object' }, purpose, reasoningStage: 'review', writingSkillStage: 'refinement' },
        params.context,
      )
    }

    if (result === undefined && !needsRebuild) {
      const raw = await generate('refine-from-review', prompt)
      try {
        result = validatePatchOutput(frozen.source.content, raw, confirmation, frozen.config.wordsPerChapter, frozen.uiLocale)
      } catch (error) {
        parseFailure = error
        needsRebuild = true
      }
    }

    if (result === undefined && needsRebuild) {
      const detail = paragraphPatchFailureDetail(parseFailure, text)
      params.callbacks.log(text(
        `按段修稿结果未通过校验（${detail}），正在请求一次完整替代输出...`,
        `The paragraph revision failed validation (${detail}); requesting one complete replacement...`,
      ))
      const language = frozen.writingLanguage
      const instruction = promptLanguageText(
        language,
        `上一轮按段修稿输出未通过合同校验（${detail}），已被丢弃，不得引用或续接。请重新完成原始按段修稿任务。`,
        `The previous paragraph-revision output failed contract validation (${detail}) and was discarded. Do not quote or continue it; complete the original paragraph-revision task again.`,
      )
      const strictReminder = promptLanguageText(
        language,
        `【硬性要求】只输出一个完整 JSON 对象：{"edits":[...],"skipped":[...]}。edits 每项仅允许 p、op("replace"|"insert_after"|"delete")、text、for、linked；replace/delete 的 p 必须在 1..${doc.paragraphs.length}，insert_after 的 p 必须在 0..${doc.paragraphs.length}；同一段不得冲突；for 与 skipped.id 必须在 1..${notes.length} 且互不矛盾。不得输出 Markdown、解释或思考过程。`,
        `[Hard requirement] Output one complete JSON object only: {"edits":[...],"skipped":[...]}. Each edit allows only p, op ("replace"|"insert_after"|"delete"), text, for, linked; p must be 1..${doc.paragraphs.length} for replace/delete and 0..${doc.paragraphs.length} for insert_after; no conflicting edits on one paragraph; for and skipped.id must be within 1..${notes.length} and mutually exclusive. No Markdown, explanation, or reasoning.`,
      )
      const raw = await generate(
        'refine-from-review-rebuild',
        [instruction, promptLanguageText(language, '【原始修稿任务】', '[Original revision task]'), prompt, strictReminder].join('\n\n'),
      )
      try {
        result = validatePatchOutput(frozen.source.content, raw, confirmation, frozen.config.wordsPerChapter, frozen.uiLocale)
      } catch {
        throw authorError(params.context.interfaceLocale, {
          note: note(
            'AI 两次给的修稿结果都不能用，没有保存。请重试。',
            'Both AI revision results were unusable, so nothing was saved. Try again.',
            'AI の改稿結果が 2 回とも使えず、保存していません。もう一度お試しください。',
          ),
        })
      }
    }

    if (result!.kind === 'all-skipped') {
      const skippedNotes = resolveSkippedNotes(notes, result!.skipped)
      const summary = formatAllSkippedSummary(skippedNotes, params.context.interfaceLocale)
      const handle = params.context.mainGenerationRunHandle
      if (handle) {
        await ignoreFailure('failed to acknowledge all-skipped revision run', () =>
          ipc.invokeWithProjectSession(projectSession, 'review-revision:acknowledge-noop', { handle }))
      }
      if (typeof document !== 'undefined') {
        await ignoreFailure('failed to show all-skipped info toast', async () => {
          const { toast } = await import('../../../components/ui/Toast')
          toast.info(selectCopy(
            params.context.interfaceLocale,
            '核对后未修改正文，已列出不改理由。',
            'No changes were needed after verification. Reasons are listed.',
            '確認の結果、本文は修正していません。理由を一覧に示しました。',
          ))
        })
      }
      params.callbacks.log(text('核对后未修改正文，已列出不改理由。', 'No changes were needed after verification; skip reasons are listed.'))
      return { kind: 'all-skipped', summary }
    }

    return this.commitPatchRevision(prepared, params)
  }

  private async commitPatchRevision(prepared: PreparedReviewRevisionContext, params: CommandExecuteParams) {
    this.assertNotCancelled(params.context)
    const recovery = await this.readRecovery(params)
    const artifact = recovery.latestArtifact
    const handle = params.context.mainGenerationRunHandle
    if (!artifact || !handle || recovery.latestArtifactFinishReason !== 'stop') {
      throw new Error('GENERATION_REVIEW_ARTIFACT_REQUIRED')
    }
    return ipc.invokeWithProjectSession(requireWorkflowProjectSession(params.context), 'review-revision:commit-revision', {
      contextId: prepared.contextId,
      handle,
      artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash },
    })
  }

  private async generateLegacyVisibleRevision(prepared: PreparedReviewRevisionContext, params: CommandExecuteParams) {
    if (this.recovery?.composition && this.recovery.lastCompositionFinishReason === 'stop') {
      return this.generateRevision(prepared, params, '', '')
    }
    const frozen = prepared.materials
    const confirmation = frozen.confirmation?.snapshot
    if (!confirmation?.sourceDraft || !hasIncludedReviewItems(confirmation)) {
      throw authorError(params.context.interfaceLocale, { note: note('缺少有效的已确认审稿清单，请重新确认。', 'A valid confirmed review checklist is required. Confirm the review again.', '有効な確認済みレビューチェックリストがありません。もう一度確認してください。') })
    }
    params.callbacks.log(workflowUiText(params.context, '正在根据已确认的审稿项精准修复...', 'Revising from the confirmed review checklist...'))
    const projectSession = requireWorkflowProjectSession(params.context)
    const template = await resolvePromptTemplate('refine_from_review', projectSession, frozen.writingLanguage)
    if (!template) {
      throw authorError(params.context.interfaceLocale, { note: note('未找到审稿修复模板', 'The review-based revision template was not found.', 'レビューに基づく改稿用のテンプレートが見つかりません。') })
    }
    const current = { projectId: projectSession.projectId, epoch: projectSession.leaseId }
    const aiReviewSourceId = `review:confirmed:${frozen.confirmation!.reviewSourceId}`
    const render = (admitted: ReviewRevisionMaterialAdmission['admitted']) => {
      const basis = admitted.filter(material => material.identity.sourceId !== aiReviewSourceId)
        .map(material => material.text).join('\n\n')
      const builder = new ChapterPromptBuilder(template, frozen.writingLanguage)
        .withReviewReport(admitted.filter(material => material.identity.sourceId === aiReviewSourceId)
          .map(material => material.text).join('\n\n'))
        .withDraftContent(frozen.source.content)
        .withGlobalGuidance(frozen.config.globalGuidance || '')
        .withUserRefinePrompt('')
      return {
        systemRole: builder.getSystemRole(),
        prompt: appendLegacyCompleteRevisionContract([
          promptLanguageText(frozen.writingLanguage, '【修稿依据｜作者材料与前驱原文】', '[Revision sources | author material and predecessor prose]'),
          basis, builder.build(),
        ].join('\n\n'), frozen.source.content, frozen.writingLanguage),
      }
    }
    const bare = render([])
    let admission: ReviewRevisionMaterialAdmission
    try {
      admission = await selectFrozenReviewRevisionMaterials(frozen, current, await this.materialAdmission(params),
        this.nonMaterialUnits(params, bare.prompt, bare.systemRole), 1, prepared.knowledgeSnapshot)
    } catch (error) {
      if (!(error instanceof ChapterMaterialCapacityError)) throw error
      throw authorError(params.context.interfaceLocale, { note: note('内容太长，没有修稿。请少选几条意见，或精简设定、前一章。', 'Too long, so nothing was revised. Select fewer review notes, or shorten the settings or the previous chapter.', '長すぎて改稿できませんでした。選ぶ指摘を減らすか、設定か前の章を短くしてください。') })
    }
    const { prompt, systemRole } = render(admission.admitted)
    await this.bindMaterialDecision(params, admission.decision, prompt)
    return this.generateRevision(prepared, params, prompt, systemRole)
  }
}
