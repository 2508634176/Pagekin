import { authorError, failureText, titledFailure } from '../../../i18n/app-errors'
import { AuthorError, note, type Failure } from '../../../shared/failure'
import { parsePlanningTargetUnits, planningTargetInstruction, assertPlanningActionRange, DEFAULT_PLANNING_ACTION_CHAPTERS } from '../../../shared/plot-outline-contract'
import type { MainGenerationRunHandle } from '../../generation/generation-runtime'
import {
  BaseWorkflowCommand,
  injectWritingSkillIntoSession,
  type CommandExecuteParams,
  type WorkflowGenerationRuntimeDependencies,
} from './base-command'
import type { BlueprintRangeCommitReceipt } from '../../../../electron/repositories/blueprint-repository'
import { composePromptSystemRole, renderPromptTaskGuidance, resolvePromptTemplate } from '../../prompt-templates'
import { CHAPTER_TITLE_RULES_EN, CHAPTER_TITLE_RULES_ZH } from '../../chapter-title-rules'
import { DirectoryPromptBuilder } from '../../prompts/prompt-builder'
import { type GenerationTask } from '../../generation/generation-harness'
import {
  createStructuredBatchExecutor,
  type StructuredBatchContract,
  type StructuredBatchFailure,
} from '../structured-batch-executor'
import {
  DirectoryWorkflowParams,
  ChapterBlueprint,
  commitDirectoryBlueprintRange,
  loadDirectoryBlueprints,
  parseTextBlueprintsStrict,
  type DirectoryWorkflowProjectSnapshot,
} from '../directory-workflow'
import {
  blueprintBridgeGenerationContract,
  blueprintSemanticGenerationContract,
  validateBlueprintSemanticItem,
} from '../../../shared/blueprint-semantic-contract'
import { settledBridgesOf, withSettledBridge } from '../../../shared/blueprint-bridge-fields'
import { requireWorkflowProjectSession, workflowUiText, workflowWritingLanguage } from '../workflow-project-session'
import { promptChapterHeading, promptLanguageText } from '../../prompt-language'
import { retryDirectoryCharacterSync } from '../directory-character-sync-recovery'
import { WorkflowCancelledError } from '../workflow-cancellation'
export {
  retryDirectoryCharacterSync,
  type DirectoryCharacterSyncReceipt,
} from '../directory-character-sync-recovery'
import {
  MAX_BLUEPRINT_ITEMS_PER_BATCH,
  MAX_BLUEPRINT_CHAPTERS_PER_TASK,
  planBlueprintGenerationCost,
} from '../blueprint-batch-policy'
import { readWritableChapters } from '../../authoritative-chapter-sequence'
import { firstFinalizedChapter } from '../../../shared/chapter-sequence'
import { BLUEPRINT_CHARACTER_STATES_INPUT_ID, blueprintCharacterStates, blueprintCharacterStatesFor, readBlueprintCharacterStates } from '../../../shared/blueprint-character-states'
import { ipc } from '../../ipc-client'
import { localizeNovelConfigFacts } from '../../../shared/novel-config-localization'
import { normalizeChapterWordsTarget } from '../chapter-creation-parameters'
import { draftTargetUnitRange } from '../../../shared/draft-units'

type CreateDirectoryGenerationRuntime = NonNullable<WorkflowGenerationRuntimeDependencies['createRuntime']>

export interface GenerateDirectoryCommandDependencies {
  createRuntime?: CreateDirectoryGenerationRuntime
}

export class DirectoryPartialCommitError extends AuthorError {
  constructor(readonly commitReceipt: BlueprintRangeCommitReceipt, readonly remainingRange: { startChapter: number; endChapter: number }, readonly generationFailure: StructuredBatchFailure, failure: Failure, renderedMessage: string) {
    super(failure, renderedMessage)
    this.name = 'DirectoryPartialCommitError'
  }
}

export class DirectoryPostCommitSyncError extends Error {
  readonly retryOperationId: string

