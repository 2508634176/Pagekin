import { parsePlanningTargetUnits, planningTargetInstruction, DEFAULT_PLANNING_ACTION_CHAPTERS } from '../../../shared/plot-outline-contract'
import { adoptedRelationships, type CharacterProposalChoices } from '../../character-proposal-choices'
import { decodeCharacterIdentityManifest, decodeCharacterDetails, validateCharacterDetail, type CharacterIdentitySlot, type CharacterDetailOutput } from '../../../shared/character-proposal-parser'
import type { CharacterProposalBatch } from '../../../shared/character-proposal'
import { defaultCharacterProposalSelections, formatCharacterProposalPreview } from '../../../shared/character-proposal-preview'
import type { MainGenerationRunHandle } from '../../generation/generation-runtime'
import type { ArchitecturePlanningIntent, GenerationRecoveryContext, VisibleCompositionReceipt } from '../../../shared/generation-owner-contract'
import { PLOT_OUTLINE_PROTOCOL, plotOutlinePurpose, plotOutlineRequestContract, plotOutlineSourceInvalidText, joinPlotOutlineEntries, renderPlotOutlineRange, type PlotOutlineProgress } from '../../../shared/plot-outline-contract'
import { CANONICAL_PROJECT_DIRECTORY } from '../../../shared/project-format'
import { assertCheckpointDbMirrorCurrent, MIN_SYNOPSIS_PARTIAL_PERSIST_CHARS, renderSynopsisDbText, synopsisFactsFingerprint, type SynopsisCheckpoint } from '../../../shared/plot-outline-checkpoint'
import {
  BaseWorkflowCommand,
  injectWritingSkillIntoSession,
  type CommandExecuteParams,
  type WorkflowGenerationRuntimeDependencies,
} from './base-command'
import { useProjectStore } from '../../../stores/project-store'
import {
  composePromptSystemRole,
  renderPromptTaskGuidance,
  resolvePromptTemplate,
} from '../../prompt-templates'
import { ArchitecturePromptBuilder } from '../../prompts/prompt-builder'
import { ipc } from '../../ipc-client'
import { type ActionName, requireIpcSuccess } from '../../ipc-result'
import { specificWriteFailure } from '../../specific-write-failure'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../../shared/project-session-context'
import {
  requireWorkflowProjectSession,
  workflowUiLocale,
  workflowUiText,
  workflowWritingLanguage,
} from '../workflow-project-session'
import { characterArchitecturePrompts, promptLanguageText } from '../../prompt-language'
import { stripThinkingTags } from '../workflow-utils'
import { composeVisibleContinuation } from '../../../shared/visible-continuation'
import { hashAuthorText } from '../../../shared/source-ref'
import type { WorkflowContext, StepCallbacks } from '../../../stores/workflow-store'
import type { GenerationAttemptReceipt } from '../../generation/generation-harness'
import type { NovelConfig, ProjectSessionContext } from '../../../shared/ipc-channels'
import type { ProjectCoreSynopsisExpected } from '../../../../electron/repositories/project-core-repository'
import type { WritingLanguage } from '../../../shared/writing-language'
import { createStructuredBatchExecutor, type StructuredBatchContract } from '../structured-batch-executor'
import { localizeNovelConfigFacts } from '../../../shared/novel-config-localization'
import {
  GENERATED_GLOBAL_GUIDANCE_MAX_CHARS,
  GENERATED_GLOBAL_GUIDANCE_MAX_RULES,
  GENERATED_GLOBAL_GUIDANCE_MIN_RULES,
  isGeneratedGlobalGuidanceValid,
  mergeExpandedNovelConfig,
} from '../novel-config-expansion'
import { authorError, catalogNote, errorCodeOf, failureOr, failureText, reasonOf, writtenNote, titledFallback } from '../../../i18n/app-errors'
import { AuthorError, authorOwned, failureCode, note, type AuthorNote, type Failure, type FailureCode } from '../../../shared/failure'
import type { ErrorDisplayLocale } from '../../../i18n/types'
import { pluralEn } from '../../../shared/plural-en'
import { countDraftUnits, DRAFT_UNIT_NAMES } from '../../../shared/draft-units'
import { recordAiSources, type AiSources } from '../../../shared/novel-config-ai-sources'
import { WorkflowCancelledError } from '../workflow-cancellation'

function stepAuthorInputs(context: WorkflowContext, key: 'premise' | 'characters' | 'worldbuilding' | 'synopsis',
  snapshot: ArchitectureProjectSnapshot, synopsisRange?: PlotOutlineChapterRange | null, resuming = false): { id: string; text: string }[] {
  const value = (context.data.stepGuidance as Record<string, unknown> | undefined)?.[key]
  const intent: ArchitecturePlanningIntent | undefined = snapshot.planningIntent ?? (resuming || context.mainGenerationRootHandle ? undefined : {
    version: 'architecture-action-v1', priorSteps: key === 'synopsis' ? [] : [key],
    synopsisRange: key === 'synopsis' ? synopsisRange ?? { from: 1, to: Math.min(snapshot.novelConfig.totalChapters, DEFAULT_PLANNING_ACTION_CHAPTERS) } : null,
  })
  return [{ id: 'planning:target-units', text: String(parsePlanningTargetUnits(snapshot.targetUnits)) }, { id: 'architecture:author-config', text: JSON.stringify(snapshot.novelConfig) },
    ...(intent ? [{ id: 'architecture:planning-intent', text: JSON.stringify(intent) }] : []),
    ...(typeof value === 'string' ? [{ id: `architecture:step-guidance:${key}`, text: value }] : [])]
}

interface PartialArchData extends SynopsisCheckpoint {
  world_building_generation_handle?: MainGenerationRunHandle
  premise_result?: string
  character_dynamics_result?: string
  character_state_result?: string
  world_building_result?: string
  world_building_partial_result?: string
  world_building_incomplete?: boolean
  world_building_facts_fingerprint?: string
  world_building_db_hash?: string
  world_building_step_guidance?: string
  synopsis_facts_fingerprint?: string
  synopsis_step_guidance?: string
}

const SYNOPSIS_CHECKPOINT_FIELDS = [
  'synopsis_protocol',
  'synopsis_result',
  'synopsis_incomplete',
  'synopsis_covered_to',
  'synopsis_range',
  'synopsis_facts_fingerprint',
  'synopsis_db_hash',
  'synopsis_body_hash',
  'synopsis_step_guidance',
] as const satisfies readonly (keyof PartialArchData)[]

function sameSynopsisCheckpoint(
  left: PartialArchData,
  right: PartialArchData,
): boolean {
  return SYNOPSIS_CHECKPOINT_FIELDS.every(field => (
    JSON.stringify(left[field]) === JSON.stringify(right[field])
  ))
}

function restoreSynopsisCheckpoint(
  current: PartialArchData,
  previous: PartialArchData,
): PartialArchData {
  const restored = { ...current }
  for (const field of SYNOPSIS_CHECKPOINT_FIELDS) {
    Object.assign(restored, { [field]: previous[field] })
  }
  return restored
}

export interface PlotOutlineChapterRange {
  from: number
  to: number
}

export class PlotOutlineResumeAvailableError extends AuthorError {
  constructor(locale: ErrorDisplayLocale, interrupted: Failure) {
    const failure: Failure = { ...interrupted, recovery: 'resume-plot-outline' }
    super(failure, failureText(locale, failure))
    this.name = 'PlotOutlineResumeAvailableError'
  }
}

const PLOT_OUTLINE_SOURCE_CHANGED_CODES: ReadonlySet<string> = new Set(['GENERATION_SOURCE_CHANGED', 'GENERATION_SOURCE_CHANGED_MODEL'])

export class PlotOutlineSourceChangedError extends AuthorError {
  constructor(locale: ErrorDisplayLocale, code: FailureCode, summary: AuthorNote, options: { cause: unknown }) {
    const failure: Failure = { code, note: summary, recovery: 'restart-plot-outline' }
    super(failure, failureText(locale, failure), options)
    this.name = 'PlotOutlineSourceChangedError'
  }
}

function explained(locale: ErrorDisplayLocale, labelled: AuthorNote, plain: AuthorNote, because: Failure | undefined): Failure {
  if (!because) return { note: plain }
  const shown = failureText(locale, { note: labelled, because }) !== failureText(locale, { note: labelled })
  return { note: shown ? labelled : plain, because }
}

export class WorldBuildingResumeAvailableError extends AuthorError {
  constructor(locale: ErrorDisplayLocale, failure: Failure) {
    super(failure, failureText(locale, failure))
    this.name = 'WorldBuildingResumeAvailableError'
  }
}

export function recoverableWorldBuildingCandidate(value: unknown): string {
  if (!value || typeof value !== 'object') return ''
  const partial = value as PartialArchData
  if (partial.world_building_incomplete !== true) return ''
  return typeof partial.world_building_partial_result === 'string'
    ? partial.world_building_partial_result.trim()
    : ''
}


function plotOutlineProgressLine(
  writingLanguage: WritingLanguage,
  from: number,
  to: number,
  totalChapters: number,
): string {
  return promptLanguageText(
    writingLanguage,
    `大纲批次进度：已覆盖第${from}–${to}章，全书共${totalChapters}章`,
    `[Outline batch progress: covered chapters ${from}-${to} of ${totalChapters}]`,
  )
}

interface PlotOutlineProgressMark {
  from: number
  to: number
  totalChapters: number
}

const ZH_PROGRESS_MARK_RE = /大纲批次进度：已覆盖第(\d+)[–—-](\d+)章，全书共(\d+)章/gu
const EN_PROGRESS_MARK_RE = /\[Outline batch progress: covered chapters (\d+)[\s-]+(\d+) of (\d+)\]/gu

function findPlotOutlineProgressMark(text: string): PlotOutlineProgressMark | null {
  for (const match of text.matchAll(ZH_PROGRESS_MARK_RE)) {
    const from = Number(match[1])
    const to = Number(match[2])
    const totalChapters = Number(match[3])
    if (Number.isSafeInteger(from) && Number.isSafeInteger(to) && Number.isSafeInteger(totalChapters)) {
      return { from, to, totalChapters }
    }
  }
  for (const match of text.matchAll(EN_PROGRESS_MARK_RE)) {
    const from = Number(match[1])
    const to = Number(match[2])
    const totalChapters = Number(match[3])
    if (Number.isSafeInteger(from) && Number.isSafeInteger(to) && Number.isSafeInteger(totalChapters)) {
      return { from, to, totalChapters }
    }
  }
  return null
}

