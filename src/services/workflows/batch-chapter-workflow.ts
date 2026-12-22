import { useProjectStore } from '../../stores/project-store'
import { MAX_BATCH_CHAPTERS, MIN_BATCH_CHAPTERS, type GenerationBatchProgress } from '../../shared/generation-owner-contract'
import { isRootBudgetExhaustedFailure } from '../../shared/generation-contract'
import { hashAuthorText } from '../../shared/source-ref'
import { parseResourceUri } from '../../shared/project-paths'
import { workflowResourceKey, type WorkflowContext, type WorkflowDefinition, type WorkflowStep, type StepCallbacks } from '../../stores/workflow-store'
import { ipc } from '../ipc-client'
import { guardChapterWriting, guardStop } from '../workflow-guards'
import type { ChapterInfo } from './chapter-workflow'
import type { ChapterBlueprint } from './directory-workflow'
import { filledBlueprintBridge } from '../../shared/blueprint-bridge-fields'
import { GenerateDraftCommand, type GenerateDraftCommandOptions } from './commands/generate-draft.command'
import type { SelectedCandidateDraft } from './chapter-materials'
import { FinalizeChapterCommand, RunFinalizePostProcessCommand } from './commands/finalize-chapter.command'
import { retryFinalizationPublication } from '../finalization-client'
import type { Locale } from '../../i18n/types'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { sameProjectPathKey } from '../../shared/project-session-context'
import { finalizationContentRevision, type FinalizationSnapshot } from '../finalization-snapshot'
import { FINALIZATION_SHARED_WRITE_RESOURCE_KINDS } from '../../shared/workflow-resource-claims'
import { requireWorkflowProjectSession, workflowMainProcessError } from './workflow-project-session'
import { FINALIZE_POST_PROCESS_KEY } from './stage-notice'
import { BATCH_STATE_CHECK_FINALIZATION_ID_KEY } from '../blueprint-state-check'
import { getChapterFinalizeScope, readPostProcessStatus } from './workflow-utils'
import type { FinalizeOutcome } from '../../shared/finalization-gap'
import { normalizeChapterWordsTarget } from './chapter-creation-parameters'
import { WorkflowCancelledError } from './workflow-cancellation'
import { authorError, errorCodeOf, titledFallback } from '../../i18n/app-errors'
import { AuthorError, note, type AuthorNote } from '../../shared/failure'
import { errorLocaleForRun } from '../../i18n/core'
import { currentInterfaceLocale } from '../../stores/locale-store'

export { MAX_BATCH_CHAPTERS, MIN_BATCH_CHAPTERS }

export type BatchChapterCompletionMode = 'draft_review' | 'auto_finalize'

export interface BatchChapterWorkflowParams {
  projectPath: string
  projectSession: ProjectSessionContext
  startChapterNumber: number
  chapterCount: number
  locale?: Locale
  generationModelId: string
  chapterWordsTarget?: number
  completionMode: BatchChapterCompletionMode
  resumeBatchId?: string
}

export interface BatchChapterWorkflowDefinition extends WorkflowDefinition {
  generationModelId: string
  chapterWordsTarget: number
  completionMode: BatchChapterCompletionMode
  resumeBatchId?: string
}

export function normalizeBatchChapterCount(value: number | string | null | undefined): number {
  const parsed = Math.trunc(Number(value))
  if (!Number.isFinite(parsed)) return MIN_BATCH_CHAPTERS
  return Math.min(MAX_BATCH_CHAPTERS, Math.max(MIN_BATCH_CHAPTERS, parsed))
}

function normalizeGenerationModelId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function normalizeCompletionMode(value: unknown): BatchChapterCompletionMode {
  return value === 'auto_finalize' ? 'auto_finalize' : 'draft_review'
}

function localeText(locale: Locale, zhCNText: string, enUSText: string): string {
  return locale === 'en-US' ? enUSText : zhCNText
}

