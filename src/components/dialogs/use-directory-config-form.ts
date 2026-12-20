import { useEffect, useRef, useState } from 'react'
import type { BlueprintCharacterSyncOperation } from '../../../electron/repositories/blueprint-repository'
import { useProjectStore } from '../../stores/project-store'
import { toast } from '../ui/Toast'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import type { DirectoryGenerationCatalog } from '../../shared/generation-owner-contract'
import { terminalDirectoryProgress } from '../../services/workflows/directory-workflow'
import type { DirectoryWorkflowParams } from '../../services/workflows/directory-workflow'
import { getBlueprintBatchAdvice } from '../../services/workflows/blueprint-batch-policy'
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

export type DirectoryFullOption =
  | { kind: 'all'; count: number }
  | { kind: 'remaining'; start: number; end: number; count: number }

interface DirectoryAuthorityState {
  sessionKey: string
  nextChapter: number | null
  highestBlueprint: number | null
  error: string | null
}

type DirectoryRangeHint =
  | { kind: 'valid'; chapterCount: number }
  | { kind: 'over-limit' }
  | { kind: 'exhausted' }
  | { kind: 'none' }

function resolveFullOption(input: {
  total: number
  appendStart: number
  overwriteMode: 'append' | 'full'
  existingCount: number
  authorityReady: boolean
}): DirectoryFullOption | null {
  if (!input.authorityReady) return null
  const remaining = Math.max(0, input.total - input.appendStart + 1)
  const isFullAppend = input.overwriteMode === 'append' && (input.existingCount > 0 || input.appendStart > 1)
  const count = input.overwriteMode === 'full' ? input.total : remaining
  if (count < 1 || count > PLANNING_ACTION_CHAPTER_LIMIT) return null
  return isFullAppend && remaining < input.total
    ? { kind: 'remaining', start: input.appendStart, end: input.total, count }
    : { kind: 'all', count: input.total }
}

