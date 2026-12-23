import { useCallback, useEffect, useRef, useState } from 'react'
import type { DraftMeta } from '../../../../electron/repositories/draft-repository'
import { reopenFinalizedChapter } from '../../../services/chapter-reopen'
import { ipc } from '../../../services/ipc-client'
import { isOpenReopenDraft } from '../../../shared/chapter-reopen'
import { countDraftUnits } from '../../../shared/draft-units'
import type { DraftStatus } from '../../../shared/draft-status'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { resultFailure, authorErrorOr, catalogNote } from '../../../i18n/app-errors'
import { draftWriteFailure } from '../../../services/draft-write-failure'
import { note } from '../../../shared/failure'
import { useProjectStore } from '../../../stores/project-store'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../../shared/project-session-context'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'

export type VersionKind = 'draft' | 'refined' | 'final' | 'superseded'

const VERSION_KIND: Record<DraftStatus, VersionKind> = {
  draft: 'draft',
  reviewed: 'draft',
  archived: 'draft',
  revised: 'refined',
  finalized: 'final',
  superseded: 'superseded',
}

export interface VersionRecord {
  id: number
  version: number
  type: VersionKind
  word_count: number
  created_at: string
  dependencies_stale: boolean
}

export interface VersionChapter {
  number: number
  title: string
}

export interface VersionComparison {
  older: string
  current: string | null
  openReopenDraftId: number | null
  openReopenMatchesSelected: boolean | null
}

export function findOpenReopenDraft(drafts: readonly DraftMeta[]): DraftMeta | null {
  return [...drafts]
    .sort((left, right) => right.version - left.version || right.id - left.id)
    .find(isOpenReopenDraft) ?? null
}

const NO_VERSIONS: VersionRecord[] = []

export interface LoadedVersionResult {
  versions: VersionRecord[]
  openReopenDraft: DraftMeta | null
}

type LoadedVersions = { chapter: number; session: ProjectSessionContext | null }
  & ({ ok: true; versions: VersionRecord[]; openReopenDraft: DraftMeta | null } | { ok: false })