function toChapterInfo(
  blueprint: ChapterBlueprint,
  projectPath: string,
  chapterWordsTarget: number,
): ChapterInfo {
  return {
    projectPath,
    chapterNumber: blueprint.chapterNumber,
    title: blueprint.title,
    role: blueprint.role ?? '发展',
    purpose: blueprint.purpose || '',
    characters: Array.isArray(blueprint.characters) ? blueprint.characters : [],
    keyEvents: blueprint.keyEvents || '',
    suspenseHook: blueprint.suspenseHook || '',
    userGuidance: blueprint.userGuidance || '',
    wordsTarget: chapterWordsTarget,
    ...filledBlueprintBridge(blueprint),
  }
}

function throwIfCancelled(context: WorkflowContext, uiLocale: Locale) {
  if (context.cancelled) {
    throw new WorkflowCancelledError(localeText(uiLocale, '批量创作已取消', 'Batch writing was cancelled.'))
  }
}

async function captureBatchFinalizationSnapshot(
  draftPath: string,
  draftContent: string,
  chapterNumber: number,
  chapterTitle: string,
  projectPath: string,
  projectSession: ProjectSessionContext,
): Promise<FinalizationSnapshot | undefined> {
  const resource = parseResourceUri(draftPath)
  if (resource?.kind !== 'draft') return undefined
  const draftId = resource.id

  try {
    const { useEditorStore } = await import('../../stores/editor-store')
    const tab = useEditorStore.getState().tabs.find(candidate => (
      candidate.filePath === draftPath
      && candidate.type === 'chapter'
      && sameProjectPathKey(candidate.projectKey, projectPath)
    ))
    if (!tab) return undefined

    const contentRevision = tab.contentRevision ?? 0
    useEditorStore.setState(state => ({
      tabs: state.tabs.map(candidate => candidate.id === tab.id
        ? {
          ...candidate,
          draftId,
          chapterNumber,
          draftStatus: 'draft',
          projectSessionLease: projectSession.leaseId,
          contentRevision,
        }
        : candidate),
    }))

    return Object.freeze({
      tabId: tab.id,
      projectPath,
      projectSession: Object.freeze({ ...projectSession }),
      draftId,
      chapterNumber,
      chapterTitle,
      content: draftContent,
      contentRevision: finalizationContentRevision(contentRevision),
    })
  } catch {
    return undefined
  }
}

function hasRootBudgetExhaustedError(error: unknown): boolean {
  if (isRootBudgetExhaustedFailure(errorCodeOf(error))) return true
  return error instanceof Error && isRootBudgetExhaustedFailure(errorCodeOf(error.cause))
}

type BatchBudgetRootState = 'recoverable' | 'blocked' | 'unknown'
type BatchBudgetFailureStage = 'drafting' | 'auto_finalize'

const BATCH_BUDGET_EXHAUSTED_NOTES: Record<BatchBudgetFailureStage, Record<BatchBudgetRootState, AuthorNote>> = {
  drafting: {
    recoverable: note(
      '这一批的额度用完了。请点「不再恢复」，重新开批。',
      'This batch has reached its limit. Choose Dismiss, then start a new batch.',
      'この一括執筆は上限に達しました。「復元を見送る」を選び、新しく開始してください。',
    ),
    blocked: note(
      '已完成章节已保存，这一批额度用完了。请为剩余章节重新开批。',
      'Completed chapters are saved; this batch reached its limit. Start a new batch for the remaining chapters.',
      '完了した章は保存済みです。この一括執筆は上限に達したため、残りの章で新しく開始してください。',
    ),
    unknown: note(
      '这一批额度用完了，暂未能确认批次状态。请刷新后查看。',
      'This batch reached its limit, and its status could not be confirmed. Refresh to check the batch state.',
      'この一括執筆は上限に達しましたが、状態を確認できませんでした。更新して状況を確認してください。',
    ),
  },
  auto_finalize: {
    recoverable: note(
      '这一批额度用完。请点「不再恢复」，到「正文」处理本章再开批。',
      'This batch reached its limit. Choose Dismiss, finish this chapter in Manuscript, then start a new batch.',
      'この一括執筆は上限に達しました。「復元を見送る」を選び、「本文」でこの章を処理してから新しく開始してください。',
    ),
    blocked: note(
      '本章已保存，额度用完。请先到「正文」处理，再为剩余章节开批。',
      'This chapter is saved; this batch reached its limit. Finish it in Manuscript first, then start a new batch for the remaining chapters.',
      'この章は保存済みです。この一括執筆は上限に達しました。先に「本文」でこの章を処理し、残りの章で新しく開始してください。',
    ),
    unknown: note(
      '本章已保存，额度用完，批次状态未确认。请先到「正文」查看。',
      'This chapter is saved; this batch reached its limit, and its status could not be confirmed. Check this chapter in Manuscript first.',
      'この章は保存済みですが、一括執筆は上限に達し状態を確認できませんでした。先に「本文」でこの章を確認してください。',
    ),
  },
}