  constructor(readonly commitReceipt: BlueprintRangeCommitReceipt) {
    super(
      `章节蓝图已提交（第 ${commitReceipt.startChapter}–${commitReceipt.endChapter} 章），`
      + '但角色候选同步失败；可安全重试角色同步。',
    )
    this.name = 'DirectoryPostCommitSyncError'
    this.retryOperationId = commitReceipt.characterSyncOperation.operationId
  }
}

export class DirectoryPostCommitCancellationError extends Error {
  readonly retryOperationId: string

  constructor(readonly commitReceipt: BlueprintRangeCommitReceipt) {
    super(
      `章节蓝图已提交（第 ${commitReceipt.startChapter}–${commitReceipt.endChapter} 章），`
      + '随后任务被取消；角色候选同步尚未确认完成。',
    )
    this.name = 'DirectoryPostCommitCancellationError'
    this.retryOperationId = commitReceipt.characterSyncOperation.operationId
  }
}

export class DirectoryCostLimitError extends Error {
  readonly code = 'DIRECTORY_TASK_COST_LIMIT' as const

  constructor(readonly chapterCount: number) {
    super(
      `本次目录范围共 ${chapterCount} 章，超过单次任务 ${MAX_BLUEPRINT_CHAPTERS_PER_TASK} 章的安全成本上限；`
      + `请拆成每段不超过 ${MAX_BLUEPRINT_CHAPTERS_PER_TASK} 章的范围分别生成。`,
    )
    this.name = 'DirectoryCostLimitError'
  }
}

export class DirectoryBlueprintContractError extends Error {
  constructor(
    readonly diagnostic: {
      code: string
      path: string
      field: string
      actualCharacters?: number
      maxCharacters?: number
    },
    readonly generationSummary?: string,
  ) {
    const characterCounts = diagnostic.actualCharacters !== undefined
      && diagnostic.maxCharacters !== undefined
      ? ` actualCharacters=${diagnostic.actualCharacters} maxCharacters=${diagnostic.maxCharacters}`
      : ''
    super(
      `code=${diagnostic.code} path=${diagnostic.path} field=${diagnostic.field}${characterCounts}`
        + (generationSummary ? `; ${generationSummary}` : ''),
    )
    this.name = 'DirectoryBlueprintContractError'
  }
}

function directoryGenerationFailureSummary(
  attempts: readonly { purpose?: string; finishReason: string; budget: { requestedOutputTokens: number } }[],
): string {
  if (attempts.length === 0) return 'generationAttempts=none'
  return attempts.map((attempt, index) => (
    `attempt=${index + 1} purpose=${attempt.purpose ?? 'unknown'} `
    + `finishReason=${attempt.finishReason} requestedTokens=${attempt.budget.requestedOutputTokens}`
  )).join('; ')
}

const COMPACT_RECENT_BLUEPRINTS = 3

function blueprintCapacityGenerationContract(
  writingLanguage: NonNullable<CommandExecuteParams['context']['writingLanguage']>,
  targetWords: number,
): string {
  const { minimum: lowerBound, maximum: upperBound } = draftTargetUnitRange(targetWords)
  return promptLanguageText(
    writingLanguage,
    `【章节容量合同】\n每章正文目标约 ${targetWords} 字，可接受范围 ${lowerBound}–${upperBound} 字；据此控制情节点容量。作者指定事件与字数目标均为权威事实，不得删除、改写或擅自调整。合并 role、purpose、keyEvents、架构与前章列表中对同一事件的重复表述，只计一个语义事件；不擅自增加独立事件，也不为凑字数补事件。背景设定只作为约束和参考；除非作者指定事件明确要求，不得把全部背景逐项演成场景。JSON 输出合同不变；容量兼容时，keyEvents 只写能在上述范围内完整演绎的推进与结果。若语义去重后仍不兼容，保留作者指定事件，并在现有 keyEvents 字符串中简短指出“容量冲突：…”供作者调整；不新增字段、不代替作者取舍，也不写章节正文。`,
    `[Chapter capacity contract]\nTarget about ${targetWords} words per chapter, with an acceptable range of ${lowerBound}-${upperBound}; size the plot-point load accordingly. Author-specified events and the word target are authoritative facts: do not delete, rewrite, or adjust them. Merge duplicate descriptions of the same event across role, purpose, keyEvents, architecture, and the preceding chapter list, counting them as one semantic event; do not invent independent events or add events to fill space. Background facts are constraints and references, not a requirement to dramatize every fact as a scene unless an author-specified event requires it. Keep the JSON output contract unchanged. When capacity is compatible, keyEvents should state only the progression and outcome that can be fully dramatized within this range. If semantic deduplication still leaves an incompatible load, preserve the author-specified events and briefly state "Capacity conflict: ..." in the existing keyEvents string for the author to adjust; add no field, make no choice for the author, and do not write chapter prose.`,
  )
}

