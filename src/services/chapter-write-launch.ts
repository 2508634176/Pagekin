import { translate } from '../i18n/core'
import type { ModelProfile, ProjectSessionContext } from '../shared/ipc-channels'
import type { Locale } from '../i18n/types'
import { isProjectSessionCurrent } from '../components/project-session-gate'
import { useLLMStore } from '../stores/llm-store'
import { currentInterfaceLocale, useLocaleStore } from '../stores/locale-store'
import { ignoreFailure } from '../shared/ignore-failure'
import { WORKING_DRAFT_STATUSES } from '../shared/draft-status'
import { note } from '../shared/failure'
import { failureOr, failureText, reasonOf } from '../i18n/app-errors'
import { useWorkflowStore, workflowResourceConflictMessage } from '../stores/workflow-store'
import { readWritableChapters, type WritableChapters } from './authoritative-chapter-sequence'
import { readConsistencyPreflight, type ConsistencyPreflightResult } from './consistency-preflight'
import { ipc } from './ipc-client'
import { guardChapterWriting } from './workflow-guards'
import type { ChapterWritePrefill } from '../stores/layout-store'
import { filledBlueprintBridge, type BlueprintBridge } from '../shared/blueprint-bridge-fields'
import { createChapterWorkflow } from './workflows/chapter-workflow'
import type { ChapterBlueprint } from './workflows/directory-workflow'
import {
  createChapterInfoFromDialogInput,
  DEFAULT_CHAPTER_WORDS_TARGET,
  normalizeChapterWordsTarget,
} from './workflows/chapter-creation-parameters'

const READ_FAILED = note(
  '没能读取已定稿章节，这次没有开始写作。请再试一次。',
  "Couldn't read the finalized chapters, so writing didn't start. Try again.",
  '確定済みの章を読み込めなかったため、執筆を開始していません。もう一度お試しください。',
)

export interface ChapterWriteForm extends BlueprintBridge {
  chapterNumber: number | ''
  title: string
  role: string
  purpose: string
  keyEvents: string
  characters: string
  suspenseHook: string
  userGuidance: string
  knowledgeHint: string
  wordsTarget: number | ''
}

export function isGenerationModel(model: ModelProfile): boolean {
  return model.purposes.includes('generation')
}

export function availableGenerationModelId(
  models: ModelProfile[],
  modelId: string | null | undefined,
): string | null {
  return modelId && models.some(model => model.id === modelId && isGenerationModel(model))
    ? modelId
    : null
}

export function preferredGenerationModelId(models: ModelProfile[], defaultModelId: string | null): string | null {
  return availableGenerationModelId(models, defaultModelId)
    ?? models.find(isGenerationModel)?.id
    ?? null
}

export function chapterDefaultWordsTarget(wordsPerChapter: number | undefined): number {
  return normalizeChapterWordsTarget(wordsPerChapter, DEFAULT_CHAPTER_WORDS_TARGET)
}

export function blueprintWritePrefill(blueprint: ChapterBlueprint): ChapterWritePrefill {
  return {
    title: blueprint.title,
    role: blueprint.role,
    purpose: blueprint.purpose,
    keyEvents: blueprint.keyEvents,
    characters: blueprint.characters.join('、'),
    suspenseHook: blueprint.suspenseHook || '',
    userGuidance: blueprint.userGuidance || '',
    ...filledBlueprintBridge(blueprint),
  }
}

export function chapterWriteFormFromPrefill(prefill: Partial<ChapterWritePrefill> & { chapterNumber?: number }, defaultWordsTarget: number): ChapterWriteForm {
  return {
    chapterNumber: Number(prefill.chapterNumber) || 1,
    title: String(prefill.title || ''),
    role: String(prefill.role ?? '发展'),
    purpose: String(prefill.purpose || ''),
    keyEvents: String(prefill.keyEvents || ''),
    characters: String(prefill.characters || ''),
    suspenseHook: String(prefill.suspenseHook || ''),
    userGuidance: String(prefill.userGuidance || ''),
    knowledgeHint: '',
    wordsTarget: defaultWordsTarget,
    ...filledBlueprintBridge(prefill),
  }
}

export function generationModelError(models: ModelProfile[], selectedModelId: string | null): string | null {
  if (!models.some(isGenerationModel)) {
    return translate(currentInterfaceLocale(), 'error.generationModelMissing')
  }
  return availableGenerationModelId(models, selectedModelId)
    ? null
    : translate(currentInterfaceLocale(), 'error.generationModelUnavailable')
}

export interface ChapterWriteLaunch {
  session: ProjectSessionContext
  form: ChapterWriteForm
  generationModelId: string | null
  wordsPerChapter: number | undefined
  ignoreFindingsOnce: boolean
  locale: Locale
  signal?: AbortSignal
}

export type ChapterWriteOutcome =
  | { kind: 'stale' }
  | { kind: 'authority-error'; message: string }
  | { kind: 'blocked'; message: string }
  | { kind: 'processing'; chapterNumber: number }
  | { kind: 'preflight'; preflight: ConsistencyPreflightResult }
  | { kind: 'started' }

async function readUnfinalizedBlocker(session: ProjectSessionContext, { next, gaps, writable }: WritableChapters, target: number): Promise<number | null> {
  if (writable.includes(target)) return null
  const blocker = target > next ? next : gaps.find(gap => gap.from <= target && target <= gap.to)?.from
  if (blocker === undefined) return null
  const drafts = await ignoreFailure('drafts of the blocking chapter unavailable', () => ipc.invokeWithProjectSession(session, 'db:draft-list', blocker, session.projectPath))
  return drafts?.some(draft => (WORKING_DRAFT_STATUSES as readonly string[]).includes(draft.status)) ? blocker : null
}

