import { useEffect, useState } from 'react'
import { useProjectStore } from '../../stores/project-store'
import { useLLMStore } from '../../stores/llm-store'
import { useWorkflowStore, workflowResourceConflictMessage } from '../../stores/workflow-store'
import { navigate } from '../../stores/navigation/navigation-intents'
import {
  createBatchChapterWorkflow,
  normalizeBatchChapterCount,
  type BatchChapterCompletionMode,
} from '../../services/workflows/batch-chapter-workflow'
import { guardChapterWriting } from '../../services/workflow-guards'
import { ipc } from '../../services/ipc-client'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { globalEventBus } from '../../shared/event-bus'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { routeStageModel } from '../../shared/model-stage-routing'
import {
  captureProjectSession,
  isProjectSessionCurrent,
} from '../project-session-gate'
import { readWritableChapters } from '../../services/authoritative-chapter-sequence'
import type { ChapterGap } from '../../shared/chapter-sequence'
import { readConsistencyPreflight, saveFindingExemption, type ConsistencyPreflightResult, type ExemptionScope, type PreflightFinding } from '../../services/consistency-preflight'
import type { ConsistencyExemption } from '../../shared/consistency-preflight'
import { type ActionName, requireIpcSuccess } from '../../services/ipc-result'
import { normalizeChapterWordsTarget } from '../../services/workflows/chapter-creation-parameters'
import {
  availableGenerationModelId,
  generationModelError,
  isGenerationModel,
  preferredGenerationModelId,
} from '../../services/chapter-write-launch'
import { failureText, displayedErrorMessage } from '../../i18n/app-errors'
import { translate } from '../../i18n/core'
import { useProcessingWait } from '../../hooks/use-processing-wait'

export interface BatchChapterProps {
  isOpen: boolean
  startChapterNumber: number | null
  onClose: () => void
}