function evaluateDirectoryRange(input: {
  mode: 'front' | 'range' | 'full'
  overwriteMode: 'append' | 'full'
  existingCount: number
  total: number
  appendStart: number
  frontN: number | ''
  rangeStart: number | ''
  rangeEnd: number | ''
  fullOption: DirectoryFullOption | null
  authorityReady: boolean
}): DirectoryRangeHint {
  if (!input.authorityReady) return { kind: 'none' }
  const remaining = Math.max(0, input.total - input.appendStart + 1)
  const isAppend = input.overwriteMode === 'append' && (input.existingCount > 0 || input.appendStart > 1)

  if (input.mode === 'full') {
    return input.fullOption
      ? { kind: 'valid', chapterCount: input.fullOption.count }
      : { kind: 'none' }
  }

  if (input.mode === 'front') {
    if (input.appendStart > input.total && input.overwriteMode === 'append') {
      return { kind: 'exhausted' }
    }
    const rawCount = input.frontN === '' ? Number.NaN : Number(input.frontN)
    if (Number.isFinite(rawCount) && rawCount > PLANNING_ACTION_CHAPTER_LIMIT) {
      return { kind: 'over-limit' }
    }
    if (!Number.isInteger(rawCount) || rawCount < 1) {
      return { kind: 'none' }
    }
    const chapterCount = isAppend
      ? Math.min(remaining, rawCount)
      : Math.min(input.total, rawCount)
    return chapterCount > 0 ? { kind: 'valid', chapterCount } : { kind: 'none' }
  }

  if (input.appendStart > input.total) {
    return { kind: 'exhausted' }
  }
  const rawStart = input.rangeStart === '' ? Number.NaN : Number(input.rangeStart)
  const rawEnd = input.rangeEnd === '' ? Number.NaN : Number(input.rangeEnd)
  if (
    Number.isFinite(rawStart)
    && Number.isFinite(rawEnd)
    && rawEnd >= rawStart
    && rawEnd - rawStart + 1 > PLANNING_ACTION_CHAPTER_LIMIT
  ) {
    return { kind: 'over-limit' }
  }
  if (
    !Number.isInteger(rawStart)
    || !Number.isInteger(rawEnd)
    || rawStart < input.appendStart
    || rawEnd > input.total
    || rawEnd < rawStart
  ) {
    return { kind: 'none' }
  }
  return { kind: 'valid', chapterCount: rawEnd - rawStart + 1 }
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
  const [authorityState, setAuthorityState] = useState<DirectoryAuthorityState | null>(null)
  const [directoryCatalog, setDirectoryCatalog] = useState<DirectoryGenerationCatalog>({ progress: [], diagnostics: [] })
  const [progressError, setProgressError] = useState<string | null>(null)
  const [progressSessionKey, setProgressSessionKey] = useState('')
  const rangeDefaultsFor = useRef<string | null>(null)
  const overwriteModeRef = useRef<'append' | 'full'>('append')
  const existingCountRef = useRef(existingCount)
  const confirmingLaunchRef = useRef(false)
  const activeProjectKey = currentProject ? `${currentProject.id}:${currentProject.sessionLease}` : ''

  useEffect(() => {
    overwriteModeRef.current = overwriteMode
  }, [overwriteMode])

  useEffect(() => {
    existingCountRef.current = existingCount
  }, [existingCount])

  useEffect(() => {
    if (!activeProjectKey) return
    return () => {
      confirmingLaunchRef.current = false
      setRangeMode('front')
    }
  }, [activeProjectKey])

  useEffect(() => {
    if (!isOpen || !activeProjectKey) return
    return () => {
      setAuthorityState(null)
      if (!confirmingLaunchRef.current) setRangeMode('front')
    }
  }, [activeProjectKey, isOpen])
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
    const sessionKey = `${projectSession.projectId}:${projectSession.leaseId}`
    let disposed = false
    const loadAuthority = async () => {
      try {
        const [nextChapter, highestBlueprint] = await Promise.all([
          readWritableChapters(projectSession, locale).then(chapters => chapters.next),
          readHighestBlueprintChapter(currentProject.path, projectSession),
        ])
        if (disposed || !isProjectSessionCurrent(projectSession)) return
        const nextAppendStart = Math.max(highestBlueprint + 1, nextChapter)
        const defaultsKey = `${sessionKey}:${nextAppendStart}`
        if (rangeDefaultsFor.current !== defaultsKey) {
          rangeDefaultsFor.current = defaultsKey
          setRangeStart(nextAppendStart)
          setRangeEnd(Math.min(currentProject.novelConfig.totalChapters, nextAppendStart + DEFAULT_PLANNING_ACTION_CHAPTERS - 1))
        }
        const refreshedFullOption = resolveFullOption({
          total: currentProject.novelConfig.totalChapters,
          appendStart: nextAppendStart,
          overwriteMode: overwriteModeRef.current,
          existingCount: existingCountRef.current,
          authorityReady: true,
        })
        if (!refreshedFullOption) setRangeMode(prev => prev === 'full' ? 'front' : prev)
        setAuthorityState({ sessionKey, nextChapter, highestBlueprint, error: null })
      } catch (cause) {
        if (disposed || !isProjectSessionCurrent(projectSession)) return
        setRangeMode(prev => prev === 'full' ? 'front' : prev)
        setAuthorityState({
          sessionKey,
          nextChapter: null,
          highestBlueprint: null,
          error: displayedErrorMessage(currentInterfaceLocale(), cause),
        })
      }
    }
    void loadAuthority()
    return () => { disposed = true }
  }, [currentProject, isOpen, locale])

  if (!currentProject) return null

  const authorityMatchesSession = isOpen && authorityState?.sessionKey === activeProjectKey
  const authorityLoading = isOpen && !authorityMatchesSession
  const authoritativeNextChapter = authorityMatchesSession ? authorityState?.nextChapter ?? null : null
  const highestBlueprintChapter = authorityMatchesSession ? authorityState?.highestBlueprint ?? null : null
  const authorityError = authorityMatchesSession ? authorityState?.error ?? null : null
  const authorityReady = authorityMatchesSession && authorityError === null

  const total = currentProject.novelConfig.totalChapters
  const appendStart = Math.max((highestBlueprintChapter ?? 0) + 1, authoritativeNextChapter ?? 1)
  const hasPriorAuthority = appendStart > 1
  const fullOption = resolveFullOption({
    total,
    appendStart,
    overwriteMode,
    existingCount,
    authorityReady,
  })
  const effectiveRangeMode = rangeMode === 'full' && fullOption === null ? 'front' : rangeMode

  const changeOverwriteMode = (next: 'append' | 'full') => {
    overwriteModeRef.current = next
    setOverwriteMode(next)
    const nextFullOption = resolveFullOption({
      total,
      appendStart,
      overwriteMode: next,
      existingCount,
      authorityReady,
    })
    if (rangeMode === 'full' && nextFullOption === null) {
      setRangeMode('front')
    }
  }

  const overLimitMessage = text(
    `一次最多 ${PLANNING_ACTION_CHAPTER_LIMIT} 章。请改「接着生成」的章数，或填起止章。`,
    `Generate up to ${PLANNING_ACTION_CHAPTER_LIMIT} ${pluralEn(PLANNING_ACTION_CHAPTER_LIMIT, 'chapter')} at a time. Set a number under Next, or enter a first and last chapter.`,
    `一度に生成できるのは${PLANNING_ACTION_CHAPTER_LIMIT}章までです。「続きから生成」の章数か、開始章と終了章を指定してください。`,
  )
  const exhaustedMessage = (context: 'hint' | 'submit', mode: 'front' | 'range' | 'full') => {
    if (context === 'submit') {
      return text(
        '已排到最后一章。要加章，请先到「设定」调大总章数。',
        'The last chapter is already planned. To add chapters, raise Total chapters in Setup first.',
        '最終章まで計画済みです。章を増やすには、先に「作品設定」で総章数を増やしてください。',
      )
    }
    if (mode === 'range') {
      return overwriteMode === 'full'
        ? text(
            '已排到最后一章。要重生成请先选「接着生成」，当前已为「覆盖」；要加章请先到「设定」调大总章数。',
            'The last chapter is already planned. To regenerate, select Next first (Overwrite is already selected); to add chapters, raise Total chapters in Setup first.',
            '最終章まで計画済みです。再生成するには先に「続きから生成」を選んでください（現在は「上書き」です）。章を増やすには、先に「作品設定」で総章数を増やしてください。',
          )
        : text(
            '已排到最后一章。要重生成请先选「接着生成」，再切换为「覆盖」；要加章请先到「设定」调大总章数。',
            'The last chapter is already planned. To regenerate, select Next first and switch to Overwrite; to add chapters, raise Total chapters in Setup first.',
            '最終章まで計画済みです。再生成するには先に「続きから生成」を選んでから「上書き」に切り替えてください。章を増やすには、先に「作品設定」で総章数を増やしてください。',
          )
    }
    return text(
      '已排到最后一章。要重生成请切换为「覆盖」，要加章请先到「设定」调大总章数。',
      'The last chapter is already planned. Switch to Overwrite to regenerate, or raise Total chapters in Setup to add chapters.',
      '最終章まで計画済みです。再生成するには「上書き」に切り替え、章を増やすには「作品設定」で総章数を増やしてください。',
    )
  }

  const rangeHint = evaluateDirectoryRange({
    mode: effectiveRangeMode,
    overwriteMode,
    existingCount,
    total,
    appendStart,
    frontN,
    rangeStart,
    rangeEnd,
    fullOption,
    authorityReady,
  })
  const hintText = rangeHint.kind === 'valid'
    ? text(
        getBlueprintBatchAdvice('zh-CN', rangeHint.chapterCount),
        getBlueprintBatchAdvice('en-US', rangeHint.chapterCount),
        getBlueprintBatchAdvice('ja-JP', rangeHint.chapterCount),
      )
    : rangeHint.kind === 'over-limit'
      ? overLimitMessage
      : rangeHint.kind === 'exhausted'
        ? exhaustedMessage('hint', effectiveRangeMode)
        : ''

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
    const submitRangeMode = effectiveRangeMode
    if (rangeMode === 'full' && fullOption === null) {
      setRangeMode('front')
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
      setRangeMode(prev => prev === 'full' ? 'front' : prev)
      setAuthorityState({
        sessionKey: activeProjectKey,
        nextChapter: null,
        highestBlueprint: null,
        error: displayedErrorMessage(currentInterfaceLocale(), error),
      })
      return
    }
    if (!isProjectSessionCurrent(projectSession)) return
    setAuthorityState({
      sessionKey: activeProjectKey,
      nextChapter: frozenAuthoritativeNext,
      highestBlueprint: frozenHighestBlueprint,
      error: null,
    })
    const frozenAppendStart = Math.max(frozenHighestBlueprint + 1, frozenAuthoritativeNext)
    const frozenAppendByDefault = overwriteMode === 'append'
      && (existingCount > 0 || frozenAppendStart > 1)
    const frozenFullOption = resolveFullOption({
      total,
      appendStart: frozenAppendStart,
      overwriteMode,
      existingCount,
      authorityReady: true,
    })

    const start = submitRangeMode === 'range' ? Number(rangeStart)
      : submitRangeMode === 'full' ? (overwriteMode === 'full' ? 1 : frozenAppendStart)
        : frozenAppendByDefault ? frozenAppendStart : 1
    const end = submitRangeMode === 'range' ? Number(rangeEnd)
      : submitRangeMode === 'full' ? total : Math.min(total, start + Number(frontN) - 1)
    try {
      if (submitRangeMode === 'front') assertPlanningActionRange({ from: 1, to: Number(frontN) })
      assertPlanningActionRange({ from: start, to: end })
      if (end > total || (submitRangeMode === 'range' && start < frozenAppendStart)) throw new Error('range')
    } catch {
      if (submitRangeMode === 'full' && frozenFullOption === null) setRangeMode('front')
      setLaunchError(frozenAppendStart > total && (start >= frozenAppendStart || submitRangeMode === 'range')
        ? exhaustedMessage('submit', submitRangeMode)
        : (submitRangeMode === 'front' ? Number(frontN) : end - start + 1) > PLANNING_ACTION_CHAPTER_LIMIT
        ? overLimitMessage
        : submitRangeMode === 'range' && start >= 1 && start < frozenAppendStart && end >= start
        ? text(`前 ${frozenAppendStart - 1} 章已有蓝图或定稿，请选第 ${frozenAppendStart}–${total} 章里的。`, `Everything before chapter ${frozenAppendStart} already has a blueprint or final text. Choose within chapters ${frozenAppendStart}–${total}.`, `第${frozenAppendStart - 1}章まではブループリントか定稿があります。第${frozenAppendStart}–${total}章から選んでください。`)
        : submitRangeMode === 'range' && end > total && end >= start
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
      mode: submitRangeMode === 'range' || frozenAppendByDefault ? 'append' : 'full',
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
      confirmingLaunchRef.current = true
      const started = await onConfirm({ ...params, pacingGuidance: pacingGuidance || undefined })
      setLaunchError(null)
      if (!started) return
      setRangeMode('front')
      onClose()
      toast.info(text('已提交：正在生成章节蓝图...', 'Submitted: generating chapter blueprints...', '受け付けました。章のブループリントを生成しています。'))
    } catch (error) {
      setLaunchError(displayedErrorMessage(currentInterfaceLocale(), error))
    } finally {
      confirmingLaunchRef.current = false
      setIsConfirming(false)
    }
  }

  const continueOperation = async (operationId: string) => {
    const session = captureProjectSession(currentProject)
    if (!session || !isProjectSessionCurrent(session)) return
    setIsConfirming(true)
    try {
      confirmingLaunchRef.current = true
      const started = await onConfirm({ mode: 'append', continueDirectoryOperationId: operationId })
      setLaunchError(null)
      if (started) {
        setRangeMode('front')
        onClose()
      }
    } catch (error) { setLaunchError(displayedErrorMessage(currentInterfaceLocale(), error)) }
    finally {
      confirmingLaunchRef.current = false
      setIsConfirming(false)
    }
  }

  const progressShown = progressSessionKey === currentProject.id + ':' + currentProject.sessionLease

  return {
    text, currentProject, total, appendStart, hasPriorAuthority,
    fullOption, effectiveRangeMode, hintText,
    setRangeMode, overwriteMode, setOverwriteMode: changeOverwriteMode,
    frontN, setFrontN, rangeStart, setRangeStart, rangeEnd, setRangeEnd,
    targetUnits, setTargetUnits, preferenceLoading, pacingGuidance, setPacingGuidance,
    isConfirming, launchError, authorityError, authorityLoading,
    pendingCharacterSyncs, isRecoveryLoading, isRecovering, recoveryError,
    progressError: progressShown ? progressError : null,
    diagnostics: progressShown ? directoryCatalog.diagnostics : [],
    progress: progressShown ? directoryCatalog.progress : [],
    handleCharacterSyncRecovery, handleConfirm, continueOperation,
  }
}
