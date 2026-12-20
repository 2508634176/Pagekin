import { useEffect, useRef, useState } from 'react'
import type { BlueprintCharacterSyncOperation } from '../../../electron/repositories/blueprint-repository'
import { useProjectStore } from '../../stores/project-store'
import { toast } from '../ui/Toast'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import type { DirectoryGenerationCatalog } from '../../shared/generation-owner-contract'
import { terminalDirectoryProgress } from '../../services/workflows/directory-workflow'
import type { DirectoryWorkflowParams } from '../../services/workflows/directory-workflow'
import {
  DEFAULT_BLUEPRINT_GENERATION_COUNT,
  planBlueprintGenerationCost,
} from '../../services/workflows/blueprint-batch-policy'
import {
  captureProjectSession,
  isProjectSessionCurrent,
} from '../project-session-gate'
import {
  listPendingDirectoryCharacterSyncs,
  retryAllPendingDirectoryCharacterSyncs,
} from '../../services/workflows/directory-character-sync-recovery'
import { readWritableChapters } from '../../services/authoritative-chapter-sequence'
import { ipc } from '../../services/ipc-client'
import { assertPlanningActionRange, DEFAULT_PLANNING_ACTION_CHAPTERS, DEFAULT_PLANNING_TARGET_UNITS, parsePlanningTargetUnits, PLANNING_ACTION_CHAPTER_LIMIT, PLANNING_TARGET_UNITS_LIMIT } from '../../shared/plot-outline-contract'
import { displayedErrorMessage } from '../../i18n/app-errors'
import { pluralEn } from '../../shared/plural-en'

export interface DirectoryConfigProps {
  isOpen: boolean
  onClose: () => void
  existingCount: number
  onConfirm: (params: DirectoryWorkflowParams) => Promise<boolean>
}

function requestedChapterCount(
  params: DirectoryWorkflowParams,
  totalChapters: number,
  authoritativeNextChapter: number,
): number {
  if (params.mode === 'full') {
    return params.count && params.count > 0
      ? Math.min(totalChapters, params.count)
      : totalChapters
  }
  const startChapter = params.startChapter || authoritativeNextChapter
  const remaining = Math.max(0, totalChapters - startChapter + 1)
  return params.count && params.count > 0 ? Math.min(remaining, params.count) : remaining
}

async function readHighestBlueprintChapter(
  projectPath: string,
  projectSession: NonNullable<ReturnType<typeof captureProjectSession>>,
): Promise<number> {
  const blueprints = await ipc.invokeWithProjectSession(
    projectSession,
    'db:blueprint-get-all',
    projectPath,
  )
  return blueprints.reduce(
    (highest, blueprint) => Math.max(highest, blueprint.chapterNumber),
    0,
  )
}