export function useBatchChapterForm({ isOpen, startChapterNumber, onClose }: BatchChapterProps) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const currentProject = useProjectStore(s => s.currentProject)
  const models = useLLMStore(s => s.models)
  const draftingModelId = useLLMStore(s => routeStageModel('drafting', s).modelId)
  const startWorkflow = useWorkflowStore.getState().startWorkflow
  const addLog = useWorkflowStore.getState().addLog
  const [chapterCount, setChapterCount] = useState<number | ''>(1)
  const [chapterWordsTarget, setChapterWordsTarget] = useState<number | ''>(() => (
    normalizeChapterWordsTarget(currentProject?.novelConfig.wordsPerChapter)
  ))
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const processing = useProcessingWait()
  const [completionMode, setCompletionMode] = useState<BatchChapterCompletionMode>('draft_review')
  const [confirmingAutoFinalize, setConfirmingAutoFinalize] = useState(false)
  const [authoritativeStart, setAuthoritativeStart] = useState<number | null>(null)
  const [authorityError, setAuthorityError] = useState<string | null>(null)
  const [gaps, setGaps] = useState<ChapterGap[]>([])
  const [authorityLoading, setAuthorityLoading] = useState(false)
  const [consistencyPreflight, setConsistencyPreflight] = useState<ConsistencyPreflightResult | null>(null)
  const [generationModelId, setGenerationModelId] = useState<string | null>(() => (
    preferredGenerationModelId(models, draftingModelId)
  ))

  const normalizedCount = normalizeBatchChapterCount(chapterCount)
  const start = authoritativeStart ?? startChapterNumber ?? 1
  const end = start + normalizedCount - 1
  const generationModels = models.filter(isGenerationModel)
  const fallbackGenerationModelId = preferredGenerationModelId(models, draftingModelId)
  const selectedGenerationModelId = generationModelId ?? fallbackGenerationModelId
  const selectedGenerationModel = generationModels.find(model => model.id === selectedGenerationModelId)
  const modelSelectionError = generationModelError(models, selectedGenerationModelId)

  useEffect(() => {
    if (!isOpen) return
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession) return
    let disposed = false
    const loadAuthority = async () => {
      setAuthorityLoading(true)
      try {
        const chapters = await readWritableChapters(projectSession, locale)
        if (disposed || !isProjectSessionCurrent(projectSession)) return
        setAuthoritativeStart(chapters.next)
        setGaps(chapters.gaps)
        setAuthorityError(null)
      } catch (cause) {
        if (disposed || !isProjectSessionCurrent(projectSession)) return
        setAuthoritativeStart(null)
        setGaps([])
        setAuthorityError(displayedErrorMessage(currentInterfaceLocale(), cause))
      } finally {
        if (!disposed && isProjectSessionCurrent(projectSession)) setAuthorityLoading(false)
      }
    }
    void loadAuthority()
    return () => { disposed = true }
  }, [currentProject, isOpen, locale])

  useEffect(() => {
    if (!isOpen) return
    const session = captureProjectSession(currentProject)
    if (!session) return
    void ipc.invokeWithProjectSession(session, 'db:consistency-exemption-list', session.projectPath)
      .then(exemptions => {
        if (isProjectSessionCurrent(session) && exemptions.some(item => !item.revoked)) {
          setConsistencyPreflight({ findings: [], exemptions })
        }
      })
  }, [currentProject, isOpen])

  const handleStart = async (ignoreFindingsOnce = false, queued?: { start: number; signal: AbortSignal }) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession) return
    const projectPath = projectSession.projectPath
    const gone = () => !isProjectSessionCurrent(projectSession) || Boolean(queued?.signal.aborted)
    if (completionMode === 'auto_finalize' && !confirmingAutoFinalize) {
      setConfirmingAutoFinalize(true)
      setError(null)
      return
    }
    if (modelSelectionError || !selectedGenerationModel) {
      setError(modelSelectionError ?? text(
        '请选择一项可用于文本生成的模型。',
        'Select a compatible generation model before starting.',
        'テキスト生成に使えるモデルを選んでください。',
      ))
      return
    }
    setStarting(true)
    try {
      const { next: frozenStart, gaps: frozenGaps } = await readWritableChapters(projectSession, locale)
      if (gone()) return
      const shownStart = queued?.start ?? authoritativeStart
      setAuthoritativeStart(frozenStart)
      setGaps(frozenGaps)
      setAuthorityError(null)
      if (shownStart !== null && frozenStart !== shownStart) {
        setConfirmingAutoFinalize(false)
        setError(text(
          `起始章已变成第 ${frozenStart} 章，请确认后再开始。`,
          `The batch now starts at Chapter ${frozenStart}. Check the range, then start again.`,
          `開始章が第${frozenStart}章に変わりました。範囲を確認してから開始してください。`,
        ))
        return
      }
      const frozenCompletionMode = completionMode
      const frozenLocale = locale
      const frozenChapterCount = normalizedCount
      const frozenChapterWordsTarget = normalizeChapterWordsTarget(
        chapterWordsTarget,
        currentProject?.novelConfig.wordsPerChapter,
      )
      const frozenEnd = frozenStart + frozenChapterCount - 1
      const frozenSelectedGenerationModelId = selectedGenerationModelId
      const chapterNumbers = Array.from({ length: frozenChapterCount }, (_, index) => frozenStart + index)
      const blueprints = await Promise.all(
        chapterNumbers.map((chapterNumber) => ipc.invokeWithProjectSession(
          projectSession,
          'db:blueprint-get',
          chapterNumber,
          projectPath,
        )),
      )
      if (gone()) return
      const missingChapter = blueprints.findIndex((blueprint) => !blueprint)
      if (missingChapter >= 0) {
        const chapterNumber = chapterNumbers[missingChapter]
        setError(text(
          `未找到第${chapterNumber}章蓝图。请先补齐连续蓝图后再启动批量创作。`,
          `No blueprint was found for chapter ${chapterNumber}. Complete the consecutive blueprints first.`,
          `第${chapterNumber}章のブループリントが見つかりません。連続する章のブループリントをそろえてから一括執筆を開始してください。`,
        ))
        return
      }

      if (!ignoreFindingsOnce) {
        const logUnread = () => addLog('info', text(
          '一致性证据暂时不可用；本次批量创作仍会继续。',
          'Continuity evidence is temporarily unavailable; batch writing will continue.',
          '一貫性を確認するための根拠を現在取得できません。一括執筆は続行します。',
        ))
        try {
          const presentBlueprints = blueprints.filter((blueprint): blueprint is NonNullable<typeof blueprint> => !!blueprint)
          const preflight = await readConsistencyPreflight(
            projectSession,
            presentBlueprints,
            { persistedBlueprints: new Map(presentBlueprints.map(blueprint => [blueprint.chapterNumber, blueprint])) },
          )
          if (gone()) return
          setConsistencyPreflight(preflight)
          if (preflight.findings.length > 0) return
          if (preflight.statesUnread) logUnread()
        } catch {
          if (gone()) return
          logUnread()
        }
      }
      setConsistencyPreflight(null)

      if (gone()) return
      const guard = await guardChapterWriting(frozenStart, projectPath, projectSession)
      if (gone()) return
      if (guard.processing) {
        setError(null)
        const waited = await processing.waitFor(projectSession, guard.processing)
        if (!waited) return
        if ('unfinished' in waited) {
          setError(failureText(currentInterfaceLocale(), { note: waited.unfinished }))
          return
        }
        await handleStart(ignoreFindingsOnce, { start: queued?.start ?? frozenStart, signal: waited.signal })
        return
      }
      if (!guard.ok) {
        setError(guard.note ? failureText(currentInterfaceLocale(), { note: guard.note }) : text(
          '前置条件未满足。',
          'Writing prerequisites are not met. Complete the project setup and previous finalized chapter before starting.',
          '前提条件を満たしていません。',
        ))
        return
      }

      const frozenGenerationModelId = availableGenerationModelId(
        useLLMStore.getState().models,
        frozenSelectedGenerationModelId,
      )
      if (!frozenGenerationModelId) {
        setError(translate(currentInterfaceLocale(), 'error.generationModelUnavailable'))
        return
      }
      const workflow = createBatchChapterWorkflow({
        projectPath,
        projectSession,
        startChapterNumber: frozenStart,
        chapterCount: frozenChapterCount,
        locale: frozenLocale,
        generationModelId: frozenGenerationModelId,
        chapterWordsTarget: frozenChapterWordsTarget,
        completionMode: frozenCompletionMode,
      })
      const conflict = useWorkflowStore.getState().getResourceConflict(workflow)
      if (conflict) {
        setError(workflowResourceConflictMessage(frozenLocale, conflict.title))
        return
      }
      if (gone()) return
      void startWorkflow(workflow)
      navigate({ kind: 'run', facet: 'tasks' })
      addLog('info', frozenCompletionMode === 'draft_review'
        ? (frozenLocale === 'en-US'
          ? `Batch review drafts started: chapters ${frozenStart}–${frozenEnd} (${frozenChapterCount} total).`
          : `已启动批量草稿待审：第${frozenStart}–${frozenEnd}章（共${frozenChapterCount}章）`)
        : (frozenLocale === 'en-US'
          ? `Batch auto-finalize started: chapters ${frozenStart}–${frozenEnd} (${frozenChapterCount} total).`
          : `已启动批量自动定稿：第${frozenStart}–${frozenEnd}章（共${frozenChapterCount}章）`))
      onClose()
    } catch (cause) {
      if (gone()) return
      const message = displayedErrorMessage(currentInterfaceLocale(), cause)
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'AUTHORITATIVE_CHAPTER_SEQUENCE_INVALID') {
        setGaps([])
        setAuthorityError(message)
      } else {
        setError(message)
      }
    } finally {
      if (isProjectSessionCurrent(projectSession)) setStarting(false)
    }
  }

  const changeArrangement = async (action: ActionName, call: (session: ProjectSessionContext) => Promise<{ success: boolean; error?: string }>) => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session || starting) return null
    setStarting(true)
    setError(null)
    try {
      requireIpcSuccess(await call(session), action)
      return session
    } catch (cause) {
      if (isProjectSessionCurrent(session)) setError(displayedErrorMessage(currentInterfaceLocale(), cause))
      return null
    } finally {
      setStarting(false)
    }
  }

  const saveArrangement = async (finding: PreflightFinding, scope: ExemptionScope) => {
    const saved = await changeArrangement(['保存一致性安排', 'save the consistency arrangement', '一貫性の調整の保存'],
      session => saveFindingExemption(session, finding, scope, text, consistencyPreflight?.exemptions))
    if (saved) {
      globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: saved })
      await handleStart(false)
    }
  }

  const revokeArrangement = async (exemption: ConsistencyExemption) => {
    const revoked = await changeArrangement(['撤销一致性安排', 'revoke the consistency arrangement', '一貫性の調整の取り消し'],
      session => ipc.invokeWithProjectSession(session, 'db:consistency-exemption-revoke', exemption.stableFactKey, exemption.chapterNumber, session.projectPath))
    if (!revoked) return
    globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: revoked })
    setConsistencyPreflight(current => current ? {
      ...current,
      exemptions: current.exemptions.map(item => item === exemption ? { ...item, revoked: true } : item),
    } : null)
  }

  return {
    text, currentProject, chapterCount, setChapterCount, chapterWordsTarget, setChapterWordsTarget, error, setError, waitingFor: processing.waitingFor, starting,
    completionMode, setCompletionMode, confirmingAutoFinalize, setConfirmingAutoFinalize, authorityError, authorityLoading,
    consistencyPreflight, generationModels, selectedGenerationModelId, setGenerationModelId, modelSelectionError,
    normalizedCount, start, end, gaps, handleStart, saveArrangement, revokeArrangement,
  }
}