function buildCompactBlueprintTask(input: {
  chapterNumber: number
  targetUnits: number
  architecture: string
  previous: readonly ChapterBlueprint[]
  totalChapters: number
  wordsPerChapter: number
  genre: string
  globalGuidance: string
  pacingGuidance: string
  systemRole: string
  writingLanguage: NonNullable<CommandExecuteParams['context']['writingLanguage']>
  bridgeContract: string
  titleRules: string
  creativeGuidance: string
  characterStates: string
  diagnostic?: { code: string; path: string; field: string }
}): GenerationTask {
  const facts = {
    targetChapterNumber: input.chapterNumber,
    totalChapters: input.totalChapters,
    targetWordsPerChapter: input.wordsPerChapter,
    genre: input.genre,
    architecture: input.architecture,
    recentBlueprints: input.previous.slice(-COMPACT_RECENT_BLUEPRINTS).map(chapter => ({
      chapterNumber: chapter.chapterNumber,
      title: chapter.title,
      keyEvents: chapter.keyEvents,
      suspenseHook: chapter.suspenseHook,
    })),
    globalGuidance: input.globalGuidance,
    pacingGuidance: input.pacingGuidance,
  }
  const prompt = [
    promptLanguageText(input.writingLanguage, '仅根据下列有界事实生成该章完整蓝图。', 'Build the complete chapter blueprint from only the bounded facts below.'),
    promptLanguageText(input.writingLanguage, '【有界事实】', '[Bounded facts]'),
    JSON.stringify(facts),
    promptLanguageText(input.writingLanguage, '【输出合同】', '[Output contract]'),
    blueprintSemanticGenerationContract(input.writingLanguage),
    input.bridgeContract,
    ...[input.titleRules, input.creativeGuidance].filter(Boolean),
    promptLanguageText(
      input.writingLanguage,
      `【精确 JSON 形状】{"blueprints":[{"chapterNumber":${input.chapterNumber},"title":"章名","role":"简短结构标签","purpose":"一句简洁陈述","keyEvents":"简洁事件摘要","characters":["完整姓名"],"relationships":[],"suspenseHook":"一句简洁陈述"}]}`,
      `[Exact JSON shape] {"blueprints":[{"chapterNumber":${input.chapterNumber},"title":"chapter title","role":"short structural label","purpose":"one concise sentence","keyEvents":"concise event summary","characters":["full name"],"relationships":[],"suspenseHook":"one concise sentence"}]}`,
    ),
    ...(input.diagnostic
      ? [promptLanguageText(
          input.writingLanguage,
          `【上次合同违规】code=${input.diagnostic.code} path=${input.diagnostic.path} field=${input.diagnostic.field}。丢弃上次输出，按上述合同完整重建。`,
          `[Previous contract violation] code=${input.diagnostic.code} path=${input.diagnostic.path} field=${input.diagnostic.field}. Discard the previous output and rebuild the complete item under the contract above.`,
        )]
      : []),
    promptLanguageText(input.writingLanguage, `必须且只能返回 chapterNumber=${input.chapterNumber} 的一项。`, `Return exactly one item whose chapterNumber is ${input.chapterNumber}.`),

    blueprintCapacityGenerationContract(input.writingLanguage, input.wordsPerChapter),
    ...(input.characterStates ? [input.characterStates] : []),
  ].join('\n')
  const systemRole = composePromptSystemRole({
    systemRole: input.systemRole
      || promptLanguageText(input.writingLanguage, '你是一位经验丰富的章节架构师。', 'You are an experienced chapter architect.'),
  }, input.writingLanguage)
  return {
    purpose: `chapter-blueprint-directory:compact-single:chapter-${input.chapterNumber}`,
    output: 'structured-data',
    messages: [
      { role: 'system', content: `${systemRole}\n\n${planningTargetInstruction('blueprint', input.targetUnits, input.writingLanguage)}` },
      { role: 'user', content: prompt },
    ],

  }
}