async function readBatchBudgetRootState(
  projectSession: ProjectSessionContext,
  rootHandle: GenerationBatchProgress['rootHandle'],
): Promise<BatchBudgetRootState> {
  const rootView = await ipc.invokeWithProjectSession(projectSession, 'generation:read', rootHandle).catch(() => null)
  if (!rootView?.ledger || rootView.ledger.blockedCode === undefined) return 'unknown'
  return rootView.ledger.blockedCode === null ? 'recoverable' : 'blocked'
}

async function batchBudgetExhaustedError(
  projectSession: ProjectSessionContext,
  rootHandle: GenerationBatchProgress['rootHandle'],
  stage: BatchBudgetFailureStage,
  uiLocale: Locale,
): Promise<AuthorError> {
  const rootState = await readBatchBudgetRootState(projectSession, rootHandle)
  return authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), {
    code: 'ROOT_BUDGET_EXHAUSTED',
    note: BATCH_BUDGET_EXHAUSTED_NOTES[stage][rootState],
  })
}

function writeBatchDraft({ currentChapterRunHandle: started, currentChapterRun, models }: GenerationBatchProgress,
  write: (run: Pick<GenerateDraftCommandOptions, 'resumeHandle' | 'replacesRunId'>) => Promise<string>): Promise<string> {
  if (!started) return write({})
  const rewrite = () => write({ replacesRunId: started.runId })
  if (currentChapterRun?.composed) return write({ resumeHandle: started })
  if (currentChapterRun?.modelId !== models.drafting) return rewrite()
  return write({ resumeHandle: started }).catch((error: unknown) => {
    if (errorCodeOf(error) !== 'GENERATION_DRAFT_RECOVERY_EVIDENCE_REQUIRED') throw error
    return rewrite()
  })
}