export async function launchChapterWrite({
  session, form, generationModelId, wordsPerChapter, ignoreFindingsOnce, locale, signal,
}: ChapterWriteLaunch): Promise<ChapterWriteOutcome> {
  const text = useLocaleStore.getState().text
  const addLog = useWorkflowStore.getState().addLog
  const projectPath = session.projectPath
  const gone = () => !isProjectSessionCurrent(session) || Boolean(signal?.aborted)
  const liveModelError = () => generationModelError(useLLMStore.getState().models, generationModelId)
  const modelError = liveModelError()
  if (modelError) {
    addLog('error', modelError)
    return { kind: 'blocked', message: modelError }
  }

  const targetChapter = Number(form.chapterNumber) || 1
  let chapters: WritableChapters
  let unfinalizedBlocker: number | null
  try {
    chapters = await readWritableChapters(session, locale)
    unfinalizedBlocker = await readUnfinalizedBlocker(session, chapters, targetChapter)
  } catch (error) {
    if (gone()) return { kind: 'stale' }
    return { kind: 'authority-error', message: failureText(currentInterfaceLocale(), failureOr(READ_FAILED, reasonOf(error))) }
  }
  if (gone()) return { kind: 'stale' }
  if (unfinalizedBlocker !== null) {
    return { kind: 'blocked', message: text(`请先定稿第 ${unfinalizedBlocker} 章。`, `Finalize Chapter ${unfinalizedBlocker} first.`, `先に第${unfinalizedBlocker}章を定稿してください。`) }
  }
  if (!chapters.writable.includes(targetChapter)) {
    return { kind: 'blocked', message: text(
      `第 ${targetChapter} 章现在还不能写。现在可以写第 ${chapters.writable.join('、')} 章，从蓝图进入。`,
      `Chapter ${targetChapter} cannot be written yet. You can write ${chapters.writable.length === 1 ? 'Chapter' : 'Chapters'} ${chapters.writable.join(', ')} now; ${chapters.writable.length === 1 ? 'open its blueprint' : 'open a blueprint for one of them'}.`,
      `第${targetChapter}章はまだ執筆できません。「章のブループリント」から${chapters.writable.map(n => `第${n}章`).join('、')}を開いて執筆できます。`,
    ) }
  }

  const guard = await guardChapterWriting(targetChapter, projectPath, session)
  if (gone()) return { kind: 'stale' }
  const lostModelError = liveModelError()
  if (lostModelError) return { kind: 'blocked', message: lostModelError }
  if (guard.processing) return { kind: 'processing', chapterNumber: guard.processing }
  if (!guard.ok) {
    return { kind: 'blocked', message: failureText(currentInterfaceLocale(), { note: guard.note ?? note('前置条件未满足', 'Prerequisites are not met.', '執筆を開始する条件が揃っていません。') }) }
  }

  let evidenceUnread = false
  if (!ignoreFindingsOnce) {
    try {
      const persisted = await ipc.invokeWithProjectSession(session, 'db:blueprint-get', targetChapter, projectPath)
      const preflight = await readConsistencyPreflight(session, [{
        chapterNumber: targetChapter,
        title: form.title,
        role: form.role,
        purpose: form.purpose,
        keyEvents: form.keyEvents,
        characters: form.characters.split(/[、,，]/u).map(value => value.trim()).filter(Boolean),
        suspenseHook: persisted?.suspenseHook ?? '',
        userGuidance: form.userGuidance,
        notes: persisted?.notes ?? '',
        ...filledBlueprintBridge(persisted ?? {}),
      }], { persistedBlueprints: new Map([[targetChapter, persisted]]) })
      if (gone()) return { kind: 'stale' }
      if (preflight.findings.length > 0) return { kind: 'preflight', preflight }
      evidenceUnread = preflight.statesUnread === true
    } catch {
      if (gone()) return { kind: 'stale' }
      evidenceUnread = true
    }
  }

  const wordsTarget = normalizeChapterWordsTarget(form.wordsTarget, wordsPerChapter)
  const lateModelError = liveModelError()
  if (lateModelError) return { kind: 'blocked', message: lateModelError }

  const workflow = createChapterWorkflow(createChapterInfoFromDialogInput({
    ...form,
    projectPath,
    knowledgeQueryHint: form.knowledgeHint,
    wordsTarget,
    defaultWordsTarget: wordsPerChapter ?? DEFAULT_CHAPTER_WORDS_TARGET,
  }), session, { generationModelId: generationModelId ?? undefined })

  if (gone()) return { kind: 'stale' }
  const resourceConflict = useWorkflowStore.getState().getResourceConflict(workflow)
  if (resourceConflict) {
    return { kind: 'blocked', message: workflowResourceConflictMessage(locale, resourceConflict.title) }
  }
  if (evidenceUnread) addLog('info', text(
    '一致性证据暂时不可用；本次创作仍会继续。',
    'Continuity evidence is temporarily unavailable; writing will continue.',
    '整合性の確認に必要な情報を取得できませんでした。執筆を続けます。',
  ))
  void useWorkflowStore.getState().startWorkflow(workflow, false)
  return { kind: 'started' }
}