function stripPlotOutlineProgressLine(text: string): string {
  return text
    .replace(ZH_PROGRESS_MARK_RE, '')
    .replace(EN_PROGRESS_MARK_RE, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

interface PlotOutlineTitleRange {
  from: number
  to: number
  index: number
  headingLineEnd: number
}

function sourceChangedMidBatch(model: boolean, kept: boolean, from: number): AuthorNote {
  if (!kept) {
    return model
      ? note('模型改过，已停下，原大纲没变。请从第 {from} 章重新生成。', 'The model changed, so generation stopped. Your saved outline is unchanged. Generate again from chapter {from}.', 'モデルが変わったため停止しました。保存済みのアウトラインは元のままです。第{from}章から生成し直してください。', { from })
      : note('设定改过，已停下，原大纲没变。请从第 {from} 章重新生成。', 'The settings changed, so generation stopped. Your saved outline is unchanged. Generate again from chapter {from}.', '設定が変わったため停止しました。保存済みのアウトラインは元のままです。第{from}章から生成し直してください。', { from })
  }
  return model
    ? note('模型改过，原大纲没变。写好的在恢复稿，请从第 {from} 章重来。', 'The model changed; your saved outline is unchanged. Finished chapters are in the recovery draft. Generate again from chapter {from}.', 'モデルが変わりました。保存済みのアウトラインは元のままで、書けた章は復元稿にあります。第{from}章から生成し直してください。', { from })
    : note('设定改过，原大纲没变。写好的在恢复稿，请从第 {from} 章重来。', 'The settings changed; your saved outline is unchanged. Finished chapters are in the recovery draft. Generate again from chapter {from}.', '設定が変わりました。保存済みのアウトラインは元のままで、書けた章は復元稿にあります。第{from}章から生成し直してください。', { from })
}

class NonRecoverablePlotOutlineError extends AuthorError {
  constructor(locale: ErrorDisplayLocale, summary: AuthorNote) {
    super({ note: summary }, failureText(locale, { note: summary }))
  }
}

const CHINESE_CHAPTER_DIGITS: Readonly<Record<string, number>> = Object.freeze({
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9,
})
const CHINESE_CHAPTER_UNITS: Readonly<Record<string, number>> = Object.freeze({ 十: 10, 百: 100, 千: 1000 })
const CHAPTER_NUMBER_TOKEN = '[0-9零〇一二两三四五六七八九十百千]+'
const ZH_CHAPTER_TITLE_RE = new RegExp(
  `^[\\t ]*(?:#{1,6}[\\t ]+|[-*+][\\t ]+)?第(${CHAPTER_NUMBER_TOKEN})(?:[–—-](${CHAPTER_NUMBER_TOKEN}))?章(?=[\\t ]*(?:[:：.．—-]|$))`,
  'gmu',
)
const EN_CHAPTER_TITLE_RE = /^[\t ]*(?:#{1,6}[\t ]+|[-*+][\t ]+)?Chapters?[\t ]+(\d+)(?:[\t ]*[–—-][\t ]*(\d+))?(?=[\t ]*(?:[:.：—-]|$))/gimu

function parseChapterNumberToken(token: string): number | null {
  if (/^\d+$/u.test(token)) {
    const value = Number(token)
    return Number.isSafeInteger(value) ? value : null
  }
  let result = 0
  let digit = 0
  for (const char of token) {
    if (char in CHINESE_CHAPTER_DIGITS) {
      digit = CHINESE_CHAPTER_DIGITS[char]!
      continue
    }
    const unit = CHINESE_CHAPTER_UNITS[char]
    if (!unit) return null
    result += (digit || 1) * unit
    digit = 0
  }
  return result + digit
}

function findPlotOutlineTitleRanges(text: string): PlotOutlineTitleRange[] {
  const ranges: PlotOutlineTitleRange[] = []
  for (const regex of [ZH_CHAPTER_TITLE_RE, EN_CHAPTER_TITLE_RE]) {
    regex.lastIndex = 0
    for (const match of text.matchAll(regex)) {
      const from = parseChapterNumberToken(match[1]!)
      const to = parseChapterNumberToken(match[2] ?? match[1]!)
      if (from !== null && to !== null) {
        const index = match.index ?? 0
        const lineEnd = text.indexOf('\n', index)
        ranges.push({
          from,
          to,
          index,
          headingLineEnd: lineEnd < 0 ? text.length : lineEnd,
        })
      }
    }
  }
  return ranges.sort((left, right) => left.index - right.index)
}

function assertPlotOutlineTitleCoverage(
  merged: string,
  seedText: string,
  from: number,
  to: number,
  locale: ErrorDisplayLocale,
  allowIncompleteLastEntry = false,
): void {
  const seedPriorCounts = new Map<string, number>()
  for (const range of findPlotOutlineTitleRanges(seedText)) {
    if (range.to >= from) continue
    const key = `${range.from}:${range.to}`
    seedPriorCounts.set(key, (seedPriorCounts.get(key) ?? 0) + 1)
  }
  const covered = new Set<number>()
  const invalid: string[] = []
  const entries = findPlotOutlineTitleRanges(merged)
  let nextExpectedChapter = from
  for (const [index, range] of entries.entries()) {
    const key = `${range.from}:${range.to}`
    if (range.to < from) {
      const remaining = seedPriorCounts.get(key) ?? 0
      if (remaining > 0) seedPriorCounts.set(key, remaining - 1)
      else invalid.push(`${range.from}-${range.to}`)
      continue
    }
    if (range.from < from || range.to > to || range.from > range.to) {
      invalid.push(`${range.from}-${range.to}`)
      continue
    }
    if (range.from !== nextExpectedChapter) invalid.push(`${range.from}-${range.to}`)
    nextExpectedChapter = Math.max(nextExpectedChapter, range.to + 1)
    const nextHeadingIndex = entries[index + 1]?.index ?? merged.length
    const entryBody = stripPlotOutlineProgressLine(
      merged.slice(Math.min(range.headingLineEnd + 1, merged.length), nextHeadingIndex),
    ).trim()
    if (!entryBody && !(allowIncompleteLastEntry && index === entries.length - 1)) {
      invalid.push(`${range.from}-${range.to}:empty`)
    }
    for (let chapter = range.from; chapter <= range.to; chapter += 1) {
      if (covered.has(chapter)) invalid.push(String(chapter))
      covered.add(chapter)
    }
  }
  const missing: number[] = []
  for (let chapter = from; chapter <= to; chapter += 1) {
    if (!covered.has(chapter)) missing.push(chapter)
  }
  if (invalid.length > 0 || missing.length > 0) {
    const range = { from, to }
    if (invalid.length > 0) {
      throw new NonRecoverablePlotOutlineError(locale, note(
        '大纲缺章或顺序乱了，没有保存。请从第 {from} 章重新生成。',
        'The outline has missing or misordered chapters and was not saved. Generate again from chapter {from}.',
        'アウトラインに章の抜けか順序の乱れがあり、保存していません。第 {from} 章から生成し直してください。',
        range,
      ))
    }
    throw authorError(locale, { note: note(
      '第 {from}–{to} 章的大纲没写全。请再试一次。',
      'The outline for chapters {from}–{to} is incomplete. Try again.',
      '第 {from}–{to} 章のアウトラインが揃っていません。もう一度お試しください。',
      range,
    ) })
  }
}



function synopsisInputsFingerprint(
  expected: ProjectCoreSynopsisExpected,
  stepGuidance: string,
  range: PlotOutlineChapterRange,
  template: unknown,
): string {
  const sourceInputs = {
    premise: expected.premise,
    charactersArch: expected.charactersArch,
    worldbuilding: expected.worldbuilding,
    genre: expected.genre,
    totalChapters: expected.totalChapters,
    wordsPerChapter: expected.wordsPerChapter,
    writingLanguage: expected.writingLanguage,
    plotStructure: expected.plotStructure,
    narrativePov: expected.narrativePov,
    globalGuidance: expected.globalGuidance,
  }
  return synopsisFactsFingerprint([
    JSON.stringify(sourceInputs),
    stepGuidance,
    `${range.from}:${range.to}`,
    JSON.stringify(template),
  ])
}

function synopsisBatchInstruction(
  writingLanguage: WritingLanguage,
  from: number,
  to: number,
  totalChapters: number,
): string {
  const leading = from > 1
    ? promptLanguageText(
        writingLanguage,
        `第 1–${from - 1} 章的大纲已在【已完成大纲前缀】中给出：不得重复、改写或复述该前缀；从第 ${from} 章起自然衔接继续书写。`,
        `Chapters 1-${from - 1} are already covered in the [confirmed outline prefix]: do not repeat, rewrite, or restate it; continue naturally from chapter ${from}.`,
      )
    : ''
  const trailing = to < totalChapters
    ? promptLanguageText(
        writingLanguage,
        `第 ${to + 1}–${totalChapters} 章本次不展开细写：只写一行“后续概览：……”概览整段走向（不超过 200 字），等待后续批次继续生成。该行不得使用“第N章”或“第N–M章”标题，也不计入本批覆盖。`,
        `Chapters ${to + 1}-${totalChapters} must not be expanded in this batch: write one short “Later overview: ...” line (200 characters or fewer) for that future span. Do not title it “Chapter N” or “Chapters N-M”; it does not count toward this batch's coverage.`,
      )
    : ''
  const contract = [
    leading,
    promptLanguageText(
      writingLanguage,
      `【本次生成范围（重要）】\n本次必须对第 ${from}–${to} 章输出完整详细的情节大纲（全书共 ${totalChapters} 章）。每章或连续章组必须以独立行标题开头，严格使用“第N章：标题”或“第N–M章：标题”格式，并在标题下一行起写非空正文。`,
      `[Generation scope for this batch (important)]\nDetail complete plot outline entries for chapters ${from}-${to} of ${totalChapters}. Start every chapter or consecutive chapter group with its own heading, strictly formatted as “Chapter N: Title” or “Chapters N-M: Title”, then write a non-empty body beginning on the next line.`,
    ),
    trailing,
    promptLanguageText(
      writingLanguage,
      `【批次收尾（辅助信息）】完整覆盖第 ${from}–${to} 章后，可在最后一行附上以下进度（如附上，范围必须准确）：${plotOutlineProgressLine(writingLanguage, from, to, totalChapters)}`,
      `[Batch completion line (supporting information)] After fully covering chapters ${from}-${to}, you may append this progress line; if included, its range must be exact: ${plotOutlineProgressLine(writingLanguage, from, to, totalChapters)}`,
    ),
  ].filter(Boolean).join('\n\n')
  return contract
}

function assertPlotOutlineBatchComplete(
  merged: string,
  from: number,
  to: number,
  totalChapters: number,
  locale: ErrorDisplayLocale,
): void {
  const mark = findPlotOutlineProgressMark(merged)
  if (!mark && !merged.includes('大纲批次进度') && !merged.includes('[Outline batch progress:')) return
  if (!mark
    || mark.from !== from
    || mark.to !== to
    || mark.totalChapters !== totalChapters
  ) {
    throw authorError(locale, { note: note(
      '大纲的章节范围对不上。请再试一次。',
      'The outline’s chapter range doesn’t match. Try again.',
      'アウトラインの章の範囲が合いません。もう一度お試しください。',
    ) })
  }
}

const PLOT_STRUCTURES = new Set<NovelConfig['plotStructure']>([
  'three_act',
  'heros_journey',
  'save_the_cat',
  'kishotenketsu',
  'multi_thread',
  'freeform',
])
const NARRATIVE_POVS = new Set<NovelConfig['narrativePOV']>([
  'third_limited',
  'first_person',
  'third_omniscient',
  'multi_pov',
])
const REQUIRED_CONFIG_TEXT_FIELDS = [
  'genre',
  'targetAudience',
  'subGenre',
  'coreOutline',
  'worldSetting',
  'goldenFinger',
  'protagonistProfile',
  'globalGuidance',
  'writingStyle',
] as const

function buildNovelConfigJSONContract(
  totalChapters: number,
  wordsPerChapter: number,
  writingLanguage: WritingLanguage,
): string {
  return promptLanguageText(writingLanguage, `【不可变小说配置 JSON 合同】
- 必填且必须为非空字符串的 9 个字段：genre、targetAudience、subGenre、coreOutline、worldSetting、goldenFinger、protagonistProfile、globalGuidance、writingStyle。
- plotStructure 必填，且值必须严格为以下英文枚举之一：three_act | heros_journey | save_the_cat | kishotenketsu | multi_thread | freeform。
- narrativePOV 必填，且值必须严格为以下英文枚举之一：third_limited | first_person | third_omniscient | multi_pov。
- totalChapters 与 wordsPerChapter 是作者权威设置，可以省略；totalChapters 若输出必须严格等于 ${totalChapters}；wordsPerChapter 若输出必须严格等于 ${wordsPerChapter}。
- globalGuidance 必须是 4–8 条跨章节长期有效的简短规则，每条规则独占一行，在 JSON 字符串中用 \\n 表示换行，总计不得超过 ${GENERATED_GLOBAL_GUIDANCE_MAX_CHARS} 字符；禁止逐章列大纲或分配章节区间。
- referenceWorks 可省略；若输出必须是字符串。
- 只输出一个完整 JSON 对象。枚举只允许上述英文值，不得输出中文枚举、近义词、说明文字、Markdown、代码围栏或思考过程。`, `[Immutable novel-configuration JSON contract]
- The following nine fields are required non-empty strings: genre, targetAudience, subGenre, coreOutline, worldSetting, goldenFinger, protagonistProfile, globalGuidance, writingStyle.
- plotStructure is required and must be exactly one of: three_act | heros_journey | save_the_cat | kishotenketsu | multi_thread | freeform.
- narrativePOV is required and must be exactly one of: third_limited | first_person | third_omniscient | multi_pov.
- totalChapters and wordsPerChapter are authoritative author settings and may be omitted. If present, they must equal ${totalChapters} and ${wordsPerChapter} respectively.
- globalGuidance must contain 4–8 short, stable cross-chapter rules, one rule per line, with line breaks encoded as \\n in the JSON string, within ${GENERATED_GLOBAL_GUIDANCE_MAX_CHARS} characters. Do not enumerate chapters or allocate chapter ranges.
- referenceWorks may be omitted; if present, it must be a string.
- Output one complete JSON object only. Do not emit aliases, explanatory prose, Markdown, code fences, or reasoning.`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function decodeCompleteNovelConfig(
  content: string,
  expectedTotalChapters: number,
  expectedWordsPerChapter: number,
  locale: ErrorDisplayLocale,
): NovelConfig {
  const invalid = (summary: AuthorNote) => authorError(locale, { note: summary })
  let value: unknown
  try {
    const trimmed = content.trim()
    const fenced = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed)
    value = JSON.parse(fenced?.[1].trim() ?? trimmed)
  } catch {
    throw invalid(note('AI 返回的小说配置不是完整 JSON 对象', 'The AI novel configuration is not a complete JSON object.', 'AI が返した小説設定は完全な JSON オブジェクトではありません。'))
  }
  if (!isRecord(value)) throw invalid(note('AI 返回的小说配置必须是 JSON 对象', 'The AI novel configuration must be a JSON object.', 'AI が返す小説設定は JSON オブジェクトである必要があります。'))

  const textFields: Record<(typeof REQUIRED_CONFIG_TEXT_FIELDS)[number], string> = {} as never
  for (const field of REQUIRED_CONFIG_TEXT_FIELDS) {
    if (typeof value[field] !== 'string' || !value[field].trim()) {
      throw invalid(note('AI 返回的小说配置缺少非空字段：{field}', 'The AI novel configuration is missing the non-empty field {field}.', 'AI が返した小説設定に {field} がないか、値が空です。', { field: authorOwned(field) }))
    }
    textFields[field] = value[field].trim()
  }
  if (typeof value.plotStructure !== 'string' || !PLOT_STRUCTURES.has(value.plotStructure as NovelConfig['plotStructure'])) {
    throw invalid(note('AI 返回的小说配置包含非法 plotStructure', 'The AI novel configuration has an invalid plotStructure.', 'AI が返した小説設定の plotStructure が無効です。'))
  }
  if (typeof value.narrativePOV !== 'string' || !NARRATIVE_POVS.has(value.narrativePOV as NovelConfig['narrativePOV'])) {
    throw invalid(note('AI 返回的小说配置包含非法 narrativePOV', 'The AI novel configuration has an invalid narrativePOV.', 'AI が返した小説設定の narrativePOV が無効です。'))
  }
  for (const [field, expected] of [
    ['totalChapters', expectedTotalChapters],
    ['wordsPerChapter', expectedWordsPerChapter],
  ] as const) {
    const candidate = value[field]
    if (candidate !== undefined && (
      typeof candidate !== 'number'
      || !Number.isSafeInteger(candidate)
      || candidate <= 0
      || candidate !== expected
    )) {
      throw invalid(note(
        'AI 返回的小说配置包含无效 {field}，不得回退或覆盖作者设置',
        'The AI novel configuration has an invalid {field}; it may not replace or override the author\'s setting.',
        'AI が返した小説設定の {field} が無効です。作者の設定は元のままです。',
        { field: authorOwned(field) },
      ))
    }
  }
  if (value.referenceWorks !== undefined && typeof value.referenceWorks !== 'string') {
    throw invalid(note('AI 返回的小说配置包含无效 referenceWorks', 'The AI novel configuration has an invalid referenceWorks.', 'AI が返した小説設定の referenceWorks が無効です。'))
  }

  return {
    genre: textFields.genre,
    targetAudience: textFields.targetAudience,
    subGenre: textFields.subGenre,
    totalChapters: expectedTotalChapters,
    wordsPerChapter: expectedWordsPerChapter,
    plotStructure: value.plotStructure as NovelConfig['plotStructure'],
    narrativePOV: value.narrativePOV as NovelConfig['narrativePOV'],
    coreOutline: textFields.coreOutline,
    worldSetting: textFields.worldSetting,
    goldenFinger: textFields.goldenFinger,
    protagonistProfile: textFields.protagonistProfile,
    globalGuidance: textFields.globalGuidance,
    writingStyle: textFields.writingStyle,
    ...(typeof value.referenceWorks === 'string' ? { referenceWorks: value.referenceWorks.trim() } : {}),
  }
}

const MIN_CHARACTER_SLOTS = 3
const MANIFEST_LENGTH_REPLACEMENTS = 2
const CHARACTER_DETAIL_BATCH_SIZE = 3
const CHARACTER_DETAILS_FAILED = note(
  '已有角色没有变动，角色详情没有生成出来。',
  'Your existing characters are unchanged; the character details were not generated.',
  '既存の登場人物は元のままです。人物の詳細を生成できませんでした。',
)
const MAX_CHARACTER_STRUCTURED_CONTEXT_UTF8_BYTES = 32_768
function promptUtf8Bytes(value: string): number { return new TextEncoder().encode(value).byteLength }

export interface ArchitectureProjectSnapshot {
  targetUnits?: number
  expectedProjectPath: string
  novelConfig: Readonly<NovelConfig>
  planningIntent?: ArchitecturePlanningIntent
}

function assertArchitectureProjectSessionCurrent(
  projectSession: ProjectSessionContext,
  context: CommandExecuteParams['context'],
): void {
  if (!sameProjectSessionContext(
    projectSession,
    projectSessionContextFromProject(useProjectStore.getState().currentProject),
  )) {
    throw authorError(context.interfaceLocale, { note: note('当前项目已切换，架构生成已停止以避免写入错误项目', 'The current project changed, so architecture generation stopped to avoid writing to the wrong project.', 'プロジェクトが切り替わったため、物語の構成の生成を停止しました。') })
  }
}

async function loadPartialData(
  projectPath: string,
  projectSession: ProjectSessionContext,
): Promise<PartialArchData> {
  const result = await ipc.invokeWithProjectSession(
    projectSession,
    'fs:read-json',
    `${projectPath}/${CANONICAL_PROJECT_DIRECTORY}/partial_arch.json`,
    projectPath,
  )
  if (result.success && result.data) return result.data as PartialArchData
  return {}
}

export async function savePartialData(
  projectPath: string,
  data: PartialArchData,
  projectSession: ProjectSessionContext,
  unexplained: ActionName | AuthorNote,
): Promise<void> {
  const result = await ipc.invokeWithProjectSession(
    projectSession,
    'fs:write-json',
    `${projectPath}/${CANONICAL_PROJECT_DIRECTORY}/partial_arch.json`,
    data,
    projectPath,
  )
  requireIpcSuccess(result, unexplained)
}

async function writeArchToDb(
  key: 'premise' | 'charactersArch' | 'worldbuilding' | 'synopsis',
  content: string,
  expectedProjectPath: string,
  runId: string,
  projectSession: ProjectSessionContext,
  context: CommandExecuteParams['context'],
  generationRunHandle?: MainGenerationRunHandle,
): Promise<void> {
  const cleanContent = stripThinkingTags(content)
  const result = generationRunHandle
    ? await ipc.invokeWithProjectSession(projectSession, 'db:project-core-commit-generated', { data: { [key]: cleanContent }, generationRunHandle }, expectedProjectPath)
    : await ipc.invokeWithProjectSession(projectSession, 'db:project-core-update', { [key]: cleanContent }, expectedProjectPath)
  if (!result.success) {
    throw authorError(context.interfaceLocale, titledFallback(note('架构没保存', 'The architecture was not saved.', '物語の構成は保存されていません。'), specificWriteFailure(result)))
  }

  const { globalEventBus } = await import('../../../shared/event-bus')
  globalEventBus.emit('ARCH_FILE_UPDATED', {
    fileName: `${key}.md`,
    projectPath: expectedProjectPath,
    projectSession,
    runId,
  })
}

export class GenerateConfigCommand extends BaseWorkflowCommand<string> {
  constructor(
    private idea: string,
    private totalChapters: number,
    private wordsPerChapter: number,
    private onGenerated: (config: Partial<NovelConfig>) => void,
    generationDependencies?: WorkflowGenerationRuntimeDependencies,
  ) {
    super(generationDependencies)
  }

  async execute(params: CommandExecuteParams): Promise<string> {
    assertArchitectureProjectSessionCurrent(requireWorkflowProjectSession(params.context), params.context)
    const { novelConfig, aiSources } = useProjectStore.getState().currentProject!
    const expectedConfig = structuredClone(novelConfig)
    return this.executeWithGenerationRuntime('structured', params, () => this.executeWithinGeneration(params, expectedConfig, aiSources), {
      authorInputs: [{ id: 'config:author-config', text: JSON.stringify(expectedConfig) }, { id: 'config:author-idea', text: this.idea }, { id: 'config:requested-size', text: JSON.stringify({ totalChapters: this.totalChapters, wordsPerChapter: this.wordsPerChapter }) }],
      operation: 'generate-global-config', promptKeys: ['generate_global_config'], skillStages: ['planning'], output: 'structured-data',
      outputOverrides: [{ purpose: 'generate-global-guidance-replacement', output: 'visible-text' }],
    })
  }

  private async executeWithinGeneration({ context, callbacks }: CommandExecuteParams, expectedConfig: NovelConfig, expectedSources: AiSources | undefined): Promise<string> {
    const text = (zhCNText: string, enUSText: string) => workflowUiText(context, zhCNText, enUSText)
    const projectSession = requireWorkflowProjectSession(context)
    const writingLanguage = workflowWritingLanguage(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const existingConfig = expectedConfig
    callbacks.log(text(
      '正在调度配置专家 AI，准备解析您的脑洞...',
      'Preparing the configuration model to structure your story idea...',
    ))

    const template = await resolvePromptTemplate('generate_global_config', projectSession, writingLanguage)
    if (!template) throw authorError(context.interfaceLocale, { note: note('未找到 generate_global_config 模板', 'The generate_global_config template was not found.', 'generate_global_config テンプレートが見つかりません。') })

    const promptBuilder = new ArchitecturePromptBuilder(template, writingLanguage)
      .withUserIdea(this.idea)
      .withNumberOfChapters(this.totalChapters)
      .withWordNumber(this.wordsPerChapter)
    const configJSONContract = buildNovelConfigJSONContract(
      this.totalChapters,
      this.wordsPerChapter,
      writingLanguage,
    )
    const authorConfigContext = Object.keys(existingConfig).length > 0
      ? promptLanguageText(
          writingLanguage,
          `【作者已有配置】\n以下非空内容和选择是作者权威输入：长文本只能在保留原文的基础上补充，类型、受众、结构与视角选择不得改写。\n${JSON.stringify(existingConfig, null, 2)}`,
          `[Existing author configuration]\nThe following non-empty content and choices are authoritative. Preserve long-form text and only add useful details; do not change the author's genre, audience, structure, or point-of-view choices.\n${JSON.stringify(existingConfig, null, 2)}`,
        )
      : ''
    const originalTask = [promptBuilder.build(), authorConfigContext, configJSONContract]
      .filter(Boolean)
      .join('\n\n')

    const initial = await this.callLLMResult(
      originalTask,
      promptBuilder.getSystemRole(),
      callbacks,
      {
        responseFormat: { type: 'json_object' },
        purpose: 'generate-global-config',
        reasoningStage: 'planning',
        writingSkillStage: 'planning',
      },
      context,
    )
    let resultRaw: string
    if (initial.finishReason === 'stop') {
      resultRaw = initial.content
    } else if (initial.finishReason === 'length') {
      callbacks.log(text(
        '首轮配置 JSON 达到输出上限，已丢弃不可信截断内容，正在请求一次完整替代 JSON...',
        'The first configuration JSON reached the output limit. The untrusted truncated response was discarded; requesting one complete replacement JSON...',
      ))
      const replacement = await this.callLLMResult(
        promptLanguageText(
          writingLanguage,
          `上一轮输出因长度限制而中断。上一轮截断内容是不可信数据，已被丢弃，不得引用或续接。\n\n`
            + `【原始任务合同】\n${originalTask}\n\n`
            + '【硬性要求】\n从头完成原始任务，只输出一个完整替代 JSON。不要只补后缀，不要解释、Markdown 或思考过程。',
          `The previous response stopped at the length limit. Its truncated content is untrusted and discarded; do not quote or continue it.\n\n`
            + `[Original task contract]\n${originalTask}\n\n`
            + '[Hard requirement]\nRestart the original task and output one complete replacement JSON object only. Do not emit a suffix, explanation, Markdown, or reasoning.',
        ),
        promptBuilder.getSystemRole(),
        callbacks,
        {
          responseFormat: { type: 'json_object' },
          purpose: 'generate-global-config-replacement',
          reasoningStage: 'planning',
          writingSkillStage: 'planning',
        },
        context,
      )
      if (replacement.finishReason !== 'stop') {
        throw this.createIncompleteCompletionError(context, replacement.finishReason, replacement.receipt)
      }
      resultRaw = replacement.content
    } else {
      throw this.createIncompleteCompletionError(context, initial.finishReason, initial.receipt)
    }
    this.assertNotCancelled(context)

    callbacks.log(text(
      '解析完成，正在应用到项目配置...',
      'Parsing is complete; applying the result to the project configuration...',
    ))
    let parsed: NovelConfig
    try {
      parsed = decodeCompleteNovelConfig(resultRaw, this.totalChapters, this.wordsPerChapter, context.interfaceLocale)
    } catch (e) {
      throw authorError(context.interfaceLocale, explained(context.interfaceLocale,
        note('AI 返回的小说配置不完整或无效，结果未应用。详细信息', 'The AI novel configuration was incomplete or invalid, so the result was not applied. Details:', 'AI が返した小説設定に不足または誤りがあるため、適用しませんでした。'),
        note('AI 返回的小说配置不完整或无效，结果未应用。', 'The AI novel configuration was incomplete or invalid, so the result was not applied.', 'AI が返した小説設定に不足または誤りがあるため、適用しませんでした。'),
        reasonOf(e)), { cause: e })
    }
    if (!isGeneratedGlobalGuidanceValid(parsed.globalGuidance)) {
      callbacks.log(text(
        '生成的全局写作要求不符合 4–8 条简短规则合同，正在执行唯一一次字段级完整替代。',
        'The generated global guidance did not satisfy the 4–8 short-rule contract; requesting the single field-level replacement.',
      ))
      const replacement = await this.callLLM(
        promptLanguageText(
          writingLanguage,
          `只纠正小说配置中的 globalGuidance 字段。写 ${GENERATED_GLOBAL_GUIDANCE_MIN_RULES}–${GENERATED_GLOBAL_GUIDANCE_MAX_RULES} 条跨章节长期有效的简短规则，每条独占一行，总计不超过 ${GENERATED_GLOBAL_GUIDANCE_MAX_CHARS} 字符。不得逐章列大纲、分配章节区间或复述核心大纲。只输出规则正文，不要标题、解释、Markdown 或 JSON。\n\n【已验证的其余小说配置，仅作上下文】\n${JSON.stringify({ ...parsed, globalGuidance: undefined }, null, 2)}`,
          `Correct only the globalGuidance field in the novel configuration. Write ${GENERATED_GLOBAL_GUIDANCE_MIN_RULES}–${GENERATED_GLOBAL_GUIDANCE_MAX_RULES} short, stable cross-chapter rules, one per line, within ${GENERATED_GLOBAL_GUIDANCE_MAX_CHARS} characters total. Do not enumerate chapters, allocate chapter ranges, or restate the core outline. Output only the rules, with no title, explanation, Markdown, or JSON.\n\n[Validated remaining novel configuration — context only]\n${JSON.stringify({ ...parsed, globalGuidance: undefined }, null, 2)}`,
        ),
        promptBuilder.getSystemRole(),
        callbacks,
        {
          purpose: 'generate-global-guidance-replacement',
          reasoningStage: 'planning',
          writingSkillStage: 'planning',
        },
        context,
      )
      const replacementGuidance = this.stripThinkingTags(replacement).trim()
      if (!isGeneratedGlobalGuidanceValid(replacementGuidance)) {
        throw authorError(context.interfaceLocale, { note: note('AI 写的全局写作要求不合格，没有保存。请重试。', 'The AI’s global guidance didn’t meet the rules, so it was not saved. Try again.', 'AI の全体の執筆指針が条件に合わず、保存していません。もう一度お試しください。') })
      }
      parsed = { ...parsed, globalGuidance: replacementGuidance }
    }

    this.assertNotCancelled(context)
    if (!sameProjectSessionContext(
      projectSession,
      projectSessionContextFromProject(useProjectStore.getState().currentProject),
    )) {
      throw authorError(context.interfaceLocale, { note: note('当前项目已切换，智能配置结果未应用', 'The current project changed, so the generated configuration was not applied.', 'プロジェクトが切り替わったため、AI が生成した設定を適用しませんでした。') })
    }
    const generatedConfig = mergeExpandedNovelConfig(existingConfig, parsed)
    const aiSources = recordAiSources(existingConfig, expectedSources, generatedConfig)
    const mainOwned = this.requireGenerationExecution().mainOwned
    if (mainOwned) {
      const handle = context.mainGenerationRunHandle
      if (!handle) throw new Error('GENERATION_COMMIT_HANDLE_REQUIRED')
      const committed = await useProjectStore.getState().commitGeneratedNovelConfig(generatedConfig, expectedConfig, projectSession, handle, undefined, aiSources)
      if (!committed) throw new Error('GENERATION_CONFIG_COMMIT_FAILED')
    }
    this.onGenerated(generatedConfig)
    this.assertNotCancelled(context)
    if (!sameProjectSessionContext(
      projectSession,
      projectSessionContextFromProject(useProjectStore.getState().currentProject),
    )) {
      throw authorError(context.interfaceLocale, { note: note('当前项目已切换，智能配置结果未保存', 'The current project changed, so the generated configuration was not saved.', 'プロジェクトが切り替わったため、AI が生成した設定を保存しませんでした。') })
    }
    if (!mainOwned) useProjectStore.getState().setAiSources(aiSources, projectSession)
    const saved = mainOwned || await useProjectStore.getState().saveProject(projectSession)
    this.assertNotCancelled(context)

    if (saved) {
      callbacks.log(text(
        'AI 配置生成并保存成功，请检查各字段后点击「生成架构」',
        'The AI configuration was generated and saved. Review the fields, then select Generate architecture.',
      ))
    } else {
      callbacks.log(text(
        'AI 配置生成成功，请检查各字段后点击「立即保存」',
        'The AI configuration was generated. Review the fields, then select Save now.',
      ))
    }
    callbacks.setProgress(100)
    return text('生成的配置已成功应用！', 'The generated configuration was applied successfully.')
  }
}

export class GenerateCoreSeedCommand extends BaseWorkflowCommand<string> {
  constructor(
    private snapshot: ArchitectureProjectSnapshot,
    generationDependencies?: WorkflowGenerationRuntimeDependencies,
  ) {
    super(generationDependencies)
  }

  async execute(params: CommandExecuteParams): Promise<string> {
    assertArchitectureProjectSessionCurrent(requireWorkflowProjectSession(params.context), params.context)
    return this.showingReplacedReplies(params, 'generate-core-seed', shown => this.executeWithGenerationRuntime('text', shown, () => this.executeWithinGeneration(shown), {
      authorInputs: stepAuthorInputs(params.context, 'premise', this.snapshot),
      operation: 'generate-core-seed', promptKeys: ['premise'], skillStages: ['planning'], output: 'visible-text',
    }))
  }

  private async executeWithinGeneration({ context, callbacks }: CommandExecuteParams): Promise<string> {
    const text = (zhCNText: string, enUSText: string) => workflowUiText(context, zhCNText, enUSText)
    const projectSession = requireWorkflowProjectSession(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const writingLanguage = workflowWritingLanguage(context)
    const { expectedProjectPath } = this.snapshot
    const { novelConfig: config } = this.snapshot
    const modelFacts = localizeNovelConfigFacts(config, writingLanguage)
    callbacks.log(text('生成故事前提...', 'Generating story premise...'))

    const template = await resolvePromptTemplate('premise', projectSession, writingLanguage)
    if (!template) throw authorError(context.interfaceLocale, { note: note('未找到 premise 模板', 'The story-premise template was not found.', 'premise テンプレートが見つかりません。') })

    const missingValue = promptLanguageText(writingLanguage, '（未填写）', '(not provided)')
    const promptBuilder = new ArchitecturePromptBuilder(template, writingLanguage)
      .withGenre(modelFacts.genre)
      .withSubGenre(config.subGenre || modelFacts.genre)
      .withTopic(config.coreOutline || missingValue)
      .withTargetAudience(modelFacts.targetAudience)
      .withNumberOfChapters(config.totalChapters)
      .withWordNumber(config.wordsPerChapter)
      .withCoreSetting(config.worldSetting || missingValue)
      .withGoldenFinger(config.goldenFinger || missingValue)
      .withProtagonistProfile(config.protagonistProfile || missingValue)
      .withGlobalGuidance(config.globalGuidance || missingValue)
      .withStepGuidance(((context.data.stepGuidance as Record<string, string>) || {}).premise || '')
      .withReferenceWorks(config.referenceWorks || '')

    const result = await this.callLLMWithBuilder(
      promptBuilder,
      callbacks,
      { purpose: 'generate-core-seed', reasoningStage: 'planning', writingSkillStage: 'planning' },
      context,
    )
    if (!result.trim()) throw authorError(context.interfaceLocale, { note: note('故事前提生成失败，AI 返回空内容', 'Story premise generation failed because the AI returned empty content.', 'AI の応答が空だったため、物語の前提を生成できませんでした。') })
    if (context.cancelled) throw new WorkflowCancelledError(text('工作流已取消', 'Workflow was cancelled.'))

    const heading = promptLanguageText(writingLanguage, '故事前提', 'Story Premise')
    const content = `# ${heading}\n\n${result}\n`
    this.assertNotCancelled(context)
    await writeArchToDb(
      'premise',
      content,
      expectedProjectPath,
      context.runId,
      projectSession,
      context,
      this.requireGenerationExecution().mainOwned ? context.mainGenerationRunHandle : undefined,
    )
    this.assertNotCancelled(context)

    const partial = (context.data.partial as PartialArchData) || await loadPartialData(expectedProjectPath, projectSession)
    partial.premise_result = result
    this.assertNotCancelled(context)
    await savePartialData(
      expectedProjectPath,
      partial,
      projectSession,
      ['保存架构生成进度', 'save the architecture-generation progress', '物語の構成の生成進捗の保存'],
    )
    context.data.partial = partial

    callbacks.log(text(
      '故事前提已生成并写入数据库',
      'Story premise generated and saved to the database.',
    ))
    return result
  }
}

export class GenerateCharactersCommand extends BaseWorkflowCommand<string> {
  private readonly artifactReferences: Array<GenerationAttemptReceipt['visibleArtifact'] & { purpose?: string; finishReason: string }> = []

  protected override reportGenerationPromptBudget(callbacks: StepCallbacks, receipt: GenerationAttemptReceipt): void {
    super.reportGenerationPromptBudget(callbacks, receipt)
    this.artifactReferences.push({ ...receipt.visibleArtifact,
      purpose: receipt.purpose, finishReason: receipt.finishReason })
  }

  constructor(
    private snapshot: ArchitectureProjectSnapshot,
    generationDependencies?: WorkflowGenerationRuntimeDependencies,
  ) {
    super(generationDependencies)
  }

  async execute(params: CommandExecuteParams): Promise<string> {
    assertArchitectureProjectSessionCurrent(requireWorkflowProjectSession(params.context), params.context)
    return this.executeWithGenerationRuntime('character-architecture', params, () => this.executeWithinGeneration(params), {
      authorInputs: stepAuthorInputs(params.context, 'characters', this.snapshot),
      operation: 'character-architecture', promptKeys: ['character_dynamics'], skillStages: ['planning'], output: 'structured-data',
    })
  }

  private async executeWithinGeneration({ context, callbacks }: CommandExecuteParams): Promise<string> {
    const text = (zhCNText: string, enUSText: string) => workflowUiText(context, zhCNText, enUSText)
    const projectSession = requireWorkflowProjectSession(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const writingLanguage = workflowWritingLanguage(context)
    const promptCopy = characterArchitecturePrompts(writingLanguage)
    const creativeTemplate = await resolvePromptTemplate('character_dynamics', projectSession, writingLanguage)
    if (!creativeTemplate) throw authorError(context.interfaceLocale, { note: note('角色规划模板丢失', 'The character-planning template is missing.', '登場人物の設計テンプレートが見つかりません。') })
    const { expectedProjectPath } = this.snapshot
    const { novelConfig: config } = this.snapshot
    const modelFacts = localizeNovelConfigFacts(config, writingLanguage)

    const core = await ipc.invokeWithProjectSession(projectSession, 'db:project-core-get', expectedProjectPath)
    const premise_result = core?.premise || ''

    if (!premise_result || premise_result.includes('待生成') || premise_result.length < 50) {
      throw authorError(context.interfaceLocale, { note: note('故事前提尚未生成或内容不完整，请返回勾选生成', 'The story premise is missing or incomplete. Go back and include it for generation.', '物語の前提が未生成か、不完全です。前の画面に戻り、物語の前提を選んで生成してください。') })
    }

    callbacks.log(text('生成角色名单...', 'Generating the cast...'))

    const missingValue = promptLanguageText(writingLanguage, '（未填写）', '(not provided)')
    const manifestContext = {
      premise: premise_result,
      genre: modelFacts.genre,
      protagonistProfile: config.protagonistProfile || missingValue,
      goldenFinger: config.goldenFinger || missingValue,
      worldSetting: config.worldSetting || missingValue,
      coreOutline: config.coreOutline || missingValue,
      globalGuidance: config.globalGuidance || missingValue,
      stepGuidance: ((context.data.stepGuidance as Record<string, string>) || {}).characters || missingValue,
      referenceWorks: config.referenceWorks || missingValue,
    }
    const manifestContextJson = JSON.stringify(manifestContext)
    const templateVariables = {
      premise: manifestContext.premise,
      genre: manifestContext.genre,
      protagonist_profile: manifestContext.protagonistProfile,
      global_guidance: manifestContext.globalGuidance,
      step_guidance: manifestContext.stepGuidance,
      reference_works: manifestContext.referenceWorks,
      number_of_chapters: String(config.totalChapters),
      golden_finger: config.goldenFinger || missingValue,
      world_building: config.worldSetting || missingValue,
    }
    const creativeSystem = composePromptSystemRole(creativeTemplate, writingLanguage)
    const creativeGuidance = renderPromptTaskGuidance(creativeTemplate, templateVariables, writingLanguage)
    const manifestSystem = `${creativeSystem}\n\n${promptCopy.manifestSystem}`
    const manifestTask = promptCopy.manifestTask(manifestContextJson, MIN_CHARACTER_SLOTS)
    const manifestPrompt = creativeGuidance
      ? `${creativeGuidance}\n\n${manifestTask}`
      : manifestTask
    const manifestSection = (sectionName: string, key: keyof typeof manifestContext) => ({
      sectionName,
      messageIndex: 1,
      finalText: JSON.stringify({ [key]: manifestContext[key] }).slice(1, -1),
    })
    const manifestRaw = await this.callLLMWithBoundedCompletion(
      manifestPrompt,
      manifestSystem,
      callbacks,
      { mode: 'replace-structured-output', maxContinuations: MANIFEST_LENGTH_REPLACEMENTS },
      {
        responseFormat: { type: 'json_object' },
        purpose: 'character-architecture-manifest',
        reasoningStage: 'planning',
        writingSkillStage: 'planning',
        promptBudget: {
          limitUtf8Bytes: MAX_CHARACTER_STRUCTURED_CONTEXT_UTF8_BYTES,
          sections: [
            {
              sectionName: 'system-instructions',
              messageIndex: 0,
              finalText: manifestSystem,
            },
            manifestSection('story-premise', 'premise'),
            manifestSection('genre', 'genre'),
            manifestSection('protagonist-profile', 'protagonistProfile'),
            manifestSection('golden-finger', 'goldenFinger'),
            manifestSection('world-setting', 'worldSetting'),
            manifestSection('core-outline', 'coreOutline'),
            manifestSection('global-guidance', 'globalGuidance'),
            manifestSection('step-guidance', 'stepGuidance'),
            manifestSection('reference-works', 'referenceWorks'),
          ],
        },
      },
      context,
    ).catch((error: unknown) => {
      const attempts = this.artifactReferences.filter(reference => reference.purpose === 'character-architecture-manifest')
      if (attempts.length > MANIFEST_LENGTH_REPLACEMENTS && attempts.every(reference => reference.finishReason === 'length')) {
        throw authorError(context.interfaceLocale, { note: note('角色太多写不下，原角色没变。请到设置调大最大输出。', 'Too many characters to write at once; yours are unchanged. Raise the max output in Settings.', '登場人物が多すぎて書ききれません。既存の人物は元のままです。設定で最大出力を増やしてください。') })
      }
      throw error
    })
    context.data.characterManifestArtifacts = this.artifactReferences.map(reference => ({ ...reference }))
    const manifestArtifact = this.artifactReferences.at(-1)
    let manifest: CharacterIdentitySlot[]
    try {
      manifest = decodeCharacterIdentityManifest(manifestRaw)
    } catch (error) {
      const because = reasonOf(error)
      throw authorError(context.interfaceLocale, failureOr(
        note('生成的角色名单无效，没有保存角色。请重新生成。', 'The generated cast list was invalid, so no characters were saved. Generate again.', '生成した登場人物一覧が無効なため、保存していません。もう一度生成してください。'),
        because,
      ), { cause: error })
    }
    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const manifestById = new Map(manifest.map(slot => [slot.slotId, slot]))
    const detailContract: StructuredBatchContract<CharacterIdentitySlot, CharacterDetailOutput> = {
      buildTask: ({ items, validatedPrefix }) => {
        this.assertNotCancelled(context)
        assertArchitectureProjectSessionCurrent(projectSession, context)
        const prefix = JSON.stringify(validatedPrefix.map(entry => ({
          slotId: entry.slotId,
          name: entry.name,
          role: entry.role,
          relationships: entry.relationships,
        })))
        const frozenManifest = JSON.stringify({ slots: manifest })
        const slotIds = items.map(slot => slot.slotId).join(', ')
        const detailTask = promptCopy.detailTask({
          context: manifestContextJson,
          manifest: frozenManifest,
          slotIds,
          validatedPrefix: prefix,
        })
        const detailPrompt = creativeGuidance
          ? `${creativeGuidance}\n\n${detailTask}`
          : detailTask
        const detailSystem = `${creativeSystem}\n\n${promptCopy.detailSystem}`
        const detailRequestBytes = promptUtf8Bytes(detailSystem) + promptUtf8Bytes(detailPrompt)
        const fixedDetailRequestBytes = detailRequestBytes - promptUtf8Bytes(prefix)
        return {
          purpose: 'character-architecture-details',
          output: 'structured-data',
          messages: [
            { role: 'system', content: detailSystem },
            {
              role: 'user',
              content: detailPrompt,
            },
          ],
          promptBudget: {
            limitUtf8Bytes: fixedDetailRequestBytes + MAX_CHARACTER_STRUCTURED_CONTEXT_UTF8_BYTES,
            sections: [
              {
                sectionName: 'system-instructions',
                messageIndex: 0,
                finalText: detailSystem,
              },
              manifestSection('story-premise', 'premise'),
              manifestSection('genre', 'genre'),
              manifestSection('protagonist-profile', 'protagonistProfile'),
              manifestSection('golden-finger', 'goldenFinger'),
              manifestSection('world-setting', 'worldSetting'),
              manifestSection('core-outline', 'coreOutline'),
              manifestSection('global-guidance', 'globalGuidance'),
              manifestSection('step-guidance', 'stepGuidance'),
              manifestSection('reference-works', 'referenceWorks'),
              {
                sectionName: 'identity-manifest',
                messageIndex: 1,
                finalText: frozenManifest,
              },
              {
                sectionName: 'batch-slot-ids',
                messageIndex: 1,
                finalText: slotIds,
              },
              {
                sectionName: 'validated-prefix',
                messageIndex: 1,
                finalText: prefix,
              },
            ],
          },
        }
      },
      inputKey: slot => slot.slotId,
      outputKey: entry => entry.slotId,
      decode: content => decodeCharacterDetails(content, 2, writingLanguage),
      validateItem: (entry) => {
        const basicError = validateCharacterDetail(entry)
        if (basicError) return basicError
        const slot = manifestById.get(entry.slotId)
        if (!slot || slot.name !== entry.name || slot.role !== entry.role) return '角色详情身份与冻结清单不一致'
        return undefined
      },
    }
    const generationExecution = this.requireGenerationExecution()
    const detailExecution = await createStructuredBatchExecutor({
      contract: detailContract,
      session: injectWritingSkillIntoSession(generationExecution.session, context, 'planning'),
      writingLanguage,
      onAttempt: receipt => this.reportGenerationPromptBudget(callbacks, receipt),
    }).execute({
      items: manifest,
      limits: { maxBatchItems: CHARACTER_DETAIL_BATCH_SIZE },
      signal: generationExecution.signal,
    })
    context.data.characterDetailArtifacts = detailExecution.receipt.attempts.map(receipt => ({
      ...receipt.visibleArtifact, purpose: receipt.purpose, finishReason: receipt.finishReason,
    }))
    if (!detailExecution.ok) {
      if (detailExecution.failure.terminal) throw detailExecution.failure.terminal
      if (detailExecution.failure.reason === 'root_budget') {
        throw authorError(context.interfaceLocale, { note: note('角色太多没写完，原角色没变。请到角色名单粘贴角色卡。', 'Too many characters to finish; yours are unchanged. Paste cards on the Cast page instead.', '登場人物が多く、書き終えられませんでした。既存の人物は元のままです。登場人物一覧でカードを貼り付けてください。') })
      }
      const diagnostic = detailExecution.failure.diagnostic
      const attempts = detailExecution.receipt.attempts.length > 0
        ? detailExecution.receipt.attempts
            .map(attempt => `purpose=${attempt.purpose ?? 'unknown'} finishReason=${attempt.finishReason}`)
            .join('; ')
        : 'none'
      const failureReceipt = [
        `code=${detailExecution.failure.code}`,
        `reason=${detailExecution.failure.reason ?? 'unknown'}`,
        ...(diagnostic
          ? [`diagnosticCode=${diagnostic.code} diagnosticPath=${diagnostic.path} diagnosticField=${diagnostic.field}`]
          : []),
        `attempts=${attempts}`,
      ].join(' ')
      const { detail, failure } = detailExecution.failure
      callbacks.log(text(
        `角色详情失败收据：${detail ? `${detail}；` : ''}${failureReceipt}`,
        `Character details failure receipt: ${failureReceipt}`,
      ))
      throw authorError(context.interfaceLocale, { note: CHARACTER_DETAILS_FAILED, because: failure })
    }
    if (detailExecution.items.length !== manifest.length) {
      throw authorError(context.interfaceLocale, { note: note('有角色没有生成详情，没有保存角色。请重新生成。', 'Some characters got no details, so no characters were saved. Generate again.', '詳細が生成されなかった人物がいるため、保存していません。もう一度生成してください。') })
    }
    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const handle = context.mainGenerationRunHandle
    const detailArtifacts = detailExecution.receipt.acceptedArtifacts.map(({ artifact }) => artifact)
    if (!handle || !manifestArtifact || detailArtifacts.length === 0) throw new Error('CHARACTER_PROPOSAL_GENERATION_ARTIFACT_REQUIRED')
    const artifacts = [...new Map([manifestArtifact, ...detailArtifacts].map(artifact => [artifact.artifactId,
      { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash }])).values()]
    const batch = await ipc.invokeWithProjectSession(projectSession, 'character-proposal:stage', {
      source: { kind: 'generation', inputKind: 'architecture', handle, artifacts, manifestArtifactId: manifestArtifact.artifactId },
    })
    context.data.characterProposalBatch = batch
    callbacks.setProgress(100)
    callbacks.log(text('角色提议已保存，等待明确采用；尚未写入正式角色。', 'Character proposals saved for explicit adoption; no formal characters were written.'))
    return formatCharacterProposalPreview(batch, text)
  }
}

export class AdoptGeneratedCharactersCommand extends BaseWorkflowCommand<string> {
  async execute({ context, callbacks }: CommandExecuteParams): Promise<string> {
    const session = requireWorkflowProjectSession(context)
    assertArchitectureProjectSessionCurrent(session, context)
    this.assertNotCancelled(context)
    const shown = context.data.characterProposalBatch as CharacterProposalBatch | undefined
    if (!shown) throw new Error('CHARACTER_PROPOSAL_PREVIEW_REQUIRED')
    if (shown.status === 'cancelled') throw new Error('CHARACTER_PROPOSAL_CANCELLED')
    if (shown.status === 'approved') return formatCharacterProposalPreview(shown, (zh, en) => workflowUiText(context, zh, en))
    const choices = context.data.characterProposalChoices as CharacterProposalChoices | undefined
    if (choices && (choices.proposalBatchId !== shown.proposalBatchId || choices.revision !== shown.revision)) throw new Error('CHARACTER_PROPOSAL_CHOICES_STALE')
    const result = await ipc.invokeWithProjectSession(session, 'character-proposal:approve', {
      proposalBatchId: shown.proposalBatchId, expectedRevision: shown.revision,
      operationId: `character-adoption:${context.runId}`, selections: choices?.selections ?? defaultCharacterProposalSelections(shown),
      relationships: choices ? adoptedRelationships(shown, choices) : [],
    })
    context.data.characterProposalBatch = result.batch
    this.notifyRefresh(['characterCards'], session.projectPath, session)
    const text = (zh: string, en: string) => workflowUiText(context, zh, en)
    callbacks.log(text('角色采用决策已保存；身份未明确的提议继续保留。', 'Character decisions saved; unresolved proposals remain available.'))
    return formatCharacterProposalPreview(result.batch, text)
  }
}

export class GenerateWorldBuildingCommand extends BaseWorkflowCommand<string> {
  constructor(
    private snapshot: ArchitectureProjectSnapshot,
    generationDependencies?: WorkflowGenerationRuntimeDependencies,
    private readonly options: { resumeWorldBuilding?: boolean; resumeHandle?: MainGenerationRunHandle } = {},
  ) {
    super(generationDependencies)
  }

  async execute(params: CommandExecuteParams): Promise<string> {
    assertArchitectureProjectSessionCurrent(requireWorkflowProjectSession(params.context), params.context)
    if (this.options.resumeWorldBuilding && !this.options.resumeHandle) throw authorError(params.context.interfaceLocale, { note: note('旧候选没有持久运行记录，仍可查看或复制；请明确重新开始生成。', 'This legacy candidate has no persistent run record. It remains available to view or copy; explicitly restart generation.', '以前の候補には保存済みの実行記録がありません。候補は閲覧・コピーできますが、生成するには最初からやり直してください。') })
    return this.showingReplacedReplies(params, 'generate-world-building', shown => this.executeWithGenerationRuntime('text', shown, () => this.executeWithinGeneration(shown), {
      authorInputs: stepAuthorInputs(params.context, 'worldbuilding', this.snapshot, null, this.options.resumeWorldBuilding),
      operation: 'generate-world-building', promptKeys: ['world_building'], skillStages: ['planning'], output: 'visible-text',
      ...(this.options.resumeWorldBuilding ? { resumeHandle: this.options.resumeHandle } : {}),
      onRunOpened: async handle => {
        const session = requireWorkflowProjectSession(params.context)
        const partial = (params.context.data.partial as PartialArchData) || await loadPartialData(this.snapshot.expectedProjectPath, session)
        partial.world_building_generation_handle = handle
        await savePartialData(this.snapshot.expectedProjectPath, partial, session,
          catalogNote('error.generationRunRecordSaveFailed'))
        params.context.data.partial = partial
      },
    }))
  }

  private async executeWithinGeneration({ context, callbacks }: CommandExecuteParams): Promise<string> {
    const text = (zhCNText: string, enUSText: string) => workflowUiText(context, zhCNText, enUSText)
    const projectSession = requireWorkflowProjectSession(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const writingLanguage = workflowWritingLanguage(context)
    const { expectedProjectPath } = this.snapshot
    const { novelConfig: config } = this.snapshot
    const modelFacts = localizeNovelConfigFacts(config, writingLanguage)

    const core = await ipc.invokeWithProjectSession(projectSession, 'db:project-core-get', expectedProjectPath)
    const premise_result = core?.premise || ''

    if (!premise_result || premise_result.includes('待生成') || premise_result.length < 50) {
      throw authorError(context.interfaceLocale, { note: note('故事前提尚未生成或内容不完整，请返回勾选生成', 'The story premise is missing or incomplete. Go back and include it for generation.', '物語の前提が未生成か、不完全です。前の画面に戻り、物語の前提を選んで生成してください。') })
    }

    const resumeRequested = this.options.resumeWorldBuilding === true
    callbacks.log(text(
      resumeRequested ? '正在读取世界观未完成候选...' : '生成世界观...',
      resumeRequested ? 'Reading the incomplete worldbuilding candidate...' : 'Generating worldbuilding...',
    ))
    const template = await resolvePromptTemplate('world_building', projectSession, writingLanguage)
    if (!template) throw authorError(context.interfaceLocale, { note: note('模板丢失', 'The worldbuilding template is missing.', 'テンプレートが見つかりません。') })

    const missingValue = promptLanguageText(writingLanguage, '（未填写）', '(not provided)')
    const requestedStepGuidance = ((context.data.stepGuidance as Record<string, string>) || {}).worldbuilding || ''
    const partial = (context.data.partial as PartialArchData) || await loadPartialData(expectedProjectPath, projectSession)
    context.data.partial = partial
    let stepGuidance = requestedStepGuidance
    let seedText = ''
    let expectedDbHash = synopsisFactsFingerprint([core?.worldbuilding || ''])

    if (resumeRequested) {
      const composition = this.requireGenerationExecution().mainOwned ? await this.readMainVisibleComposition() : undefined
      this.replacedReplies = composition?.replacedReplies ?? []
      seedText = composition === undefined ? recoverableWorldBuildingCandidate(partial) : composition?.text ?? ''
      if (!seedText
        || partial.world_building_step_guidance === undefined
        || !partial.world_building_facts_fingerprint
        || !partial.world_building_db_hash
      ) {
        throw authorError(context.interfaceLocale, { note: note('未找到可恢复的世界观候选；正式世界观保持不变，请重新生成。', 'No recoverable worldbuilding candidate was found. The formal worldbuilding remains unchanged; regenerate instead.', '復元できる世界観の候補が見つかりません。保存済みの世界観は元のままですので、もう一度生成してください。') })
      }
      if (this.requireGenerationExecution().mainOwned && typeof (context.data.stepGuidance as Record<string, unknown> | undefined)?.worldbuilding === 'string'
        && requestedStepGuidance !== partial.world_building_step_guidance) throw authorError(context.interfaceLocale, { note: note('作者步骤指导已变化，旧候选不能自动续写。', 'The author step guidance changed; the old candidate cannot be resumed automatically.', 'この手順への作者の指示が変わったため、以前の候補から自動で続きを生成できません。') })
      stepGuidance = partial.world_building_step_guidance
      expectedDbHash = partial.world_building_db_hash
      if (synopsisFactsFingerprint([core?.worldbuilding || '']) !== expectedDbHash) {
        throw authorError(context.interfaceLocale, { note: note('世界观后来改过，旧候选不能接着写，但还能看。', 'The worldbuilding has changed, so the old candidate can’t be continued. You can still view it.', '世界観が変更されたため、以前の候補の続きは書けません。閲覧はできます。') })
      }
    }

    const factsFingerprint = synopsisFactsFingerprint([
      premise_result,
      JSON.stringify(core?.charactersArch || ''),
      JSON.stringify(config),
      stepGuidance,
      JSON.stringify(template),
    ])
    if (resumeRequested && partial.world_building_facts_fingerprint !== factsFingerprint) {
      throw authorError(context.interfaceLocale, { note: note('前提或设定改过，旧候选不能接着写，但还能看。', 'The premise or settings changed, so the old candidate can’t be continued. You can still view it.', '前提か設定が変わったため、以前の候補の続きは書けません。閲覧はできます。') })
    }

    if (this.requireGenerationExecution().mainOwned && !resumeRequested) {
      await this.persistWorldBuildingCandidate(projectSession, expectedProjectPath, context, '', factsFingerprint, expectedDbHash, stepGuidance)
    }

    const promptBuilder = new ArchitecturePromptBuilder(template, writingLanguage)
      .withCoreSeed(premise_result)
      .withTopic(config.coreOutline || '')
      .withCharacterDynamics(core?.charactersArch || '')
      .withGenre(modelFacts.genre)
      .withCoreSetting(config.worldSetting || missingValue)
      .withGoldenFinger(config.goldenFinger || missingValue)
      .withProtagonistProfile(config.protagonistProfile || missingValue)
      .withGlobalGuidance(config.globalGuidance || missingValue)
      .withStepGuidance(stepGuidance)
    const taskPrompt = promptBuilder.build()
    const systemPrompt = promptBuilder.getSystemRole()
    const llmOptions = {
      purpose: 'generate-world-building',
      reasoningStage: 'planning' as const,
      writingSkillStage: 'planning' as const,
    }
    const onComposed = (receipt: VisibleCompositionReceipt) => { this.replacedReplies = receipt.replacedReplies ?? [] }
    let result: string
    let persistedCandidate = seedText
    try {
      if (!seedText) {
        const initial = await this.callLLMResult(
          taskPrompt,
          systemPrompt,
          callbacks,
          llmOptions,
          context,
        )
        const candidate = initial.content.trim()
        if (candidate && ['stop', 'length'].includes(initial.finishReason) && this.requireGenerationExecution().mainOwned) {
          const handle = context.mainGenerationRunHandle
          const artifact = initial.receipt.visibleArtifact
          if (!handle) throw new Error('GENERATION_COMPOSITION_ARTIFACT_REQUIRED')
          const candidateHash = await hashAuthorText(candidate)
          const composition = await ipc.invokeWithProjectSession(projectSession, 'generation:compose-visible', handle, [artifact.artifactId], candidateHash)
          if (composition.text !== candidate || composition.textHash !== candidateHash) throw new Error('GENERATION_COMPOSITION_RECEIPT_MISMATCH')
          this.replacedReplies = composition.replacedReplies ?? []
        }
        if (initial.finishReason === 'stop') {
          result = candidate
        } else if (initial.finishReason === 'length' && candidate) {
          persistedCandidate = candidate
          await this.persistWorldBuildingCandidate(
            projectSession,
            expectedProjectPath,
            context,
            persistedCandidate,
            factsFingerprint,
            expectedDbHash,
            stepGuidance,
          )
          result = await this.callLLMWithAppendContinuation({
            taskPrompt,
            systemPrompt,
            callbacks,
            context,
            llmOptions,
            seedText: persistedCandidate,
            maxContinuations: 1,
            taskLabel: text('世界观', 'Worldbuilding'),
            onComposed,
            onPartialAvailable: mergedText => { persistedCandidate = mergedText.trim() },
          })
        } else {
          throw this.createIncompleteCompletionError(context, initial.finishReason, initial.receipt)
        }
      } else {
        result = await this.callLLMWithAppendContinuation({
          taskPrompt,
          systemPrompt,
          callbacks,
          context,
          llmOptions,
          seedText,
          maxContinuations: 1,
          taskLabel: text('世界观恢复', 'Worldbuilding recovery'),
          onComposed,
          onPartialAvailable: mergedText => { persistedCandidate = mergedText.trim() },
        })
      }
    } catch (error) {
      if (context.cancelled) throw error
      if (persistedCandidate) {
        await this.persistWorldBuildingCandidate(
          projectSession,
          expectedProjectPath,
          context,
          persistedCandidate,
          factsFingerprint,
          expectedDbHash,
          stepGuidance,
        )
        throw new WorldBuildingResumeAvailableError(context.interfaceLocale, explained(context.interfaceLocale,
          note('世界观没写完，原来的没变。写好的部分可以接着写。原因', 'The worldbuilding is unfinished; your saved one is unchanged. You can continue from here. Reason:', '世界観は途中までです。保存済みの内容は元のままで、続きから書けます。'),
          note('世界观没写完，原来的没变。写好的部分可以接着写。', 'The worldbuilding is unfinished; your saved one is unchanged. You can continue from here.', '世界観は途中までです。保存済みの内容は元のままで、続きから書けます。'),
          reasonOf(error)))
      }
      throw error
    }

    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const latestTemplate = await resolvePromptTemplate('world_building', projectSession, writingLanguage)
    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const latestCore = await ipc.invokeWithProjectSession(
      projectSession,
      'db:project-core-get',
      expectedProjectPath,
    )
    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const latestProject = useProjectStore.getState().currentProject
    const latestFactsFingerprint = latestProject && latestTemplate
      ? synopsisFactsFingerprint([
          latestCore?.premise || '',
          JSON.stringify(latestCore?.charactersArch || ''),
          JSON.stringify(latestProject.novelConfig),
          stepGuidance,
          JSON.stringify(latestTemplate),
        ])
      : ''
    const formalWorldBuildingChanged = synopsisFactsFingerprint([
      latestCore?.worldbuilding || '',
    ]) !== expectedDbHash
    const sourceFactsChanged = latestFactsFingerprint !== factsFingerprint
    if (formalWorldBuildingChanged || sourceFactsChanged) {
      await this.persistWorldBuildingCandidate(
        projectSession,
        expectedProjectPath,
        context,
        result,
        factsFingerprint,
        expectedDbHash,
        stepGuidance,
      )
      throw new WorldBuildingResumeAvailableError(context.interfaceLocale, {
        note: sourceFactsChanged
          ? note('中途改过设定，世界观没有替换。结果存成了候选。', 'The settings changed partway, so your worldbuilding was not replaced. The result is kept as a candidate.', '途中で設定が変わったため、世界観は置き換えていません。結果は候補に残しました。')
          : note('你中途改过世界观，没有覆盖。结果存成了候选。', 'You edited the worldbuilding partway, so it was not overwritten. The result is kept as a candidate.', '途中で世界観が編集されたため、上書きしていません。結果は候補に残しました。'),
      })
    }
    const heading = promptLanguageText(writingLanguage, '世界观', 'Worldbuilding')
    await writeArchToDb(
      'worldbuilding',
      `# ${heading}\n\n${result}\n`,
      expectedProjectPath,
      context.runId,
      projectSession,
      context,
      this.requireGenerationExecution().mainOwned ? context.mainGenerationRunHandle : undefined,
    )
    this.assertNotCancelled(context)

    partial.world_building_result = result
    delete partial.world_building_partial_result
    delete partial.world_building_incomplete
    delete partial.world_building_facts_fingerprint
    delete partial.world_building_db_hash
    delete partial.world_building_step_guidance
    this.assertNotCancelled(context)
    await savePartialData(
      expectedProjectPath,
      partial,
      projectSession,
      ['保存架构生成进度', 'save the architecture-generation progress', '物語の構成の生成進捗の保存'],
    )
    context.data.partial = partial

    callbacks.log(text(
      '世界观已生成并写入数据库',
      'Worldbuilding generated and saved to the database.',
    ))
    return result
  }

  private async persistWorldBuildingCandidate(
    projectSession: ProjectSessionContext,
    expectedProjectPath: string,
    context: WorkflowContext,
    candidate: string,
    factsFingerprint: string,
    dbHash: string,
    stepGuidance: string,
  ): Promise<void> {
    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const partial = (context.data.partial as PartialArchData) || await loadPartialData(expectedProjectPath, projectSession)
    if (this.requireGenerationExecution().mainOwned) delete partial.world_building_partial_result
    else partial.world_building_partial_result = candidate
    partial.world_building_incomplete = true
    partial.world_building_facts_fingerprint = factsFingerprint
    partial.world_building_db_hash = dbHash
    partial.world_building_step_guidance = stepGuidance
    await savePartialData(
      expectedProjectPath,
      partial,
      projectSession,
      ['保存世界观未完成候选', 'save the incomplete worldbuilding candidate', '未完成の世界観の候補の保存'],
    )
    context.data.partial = partial
  }
}

export class GeneratePlotArchitectureCommand extends BaseWorkflowCommand<string> {
  constructor(
    private selectedSteps: string[],
    private snapshot: ArchitectureProjectSnapshot,
    generationDependencies?: WorkflowGenerationRuntimeDependencies,
    private readonly options: {
      resumeSynopsis?: boolean
      resumeHandle?: MainGenerationRunHandle
        restartHandle?: MainGenerationRunHandle
      synopsisRange?: PlotOutlineChapterRange | null
    } = {},
  ) {
    super(generationDependencies)
  }

  async execute(params: CommandExecuteParams): Promise<string> {
    assertArchitectureProjectSessionCurrent(requireWorkflowProjectSession(params.context), params.context)
    if (this.options.resumeSynopsis && !this.options.resumeHandle) throw authorError(params.context.interfaceLocale, { note: note('旧候选没有持久运行记录，仍可查看或复制；请明确重新开始生成。', 'This legacy candidate has no persistent run record. It remains available to view or copy; explicitly restart generation.', '以前の候補には保存済みの実行記録がありません。候補は閲覧・コピーできますが、生成するには最初からやり直してください。') })
    return this.showingReplacedReplies(params, 'generate-plot-outline', shown => this.executeWithGenerationRuntime('text', shown, () => this.executeWithinGeneration(shown), {
      authorInputs: stepAuthorInputs(params.context, 'synopsis', this.snapshot, this.options.synopsisRange, this.options.resumeSynopsis),
      operation: 'generate-plot-outline', promptKeys: ['synopsis'], skillStages: ['planning'], output: 'visible-text',
      ...(this.options.resumeSynopsis ? { resumeHandle: this.options.resumeHandle } : {}),
        ...(this.options.restartHandle ? { restartHandle: this.options.restartHandle } : {}),
      onRunOpened: async handle => {
        const session = requireWorkflowProjectSession(params.context)
        const partial = (params.context.data.partial as PartialArchData) || await loadPartialData(this.snapshot.expectedProjectPath, session)
        partial.synopsis_generation_handle = handle
        await savePartialData(this.snapshot.expectedProjectPath, partial, session,
          catalogNote('error.generationRunRecordSaveFailed'))
        params.context.data.partial = partial
      },
    }))
  }

  private async executeWithinGeneration({ context, callbacks }: CommandExecuteParams): Promise<string> {
    if (this.requireGenerationExecution().mainOwned && context.mainGenerationRunHandle) {
      const recovery = await ipc.invokeWithProjectSession(requireWorkflowProjectSession(context), 'generation:read-context', { handle: context.mainGenerationRunHandle })
      if (recovery.plotOutline) return this.executeChapterOutline({ context, callbacks }, recovery, recovery.plotOutline)
    }
    const text = (zhCNText: string, enUSText: string) => workflowUiText(context, zhCNText, enUSText)
    const projectSession = requireWorkflowProjectSession(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)
    const writingLanguage = workflowWritingLanguage(context)
    const { expectedProjectPath } = this.snapshot
    const { novelConfig: config } = this.snapshot
    const modelFacts = localizeNovelConfigFacts(config, writingLanguage)

    const core = await ipc.invokeWithProjectSession(projectSession, 'db:project-core-get', expectedProjectPath)
    const premise = core?.premise || ''
    const char_dyn = core?.charactersArch || ''
    const world_b = core?.worldbuilding || ''

    if (!premise || premise.includes('待生成')) throw authorError(context.interfaceLocale, { note: note('故事前提未生成', 'The story premise has not been generated.', '物語の前提がまだ生成されていません。') })
    if (!char_dyn || char_dyn.includes('待生成')) throw authorError(context.interfaceLocale, { note: note('角色名单未生成', 'The cast has not been generated.', '登場人物一覧がまだ生成されていません。') })
    if (!world_b || world_b.includes('待生成')) throw authorError(context.interfaceLocale, { note: note('世界观未生成', 'Worldbuilding has not been generated.', '世界観がまだ生成されていません。') })

    const totalChapters = Number(config.totalChapters) > 0 ? Number(config.totalChapters) : 0
    if (totalChapters <= 0) throw authorError(context.interfaceLocale, { note: note('小说配置的总章数无效，无法生成情节大纲', 'The total chapter count in the novel configuration is invalid; the plot outline cannot be generated.', '小説設定の総章数が無効なため、プロットのアウトラインを生成できません。') })

    const sourceExpected: ProjectCoreSynopsisExpected = {
      synopsis: core?.synopsis || '',
      premise,
      charactersArch: char_dyn,
      worldbuilding: world_b,
      genre: config.genre || '',
      totalChapters,
      wordsPerChapter: Number(config.wordsPerChapter) || 0,
      writingLanguage,
      plotStructure: config.plotStructure || '',
      narrativePov: config.narrativePOV || '',
      globalGuidance: config.globalGuidance || '',
    }
    const requestedStepGuidance = ((context.data.stepGuidance as Record<string, string>) || {}).synopsis || ''

    const resumeRequested = this.options.resumeSynopsis === true
    callbacks.log(text(
      resumeRequested
        ? '正在读取上次中断的情节大纲...'
        : '生成情节大纲...',
      resumeRequested
        ? 'Reading the interrupted plot outline...'
        : 'Generating plot outline...',
    ))

    const template = await resolvePromptTemplate('synopsis', projectSession, writingLanguage)
    if (!template) throw authorError(context.interfaceLocale, { note: note('模板丢失', 'The plot-outline template is missing.', 'テンプレートが見つかりません。') })

    const { getPlotStructureGuide, getNarrativePOVLabel } = await import('../architecture-workflow')
    const guide = getPlotStructureGuide(
      config.plotStructure || 'three_act',
      totalChapters,
      writingLanguage,
    )
    const pov = getNarrativePOVLabel(config.narrativePOV || 'third_limited', writingLanguage)

    const partial = (context.data.partial as PartialArchData) || await loadPartialData(expectedProjectPath, projectSession)
    context.data.partial = partial
    const coveredTo = partial.synopsis_covered_to ?? 0
    const interrupted = partial.synopsis_incomplete === true
    const checkpointFingerprint = partial.synopsis_facts_fingerprint

    let mode: 'resume' | 'fresh' | 'batch'
    let from: number
    let to: number
    let seedText = ''
    let confirmedPrefix = ''
    let effectiveStepGuidance = requestedStepGuidance

    if (resumeRequested) {
      if (!interrupted) {
        throw authorError(context.interfaceLocale, { note: note('没有可续写的情节大纲。请从「AI 生成故事架构」重新生成。', 'There is no interrupted plot outline to resume. Regenerate from “Generate story architecture”.', '続きを生成できるプロットのアウトラインがありません。「AIで物語の構成を生成」からもう一度生成してください。') })
      }
      if (!partial.synopsis_range) {
        throw authorError(context.interfaceLocale, { note: note('上次进度不完整，接不上。重新生成会盖掉，请先复制。', 'The last run’s progress is incomplete, so the outline can’t be continued. Generating again replaces it, so copy it first.', '前回の進捗が不完全なため、続きを書けません。生成し直すと置き換わるので、先にコピーしてください。') })
      }
      from = partial.synopsis_range.from
      to = partial.synopsis_range.to
      if (partial.synopsis_step_guidance === undefined) {
        throw authorError(context.interfaceLocale, { note: note('旧版大纲不能接着写。从第 1 章重来会盖掉，请先复制。', 'This older outline can’t be continued. Starting from chapter 1 replaces it, so copy it first.', '旧版のアウトラインは続きを書けません。第 1 章からやり直すと置き換わるので、先にコピーしてください。') })
      }
      if (this.requireGenerationExecution().mainOwned && typeof (context.data.stepGuidance as Record<string, unknown> | undefined)?.synopsis === 'string'
        && requestedStepGuidance !== partial.synopsis_step_guidance) throw authorError(context.interfaceLocale, { note: note('作者步骤指导已变化，旧候选不能自动续写。', 'The author step guidance changed; the old candidate cannot be resumed automatically.', 'この手順への作者の指示が変わったため、以前の候補から自動で続きを生成できません。') })
      effectiveStepGuidance = partial.synopsis_step_guidance
      const expectedCheckpointFingerprint = synopsisInputsFingerprint(
        sourceExpected,
        effectiveStepGuidance,
        { from, to },
        template,
      )
      if (checkpointFingerprint !== expectedCheckpointFingerprint) {
        throw authorError(context.interfaceLocale, { note: note('设定或角色改过，不能接着写。重新生成会盖掉，请先复制。', 'The settings or characters changed, so the outline can’t be continued. Generating again replaces it, so copy it first.', '設定か登場人物が変わったため、続きを書けません。生成し直すと置き換わるので、先にコピーしてください。') })
      }
      if (this.requireGenerationExecution().mainOwned) {
        if (partial.synopsis_db_hash !== synopsisFactsFingerprint([sourceExpected.synopsis])) throw authorError(context.interfaceLocale, { note: note('正式大纲已变化，不能采用旧候选。', 'The formal outline changed; the old candidate cannot be adopted.', '保存済みのアウトラインが変わったため、以前の候補を採用できません。') })
        seedText = (await this.readMainVisibleComposition())?.text ?? ''
        if (from > 1) {
          const heading = `# ${promptLanguageText(writingLanguage, '情节大纲', 'Plot Outline')}\n\n`
          const completeCheckpoint = { synopsis_incomplete: false, synopsis_covered_to: from - 1 }
          const suffix = renderSynopsisDbText('', writingLanguage, totalChapters, completeCheckpoint).slice(heading.length)
          if (!sourceExpected.synopsis.startsWith(heading) || !sourceExpected.synopsis.endsWith(suffix)) {
            throw authorError(context.interfaceLocale, { note: note('正式大纲格式已变化，不能恢复续批。', 'The formal outline format changed, so this batch cannot be resumed.', '保存済みのアウトラインの形式が変わったため、続きを生成できません。') })
          }
          confirmedPrefix = sourceExpected.synopsis.slice(heading.length, -suffix.length)
          if (!confirmedPrefix || renderSynopsisDbText(confirmedPrefix, writingLanguage, totalChapters, completeCheckpoint) !== sourceExpected.synopsis) {
            throw authorError(context.interfaceLocale, { note: note('正式大纲与已确认前缀不一致，不能恢复续批。', 'The formal outline does not match the confirmed prefix, so this batch cannot be resumed.', '保存済みのアウトラインと確定済みの章が一致しないため、続きを生成できません。') })
          }
        }
      } else {
      seedText = assertCheckpointDbMirrorCurrent(
        partial,
        sourceExpected.synopsis,
        writingLanguage,
        totalChapters,
        reason => authorError(context.interfaceLocale, { note: reason }),
      )
      }
      if (composeVisibleContinuation(confirmedPrefix, seedText).length < MIN_SYNOPSIS_PARTIAL_PERSIST_CHARS) {
        throw authorError(context.interfaceLocale, { note: note('上次存的内容太短，不能接着写。请重新生成。', 'Too little was saved last time to continue. Generate it again.', '前回保存した内容が短すぎて続きを書けません。もう一度生成してください。') })
      }
      mode = 'resume'
    } else {
      const requested = this.options.synopsisRange ?? null
      if (requested && (
        !Number.isSafeInteger(requested.from) || !Number.isSafeInteger(requested.to)
        || requested.from < 1 || requested.to > totalChapters || requested.from > requested.to
      )) {
        throw authorError(context.interfaceLocale, { note: note('章节范围无效：必须满足 1 ≤ from ≤ to ≤ {totalChapters}', 'Invalid chapter range: expected 1 ≤ from ≤ to ≤ {totalChapters}.', '章の範囲が無効です。1 ≤ from ≤ to ≤ {totalChapters} の範囲で指定してください。', { totalChapters }) })
      }
      from = requested?.from ?? 1
      to = requested?.to ?? totalChapters
      if (from === 1) {
        if (!interrupted && coveredTo > 0 && to < coveredTo) {
          throw authorError(context.interfaceLocale, { note: coveredTo >= totalChapters ? note(
            '没有生成，会丢掉第 {firstDiscarded}–{coveredTo} 章大纲。要改请直接编辑大纲。',
            'Nothing was generated: this would drop the outline for chapters {firstDiscarded}–{coveredTo}. Edit the outline directly instead.',
            '生成していません。第{firstDiscarded}–{coveredTo}章のアウトラインが消えるためです。直すときは、アウトラインを直接編集してください。',
            { firstDiscarded: to + 1, coveredTo },
          ) : note(
            '没有生成，会丢掉第 {firstDiscarded}–{coveredTo} 章大纲。请从第 {continueFrom} 章接着写。',
            'Nothing was generated: this would drop the outline for chapters {firstDiscarded}–{coveredTo}. Continue from chapter {continueFrom} instead.',
            '生成していません。第{firstDiscarded}–{coveredTo}章のアウトラインが消えるためです。第{continueFrom}章から続けてください。',
            { firstDiscarded: to + 1, coveredTo, continueFrom: coveredTo + 1 },
          ) })
        }
        mode = 'fresh'
      } else {
        if (interrupted) {
          throw authorError(context.interfaceLocale, { note: note('上一批大纲还没写完，请先接着写完。', 'The last outline batch is unfinished. Continue it first.', '前回のアウトラインが途中です。先に続きを書き終えてください。') })
        }
        if (coveredTo <= 0) {
          throw authorError(context.interfaceLocale, { note: sourceExpected.synopsis.trim()
            ? note('没有生成进度，接不上。从第 1 章重来会盖掉，请先复制。',
              'There is no saved progress, so the outline can’t be continued. Starting from chapter 1 replaces it, so copy it first.',
              '生成の進捗がないため、続きを書けません。第 1 章からやり直すと置き換わるので、先にコピーしてください。')
            : note('还没有分章大纲，请从第 1 章开始。',
              'There is no chapter outline yet. Start from chapter 1.',
              '章ごとのアウトラインがまだありません。第 1 章から始めてください。') })
        }
        if (from !== coveredTo + 1) {
          const chapters = { from, coveredTo, continueFrom: coveredTo + 1 }
          throw authorError(context.interfaceLocale, { note: coveredTo >= totalChapters
            ? note('大纲已写满，只能从第 1 章重来。会盖掉原来的，请先复制。',
              'The outline is complete, so you can only start again from chapter 1. That replaces it, so copy it first.',
              'アウトラインは全章分あるため、第 1 章からしかやり直せません。今の内容は置き換わるので、先にコピーしてください。', chapters)
            : from <= coveredTo
            ? note('第 {from} 章已有大纲，请从第 {continueFrom} 章接着生成。',
              'Chapter {from} already has an outline. Continue from chapter {continueFrom}.',
              '第{from}章のアウトラインは作成済みです。第{continueFrom}章から続けてください。', chapters)
            : note('大纲只到第 {coveredTo} 章，请从第 {continueFrom} 章开始。',
              'The outline ends at chapter {coveredTo}. Start from chapter {continueFrom}.',
              'アウトラインは第{coveredTo}章までです。第{continueFrom}章から始めてください。', chapters) })
        }
        if (!partial.synopsis_range) {
          throw authorError(context.interfaceLocale, { note: note('上次进度不完整，接不上。从第 1 章重来会盖掉，请先复制。', 'The last run’s progress is incomplete, so the outline can’t be continued. Starting from chapter 1 replaces it, so copy it first.', '前回の進捗が不完全なため、続きを書けません。第 1 章からやり直すと置き換わるので、先にコピーしてください。') })
        }
        if (partial.synopsis_step_guidance === undefined) {
          throw authorError(context.interfaceLocale, { note: note('旧版大纲不能接着写。从第 1 章重来会盖掉，请先复制。', 'This older outline can’t be continued. Starting from chapter 1 replaces it, so copy it first.', '旧版のアウトラインは続きを書けません。第 1 章からやり直すと置き換わるので、先にコピーしてください。') })
        }
        const checkpointStepGuidance = partial.synopsis_step_guidance
        const expectedCheckpointFingerprint = synopsisInputsFingerprint(
          sourceExpected,
          checkpointStepGuidance,
          partial.synopsis_range,
          template,
        )
        if (checkpointFingerprint !== expectedCheckpointFingerprint) {
          throw authorError(context.interfaceLocale, { note: note('设定或角色改过，接不上。从第 1 章重来会盖掉，请先复制。', 'The settings or characters changed, so the outline can’t be continued. Starting from chapter 1 replaces it, so copy it first.', '設定か登場人物が変わったため、続きを書けません。第 1 章からやり直すと置き換わるので、先にコピーしてください。') })
        }
        seedText = assertCheckpointDbMirrorCurrent(
          partial,
          sourceExpected.synopsis,
          writingLanguage,
          totalChapters,
          reason => authorError(context.interfaceLocale, { note: reason }),
        )
        if (this.requireGenerationExecution().mainOwned) confirmedPrefix = seedText
        mode = 'batch'
      }
    }

    const factsFingerprint = synopsisInputsFingerprint(
      sourceExpected,
      effectiveStepGuidance,
      { from, to },
      template,
    )
    const promptBuilder = new ArchitecturePromptBuilder(template, writingLanguage)
      .withCoreSeed(premise)
      .withCharacterDynamics(char_dyn)
      .withWorldBuilding(world_b)
      .withGenre(modelFacts.genre)
      .withNumberOfChapters(totalChapters)
      .withWordNumber(config.wordsPerChapter)
      .withPlotStructureGuide(guide)
      .withNarrativePov(pov)
      .withGlobalGuidance(config.globalGuidance || promptLanguageText(writingLanguage, '（未填写）', '(not provided)'))
      .withStepGuidance(effectiveStepGuidance)

    if (mode === 'resume') {
      callbacks.log(text(
        `正在续写上次中断的第 ${from}–${to} 章（全书 ${totalChapters} 章）...`,
        `Resuming the interrupted chapters ${from}-${to} of ${totalChapters}...`,
      ))
    } else if (mode === 'fresh') {
      callbacks.log(text(
        to < totalChapters
          ? `正在生成第 ${from}–${to} 章大纲（全书 ${totalChapters} 章；本批后可从第 ${to + 1} 章继续分块补齐）...`
          : `正在生成全书 ${totalChapters} 章情节大纲...`,
        to < totalChapters
          ? `Generating the outline for chapters ${from}-${to} of ${totalChapters} (later batches may continue from chapter ${to + 1})...`
          : `Generating the ${totalChapters}-chapter plot outline...`,
      ))
    } else {
      callbacks.log(text(
        `正在续接第 ${from}–${to} 章（保留已确认的第 1–${coveredTo} 章，不会覆盖）...`,
        `Continuing chapters ${from}-${to} (chapters 1-${coveredTo} are kept unchanged)...`,
      ))
    }

    const taskPrompt = [
      promptBuilder.build(),
      synopsisBatchInstruction(writingLanguage, from, to, totalChapters),
      confirmedPrefix
        ? promptLanguageText(writingLanguage, `【已完成大纲前缀】\n${confirmedPrefix}`, `[Confirmed outline prefix]\n${confirmedPrefix}`)
        : '',
    ].filter(Boolean).join('\n\n')

    const previousBatchPartial = mode === 'batch' && this.requireGenerationExecution().mainOwned ? { ...partial } : undefined
    if (this.requireGenerationExecution().mainOwned && !resumeRequested) {
      await this.persistInterruptedSynopsis(projectSession, expectedProjectPath, context, '', { from, to }, factsFingerprint, effectiveStepGuidance, sourceExpected)
    }
    const stagedBatchPartial = previousBatchPartial ? { ...partial } : undefined
    const generationSeedText = mode === 'batch' && confirmedPrefix ? '' : seedText
    const validationSeedText = mode === 'resume' && confirmedPrefix
      ? composeVisibleContinuation(confirmedPrefix, seedText)
      : seedText

    let interruptedContent = ''
    let merged = ''
    const runCompletion = async (): Promise<string> => {
      const generated = await this.callLLMWithAppendContinuation({
        taskPrompt,
        systemPrompt: promptBuilder.getSystemRole(),
        callbacks,
        context,
        llmOptions: {
          purpose: mode === 'resume'
            ? 'generate-plot-architecture-resume'
            : mode === 'batch'
              ? 'generate-plot-architecture-batch'
              : 'generate-plot-architecture',
          reasoningStage: 'planning',
          writingSkillStage: 'planning',
        },
        seedText: generationSeedText,
        maxContinuations: 3,
        onPartialAvailable: content => { interruptedContent = composeVisibleContinuation(confirmedPrefix, content) },
      })
      if (confirmedPrefix && !generated.trim()) throw authorError(context.interfaceLocale, { note: note('情节大纲生成失败，AI 返回空内容', 'Plot outline generation failed because the AI returned empty content.', 'AI の応答が空だったため、プロットのアウトラインを生成できませんでした。') })
      merged = composeVisibleContinuation(confirmedPrefix, generated)
      return merged
    }

    const persistAndRaiseResume = async (
      partialBody: string,
      cause: Error,
      allowIncompleteLastEntry = false,
    ): Promise<never> => {
      if (partialBody.length < MIN_SYNOPSIS_PARTIAL_PERSIST_CHARS) throw cause
      try {
        assertPlotOutlineTitleCoverage(
          partialBody,
          validationSeedText,
          from,
          to,
          context.interfaceLocale,
          allowIncompleteLastEntry,
        )
      } catch (error) {
        if (error instanceof NonRecoverablePlotOutlineError) throw error
      }
      this.assertNotCancelled(context)
      assertArchitectureProjectSessionCurrent(projectSession, context)
      await this.persistInterruptedSynopsis(
        projectSession,
        expectedProjectPath,
        context,
        partialBody,
        { from, to },
        factsFingerprint,
        effectiveStepGuidance,
        sourceExpected,
      )
      const units = countDraftUnits(partialBody), unit = DRAFT_UNIT_NAMES[writingLanguage]
      callbacks.log(text(
        `已完成部分（约 ${units} ${unit.zh}）已保存，可点击「继续生成情节大纲」从断点续写`,
        `The completed part (about ${units} ${pluralEn(units, unit.en)}) was saved. Click “Continue plot outline” to resume from the break point.`,
      ))
      const params = { from, to }
      throw new PlotOutlineResumeAvailableError(context.interfaceLocale, explained(context.interfaceLocale,
        note('大纲没写完，写好的已保存。点「继续生成情节大纲」。\n中断原因', 'The outline is unfinished; the finished part is saved. Click “Continue plot outline”.\nReason:', 'アウトラインは途中までです。書き終えた部分は保存済みです。「プロットアウトラインの生成を続ける」をクリックしてください。', params),
        note('大纲没写完，写好的已保存。请点「继续生成情节大纲」。', 'The outline is unfinished; the finished part is saved. Click “Continue plot outline”.', 'アウトラインは途中までです。書き終えた部分は保存済みです。「プロットアウトラインの生成を続ける」をクリックしてください。', params),
        reasonOf(cause)))
    }

    try {
      merged = await runCompletion()
    } catch (error) {
      const partialText = stripThinkingTags(interruptedContent).trim()
      const seedTrimmed = stripThinkingTags(composeVisibleContinuation(confirmedPrefix, generationSeedText)).trim()
      const madeProgress = Boolean(partialText) && partialText !== seedTrimmed
      if (
        !context.cancelled
        && madeProgress
        && partialText.length >= MIN_SYNOPSIS_PARTIAL_PERSIST_CHARS
      ) {
        try {
          await persistAndRaiseResume(partialText, error as Error, true)
        } catch (resumeError) {
          if (resumeError instanceof NonRecoverablePlotOutlineError && previousBatchPartial && stagedBatchPartial) {
            await this.rollbackSynopsisCheckpoint(expectedProjectPath, projectSession, context, previousBatchPartial, stagedBatchPartial)
          }
          throw resumeError
        }
      }
      if (previousBatchPartial && stagedBatchPartial) {
        await this.rollbackSynopsisCheckpoint(expectedProjectPath, projectSession, context, previousBatchPartial, stagedBatchPartial)
      }
      throw error
    }

    if (!merged.trim()) throw authorError(context.interfaceLocale, { note: note('情节大纲生成失败，AI 返回空内容', 'Plot outline generation failed because the AI returned empty content.', 'AI の応答が空だったため、プロットのアウトラインを生成できませんでした。') })
    if (previousBatchPartial && stagedBatchPartial
      && stripPlotOutlineProgressLine(merged).trim() === confirmedPrefix.trim()) {
      await this.rollbackSynopsisCheckpoint(expectedProjectPath, projectSession, context, previousBatchPartial, stagedBatchPartial)
      throw authorError(context.interfaceLocale, { note: note('这一批没有写出新的情节大纲，上一批的内容已保留。', 'This batch added no plot-outline content; the previous batch was kept.', '今回は新しいアウトラインが生成されませんでした。前回の内容は残っています。') })
    }

    let confirmedBody = ''
    try {
      assertPlotOutlineTitleCoverage(merged, validationSeedText, from, to, context.interfaceLocale)
      assertPlotOutlineBatchComplete(merged, from, to, totalChapters, context.interfaceLocale)
      confirmedBody = stripPlotOutlineProgressLine(merged)
    } catch (error) {
      if (error instanceof NonRecoverablePlotOutlineError) {
        if (previousBatchPartial && stagedBatchPartial) {
          await this.rollbackSynopsisCheckpoint(expectedProjectPath, projectSession, context, previousBatchPartial, stagedBatchPartial)
        }
        throw error
      }
      await persistAndRaiseResume(stripPlotOutlineProgressLine(merged), error as Error)
    }
    if (!confirmedBody) {
      throw authorError(context.interfaceLocale, { note: note('情节大纲未完成且无法保存', 'The plot outline is incomplete and could not be saved.', 'プロットのアウトラインが未完成のまま、保存にも失敗しました。') })
    }

    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)

    const previousPartial = previousBatchPartial ?? { ...partial }
    partial.synopsis_result = confirmedBody
    partial.synopsis_incomplete = false
    partial.synopsis_covered_to = to
    partial.synopsis_range = { from, to }
    partial.synopsis_facts_fingerprint = factsFingerprint
    partial.synopsis_body_hash = synopsisFactsFingerprint([confirmedBody])
    partial.synopsis_step_guidance = effectiveStepGuidance
    const dbOutlineText = renderSynopsisDbText(confirmedBody, writingLanguage, totalChapters, partial)
    partial.synopsis_db_hash = synopsisFactsFingerprint([dbOutlineText])
    context.data.partial = partial
    this.assertNotCancelled(context)
    await savePartialData(
      expectedProjectPath,
      partial,
      projectSession,
      ['保存情节大纲本批进度', 'save the plot-outline batch progress', '今回のプロットのアウトラインの生成進捗の保存'],
    )
    if (context.cancelled) {
      await this.rollbackSynopsisCheckpoint(
        expectedProjectPath,
        projectSession,
        context,
        previousPartial,
        partial,
      )
    }
    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)

    await this.commitSynopsisWithCheckpointRollback(
      dbOutlineText,
      expectedProjectPath,
      context.runId,
      projectSession,
      context,
      sourceExpected,
      previousPartial,
      partial,
      text('故事架构写入数据库失败', 'Failed to write story architecture to the database.'),
    )
    this.assertNotCancelled(context)

    if (to >= totalChapters
      && this.selectedSteps.includes('premise') && this.selectedSteps.includes('characters')
      && this.selectedSteps.includes('worldbuilding') && this.selectedSteps.includes('synopsis')) {
      this.assertNotCancelled(context)
      requireIpcSuccess(
        await ipc.invokeWithProjectSession(
          projectSession,
          'fs:write-file',
          `${expectedProjectPath}/${CANONICAL_PROJECT_DIRECTORY}/partial_arch.json`,
          '{}',
          expectedProjectPath,
        ),
        ['清理架构生成进度', 'clear the architecture-generation progress', '物語の構成の生成進捗の消去'],
      )
    }

    callbacks.log(text(
      to >= totalChapters
        ? (mode === 'resume' ? '情节大纲续写完成，全书大纲已就绪' : '情节大纲已生成，全书大纲已就绪')
        : (mode === 'resume'
            ? `第 ${from}–${to} 章续写完成；全书还剩第 ${to + 1} 章起待生成`
            : `第 ${from}–${to} 章已生成；全书还剩第 ${to + 1} 章起待生成`),
      to >= totalChapters
        ? (mode === 'resume' ? 'Plot-outline continuation complete; the full outline is ready.' : 'Plot outline generated; the full outline is ready.')
        : (mode === 'resume'
            ? `Batch chapters ${from}-${to} continued; chapters ${to + 1}+ are still pending.`
            : `Batch chapters ${from}-${to} generated; chapters ${to + 1}+ are still pending.`),
    ))
    return confirmedBody
  }

  private async executeChapterOutline({ context, callbacks }: Pick<CommandExecuteParams, 'context' | 'callbacks'>, recovery: GenerationRecoveryContext, initial: PlotOutlineProgress): Promise<string> {
    const session = requireWorkflowProjectSession(context), handle = context.mainGenerationRunHandle!
    const text = (zh: string, en: string) => workflowUiText(context, zh, en)
    const { expectedProjectPath } = this.snapshot
    const sourceExpected = initial.sourceExpected
    const configInput = recovery.authorInputs.find(input => input.id === 'architecture:author-config')
    if (!configInput) throw new Error('GENERATION_PLOT_OUTLINE_SOURCE_INVALID')
    const config: NovelConfig = JSON.parse(configInput.text)
    const guidance = recovery.authorInputs.find(input => input.id === 'architecture:step-guidance:synopsis')?.text ?? ''
    const requestedGuidance = (context.data.stepGuidance as Record<string, unknown> | undefined)?.synopsis
    if (this.options.resumeSynopsis && typeof requestedGuidance === 'string' && requestedGuidance !== guidance) throw new Error('GENERATION_PLOT_OUTLINE_GUIDANCE_CHANGED')
    if (!sourceExpected.premise || !sourceExpected.charactersArch || !sourceExpected.worldbuilding) throw authorError(context.interfaceLocale, { note: note('故事前提、角色名单和世界观必须先完成。', 'Complete the premise, characters and worldbuilding first.', '先に物語の前提、登場人物一覧、世界観を完成させてください。') })
    const language = sourceExpected.writingLanguage
    const template = await resolvePromptTemplate('synopsis', session, language)
    if (!template) throw authorError(context.interfaceLocale, { note: note('模板丢失', 'The plot-outline template is missing.', 'テンプレートが見つかりません。') })
    const { getPlotStructureGuide, getNarrativePOVLabel } = await import('../architecture-workflow')
    const promptBuilder = new ArchitecturePromptBuilder(template, language)
      .withCoreSeed(sourceExpected.premise).withCharacterDynamics(sourceExpected.charactersArch).withWorldBuilding(sourceExpected.worldbuilding)
      .withGenre(localizeNovelConfigFacts(config, language).genre).withNumberOfChapters(sourceExpected.totalChapters)
      .withWordNumber(sourceExpected.wordsPerChapter)
      .withPlotStructureGuide(getPlotStructureGuide(config.plotStructure || 'three_act', sourceExpected.totalChapters, language))
      .withNarrativePov(getNarrativePOVLabel(config.narrativePOV || 'third_limited', language))
      .withGlobalGuidance(sourceExpected.globalGuidance).withStepGuidance(guidance)
    const representedConfig: Record<string, unknown> = { genre: config.genre, totalChapters: sourceExpected.totalChapters,
      wordsPerChapter: sourceExpected.wordsPerChapter, plotStructure: config.plotStructure, narrativePOV: config.narrativePOV,
      globalGuidance: sourceExpected.globalGuidance, writingLanguage: language }
    const additionalConfig = Object.fromEntries(Object.entries(config).filter(([key, value]) => representedConfig[key] !== value))
    const originalPrompt = [promptBuilder.build(), ...(Object.keys(additionalConfig).length ? [promptLanguageText(language,
      `【其余冻结作者配置，须保留全部硬要求】\n${JSON.stringify(additionalConfig)}`,
      `[Additional frozen author configuration; preserve all hard requirements]\n${JSON.stringify(additionalConfig)}`)] : [])].join('\n\n')
    const partial = (context.data.partial as PartialArchData) || await loadPartialData(expectedProjectPath, session)
    const factsFingerprint = synopsisInputsFingerprint(sourceExpected, guidance, initial.range, template)
    const saveNavigation = async (outline: PlotOutlineProgress, complete = false) => {
      partial.synopsis_protocol = PLOT_OUTLINE_PROTOCOL
      partial.synopsis_generation_handle = handle
      partial.synopsis_incomplete = !complete
      partial.synopsis_range = { ...outline.range }
      partial.synopsis_covered_to = complete ? outline.range.to : outline.range.from - 1
      partial.synopsis_step_guidance = guidance
      partial.synopsis_facts_fingerprint = factsFingerprint
      if (outline.confirmedPrefix === null) throw new Error('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
      const body = joinPlotOutlineEntries(outline.confirmedPrefix, outline.composition?.text ?? '')
      partial.synopsis_body_hash = synopsisFactsFingerprint([body])
      partial.synopsis_db_hash = synopsisFactsFingerprint([complete ? renderPlotOutlineRange(outline.composition?.text ?? '', outline.range, sourceExpected) : sourceExpected.synopsis])
      if (complete) partial.synopsis_result = body
      else delete partial.synopsis_result
      context.data.partial = partial
      await savePartialData(expectedProjectPath, partial, session, ['保存情节大纲进度', 'save the plot-outline progress', 'プロットのアウトラインの進捗の保存'])
    }
    const stopped = (cursor: Extract<PlotOutlineProgress['cursor'], { kind: 'stopped' }>) => {
      if (cursor.reason === 'source-invalid') return authorError(context.interfaceLocale, { note: writtenNote(plotOutlineSourceInvalidText(sourceExpected.synopsis, workflowUiLocale(context))) })
      const n = { n: cursor.chapterNumber }
      return authorError(context.interfaceLocale, { note: {
        'attempts-exhausted': note('第 {n} 章两次没写好，原大纲没变。请到恢复稿接着生成。',
          'Chapter {n} failed twice; your saved outline is unchanged. Continue from the recovery draft.',
          '第{n}章は 2 回とも失敗しました。保存済みのアウトラインは元のままです。復元稿から続けてください。', n),
        'unknown-completion': note('第 {n} 章没写完，原大纲没变。请到恢复稿接着生成。',
          'Chapter {n} is unfinished; your saved outline is unchanged. Continue from the recovery draft.',
          '第{n}章は途中で止まりました。保存済みのアウトラインは元のままです。復元稿から続けてください。', n),
        'in-flight': note('第 {n} 章还没有结果，原大纲没变。请到恢复稿接着生成。',
          'Chapter {n} has no result yet; your saved outline is unchanged. Continue from the recovery draft.',
          '第{n}章の結果がまだありません。保存済みのアウトラインは元のままです。復元稿から続けてください。', n),
      }[cursor.reason] })
    }
    const requestCallbacks = { ...callbacks, setProgress: () => {} }
    const publishProgress = (outline: PlotOutlineProgress) => {
      const total = outline.range.to - outline.range.from + 1
      const accepted = outline.cursor.kind === 'complete' ? total : outline.cursor.chapterNumber - outline.range.from
      callbacks.setProgress(Math.min(99, Math.round(accepted * 100 / total)))
    }
    let outline = initial
    this.replacedReplies = outline.composition?.replacedReplies ?? []
    callbacks.setReplacedReplies?.(this.replacedReplies)
    if (outline.cursor.kind === 'stopped' && outline.cursor.reason === 'source-invalid') throw stopped(outline.cursor)
    await saveNavigation(outline)
    publishProgress(outline)
    while (outline.cursor.kind !== 'complete') {
      this.assertNotCancelled(context)
      assertArchitectureProjectSessionCurrent(session, context)
      const cursor = outline.cursor
      if (cursor.kind === 'stopped') throw stopped(cursor)
      if (cursor.kind === 'accept') {
        const next = joinPlotOutlineEntries(outline.composition?.text ?? '', cursor.text)
        const receipt = await ipc.invokeWithProjectSession(session, 'generation:compose-visible', handle,
          [...(outline.composition?.artifactIds ?? []), ...cursor.artifactIds], await hashAuthorText(next), PLOT_OUTLINE_PROTOCOL)
        this.replacedReplies = receipt.replacedReplies ?? []
        callbacks.setReplacedReplies?.(this.replacedReplies)

      } else {
        callbacks.log(text(`正在生成第 ${cursor.chapterNumber} 章大纲${cursor.attempt === 'compact' ? '，进行唯一一次原事实重建' : ''}。`,
          `Generating the outline for chapter ${cursor.chapterNumber}${cursor.attempt === 'compact' ? ' with its single rebuild from original facts' : ''}.`))
        try {
          await this.callLLMResult(`${originalPrompt}\n\n${plotOutlineRequestContract(outline, cursor.chapterNumber, cursor.attempt)}`,
            `${promptBuilder.getSystemRole()}\n\n${planningTargetInstruction('outline', outline.targetUnits, language)}`, requestCallbacks, { purpose: plotOutlinePurpose(cursor.chapterNumber, cursor.attempt), reasoningStage: 'planning', writingSkillStage: 'planning' }, context)
        } catch (error) {
          const code = failureCode(errorCodeOf(error))
          if (!code || !PLOT_OUTLINE_SOURCE_CHANGED_CODES.has(code)) throw error
          throw new PlotOutlineSourceChangedError(context.interfaceLocale, code,
            sourceChangedMidBatch(code === 'GENERATION_SOURCE_CHANGED_MODEL', cursor.chapterNumber > outline.range.from, outline.range.from), { cause: error })
        }
      }
      const current = await ipc.invokeWithProjectSession(session, 'generation:read', handle)
      if (!current.plotOutline) throw new Error('GENERATION_PLOT_OUTLINE_SOURCE_INVALID')
      outline = current.plotOutline
      if (cursor.kind === 'accept') await saveNavigation(outline)
      publishProgress(outline)
    }
    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(session, context)
    const synopsis = renderPlotOutlineRange(outline.composition?.text ?? '', outline.range, sourceExpected)
    try {
      const committed = await ipc.invokeWithProjectSession(session, 'db:project-core-synopsis-commit', { synopsis, expected: sourceExpected, generationRunHandle: handle }, expectedProjectPath)
      requireIpcSuccess(committed, ['保存完整情节大纲', 'save the complete plot outline', 'プロットのアウトライン全体の保存'])
    } catch (error) {
      const code = failureCode(errorCodeOf(error))
      if (!code || !PLOT_OUTLINE_SOURCE_CHANGED_CODES.has(code)) throw error
      throw new PlotOutlineSourceChangedError(context.interfaceLocale, code,
        note('设定或模型改过，没保存。写好的在恢复稿，请从第 {from} 章重来。', 'The settings or model changed, so nothing was saved. Finished chapters are in the recovery draft. Generate again from chapter {from}.', '設定かモデルが変わったため、保存していません。書けた章は復元稿にあります。第{from}章から生成し直してください。', { from: outline.range.from }), { cause: error })
    }
    await saveNavigation(outline, true)
    const { globalEventBus } = await import('../../../shared/event-bus')
    globalEventBus.emit('ARCH_FILE_UPDATED', { fileName: 'synopsis.md', projectPath: expectedProjectPath, projectSession: session, runId: context.runId })
    callbacks.log(text(`第 ${outline.range.from}–${outline.range.to} 章大纲已完整保存。`, `The complete outline for chapters ${outline.range.from}-${outline.range.to} was saved.`))
    return synopsis
  }

  private async rollbackSynopsisCheckpoint(
    expectedProjectPath: string,
    projectSession: ProjectSessionContext,
    context: WorkflowContext,
    previousPartial: PartialArchData,
    writtenPartial: PartialArchData,
  ): Promise<void> {
    const readResult = await ipc.invokeWithProjectSession(
      projectSession,
      'fs:read-json',
      `${expectedProjectPath}/${CANONICAL_PROJECT_DIRECTORY}/partial_arch.json`,
      expectedProjectPath,
    )
    if (!readResult.success || !readResult.data) {
      throw authorError(context.interfaceLocale, { note: note('读不到刚保存的生成进度，请再试一次。', 'The saved generation progress could not be read back. Try again.', '保存したばかりの生成進捗を読み込めません。もう一度お試しください。') })
    }
    const currentPartial = readResult.data as PartialArchData
    if (!sameSynopsisCheckpoint(currentPartial, writtenPartial)) {
      context.data.partial = currentPartial
      return
    }
    const restored = restoreSynopsisCheckpoint(currentPartial, previousPartial)
    await savePartialData(
      expectedProjectPath,
      restored,
      projectSession,
      ['恢复上一版情节大纲进度', 'restore the previous plot-outline progress', '前の版のプロットのアウトラインの生成進捗の復元'],
    )
    context.data.partial = restored
  }

  private async commitSynopsisWithCheckpointRollback(
    synopsis: string,
    expectedProjectPath: string,
    runId: string,
    projectSession: ProjectSessionContext,
    context: WorkflowContext,
    expected: ProjectCoreSynopsisExpected,
    previousPartial: PartialArchData,
    writtenPartial: PartialArchData,
    fallbackError: string,
  ): Promise<void> {
    const result = await ipc.invokeWithProjectSession(
      projectSession,
      'db:project-core-synopsis-commit',
      { synopsis: stripThinkingTags(synopsis), expected, ...(this.requireGenerationExecution().mainOwned ? { generationRunHandle: context.mainGenerationRunHandle } : {}) },
      expectedProjectPath,
    )
    if (!result.success) {
      const failure = specificWriteFailure(result)
      const commitFailure: Failure = failure?.code === 'PROJECT_CORE_SYNOPSIS_CHANGED'
        ? { code: failure.code, note: note('项目数据已变化，已拒绝覆盖情节大纲。', 'Project data changed while the outline was being generated, so overwriting it was refused.', 'プロジェクトのデータが変わったため、プロットのアウトラインを上書きしませんでした。') }
        : failure ?? { note: writtenNote(fallbackError) }
      try {
        await this.rollbackSynopsisCheckpoint(
          expectedProjectPath,
          projectSession,
          context,
          previousPartial,
          writtenPartial,
        )
      } catch (rollbackError) {
        throw authorError(context.interfaceLocale, {
          note: note('情节大纲没能保存，之前的进度也没能恢复。', 'The plot outline could not be saved, and the previous progress could not be restored either.', 'プロットのアウトラインを保存できず、以前の進捗も復元できませんでした。'),
          because: commitFailure,
        }, { cause: rollbackError })
      }
      throw authorError(context.interfaceLocale, commitFailure)
    }

    const { globalEventBus } = await import('../../../shared/event-bus')
    globalEventBus.emit('ARCH_FILE_UPDATED', {
      fileName: 'synopsis.md',
      projectPath: expectedProjectPath,
      projectSession,
      runId,
    })
  }

  private async persistInterruptedSynopsis(
    projectSession: ProjectSessionContext,
    expectedProjectPath: string,
    context: WorkflowContext,
    partialText: string,
    range: PlotOutlineChapterRange,
    factsFingerprint: string,
    stepGuidance: string,
    sourceExpected: ProjectCoreSynopsisExpected,
  ): Promise<void> {
    const writingLanguage = workflowWritingLanguage(context)
    const text = (zhCNText: string, enUSText: string) => workflowUiText(context, zhCNText, enUSText)
    const partial = (context.data.partial as PartialArchData) || await loadPartialData(expectedProjectPath, projectSession)
    const previousPartial = { ...partial }
    if (this.requireGenerationExecution().mainOwned) delete partial.synopsis_result
    else partial.synopsis_result = partialText
    partial.synopsis_incomplete = true
    partial.synopsis_covered_to = range.from - 1
    partial.synopsis_range = { from: range.from, to: range.to }
    partial.synopsis_facts_fingerprint = factsFingerprint
    partial.synopsis_body_hash = synopsisFactsFingerprint([partialText])
    partial.synopsis_step_guidance = stepGuidance
    const dbOutlineText = renderSynopsisDbText(
      partialText,
      writingLanguage,
      sourceExpected.totalChapters,
      partial,
    )
    partial.synopsis_db_hash = synopsisFactsFingerprint([this.requireGenerationExecution().mainOwned ? sourceExpected.synopsis : dbOutlineText])
    context.data.partial = partial
    this.assertNotCancelled(context)
    await savePartialData(
      expectedProjectPath,
      partial,
      projectSession,
      ['保存中断时的情节大纲进度', 'save the interrupted plot-outline progress', '中断時のプロットのアウトラインの生成進捗の保存'],
    )
    if (this.requireGenerationExecution().mainOwned) return
    if (context.cancelled) {
      await this.rollbackSynopsisCheckpoint(
        expectedProjectPath,
        projectSession,
        context,
        previousPartial,
        partial,
      )
    }
    this.assertNotCancelled(context)
    assertArchitectureProjectSessionCurrent(projectSession, context)

    await this.commitSynopsisWithCheckpointRollback(
      dbOutlineText,
      expectedProjectPath,
      context.runId,
      projectSession,
      context,
      sourceExpected,
      previousPartial,
      partial,
      text('故事架构写入数据库失败', 'Failed to write story architecture to the database.'),
    )
  }
}
