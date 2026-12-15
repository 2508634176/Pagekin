import { BaseWorkflowCommand, type CommandExecuteParams, type WorkflowGenerationRuntimeDependencies } from './base-command'
import { createBoundedCompletionError, type BoundedCompletion } from '../bounded-completion'
import { networkFailureNote, reviewTransportNote, timeoutNote } from '../../generation/prompt-budget-failure'
import { requireWorkflowProjectSession, workflowWritingLanguage } from '../workflow-project-session'
import { ipc } from '../../ipc-client'
import type { WorkflowContext } from '../../../stores/workflow-store'
import { composePromptSystemRole, renderPrompt, resolvePromptTemplate } from '../../prompt-templates'
import { promptLanguageText } from '../../prompt-language'
import { usableChapterTitles } from '../../chapter-retitle-rules'
import { authorError } from '../../../i18n/app-errors'
import { note } from '../../../shared/failure'
import { ignoreFailureSync } from '../../../shared/ignore-failure'

const NEIGHBOR_CHAPTERS = 3
const TOO_LONG = note('AI 输出超出长度上限，请重试或换个模型。', 'The AI hit its output limit. Retry or switch models.', 'AI の出力が上限を超えました。再試行するか、モデルを変えてください。')

export interface RetitleChapterParams {
  chapterNumber: number
  draftId: number
  body: string
  globalGuidance: string
}

export class RetitleChapterCommand extends BaseWorkflowCommand<string[]> {
  constructor(
    private params: RetitleChapterParams,
    generationDependencies?: WorkflowGenerationRuntimeDependencies,
  ) {
    super(generationDependencies)
  }

  async execute(params: CommandExecuteParams): Promise<string[]> {
    const { context, callbacks } = params
    const { chapterNumber, draftId, body, globalGuidance } = this.params
    const projectSession = requireWorkflowProjectSession(context)
    const writingLanguage = workflowWritingLanguage(context)
    const blueprints = await ipc.invokeWithProjectSession(projectSession, 'db:blueprint-get-all', projectSession.projectPath)
    const chapter = blueprints.find(blueprint => blueprint.chapterNumber === chapterNumber)
    if (!chapter) throw authorError(context.interfaceLocale, { note: note('这一章的蓝图已经不在了。', 'This chapter no longer has a blueprint.', 'この章のブループリントが見つかりません。') })
    const template = await resolvePromptTemplate('retitle_chapter', projectSession, writingLanguage)
    if (!template) throw new Error('GENERATION_BUILTIN_PROMPT_MISSING')

    const none = promptLanguageText(writingLanguage, '（无）', '(none)')
    const variables = {
      current_title: chapter.title || none,
      neighbor_titles: blueprints
        .filter(blueprint => blueprint.title && blueprint.chapterNumber !== chapterNumber && Math.abs(blueprint.chapterNumber - chapterNumber) <= NEIGHBOR_CHAPTERS)
        .sort((left, right) => left.chapterNumber - right.chapterNumber)
        .map(blueprint => `- ${blueprint.title}`)
        .join('\n') || none,
      global_guidance: globalGuidance.trim() || none,
      user_guidance: chapter.userGuidance?.trim() || none,
    }

    return this.executeWithGenerationRuntime('structured', params, async () => {
      const { content, finishReason, receipt } = await this.callLLMResult(
        renderPrompt(template, { ...variables, chapter_content: body }, writingLanguage),
        composePromptSystemRole(template, writingLanguage),
        callbacks,
        { purpose: 'retitle-chapter', reasoningStage: 'review', responseFormat: { type: 'json_object' } },
        context,
      )
      this.assertNotCancelled(context)
      if (finishReason !== 'stop') {
        throw createBoundedCompletionError(finishReason, receipt, context.interfaceLocale, {
          code: receipt.failureCode,
          note: finishReason === 'length' ? TOO_LONG : this.transportNote(receipt),
        })
      }
      return usableChapterTitles(this.readTitles(content, context), chapter.title, chapterNumber)
    }, {
      operation: 'retitle-chapter',
      promptKeys: ['retitle_chapter'],
      skillStages: [],
      selectedDraftIds: [draftId],
      authorInputs: [{ id: 'retitle:context', text: JSON.stringify(variables) }],
      output: 'structured-data',
    })
  }

  private transportNote(receipt: NonNullable<BoundedCompletion['receipt']>) {
    switch (receipt.failureCode) {
      case 'NETWORK_ERROR': return timeoutNote(receipt.diagnostics) ?? networkFailureNote(receipt)
      case 'GENERATION_PROVIDER_FAILED': return reviewTransportNote(receipt.diagnostics)
      default: return undefined
    }
  }

  private readTitles(content: string, context: WorkflowContext): unknown {
    return ignoreFailureSync('retitle reply is not readable JSON',
      () => this.parseJSON<{ titles?: unknown } | null>(content, context.uiLocale ?? 'zh-CN')?.titles)
  }
}