export function useDirectoryConfigForm({ isOpen, onClose, existingCount, onConfirm }: DirectoryConfigProps) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const currentProject = useProjectStore(s => s.currentProject)

  const [rangeMode, setRangeMode] = useState<'front' | 'range' | 'full'>('front')
  const [overwriteMode, setOverwriteMode] = useState<'append' | 'full'>('append')

  const [frontN, setFrontN] = useState<number | ''>(DEFAULT_PLANNING_ACTION_CHAPTERS)
  const [rangeStart, setRangeStart] = useState<number | ''>(existingCount + 1)
  const [rangeEnd, setRangeEnd] = useState<number | ''>(existingCount + DEFAULT_PLANNING_ACTION_CHAPTERS)
  const [targetUnits, setTargetUnits] = useState(String(DEFAULT_PLANNING_TARGET_UNITS))
  const [preferenceLoading, setPreferenceLoading] = useState(true)
  const [pacingGuidance, setPacingGuidance] = useState('')
  const [isConfirming, setIsConfirming] = useState(false)
  const [launchError, setLaunchError] = useState<string | null>(null)
  const [pendingCharacterSyncs, setPendingCharacterSyncs] = useState<BlueprintCharacterSyncOperation[]>([])
  const [isRecoveryLoading, setIsRecoveryLoading] = useState(false)
  const [isRecovering, setIsRecovering] = useState(false)
  const [recoveryError, setRecoveryError] = useState<string | null>(null)
  const [authoritativeNextChapter, setAuthoritativeNextChapter] = useState<number | null>(null)
  const [highestBlueprintChapter, setHighestBlueprintChapter] = useState<number | null>(null)
  const [authorityError, setAuthorityError] = useState<string | null>(null)
  const [authorityLoading, setAuthorityLoading] = useState(false)
  const [directoryCatalog, setDirectoryCatalog] = useState<DirectoryGenerationCatalog>({ progress: [], diagnostics: [] })
  const [progressError, setProgressError] = useState<string | null>(null)
  const [progressSessionKey, setProgressSessionKey] = useState('')
  const rangeDefaultsFor = useRef<string | null>(null)
  useEffect(() => {
    if (!isOpen) return
    let disposed = false
    void ipc.invoke('config:get').then(config => {
      if (!disposed) setTargetUnits(String(parsePlanningTargetUnits(config.blueprintTargetUnits)))
    }).catch(error => {
      if (!disposed) setLaunchError(displayedErrorMessage(currentInterfaceLocale(), error))
    }).finally(() => { if (!disposed) setPreferenceLoading(false) })
    return () => { disposed = true; setPreferenceLoading(true) }
  }, [isOpen])
  useEffect(() => {
    if (!isOpen || !currentProject) return
    const session = captureProjectSession(currentProject)
    if (!session) return
    let disposed = false
    void ipc.invokeWithProjectSession(session, 'generation:list-directory-progress').then(catalog => {
      if (disposed || !isProjectSessionCurrent(session)) return
      setProgressSessionKey(session.projectId + ':' + session.leaseId); setProgressError(null)
      const terminals = catalog.progress.map(item => terminalDirectoryProgress(item, catalog.progress))
      setDirectoryCatalog({ ...catalog, progress: [...new Map(terminals.map(item => [item.operationId, item])).values()] })
    }).catch(error => { if (!disposed && isProjectSessionCurrent(session)) { setDirectoryCatalog({ progress: [], diagnostics: [] }); setProgressSessionKey(session.projectId + ':' + session.leaseId); setProgressError(displayedErrorMessage(currentInterfaceLocale(), error)) } })
    return () => { disposed = true }
  }, [currentProject, isOpen])


  useEffect(() => {
    if (!isOpen || !currentProject) return
    const projectSession = captureProjectSession(currentProject)
    let disposed = false
    const loadPending = async () => {
      setIsRecoveryLoading(true)
      setPendingCharacterSyncs([])
      setRecoveryError(null)
      if (!projectSession) {
        setRecoveryError(text(
          '项目会话已切换，无法读取角色同步待办。',
          'The project session changed, so pending character syncs cannot be loaded.',
          'プロジェクトのセッションが切り替わり、人物の同期待ち項目を読み込めません。',
        ))
        setIsRecoveryLoading(false)
        return
      }
      try {
        const operations = await listPendingDirectoryCharacterSyncs(
          currentProject.path,
          projectSession,
        )
        if (disposed || !isProjectSessionCurrent(projectSession)) return
        setPendingCharacterSyncs(operations)
      } catch (error) {
        if (disposed) return
        setRecoveryError(displayedErrorMessage(currentInterfaceLocale(), error))
      } finally {
        if (!disposed) setIsRecoveryLoading(false)
      }
    }
    void loadPending()
    return () => { disposed = true }
  }, [currentProject, isOpen, text])

  useEffect(() => {
    if (!isOpen || !currentProject) return
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession) return
    let disposed = false
    const loadAuthority = async () => {
      setAuthorityLoading(true)
      try {
        const [nextChapter, highestBlueprint] = await Promise.all([
          readWritableChapters(projectSession, locale).then(chapters => chapters.next),
          readHighestBlueprintChapter(currentProject.path, projectSession),
        ])
        if (disposed || !isProjectSessionCurrent(projectSession)) return
        setAuthoritativeNextChapter(nextChapter)
        setHighestBlueprintChapter(highestBlueprint)
        const appendStart = Math.max(highestBlueprint + 1, nextChapter)
        const defaultsKey = `${projectSession.projectId}:${projectSession.leaseId}:${appendStart}`
        if (rangeDefaultsFor.current !== defaultsKey) {
          rangeDefaultsFor.current = defaultsKey
          setRangeStart(appendStart)
          setRangeEnd(Math.min(currentProject.novelConfig.totalChapters, appendStart + DEFAULT_PLANNING_ACTION_CHAPTERS - 1))
        }
        setAuthorityError(null)
      } catch (cause) {
        if (disposed || !isProjectSessionCurrent(projectSession)) return
        setAuthoritativeNextChapter(null)
        setHighestBlueprintChapter(null)
        setAuthorityError(displayedErrorMessage(currentInterfaceLocale(), cause))
      } finally {
        if (!disposed && isProjectSessionCurrent(projectSession)) setAuthorityLoading(false)
      }
    }
    void loadAuthority()
    return () => { disposed = true }
  }, [currentProject, isOpen, locale])

  const total = currentProject?.novelConfig.totalChapters ?? 0
  const appendStart = Math.max((highestBlueprintChapter ?? 0) + 1, authoritativeNextChapter ?? 1)
  const remaining = Math.max(0, total - appendStart + 1)
  const fullCount = overwriteMode === 'full' ? total : remaining
  const hasPriorAuthority = appendStart > 1
  const isFullAppend = overwriteMode === 'append' && (existingCount > 0 || hasPriorAuthority)
  const fullRangeStart = overwriteMode === 'full' ? 1 : appendStart
  const showFullOption = Boolean(currentProject) && !authorityLoading && fullCount >= 1 && fullCount <= PLANNING_ACTION_CHAPTER_LIMIT
  const effectiveRangeMode = rangeMode === 'full' && !showFullOption ? 'front' : rangeMode

  const changeOverwriteMode = (next: 'append' | 'full') => {
    setOverwriteMode(next)
    const nextFullCount = next === 'full' ? total : remaining
    if (rangeMode === 'full' && (nextFullCount < 1 || nextFullCount > PLANNING_ACTION_CHAPTER_LIMIT)) {
      setRangeMode('front')
    }
  }

  if (!currentProject) return null
  const appendByDefault = isFullAppend
  const selectedRangeStart = Math.min(total, Math.max(appendStart, Number(rangeStart) || appendStart))
  const selectedRangeEnd = Math.min(total, Math.max(selectedRangeStart, Number(rangeEnd) || selectedRangeStart))
  const previewParams: DirectoryWorkflowParams = effectiveRangeMode === 'full'
    ? { mode: isFullAppend ? 'append' : 'full', count: 0 }
    : effectiveRangeMode === 'front'
      ? appendByDefault
        ? {
            mode: 'append',
            startChapter: appendStart,
            count: Math.min(
              remaining,
              Math.max(1, Number(frontN) || DEFAULT_BLUEPRINT_GENERATION_COUNT),
            ),
          }
        : {
            mode: 'full',
            count: Math.min(total, Math.max(1, Number(frontN) || DEFAULT_BLUEPRINT_GENERATION_COUNT)),
          }
      : {
          mode: 'append',
          startChapter: selectedRangeStart,
          count: Math.max(1, selectedRangeEnd - selectedRangeStart + 1),
        }
  const previewCost = planBlueprintGenerationCost(
    requestedChapterCount(previewParams, total, appendStart),
  )
  const rawRequestedCount = effectiveRangeMode === 'front'
    ? (frontN === '' ? null : Number(frontN))
    : effectiveRangeMode === 'range'
      ? (rangeStart === '' || rangeEnd === '' ? null : Number(rangeEnd) - Number(rangeStart) + 1)
      : fullCount
  const exhausted = appendStart > total && (effectiveRangeMode === 'range' || overwriteMode === 'append')
  const hintState: 'loading' | 'exhausted' | 'over-limit' | 'valid' | 'none' = authorityLoading
    ? 'loading'
    : exhausted
      ? 'exhausted'
      : rawRequestedCount !== null && Number.isInteger(rawRequestedCount) && rawRequestedCount > PLANNING_ACTION_CHAPTER_LIMIT
        ? 'over-limit'
        : rawRequestedCount !== null && Number.isInteger(rawRequestedCount) && rawRequestedCount >= 1 && rawRequestedCount <= PLANNING_ACTION_CHAPTER_LIMIT
          ? (previewCost.chapterCount === 0 ? (appendStart > total && overwriteMode === 'append' ? 'exhausted' : 'none') : 'valid')
          : 'none'

  const handleCharacterSyncRecovery = async () => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionCurrent(projectSession)) return
    setIsRecovering(true)
    try {
      await retryAllPendingDirectoryCharacterSyncs(currentProject.path, projectSession, currentInterfaceLocale())
      if (!isProjectSessionCurrent(projectSession)) return
      const remaining = await listPendingDirectoryCharacterSyncs(currentProject.path, projectSession)
      if (!isProjectSessionCurrent(projectSession)) return
      setPendingCharacterSyncs(remaining)
      setRecoveryError(null)
      toast.info(text('角色同步修复完成，无需重新生成蓝图。', 'Character sync repaired without regenerating blueprints.', '人物の同期を修復しました。ブループリントを再生成する必要はありません。'))
    } catch (error) {
      setRecoveryError(displayedErrorMessage(currentInterfaceLocale(), error))
    } finally {
      setIsRecovering(false)
    }
  }

  const handleConfirm = async () => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession) {
      toast.warning(text(
        '项目会话已切换，已取消生成蓝图。',
        'The project session changed, so blueprint generation was cancelled.',
        'プロジェクトのセッションが切り替わったため、ブループリントの生成をキャンセルしました。',
      ))
      return
    }
    let frozenAuthoritativeNext: number
    let frozenHighestBlueprint: number
    try {
      const authority = await Promise.all([
        readWritableChapters(projectSession, locale).then(chapters => chapters.next),
        readHighestBlueprintChapter(currentProject.path, projectSession),
      ])
      frozenAuthoritativeNext = authority[0]
      frozenHighestBlueprint = authority[1]
    } catch (error) {
      if (!isProjectSessionCurrent(projectSession)) return
      setAuthorityError(displayedErrorMessage(currentInterfaceLocale(), error))
      return
    }
    if (!isProjectSessionCurrent(projectSession)) return
    setAuthoritativeNextChapter(frozenAuthoritativeNext)
    setHighestBlueprintChapter(frozenHighestBlueprint)
    setAuthorityError(null)
    const frozenAppendStart = Math.max(frozenHighestBlueprint + 1, frozenAuthoritativeNext)
    const frozenAppendByDefault = overwriteMode === 'append'
      && (existingCount > 0 || frozenAppendStart > 1)
    const frozenFullCount = overwriteMode === 'full' ? total : Math.max(0, total - frozenAppendStart + 1)
    const frozenFullAvailable = frozenFullCount >= 1 && frozenFullCount <= PLANNING_ACTION_CHAPTER_LIMIT

    const start = rangeMode === 'range' ? Number(rangeStart)
      : rangeMode === 'full' ? (overwriteMode === 'full' ? 1 : frozenAppendStart)
        : frozenAppendByDefault ? frozenAppendStart : 1
    const end = rangeMode === 'range' ? Number(rangeEnd)
      : rangeMode === 'full' ? total : Math.min(total, start + Number(frontN) - 1)
    try {
      if (rangeMode === 'front') assertPlanningActionRange({ from: 1, to: Number(frontN) })
      assertPlanningActionRange({ from: start, to: end })
      if (end > total || (rangeMode === 'range' && start < frozenAppendStart)) throw new Error('range')
    } catch {
      if (rangeMode === 'full' && !frozenFullAvailable) setRangeMode('front')
      setLaunchError(frozenAppendStart > total && (start >= frozenAppendStart || rangeMode === 'range')
        ? text('已排到最后一章。要加章，请先到「设定」调大总章数。', 'The last chapter is already planned. To add chapters, raise Total chapters in Setup first.', '最終章まで計画済みです。章を増やすには、先に「作品設定」で総章数を増やしてください。')
        : (rangeMode === 'front' ? Number(frontN) : end - start + 1) > PLANNING_ACTION_CHAPTER_LIMIT
        ? text(`一次最多 ${PLANNING_ACTION_CHAPTER_LIMIT} 章。请改「接着生成」的章数，或填起止章。`, `Generate up to ${PLANNING_ACTION_CHAPTER_LIMIT} ${pluralEn(PLANNING_ACTION_CHAPTER_LIMIT, 'chapter')} at a time. Set a number under Next, or enter a first and last chapter.`, `一度に生成できるのは${PLANNING_ACTION_CHAPTER_LIMIT}章までです。「続きから生成」の章数か、開始章と終了章を指定してください。`)
        : rangeMode === 'range' && start >= 1 && start < frozenAppendStart && end >= start
        ? text(`前 ${frozenAppendStart - 1} 章已有蓝图或定稿，请选第 ${frozenAppendStart}–${total} 章里的。`, `Everything before chapter ${frozenAppendStart} already has a blueprint or final text. Choose within chapters ${frozenAppendStart}–${total}.`, `第${frozenAppendStart - 1}章まではブループリントか定稿があります。第${frozenAppendStart}–${total}章から選んでください。`)
        : rangeMode === 'range' && end > total && end >= start
        ? text(`全书只有 ${total} 章，请选第 ${frozenAppendStart}–${total} 章里的。`, `The book has only ${total} ${pluralEn(total, 'chapter')}. Choose within chapters ${frozenAppendStart}–${total}.`, `作品は全${total}章です。第${frozenAppendStart}–${total}章から選んでください。`)
        : text(`请选连续的 1–${PLANNING_ACTION_CHAPTER_LIMIT} 章。`, `Select 1–${PLANNING_ACTION_CHAPTER_LIMIT} consecutive chapters.`, `連続する1–${PLANNING_ACTION_CHAPTER_LIMIT}章を選んでください。`))
      return
    }
    let target: number
    try { target = parsePlanningTargetUnits(Number(targetUnits)) } catch {
      setLaunchError(text(`每章蓝图目标须为 1–${PLANNING_TARGET_UNITS_LIMIT} 的整数。`, `The blueprint target must be an integer from 1 to ${PLANNING_TARGET_UNITS_LIMIT}.`, `1章あたりのブループリントの目標は1–${PLANNING_TARGET_UNITS_LIMIT}の整数にしてください。`))
      return
    }
    const params: DirectoryWorkflowParams = {
      mode: rangeMode === 'range' || frozenAppendByDefault ? 'append' : 'full',
      startChapter: start,
      count: end - start + 1,
      targetUnits: target,
    }

    if (!isProjectSessionCurrent(projectSession)) return
    setIsConfirming(true)
    try {
      const saved = await ipc.invoke('config:set', { blueprintTargetUnits: target }).then(result => result.success, () => false)
      if (!saved) {
        setLaunchError(text('目标篇幅偏好保存失败。请重试，输入已保留。', 'Could not save the target preference. Your input is retained. Please retry.', '目標の長さの設定を保存できませんでした。入力内容は残っているので、再試行してください。'))
        return
      }
      if (!isProjectSessionCurrent(projectSession)) return
      const started = await onConfirm({ ...params, pacingGuidance: pacingGuidance || undefined })
      setLaunchError(null)
      if (!started) return
      onClose()
      toast.info(text('已提交：正在生成章节蓝图...', 'Submitted: generating chapter blueprints...', '受け付けました。章のブループリントを生成しています。'))
    } catch (error) {
      setLaunchError(displayedErrorMessage(currentInterfaceLocale(), error))
    } finally {
      setIsConfirming(false)
    }
  }

  const continueOperation = async (operationId: string) => {
    const session = captureProjectSession(currentProject)
    if (!session || !isProjectSessionCurrent(session)) return
    setIsConfirming(true)
    try {
      const started = await onConfirm({ mode: 'append', continueDirectoryOperationId: operationId })
      setLaunchError(null)
      if (started) onClose()
    } catch (error) { setLaunchError(displayedErrorMessage(currentInterfaceLocale(), error)) }
    finally { setIsConfirming(false) }
  }

  const progressShown = progressSessionKey === currentProject.id + ':' + currentProject.sessionLease

  return {
    text, currentProject, total, appendStart, remaining, fullCount, fullRangeStart,
    isFullAppend, showFullOption, effectiveRangeMode, hintState, hasPriorAuthority, previewCost,
    rangeMode, setRangeMode, overwriteMode, setOverwriteMode: changeOverwriteMode, frontN, setFrontN, rangeStart, setRangeStart, rangeEnd, setRangeEnd,
    targetUnits, setTargetUnits, preferenceLoading, pacingGuidance, setPacingGuidance,
    isConfirming, launchError, authorityError, authorityLoading,
    pendingCharacterSyncs, isRecoveryLoading, isRecovering, recoveryError,
    progressError: progressShown ? progressError : null,
    diagnostics: progressShown ? directoryCatalog.diagnostics : [],
    progress: progressShown ? directoryCatalog.progress : [],
    handleCharacterSyncRecovery, handleConfirm, continueOperation,
  }
}