async function runOneBatchChapter(
  projectPath: string,
  batchStartChapterNumber: number,
  chapterNumber: number,
  chapterWordsTarget: number,
  completionMode: BatchChapterCompletionMode,
  uiLocale: Locale,
  step: WorkflowStep,
  context: WorkflowContext,
  callbacks: StepCallbacks,
  batchState: { batchId?: string; params: BatchChapterWorkflowParams },
): Promise<string> {
  const projectSession = requireWorkflowProjectSession(context)
  let progress: GenerationBatchProgress
  if (batchState.batchId) {
    progress = await ipc.invokeWithProjectSession(projectSession, 'generation:read-batch', { batchId: batchState.batchId })
  } else {
    const config = useProjectStore.getState().currentProject?.novelConfig
    if (!config) throw new Error('GENERATION_BATCH_AUTHOR_CONFIG_REQUIRED')
    progress = await ipc.invokeWithProjectSession(projectSession, 'generation:begin-batch', {
      uiActionNonce: `${context.runId}:batch`, modelId: batchState.params.generationModelId,
      mode: completionMode, range: { startChapter: batchStartChapterNumber,
        endChapter: batchStartChapterNumber + normalizeBatchChapterCount(batchState.params.chapterCount) - 1 },
      targetUnits: chapterWordsTarget, promptKeys: ['first_chapter_draft', 'next_chapter_draft'], skillStages: ['drafting'],
      authorInputs: [{ id: 'draft:author-config', text: JSON.stringify(config) },
        { id: 'draft:target-units', text: String(chapterWordsTarget) }],
    })
    batchState.batchId = progress.batchId
  }
  if (progress.mode !== completionMode || progress.targetUnits !== chapterWordsTarget
    || progress.range.startChapter !== batchStartChapterNumber
    || progress.range.endChapter !== batchStartChapterNumber + normalizeBatchChapterCount(batchState.params.chapterCount) - 1)
    throw new Error('GENERATION_BATCH_INTENT_MISMATCH')
  context.mainGenerationRootHandle = Object.freeze({ ...progress.rootHandle })
  context.data.generationBatchId = progress.batchId
  const saved = progress.completedChapters.find(item => item.chapterNumber === chapterNumber)
  const translateBudgetFailure = (stage: BatchBudgetFailureStage) => async (error: unknown): Promise<never> => {
    if (hasRootBudgetExhaustedError(error)) {
      throw await batchBudgetExhaustedError(projectSession, progress.rootHandle, stage, uiLocale)
    }
    throw error
  }
  const finishPostProcess = async (chapter: GenerationBatchProgress['completedChapters'][number], finalizationId: string,
    { title, characters }: Pick<ChapterInfo, 'title' | 'characters'>, stepKeys?: readonly string[]) => {
    const project = useProjectStore.getState().currentProject
    if (!project) throw new Error('GENERATION_BATCH_PROJECT_REQUIRED')
    await new RunFinalizePostProcessCommand({
      project, chapterNumber, chapterTitle: title, draftId: chapter.draftId,
      finalizedSource: { draftId: chapter.draftId, chapterNumber, finalizationId, contentHash: chapter.contentHash },
      sourceLabel: localeText(uiLocale, `第${chapterNumber}章定稿`, `Chapter ${chapterNumber} finalization`),
      stopOnFailure: true, onlyFailed: true, retryInvalidResult: true, skipBlueprintStateCheck: true, chapterEntities: characters, stepKeys,
    }).execute({ step, context, callbacks }).catch(translateBudgetFailure('auto_finalize'))
  }
  if (saved?.finalizationId && saved.characterStatePending) {
    const blueprint = await ipc.invokeWithProjectSession(projectSession, 'db:blueprint-get', chapterNumber, projectPath)
    const { title, characters } = blueprint ? toChapterInfo(blueprint as ChapterBlueprint, projectPath, chapterWordsTarget) : { title: '', characters: [] }
    await finishPostProcess(saved, saved.finalizationId, { title, characters }, saved.characterStatePending)
    context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = saved.finalizationId
    return localeText(uiLocale, `第${chapterNumber}章的角色状态已补上。`, `Character states for Chapter ${chapterNumber} are now updated.`)
  }
  if (saved && (progress.nextChapterNumber === null || progress.nextChapterNumber > chapterNumber))
    return localeText(uiLocale, `第${chapterNumber}章已保存，未重复生成。`, `Chapter ${chapterNumber} was already saved and was not generated again.`)
  if (progress.nextChapterNumber !== chapterNumber) throw new Error('GENERATION_BATCH_CHAPTER_ORDER_MISMATCH')
  const selectedCandidates: SelectedCandidateDraft[] = []
  const predecessor = completionMode === 'draft_review'
    ? progress.completedChapters.find(item => item.chapterNumber === chapterNumber - 1) : undefined
  if (predecessor) {
    const stored = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', predecessor.draftId, projectPath)
    if (!stored || stored.version !== predecessor.version || await hashAuthorText(stored.content) !== predecessor.contentHash)
      throw new Error('GENERATION_BATCH_PREDECESSOR_CHANGED')
    selectedCandidates.push({ chapterNumber: predecessor.chapterNumber, draftId: predecessor.draftId,
      version: predecessor.version, content: stored.content, required: true })
  }
  const guardedChapterNumber = completionMode === 'draft_review' && chapterNumber > batchStartChapterNumber
    ? undefined
    : chapterNumber
  const guard = await guardChapterWriting(guardedChapterNumber, projectPath, projectSession)
  if (!guard.ok) {
    throw guardStop(errorLocaleForRun(uiLocale, currentInterfaceLocale()), guard, note('第{chapterNumber}章不满足创作前置条件', 'Chapter {chapterNumber} does not meet the writing prerequisites.', '第{chapterNumber}章の執筆に必要な条件が揃っていません。', { chapterNumber }))
  }

  const [blueprint, existingDraft] = await Promise.all([
    ipc.invokeWithProjectSession(projectSession, 'db:blueprint-get', chapterNumber, projectPath),
    ipc.invokeWithProjectSession(projectSession, 'db:draft-get-latest', chapterNumber, projectPath),
  ])
  if (!blueprint) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`未找到第{chapterNumber}章蓝图，批量创作已停止`, `No blueprint was found for Chapter {chapterNumber}. Batch writing stopped.`, `第{chapterNumber}章のブループリントが見つからなかったため、一括執筆を停止しました。`, { chapterNumber }) })
  }
  if (existingDraft && (!saved || existingDraft.id !== saved.draftId)) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`第{chapterNumber}章已有草稿，批量创作不会覆盖既有内容`, `Chapter {chapterNumber} already has a draft. Batch writing will not overwrite it.`, `第{chapterNumber}章にはすでに草稿があるため、一括執筆では上書きしません。`, { chapterNumber }) })
  }

  const chapterInfo = toChapterInfo(blueprint as ChapterBlueprint, projectPath, chapterWordsTarget)
  callbacks.log(completionMode === 'draft_review'
    ? localeText(
      uiLocale,
      `开始第${chapterNumber}章：生成草稿待审。`,
      `Starting Chapter ${chapterNumber}: generate a review draft.`,
    )
    : localeText(
      uiLocale,
      `开始第${chapterNumber}章：生成草稿、自动定稿并完成后处理。`,
      `Starting Chapter ${chapterNumber}: generate, auto-finalize, and post-process.`,
    ))
  callbacks.setProgress(5)

  const savedDraft = saved ? await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', saved.draftId, projectPath) : null
  if (saved && (!savedDraft || savedDraft.version !== saved.version || await hashAuthorText(savedDraft.content) !== saved.contentHash))
    throw new Error('GENERATION_BATCH_SAVED_DRAFT_CHANGED')
  const writeDraft = (run: Pick<GenerateDraftCommandOptions, 'resumeHandle' | 'replacesRunId'>) => new GenerateDraftCommand(chapterInfo, {
    batchId: progress.batchId, selectedCandidateDrafts: selectedCandidates, ...run,
  }).execute({ step, context, callbacks })
  const draftContent = savedDraft?.content ?? await writeBatchDraft(progress, writeDraft).catch(translateBudgetFailure('drafting'))
  if (saved) {
    context.data.draftId = saved.draftId
    context.data.draftVersion = saved.version
    context.data.draftPath = `ai-novel://draft/${saved.draftId}`
  }
  throwIfCancelled(context, uiLocale)
  if (completionMode === 'draft_review') {
    const draftId = Number(context.data.draftId)
    const version = Number(context.data.draftVersion)
    if (!Number.isSafeInteger(draftId) || !Number.isSafeInteger(version)) {
      throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`第{chapterNumber}章草稿已保存，但没读到它的保存记录，批量创作已停止。`, `Chapter {chapterNumber} was saved, but its save record could not be read. Batch writing stopped.`, `第{chapterNumber}章の草稿は保存済みですが、保存記録を読み取れないため一括執筆を停止しました。`, { chapterNumber }) })
    }
    const committed = await ipc.invokeWithProjectSession(projectSession, 'generation:read-batch', { batchId: progress.batchId })
    if (!committed.completedChapters.some(item => item.chapterNumber === chapterNumber && item.draftId === draftId && item.version === version))
      throw new Error('GENERATION_BATCH_DRAFT_RECEIPT_REQUIRED')
    callbacks.setProgress(100)
    return localeText(
      uiLocale,
      `第${chapterNumber}章草稿已生成并保存，等待审稿。`,
      `Chapter ${chapterNumber} draft was generated and saved for review.`,
    )
  }

  callbacks.setProgress(55)

  const draftPath = String(context.data.draftPath || '')
  if (!draftPath) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`第{chapterNumber}章草稿已生成，但未取得草稿路径`, `Chapter {chapterNumber} was generated, but its draft path is unavailable.`, `第{chapterNumber}章の草稿は生成されましたが、保存先のパスを取得できませんでした。`, { chapterNumber }) })
  }

  const existingFinalizationId = saved?.pendingFinalizationId ?? saved?.finalizationId
  const snapshot = existingFinalizationId ? undefined : await captureBatchFinalizationSnapshot(
    draftPath,
    draftContent,
    chapterNumber,
    chapterInfo.title,
    projectPath,
    projectSession,
  )
  throwIfCancelled(context, uiLocale)

  if (existingFinalizationId) {
    if (saved?.pendingFinalizationId) {
      const publication = await retryFinalizationPublication(existingFinalizationId, projectSession)
      if (!publication.success) {
        throw publication.committed
          ? workflowMainProcessError(context.interfaceLocale, publication.failure, '已定稿，正文文件待确认', 'Finalized, but the manuscript file is unconfirmed.', '定稿は保存済みですが、本文ファイルは未確認です。')
          : authorError(context.interfaceLocale, titledFallback(note('正文文件没有重新写出', 'The manuscript file was not written again.', '本文ファイルを再出力できませんでした。'), publication.failure))
      }
    }
    if (!saved!.postProcessComplete) await finishPostProcess(saved!, existingFinalizationId, chapterInfo)
  } else await new FinalizeChapterCommand({
    draftPath,
    draftContent,
    chapterNumber,
    chapterInfo,
    stopOnPostProcessFailure: true,
    skipBlueprintStateCheck: true,
    eventSource: 'batch',
    ...(snapshot ? { snapshot } : {}),
  }).execute({ step, context, callbacks }).catch(translateBudgetFailure('auto_finalize'))

  const finalized = await ipc.invokeWithProjectSession(projectSession, 'generation:read-batch', { batchId: progress.batchId })
  const finalizationId = finalized.completedChapters.find(item => item.chapterNumber === chapterNumber)?.finalizationId
  if (!finalizationId) throw new Error('GENERATION_BATCH_FINALIZATION_RECEIPT_REQUIRED')
  await ipc.invokeWithProjectSession(projectSession, 'generation:confirm-batch-finalization', {
    batchId: progress.batchId, chapterNumber, finalizationId,
  })
  context.data[BATCH_STATE_CHECK_FINALIZATION_ID_KEY] = finalizationId

  callbacks.setProgress(100)
  return localeText(
    uiLocale,
    `第${chapterNumber}章已定稿，后处理全部通过。`,
    `Chapter ${chapterNumber} was finalized and all post-processing passed.`,
  )
}