export function useVersionHistory(projectKey: string) {
  const currentProject = useProjectStore(s => s.currentProject)
  const text = useLocaleStore(s => s.text)
  const [chapters, setChapters] = useState<VersionChapter[]>([])
  const [selectedChapter, setSelectedChapter] = useState<number | null>(null)
  const selectedChapterRef = useRef<number | null>(null)
  const [loaded, setLoaded] = useState<LoadedVersions | null>(null)
  const versionReads = useRef(new LatestRequestGate())
  const [loading, setLoading] = useState(true)

  const selectChapter = useCallback((chapterNumber: number | null) => {
    selectedChapterRef.current = chapterNumber
    setSelectedChapter(chapterNumber)
  }, [])

  const loadChapters = useCallback(async () => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    setLoading(true)
    try {
      const blueprints = await ipc.invokeWithProjectSession(projectSession, 'db:blueprint-get-all', projectSession.projectPath)
      if (!isProjectSessionCurrent(projectSession)) return
      setChapters(blueprints.map(blueprint => ({
        number: blueprint.chapterNumber,
        title: blueprint.title || text(`第 ${blueprint.chapterNumber} 章`, `Chapter ${blueprint.chapterNumber}`, `第${blueprint.chapterNumber}章`),
      })))
    } catch {
      if (isProjectSessionCurrent(projectSession)) setChapters([])
    } finally {
      if (isProjectSessionCurrent(projectSession)) setLoading(false)
    }
  }, [currentProject, projectKey, text])

  useEffect(() => {
    let mounted = true
    Promise.resolve().then(() => { if (mounted) void loadChapters() })
    return () => { mounted = false }
  }, [loadChapters])

  const loadVersions = useCallback(async (
    chapterNumber: number,
    canCommit: () => boolean = () => true,
  ): Promise<LoadedVersionResult | null> => {
    const project = useProjectStore.getState().currentProject
    const projectSession = captureProjectSession(project)
    if (selectedChapterRef.current !== chapterNumber) return null
    const request = versionReads.current.begin()
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) {
      if (!canCommit()) return null
      setLoaded({ chapter: chapterNumber, session: projectSessionContextFromProject(project), ok: true, versions: [], openReopenDraft: null })
      return { versions: [], openReopenDraft: null }
    }
    const latest = () => versionReads.current.isLatest(request)
      && selectedChapterRef.current === chapterNumber
      && isProjectSessionCurrent(projectSession)
      && canCommit()
    try {
      const drafts = await ipc.invokeWithProjectSession(projectSession, 'db:draft-list', chapterNumber, projectSession.projectPath)
      if (!latest()) return null
      const openReopenDraft = findOpenReopenDraft(drafts)
      const loaded: VersionRecord[] = drafts.map(draft => ({
        id: draft.id,
        version: draft.version,
        type: VERSION_KIND[draft.status],
        word_count: draft.wordCount || 0,
        created_at: draft.createdAt,
        dependencies_stale: draft.dependenciesStale,
      }))
      setLoaded({ chapter: chapterNumber, session: projectSession, ok: true, versions: loaded, openReopenDraft })
      return { versions: loaded, openReopenDraft }
    } catch {
      if (!latest()) return null
      setLoaded({ chapter: chapterNumber, session: projectSession, ok: false })
      return null
    }
  }, [projectKey])

  const sessionLease = currentProject?.sessionLease
  useEffect(() => {
    if (selectedChapter === null) return
    let mounted = true
    Promise.resolve().then(() => { if (mounted) void loadVersions(selectedChapter) })
    return () => { mounted = false }
  }, [loadVersions, selectedChapter, sessionLease])

  const reloadVersions = useCallback(async (): Promise<LoadedVersionResult | null> => {
    if (selectedChapter === null || selectedChapterRef.current !== selectedChapter) return null
    setLoaded(null)
    return loadVersions(selectedChapter)
  }, [loadVersions, selectedChapter])

  const readComparison = useCallback(async (
    versionId: number,
    openReopenDraftId: number | null = null,
  ): Promise<VersionComparison | 'missing' | null> => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey) || selectedChapter === null) return null
    const older = (await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', versionId, projectSession.projectPath))?.content
    if (!isProjectSessionCurrent(projectSession)) return null
    if (older === undefined) return 'missing'
    const latest = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-latest', selectedChapter, projectSession.projectPath)
    if (!isProjectSessionCurrent(projectSession)) return null
    let current: string | null = null
    if (latest?.id !== undefined) {
      if (latest.id === versionId) current = older
      else {
        const full = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', latest.id, projectSession.projectPath)
        if (!isProjectSessionCurrent(projectSession)) return null
        current = full ? full.content : null
      }
    }
    let openReopenMatchesSelected: boolean | null = null
    if (openReopenDraftId !== null) {
      if (openReopenDraftId === versionId) {
        openReopenMatchesSelected = true
      } else if (latest?.id === openReopenDraftId) {
        openReopenMatchesSelected = current === null ? null : current === older
      } else {
        const reopenFull = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', openReopenDraftId, projectSession.projectPath)
        if (!isProjectSessionCurrent(projectSession)) return null
        openReopenMatchesSelected = reopenFull ? reopenFull.content === older : null
      }
    }
    return {
      older,
      current,
      openReopenDraftId: openReopenMatchesSelected === null ? null : openReopenDraftId,
      openReopenMatchesSelected,
    }
  }, [projectKey, selectedChapter])

  const createRollbackDraft = useCallback(async (
    versionId: number,
    finalized: boolean,
    canRefreshVersions: () => boolean = () => true,
  ): Promise<{ version: number | null; created: boolean } | null> => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey) || selectedChapter === null) return null
    if (finalized) {
      const reopened = await reopenFinalizedChapter(projectSession, { chapterNumber: selectedChapter, initialDraftId: versionId })
      if (!reopened.success) throw authorErrorOr(currentInterfaceLocale(), resultFailure(reopened), catalogNote('error.unregisteredCode'))
      if (!isProjectSessionCurrent(projectSession)) return null
      if (selectedChapterRef.current === selectedChapter && canRefreshVersions()) {
        await loadVersions(selectedChapter, canRefreshVersions)
      }
      return { version: reopened.version, created: reopened.created }
    }
    const content = (await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', versionId, projectSession.projectPath))?.content
    if (!isProjectSessionCurrent(projectSession) || content === undefined) return null
    const nextVersion = await ipc.invokeWithProjectSession(projectSession, 'db:draft-next-version', selectedChapter, projectSession.projectPath)
    if (!isProjectSessionCurrent(projectSession)) return null
    const created = await ipc.invokeWithProjectSession(projectSession, 'db:draft-create', {
      chapterNumber: selectedChapter,
      version: nextVersion,
      source: 'rewrite',
      content,
      wordCount: countDraftUnits(content),
    }, projectSession.projectPath)
    if (!created.success) throw authorErrorOr(currentInterfaceLocale(), draftWriteFailure(created), note('没有新建回滚草稿', 'the rollback draft was not created', '巻き戻し用の草稿は作成されませんでした。'))
    if (!isProjectSessionCurrent(projectSession)) return null
    const refreshed = selectedChapterRef.current === selectedChapter && canRefreshVersions()
      ? await loadVersions(selectedChapter, canRefreshVersions)
      : null
    return { version: refreshed?.versions.find(version => version.id === created.id)?.version ?? null, created: true }
  }, [loadVersions, projectKey, selectedChapter])

  const currentSession = projectSessionContextFromProject(currentProject)
  const loadedThisSession = loaded !== null && (loaded.session === null
    ? currentSession === null
    : sameProjectSessionContext(loaded.session, currentSession))
  const versionsLoading = selectedChapter !== null && (loaded?.chapter !== selectedChapter || !loadedThisSession)
  const versionsFailed = !versionsLoading && loaded?.ok === false
  const versions = !versionsLoading && loaded?.ok ? loaded.versions : NO_VERSIONS
  const openReopenDraft = !versionsLoading && loaded?.ok ? loaded.openReopenDraft : null
  return {
    chapters, loading, selectedChapter, selectChapter, versions, openReopenDraft, versionsLoading, versionsFailed, reloadVersions,
    readComparison, createRollbackDraft,
  }
}