function observeWorkflowCancellation(context: CommandExecuteParams['context']): {
  signal: AbortSignal
  dispose(): void
} {
  const controller = new AbortController()
  if (context.cancelled) controller.abort()
  const interval = setInterval(() => {
    if (context.cancelled) controller.abort()
  }, 25)
  return {
    signal: controller.signal,
    dispose: () => clearInterval(interval),
  }
}

export class GenerateDirectoryCommand extends BaseWorkflowCommand<ChapterBlueprint[]> {

  constructor(
    private params: DirectoryWorkflowParams,
    private projectSnapshot: DirectoryWorkflowProjectSnapshot,
    dependencies: GenerateDirectoryCommandDependencies = {},
  ) {
    super(dependencies.createRuntime ? { createRuntime: dependencies.createRuntime } : undefined)
  }

  async execute({ context, callbacks, step }: CommandExecuteParams): Promise<ChapterBlueprint[]> {
    const projectSession = requireWorkflowProjectSession(context)
    const writingLanguage = workflowWritingLanguage(context)
    const architecture = context.data.architecture as string
    const existingBlueprints = (context.data.existingBlueprints || []) as ChapterBlueprint[]
    const { expectedProjectPath, novelConfig } = this.projectSnapshot
    const modelFacts = localizeNovelConfigFacts(novelConfig, writingLanguage)
    const totalChapters = novelConfig.totalChapters
    const wordsPerChapter = normalizeChapterWordsTarget(novelConfig.wordsPerChapter)
    const { next: authoritativeNextChapter, gaps } = await readWritableChapters(projectSession, context.uiLocale)
    let startChapter = 1
    if (!context.data.directoryResumeHandle && this.params.count !== undefined
      && (!Number.isSafeInteger(this.params.count) || this.params.count < 1)) throw new Error('GENERATION_PLANNING_RANGE_INVALID')
    if (!context.data.directoryResumeHandle && this.params.count !== undefined)
      assertPlanningActionRange({ from: 1, to: this.params.count })
    const targetUnits = parsePlanningTargetUnits(this.params.targetUnits)
    let endChapter = Math.min(totalChapters, DEFAULT_PLANNING_ACTION_CHAPTERS)
    if (this.params.mode === 'append') {
      startChapter = this.params.startChapter || authoritativeNextChapter
      endChapter = Math.min(totalChapters, startChapter + DEFAULT_PLANNING_ACTION_CHAPTERS - 1)
      if (this.params.count && this.params.count > 0) {
        endChapter = Math.min(totalChapters, startChapter + this.params.count - 1)
      }
    } else if (this.params.count && this.params.count > 0) {
      endChapter = Math.min(this.params.count, totalChapters)
    }
    if (
      !Number.isInteger(startChapter)
      || !Number.isInteger(endChapter)
      || startChapter < 1
      || startChapter > totalChapters
      || endChapter < startChapter
    ) {
      throw authorError(context.interfaceLocale, { note: note('选的章节超出范围，原蓝图没变。请重选章节。', 'Those chapters are out of range; your blueprints are unchanged. Choose other chapters.', '選んだ章は範囲外です。ブループリントは元のままです。章を選び直してください。') })
    }

    if (!context.data.directoryResumeHandle) assertPlanningActionRange({ from: startChapter, to: endChapter })
    this.assertNotCancelled(context)
    callbacks.log(workflowUiText(
      context,
      `生成第 ${startChapter}–${endChapter} 章蓝图...`,
      `Generating blueprints for chapters ${startChapter}–${endChapter}...`,
    ))
    const chapterCount = endChapter - startChapter + 1
    const costPlan = planBlueprintGenerationCost(chapterCount)
    const chapterNumbers = Array.from(
      { length: chapterCount },
      (_, index) => startChapter + index,
    )
    const template = await resolvePromptTemplate('chapter_blueprint_chunk', projectSession, writingLanguage)
    if (!template) throw authorError(context.interfaceLocale, { note: note('缺蓝图提示词，原蓝图没变。请到设置的「提示词模板」恢复。', 'The blueprint prompt is missing; your blueprints are unchanged. Restore it in Settings > Prompt templates.', 'ブループリントのプロンプトがありません。ブループリントは元のままです。設定の「プロンプトテンプレート」で復元してください。') })

    const frozenCharacterStates = context.data.directoryCharacterStates as string | undefined
    const firstFinalized = firstFinalizedChapter({ nextChapterNumber: authoritativeNextChapter, gaps })
    let characterStates = readBlueprintCharacterStates(frozenCharacterStates)
    if (frozenCharacterStates === undefined && firstFinalized !== null && firstFinalized < endChapter) {
      characterStates = blueprintCharacterStates({
        nodes: await ipc.invokeWithProjectSession(projectSession, 'db:character-continuity-preflight-nodes', expectedProjectPath),
        startChapter, endChapter, firstFinalizedChapter: firstFinalized, outline: architecture,
        batchChapters: MAX_BLUEPRINT_ITEMS_PER_BATCH, language: writingLanguage,
      })
    }
    const characterStatesText = characterStates.length ? JSON.stringify(characterStates) : ''
    context.data.directoryCharacterStates = characterStatesText

    const titleRules = promptLanguageText(writingLanguage, CHAPTER_TITLE_RULES_ZH, CHAPTER_TITLE_RULES_EN)
    let activeRange = { startChapter, endChapter }

    return this.executeWithGenerationRuntime('structured', { context, callbacks, step }, async () => {
    const settled = settledBridgesOf(await loadDirectoryBlueprints(expectedProjectPath, projectSession))
    const bridgeContract = (validatedPrefix: readonly ChapterBlueprint[], items: readonly number[]) => {
      const before = items[0]! - 1
      const after = items.at(-1)! + 1
      const previousEnd = (validatedPrefix.find(item => item.chapterNumber === before) ?? settled.get(before))?.endState
      const nextStart = settled.get(after)?.startState
      return blueprintBridgeGenerationContract(writingLanguage, [
        ...(previousEnd ? [{ chapterNumber: before, endState: previousEnd }] : []),
        ...items.map(chapterNumber => ({ chapterNumber, ...settled.get(chapterNumber) })),
        ...(nextStart ? [{ chapterNumber: after, startState: nextStart }] : []),
      ])
    }
    const chapterListOf = (validatedPrefix: readonly ChapterBlueprint[], limit: number) => [...existingBlueprints, ...validatedPrefix].slice(-limit)
      .map(chapter => promptLanguageText(
        writingLanguage,
        `${promptChapterHeading(writingLanguage, chapter.chapterNumber, chapter.title)}：${chapter.keyEvents}`,
        `${promptChapterHeading(writingLanguage, chapter.chapterNumber, chapter.title, ' — ')}: ${chapter.keyEvents}`,
      ))
      .join('\n') || promptLanguageText(writingLanguage, '（首批生成，尚无前置章节）', '(first batch; no preceding chapters)')
    const compactTaskFor = (
      item: number,
      validatedPrefix: readonly ChapterBlueprint[],
      diagnostic?: { code: string; path: string; field: string },
    ) => (
      buildCompactBlueprintTask({
        chapterNumber: item,
        targetUnits,
        architecture,
        previous: [...existingBlueprints, ...validatedPrefix],
        totalChapters,
        wordsPerChapter,
        genre: modelFacts.genre,
        globalGuidance: novelConfig.globalGuidance || '',
        pacingGuidance: (context.data.pacingGuidance as string) || '',
        systemRole: template.systemRole || promptLanguageText(writingLanguage, '你是一位经验丰富的小说架构师。', 'You are an experienced fiction architect.'),
        writingLanguage,
        bridgeContract: bridgeContract(validatedPrefix, [item]),
        titleRules: template.content.includes(titleRules) ? titleRules : '',
        creativeGuidance: renderPromptTaskGuidance(template, {
          novel_architecture: architecture,
          chapter_list: chapterListOf(validatedPrefix, COMPACT_RECENT_BLUEPRINTS),
          number_of_chapters: String(totalChapters),
          n: String(item),
          m: String(item),
          global_guidance: novelConfig.globalGuidance || '',
          genre: modelFacts.genre,
          pacing_guidance: (context.data.pacingGuidance as string) || '',
        }, writingLanguage),
        characterStates: blueprintCharacterStatesFor(characterStates, [item], writingLanguage),
        diagnostic,
      })
    )
    const contract: StructuredBatchContract<number, ChapterBlueprint> = {
      buildTask: ({ items, validatedPrefix }) => {
        const batchStart = items[0]
        const batchEnd = items.at(-1)
        if (batchStart === undefined || batchEnd === undefined) {
          throw authorError(context.interfaceLocale, { note: note('章节蓝图批次不能为空', 'The chapter blueprint batch cannot be empty.', '一度に生成する章のブループリントを 1 件以上指定してください。') })
        }
        activeRange = { startChapter: batchStart, endChapter: batchEnd }
        callbacks.log(workflowUiText(
          context,
          `  正在生成第 ${batchStart}–${batchEnd} 章...`,
          `  Generating chapters ${batchStart}–${batchEnd}...`,
        ))
        callbacks.setProgress(Math.round(
          ((batchStart - startChapter) / chapterNumbers.length) * 90,
        ))
        const statesText = blueprintCharacterStatesFor(characterStates, items, writingLanguage)
        const prompt = new DirectoryPromptBuilder(template, writingLanguage)
          .withNovelArchitecture(architecture)
          .withChapterList(chapterListOf(validatedPrefix, 100))
          .withNumberOfChapters(totalChapters)
          .withN(batchStart)
          .withM(batchEnd)
          .withGlobalGuidance(novelConfig.globalGuidance || '')
          .withGenre(modelFacts.genre)
          .withPacingGuidance((context.data.pacingGuidance as string) || '')
          .build()
          + `\n\n${blueprintSemanticGenerationContract(writingLanguage)}`
          + `\n\n${bridgeContract(validatedPrefix, items)}`
          + `\n\n${blueprintCapacityGenerationContract(writingLanguage, wordsPerChapter)}`
          + (statesText ? `\n\n${statesText}` : '')

        return {
          purpose: 'chapter-blueprint-directory',
          output: 'structured-data',
          messages: [
            {
              role: 'system',
              content: composePromptSystemRole({
                systemRole: template.systemRole || promptLanguageText(writingLanguage, '你是一位经验丰富的小说架构师。', 'You are an experienced fiction architect.'),
              }, writingLanguage) + `\n\n${planningTargetInstruction('blueprint', targetUnits, writingLanguage)}`,
            },
            { role: 'user', content: prompt },
          ],
        }
      },
      buildCompactSingleTask: ({ item, validatedPrefix, diagnostic }) => (
        compactTaskFor(item, validatedPrefix, diagnostic)
      ),
      inputKey: chapterNumber => chapterNumber,
      outputKey: blueprint => blueprint.chapterNumber,
      decode: content => parseTextBlueprintsStrict(
        content,
        activeRange.startChapter,
        activeRange.endChapter,
        context.interfaceLocale,
      ).map(item => withSettledBridge(item, settled.get(item.chapterNumber))),
      validateItem: validateBlueprintSemanticItem,
      syntaxRepairContract: ({ items, validatedPrefix }) => (
        `${blueprintSemanticGenerationContract(writingLanguage)}\n`
        + `${bridgeContract(validatedPrefix, items)}\n`
        + promptLanguageText(
          writingLanguage,
          `本次必须且只能完整返回以下 chapterNumber：${items.join('、')}。`,
          `Return complete items for exactly these chapterNumber values: ${items.join(', ')}.`,
        )
      ),
    }
    const cancellation = observeWorkflowCancellation(context)
    try {
      const batchResult = await (async () => {
        const session = this.requireGenerationExecution().session
        const planningSession = injectWritingSkillIntoSession(session, context, 'planning')
        if (context.writingSkills?.planning) {
          callbacks.log(workflowUiText(
            context,
            `本次 planning 阶段使用已冻结写作 Skill：${context.writingSkills.planning.name}`,
            `Using the workflow-start-frozen writing skill for planning: ${context.writingSkills.planning.name}`,
          ))
        }
        const executor = createStructuredBatchExecutor({
          contract,
          session: planningSession,
          writingLanguage,
          onAttempt: receipt => this.reportGenerationPromptBudget(callbacks, receipt),
        })
        return executor.execute({
          items: chapterNumbers,
          limits: {
            maxBatchItems: MAX_BLUEPRINT_ITEMS_PER_BATCH,
            maxCompactSingleFallbacks: costPlan.maxCompactSingleFallbacks,
          },
          signal: cancellation.signal,
        })
      })()
      if (!batchResult.ok) {
        if (batchResult.failure.terminal instanceof WorkflowCancelledError) throw batchResult.failure.terminal
        const prefix = context.cancelled ? [] : [...batchResult.validatedItems]
        if (prefix.length) {
          if (prefix.some((item, index) => item.chapterNumber !== startChapter + index)) throw new Error('DIRECTORY_VALIDATED_PREFIX_NOT_CONTIGUOUS')
          const prefixEnd = startChapter + prefix.length - 1
          const receipt = await commitDirectoryBlueprintRange(prefix, expectedProjectPath,
            { mode: 'replace-range', startChapter, endChapter: prefixEnd },
            `directory-${context.runId}-${startChapter}-${prefixEnd}-partial`, context.projectSession, context.interfaceLocale, context.mainGenerationRunHandle, { startChapter, endChapter })
          context.data.blueprintCommitReceipt = receipt
          context.data.newBlueprints = [...receipt.snapshot]
          context.data.remainingBlueprintRange = { startChapter: prefixEnd + 1, endChapter }
          if (context.cancelled) throw new DirectoryPostCommitCancellationError(receipt)
          try {
            await retryDirectoryCharacterSync(receipt.characterSyncOperation.operationId, expectedProjectPath, context.projectSession, context.interfaceLocale)
          } catch { throw new DirectoryPostCommitSyncError(receipt) }
          const chapters = { end: prefixEnd, from: prefixEnd + 1, to: endChapter }
          const partial: Failure = { code: 'DIRECTORY_PARTIAL_COMMIT', note: batchResult.failure.reason === 'authentication'
            ? note('已存到第 {end} 章。API Key 无效或没余额，请查设置。',
              'Saved through chapter {end}. The API key is invalid or the account is out of credit. Check Settings.',
              '第 {end} 章まで保存しました。API Key が無効か、残高が足りません。設定で確認してください。', chapters)
            : batchResult.failure.reason === 'context_length'
            ? note('已存到第 {end} 章。后面太长，请精简要求或换长上下文模型。',
              'Saved through chapter {end}. The rest is too long; shorten your guidance or use a model with a longer context.',
              '第 {end} 章まで保存しました。続きは長すぎます。要望を短くするか、より長い入力に対応するモデルに変えてください。', chapters)
            : note('已存到第 {end} 章，第 {from}–{to} 章没写完。请接着生成。',
              'Saved through chapter {end}; chapters {from}–{to} are unfinished. Generate them next.',
              '第 {end} 章まで保存しました。第 {from}–{to} 章は未完成です。続けて生成してください。', chapters) }
          throw new DirectoryPartialCommitError(receipt, { startChapter: prefixEnd + 1, endChapter }, batchResult.failure, partial, failureText(context.interfaceLocale, partial))
        }
        const generationSummary = directoryGenerationFailureSummary(batchResult.receipt.attempts)
        callbacks.log(workflowUiText(
          context,
          `蓝图生成失败收据：${generationSummary}`,
          `Blueprint generation failure receipt: ${generationSummary}`,
        ))
        if (batchResult.failure.diagnostic) {
          throw new DirectoryBlueprintContractError(
            batchResult.failure.diagnostic,
            generationSummary,
          )
        }
        if (batchResult.failure.terminal) throw batchResult.failure.terminal
        throw authorError(context.interfaceLocale, titledFailure(note('蓝图生成失败', 'Blueprint generation failed.', 'ブループリントを生成できませんでした。'), batchResult.failure.failure))
      }

      this.assertNotCancelled(context)
      const generatedBlueprints = [...batchResult.items]
      const commitReceipt = await commitDirectoryBlueprintRange(
        generatedBlueprints,
        expectedProjectPath,
        {
          mode: 'replace-range',
          startChapter,
          endChapter,
        },
        `directory-${context.runId}-${startChapter}-${endChapter}`,
        context.projectSession,
        context.interfaceLocale,
        context.mainGenerationRunHandle,
        { startChapter, endChapter },
      )
      const newBlueprints = [...commitReceipt.snapshot]
      context.data.blueprintCommitReceipt = commitReceipt

      if (context.cancelled) {
        throw new DirectoryPostCommitCancellationError(commitReceipt)
      }
      try {
        const syncReceipt = await retryDirectoryCharacterSync(
          commitReceipt.characterSyncOperation.operationId,
          expectedProjectPath,
          context.projectSession,
          context.interfaceLocale,
        )
        context.data.blueprintCharacterSyncReceipt = syncReceipt
      } catch {
        throw new DirectoryPostCommitSyncError(commitReceipt)
      }

      context.data.newBlueprints = newBlueprints
      context.data.existingBlueprints = existingBlueprints
      callbacks.log(workflowUiText(
        context,
        `共生成 ${newBlueprints.length} 章蓝图`,
        `Generated ${newBlueprints.length} chapter blueprint${newBlueprints.length === 1 ? '' : 's'}`,
      ))
      return newBlueprints
    } finally {
      cancellation.dispose()
    }
    }, {
      continueDirectoryOperationId: this.params.continueDirectoryOperationId,
      resumeHandle: context.data.directoryResumeHandle as MainGenerationRunHandle | undefined,
      restartHandle: this.params.restartFrom,
      selectedBlueprintChapterNumbers: [...new Set([...chapterNumbers, ...existingBlueprints.map(item => item.chapterNumber), ...[startChapter - 1, endChapter + 1].filter(chapter => chapter >= 1 && chapter <= totalChapters)])],
      operation: 'chapter-blueprint-directory', promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data',
      authorInputs: [{ id: 'planning:target-units', text: String(targetUnits) }, { id: 'directory:pacing-guidance', text: typeof context.data.pacingGuidance === 'string' ? context.data.pacingGuidance : '' }, { id: 'directory:author-config', text: JSON.stringify(novelConfig) }, { id: 'directory:requested-range', text: JSON.stringify({ mode: this.params.mode, startChapter, endChapter }) },
        ...(characterStatesText ? [{ id: BLUEPRINT_CHARACTER_STATES_INPUT_ID, text: characterStatesText }] : [])],
    })
  }
}