async function recordFinishedChapter(chapterNumber: number, projectPath: string, context: WorkflowContext): Promise<void> {
  const status = await readPostProcessStatus(projectPath, getChapterFinalizeScope(chapterNumber), requireWorkflowProjectSession(context))
  if (status?.allCriticalPassed) context.data[FINALIZE_POST_PROCESS_KEY] = { chapterNumber, steps: status.steps } satisfies FinalizeOutcome
}

export function createBatchChapterWorkflow(params: BatchChapterWorkflowParams): BatchChapterWorkflowDefinition {
  const uiLocale: Locale = params.locale === 'en-US' ? 'en-US' : 'zh-CN'
  if (!sameProjectPathKey(params.projectSession.projectPath, params.projectPath)) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('批量创作项目会话与目标路径不匹配', 'The batch-writing project session does not match the target path.', '一括執筆のプロジェクトのセッションと対象のパスが一致しません。') })
  }
  const projectPath = params.projectPath
  const startChapterNumber = Math.max(1, Math.trunc(Number(params.startChapterNumber) || 1))
  const chapterCount = normalizeBatchChapterCount(params.chapterCount)
  const generationModelId = normalizeGenerationModelId(params.generationModelId)
  if (!generationModelId) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('批量创作必须冻结一项可用的生成模型。', 'Batch writing requires a frozen generation model.', '一括執筆には、使用する生成モデルを 1 つ確定する必要があります。') })
  }
  const completionMode = normalizeCompletionMode(params.completionMode)
  const chapterWordsTarget = normalizeChapterWordsTarget(params.chapterWordsTarget)
  const endChapterNumber = startChapterNumber + chapterCount - 1
  const batchState = { batchId: params.resumeBatchId, params }
  const chapterResourceKeys = Array.from({ length: chapterCount }, (_, index) => (
    workflowResourceKey('chapter', startChapterNumber + index)
  ))
  const [modeZh, modeEn] = completionMode === 'draft_review' ? ['批量草稿待审', 'Batch review drafts'] : ['批量自动定稿', 'Batch auto-finalize']
  const [rangeZh, rangeEn] = chapterCount === 1
    ? [`第 ${startChapterNumber} 章`, `Chapter ${startChapterNumber}`]
    : [`第 ${startChapterNumber} 至 ${endChapterNumber} 章`, `Chapters ${startChapterNumber}–${endChapterNumber}`]

  return {
    type: 'batch_generate',
    projectPath,
    projectSession: Object.freeze({ ...params.projectSession }),
    generationModelId,
    chapterWordsTarget,
    resourceKeys: completionMode === 'auto_finalize'
      ? [
          ...chapterResourceKeys,
          ...FINALIZATION_SHARED_WRITE_RESOURCE_KINDS.map(kind => workflowResourceKey(kind)),
        ]
      : chapterResourceKeys,
    readResourceKeys: [
      workflowResourceKey('novel-config'),
      workflowResourceKey('architecture'),
      workflowResourceKey('blueprints'),
    ],
    completionMode,
    backgroundNotice: { stage: 'batch', startChapter: startChapterNumber, endChapter: endChapterNumber },
    uiLocale,
    title: localeText(uiLocale, `${modeZh} · ${rangeZh}`, `${modeEn} · ${rangeEn}`),
    steps: Array.from({ length: chapterCount }, (_, index) => {
      const chapterNumber = startChapterNumber + index
      return {
        name: { key: completionMode === 'draft_review' ? 'batch.review-draft' : 'batch.auto-finalize', params: { chapter: chapterNumber } } as const,
        executor: (step, context, callbacks) => runOneBatchChapter(
          projectPath,
          startChapterNumber,
          chapterNumber,
          chapterWordsTarget,
          completionMode,
          uiLocale,
          step,
          context,
          callbacks,
          batchState,
        ).catch(async (error: unknown) => {
          if (chapterNumber === endChapterNumber) await recordFinishedChapter(chapterNumber, projectPath, context)
          else if (error instanceof AuthorError && error.cause === 'FINALIZED_CHARACTER_ID_RETIRED')
            throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('有角色被删了，这章的角色没更新。请再点「继续此批次」。', 'A character was deleted, so this chapter’s character states were not updated. Choose Continue this batch again.', '登場人物が削除されたため、この章の人物の状態は未更新です。もう一度「この一括執筆を続行」を選んでください。') })
          throw error
        }),
      }
    }),
    onComplete: { mode: 'silent' },
  }
}
