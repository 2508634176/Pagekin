import { useCallback, useEffect, useRef, useState } from 'react'
import { appErrorMessage, failureText, resultFailure, titledFailure } from '../../../i18n/app-errors'
import { ipc } from '../../../services/ipc-client'
import {
  planningImportConflicts,
  selectPlanningMaterials,
  unwrapKnowledgeValue,
  type KBDocument, type KBStatsData, type SearchResult, type VectorRebuildStatus,
} from '../../../services/knowledge-service'
import {
  createPlanningMaterialCharacterExtractionWorkflow,
  createPlanningMaterialWorkflow,
} from '../../../services/workflows/planning-material-workflow'
import { globalEventBus } from '../../../shared/event-bus'
import type { ModelProfile, ProjectSessionContext } from '../../../shared/ipc-channels'
import { ignoreFailure } from '../../../shared/ignore-failure'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import type { PlanningImportConflict, PlanningReplacement, SameNameChoice } from '../../../shared/planning-import'
import { sameProjectPathKey, sameProjectSessionContext } from '../../../shared/project-session-context'
import { knowledgeDraftDirty, type KnowledgeDraft } from '../../../stores/editor-store'
import { useLLMStore } from '../../../stores/llm-store'
import { routeModelId } from '../../../services/model-routing'
import { showKnowledgeRebuild, useKnowledgeRebuild } from '../../../stores/knowledge-rebuild-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore, workflowResourceConflictMessage, workflowResourceKey } from '../../../stores/workflow-store'
import { captureProjectSession, isProjectSessionCurrent } from '../../project-session-gate'
import { toast } from '../../ui/Toast'
import { markUsed } from '../../usage-stats/usage-stats-store'
import { pluralEn } from '../../../shared/plural-en'
import { note, type AuthorNote, type Failure } from '../../../shared/failure'

const EMPTY_STATS: KBStatsData = { documentCount: 0, totalChunks: 0, vectorDimension: 0 }
export const EMPTY_DRAFT: KnowledgeDraft = { docId: null, copy: null, content: '' }

function knowledgeFailureMessage(result: { error?: string; errorCode?: string; failure?: Failure }, summary: AuthorNote): string {
  return failureText(currentInterfaceLocale(), titledFailure(summary, resultFailure(result)))
}

export type KnowledgeDraftSlot = readonly [KnowledgeDraft, (next: KnowledgeDraft) => void, () => KnowledgeDraft]

export function useKnowledgeIndex() {
  const text = useLocaleStore(s => s.text)
  const [status, setStatus] = useState<VectorRebuildStatus | null>(null)
  const [statusError, setStatusError] = useState('')
  const [backfilling, setBackfilling] = useState(false)
  const statusReads = useRef(new LatestRequestGate())

  const loadStatus = useCallback(async () => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession) return
    const request = statusReads.current.begin()
    const latest = () => statusReads.current.isLatest(request) && isProjectSessionCurrent(projectSession)
    try {
      const result = await ipc.invokeWithProjectSession(projectSession, 'kb:get-vector-rebuild-status', projectSession.projectPath)
      if (!latest()) return
      const next = unwrapKnowledgeValue(result)
      setStatus(next)
      showKnowledgeRebuild(next.rebuilding ?? { projectPath: projectSession.projectPath, ended: true })
      setStatusError('')
    } catch (error) {
      if (latest()) setStatusError(appErrorMessage(currentInterfaceLocale(), error))
    }
  }, [])

  const projectPath = useProjectStore(s => s.currentProject?.path)
  const sessionLease = useProjectStore(s => s.currentProject?.sessionLease)
  const models = useLLMStore(s => s.models)
  const embeddingModelId = useLLMStore(s => s.defaultEmbeddingModelId)
  const rebuilding = useKnowledgeRebuild()
  const rebuildRunning = rebuilding !== undefined
  useEffect(() => {
    Promise.resolve().then(() => loadStatus())
  }, [loadStatus, projectPath, sessionLease, models, embeddingModelId, rebuildRunning])

  const backfill = useCallback(async () => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession) return
    const expectedProjectPath = projectSession.projectPath
    setBackfilling(true)
    try {
      const result = await ipc.invokeWithProjectSession(projectSession, 'kb:backfill-vectors', expectedProjectPath)
      if (!isProjectSessionCurrent(projectSession)) return
      if (result.stopped) {
        toast.info(text('已停下，以后可以在检索模型设置里继续。', 'Stopped. Continue later in the retrieval model settings.', '停止しました。検索モデルの設定から続きを再開できます。'))
      } else if (result.success) {
        toast.success(result.processed === 0
          ? text('检查完成，当前检索模型不需要重建', 'Check complete. The current retrieval model needs no rebuild.', '確認が完了しました。現在の検索モデルではインデックスの再構築は不要です。')
          : text(`检索已重建：处理了 ${result.processed} 段资料`, `Search rebuilt: ${result.processed} ${pluralEn(result.processed, 'passage')} processed`, `検索インデックスを再構築しました。資料の${result.processed}件を処理しました。`))
      } else {
        toast.error(knowledgeFailureMessage(result, note('重建检索失败', 'Could not rebuild search.', '検索を再構築できませんでした。')))
      }
    } catch (error) {
      if (!isProjectSessionCurrent(projectSession)) return
      toast.error(appErrorMessage(currentInterfaceLocale(), error))
    } finally {
      if (isProjectSessionCurrent(projectSession)) {
        setBackfilling(false)
        globalEventBus.emit('REFRESH_RESOURCE', { resources: ['all'], projectPath: expectedProjectPath, projectSession })
      }
    }
  }, [text])

  const reset = useCallback(() => {
    setStatus(null)
    setStatusError('')
    setBackfilling(false)
  }, [])

  return { status, statusError, backfilling, rebuilding, loadStatus, backfill, reset }
}

export function useKnowledgeBase(draftSlot?: KnowledgeDraftSlot) {
  const projectPath = useProjectStore(s => s.currentProject?.path)
  const sessionLease = useProjectStore(s => s.currentProject?.sessionLease)
  const text = useLocaleStore(s => s.text)
  const index = useKnowledgeIndex()
  const { loadStatus, reset: resetIndex } = index
  const [documents, setDocuments] = useState<KBDocument[]>([])
  const [staleDocIds, setStaleDocIds] = useState<readonly string[]>([])
  const listReads = useRef(new LatestRequestGate())
  const [documentsLoaded, setDocumentsLoaded] = useState(false)
  const [stats, setStats] = useState<KBStatsData>(EMPTY_STATS)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [searchedQuery, setSearchedQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const searchReads = useRef(new LatestRequestGate())
  const submittedQuery = useRef('')
  const resetResults = useCallback(() => {
    setSearchResults([])
    setSearchedQuery('')
  }, [])
  const clearResults = useCallback(() => {
    searchReads.current.begin()
    submittedQuery.current = ''
    setSearching(false)
    resetResults()
  }, [resetResults])
  const [topK, setTopK] = useState(10)
  const [clearing, setClearing] = useState(false)
  const [importing, setImporting] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [localDraft, setLocalDraft] = useState<KnowledgeDraft>(EMPTY_DRAFT)
  const localDraftRef = useRef(localDraft)
  const writeLocalDraft = useCallback((next: KnowledgeDraft) => { localDraftRef.current = next; setLocalDraft(next) }, [])
  const readLocalDraft = useCallback(() => localDraftRef.current, [])
  const draft = draftSlot ? draftSlot[0] : localDraft
  const setDraft = draftSlot ? draftSlot[1] : writeLocalDraft
  const readDraft = draftSlot ? draftSlot[2] : readLocalDraft
  const openedSession = useRef<string | null>(null)
  const restoredDraft = useRef<KnowledgeDraft | null>(draft)
  const selectedDocId = draft.docId
  const documentCopy = draft.copy
  const draftContent = draft.content
  const beingReplaced = useWorkflowStore(s => selectedDocId !== null && s.activeRuns.some(run =>
    sameProjectPathKey(run.projectPath, projectPath) && run.resourceKeys?.includes(workflowResourceKey('knowledge-document', selectedDocId))))
  const documentBusy = Boolean(draft.busy) || beingReplaced

  const replaceDraft = (expected: KnowledgeDraft, next: KnowledgeDraft) => {
    if (readDraft() === expected) setDraft(next)
  }

  const loadData = useCallback(async () => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession) return
    const expectedProjectPath = projectSession.projectPath
    const read = listReads.current.begin()
    try {
      const [documentsResult, statsResult] = await Promise.all([
        ipc.invokeWithProjectSession(projectSession, 'kb:list-documents', expectedProjectPath),
        ipc.invokeWithProjectSession(projectSession, 'kb:stats', expectedProjectPath),
      ])
      if (!isProjectSessionCurrent(projectSession)) return
      setDocuments(unwrapKnowledgeValue(documentsResult))
      setStats(unwrapKnowledgeValue(statsResult))
      setLoadError('')
      void ignoreFailure('Could not read which materials search has not caught up with; the list shows no marks', async () => {
        const stale = unwrapKnowledgeValue(await ipc.invokeWithProjectSession(projectSession, 'kb:list-stale-documents', expectedProjectPath))
        if (listReads.current.isLatest(read) && isProjectSessionCurrent(projectSession)) setStaleDocIds(stale)
      })
    } catch (error) {
      if (!isProjectSessionCurrent(projectSession)) return
      setLoadError(appErrorMessage(currentInterfaceLocale(), error))
    }
    setDocumentsLoaded(true)
  }, [])

  const openDocument = async (docId: string, reload = false) => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session) return
    if (!reload && docId === readDraft().docId) return
    const loading: KnowledgeDraft = { docId, copy: null, content: '' }
    setDraft(loading)
    try {
      const result = unwrapKnowledgeValue(await ipc.invokeWithProjectSession(session, 'kb:read-document-copy', docId, session.projectPath))
      if (isProjectSessionCurrent(session)) replaceDraft(loading, { docId, copy: result, content: result.content ?? '' })
    } catch (error) {
      if (!isProjectSessionCurrent(session) || readDraft() !== loading) return
      setDraft(EMPTY_DRAFT)
      toast.error(appErrorMessage(currentInterfaceLocale(), error))
    }
  }
  const openDocumentRef = useRef(openDocument)
  useEffect(() => { openDocumentRef.current = openDocument })

  useEffect(() => {
    if (!projectPath || !sessionLease) return
    const sessionKey = JSON.stringify([projectPath, sessionLease])
    const switched = openedSession.current !== null && openedSession.current !== sessionKey
    openedSession.current = sessionKey
    let mounted = true
    Promise.resolve().then(() => {
      if (!mounted) return
      if (switched) {
        setDocuments([])
        setStaleDocIds([])
        setDocumentsLoaded(false)
        setStats(EMPTY_STATS)
        clearResults()
        setDraft(EMPTY_DRAFT)
        resetIndex()
        setLoadError('')
        setClearing(false)
      } else if (restoredDraft.current) {
        const restored = restoredDraft.current
        if (restored.docId && !restored.busy && !knowledgeDraftDirty(restored)) void openDocumentRef.current(restored.docId, true)
      }
      restoredDraft.current = null
      void loadData()
    })
    return () => { mounted = false }
  }, [projectPath, sessionLease, loadData, resetIndex, setDraft, clearResults])

  useEffect(() => {
    const current = () => captureProjectSession(useProjectStore.getState().currentProject)
    const offRefresh = globalEventBus.on('REFRESH_RESOURCE', (payload) => {
      const projectSession = current()
      if (
        projectSession
        && sameProjectSessionContext(projectSession, payload.projectSession)
        && (payload.resources.includes('all') || payload.resources.includes('fileTree'))
      ) {
        void loadData()
        void loadStatus()
      }
    })
    const offFinalize = globalEventBus.on('FINALIZE_COMPLETE', ({ projectSession: eventSession }) => {
      const projectSession = current()
      if (!projectSession || !sameProjectSessionContext(projectSession, eventSession)) return
      void loadData()
      void loadStatus()
    })
    return () => { offRefresh(); offFinalize() }
  }, [loadData, loadStatus])

  const dirty = knowledgeDraftDirty(draft)
  const setDraftContent = (content: string) => setDraft({ ...draft, content })

  const fillDocumentVectors = async (session: ProjectSessionContext, docId: string) => {
    await ignoreFailure('Saved material is searchable by words only; its passages stay counted as missing', () =>
      ipc.invokeWithProjectSession(session, 'kb:fill-document-vectors', docId, session.projectPath))
    if (isProjectSessionCurrent(session)) void loadStatus()
  }

  const saveDocument = async () => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    const current = readDraft()
    const { docId, copy, content } = current
    if (current.busy || !session || !docId || !copy?.available || copy.contentHash === undefined) return
    const edited = knowledgeDraftDirty(current)
    if (!edited && copy.indexStatus === 'current') return
    const saving = { ...current, busy: true }
    setDraft(saving)
    try {
      const result = unwrapKnowledgeValue(await ipc.invokeWithProjectSession(session, 'kb:save-document-copy', docId, content, copy.contentHash, session.projectPath))
      if (!isProjectSessionCurrent(session)) return
      if (!result.success || !result.copy) { toast.error(knowledgeFailureMessage(result, note('保存失败', 'Save failed.', '保存できませんでした。'))); return }
      const { copy: saved } = result
      replaceDraft(saving, { docId, copy: saved, content })
      setStaleDocIds(ids => [...ids.filter(id => id !== docId), ...(saved.indexStatus === 'stale' ? [docId] : [])])
      clearResults()
      void loadData()
      if (!content.trim()) {
        toast.success(text('已保存', 'Saved.', '保存しました。'))
        return
      }
      if (result.searchError) {
        toast.warning(knowledgeFailureMessage({ error: result.searchError }, note('已保存，还查不到', 'Saved, but it can’t be found yet.', '保存しましたが、まだ検索できません。')))
        return
      }
      toast.success(edited
        ? text('已保存，现在能查到新内容', 'Saved. The new text can now be found.', '保存しました。新しい内容を検索できます。')
        : text('现在能查到这份资料了', 'This material can now be found.', 'この資料を検索できるようになりました。'))
      void fillDocumentVectors(session, docId)
    } catch (error) {
      if (isProjectSessionCurrent(session)) toast.error(appErrorMessage(currentInterfaceLocale(), error))
    } finally {
      replaceDraft(saving, current)
    }
  }

  const search = async (query = searchQuery, limit = topK) => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession) return
    const request = searchReads.current.begin()
    submittedQuery.current = query
    const latest = () => searchReads.current.isLatest(request) && isProjectSessionCurrent(projectSession)
    setSearching(true)
    try {
      const result = await ipc.invokeWithProjectSession(projectSession, 'kb:search', query, limit, projectSession.projectPath)
      const hits = unwrapKnowledgeValue(result)
      markUsed('usedKnowledgeSearch')
      if (!latest()) return
      setSearchResults(hits)
      setSearchedQuery(query)
    } catch (error) {
      if (!latest()) return
      resetResults()
      toast.error(appErrorMessage(currentInterfaceLocale(), error))
    } finally {
      if (latest()) setSearching(false)
    }
  }

  const changeLimit = (limit: number) => {
    setTopK(limit)
    if (submittedQuery.current) void search(submittedQuery.current, limit)
  }

  const clearAll = async (projectSession: ProjectSessionContext) => {
    if (!isProjectSessionCurrent(projectSession)) {
      toast.error(text('项目已切换，本次清空操作已取消', 'The project changed, so the clear operation was cancelled', 'プロジェクトが切り替わったため、今回の消去をキャンセルしました。'))
      return
    }
    const expectedProjectPath = projectSession.projectPath
    setClearing(true)
    try {
      const result = await ipc.invokeWithProjectSession(projectSession, 'kb:clear-all', expectedProjectPath)
      if (!isProjectSessionCurrent(projectSession)) return
      if (result.success) {
        setDraft(EMPTY_DRAFT)
        setDocuments([])
        setStats(EMPTY_STATS)
        clearResults()
        resetIndex()
        globalEventBus.emit('REFRESH_RESOURCE', { resources: ['all'], projectPath: expectedProjectPath, projectSession })
        toast.success(text('知识库已清空', 'Knowledge base cleared', 'ナレッジベースを空にしました。'))
      } else {
        toast.error(knowledgeFailureMessage(result, note('清空知识库失败', 'Could not clear the knowledge base.', 'ナレッジベースを消去できませんでした。')))
      }
    } catch (error) {
      if (!isProjectSessionCurrent(projectSession)) return
      toast.error(appErrorMessage(currentInterfaceLocale(), error))
    } finally {
      if (isProjectSessionCurrent(projectSession)) setClearing(false)
    }
  }

  const markUnsavedEdits = (conflicts: PlanningImportConflict[]): PlanningImportConflict[] => {
    const open = readDraft()
    if (!knowledgeDraftDirty(open)) return conflicts
    return conflicts.map(conflict => ({ ...conflict, documents: conflict.documents.map(document => document.id === open.docId ? { ...document, edited: true } : document) }))
  }

  const importPlanningMaterials = async (
    chooseForSameName: (conflicts: PlanningImportConflict[]) => Promise<SameNameChoice>,
    confirmExtraction: (model: ModelProfile) => Promise<boolean>,
  ) => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession || importing) return
    setImporting(true)
    try {
      const materials = await selectPlanningMaterials()
      if (materials.length === 0 || !isProjectSessionCurrent(projectSession)) return
      const conflicts = markUnsavedEdits(await planningImportConflicts(projectSession, materials))
      if (!isProjectSessionCurrent(projectSession)) return
      const choice = conflicts.length === 0 ? 'keep' : await chooseForSameName(conflicts)
      if (choice === 'cancel' || !isProjectSessionCurrent(projectSession)) return
      const replacements = new Map<number, PlanningReplacement[]>(choice === 'replace'
        ? conflicts.map(({ materialIndex, documents }) => [materialIndex, documents.map(({ id, contentHash }) => ({ id, contentHash }))])
        : [])
      const notReplaced: string[] = []
      const onImported = (index: number, { docId, replaced = [] }: { docId?: string; replaced?: readonly string[] }) => {
        if (replacements.get(index)?.some(({ id }) => !replaced.includes(id))) notReplaced.push(materials[index].fileName)
        if (!isProjectSessionCurrent(projectSession)) return
        const open = readDraft()
        if (!open.docId) return
        if (replaced.includes(open.docId)) setDraft(EMPTY_DRAFT)
        else if (open.docId === docId && !open.busy && !knowledgeDraftDirty(open)) {
          void openDocument(open.docId, true)
        }
      }
      const workflowStore = useWorkflowStore.getState()
      const localRunId = await workflowStore.startWorkflow(createPlanningMaterialWorkflow({ projectSession, materials, replacements, onImported }))
      if (!isProjectSessionCurrent(projectSession)) return
      if (notReplaced.length > 0) {
        const names = notReplaced.join(currentInterfaceLocale() === 'en-US' ? ', ' : '、')
        toast.warning(text(`没能替换「${names}」，两份都留着。`, `Could not replace "${names}". Both copies are kept.`, `「${names}」を置き換えられませんでした。両方残しています。`))
      }
      const localRun = useWorkflowStore.getState().history.find(run => run.id === localRunId)
      if (localRun?.status !== 'completed') {
        void loadData()
        return
      }

      const modelId = routeModelId('planning-material-character-extraction')
      const model = useLLMStore.getState().models.find(candidate => candidate.id === modelId)
      if (!model) {
        toast.success(text(
          '资料已导入。要提取角色卡，先到「设置 → AI 模型」配置。',
          'Material imported. To extract character cards, set up a model in Settings > AI models.',
          '資料をインポートしました。人物カードを抽出するには「設定 → AIモデル」で設定してください。',
        ))
        return
      }
      const shouldExtract = await confirmExtraction(model)
      if (!shouldExtract || !isProjectSessionCurrent(projectSession)) return

      const extractionWorkflow = createPlanningMaterialCharacterExtractionWorkflow({ projectSession, materials, generationModelId: model.id })
      const conflict = useWorkflowStore.getState().getResourceConflict(extractionWorkflow)
      if (conflict) {
        toast.warning(workflowResourceConflictMessage(useLocaleStore.getState().locale, conflict.title))
        return
      }
      navigate({ kind: 'run', facet: 'tasks' })
      await useWorkflowStore.getState().startWorkflow(extractionWorkflow, true)
    } catch (error) {
      if (isProjectSessionCurrent(projectSession)) toast.error(appErrorMessage(currentInterfaceLocale(), error))
    } finally {
      setImporting(false)
    }
  }

  const reload = useCallback(async () => {
    await Promise.all([loadData(), loadStatus()])
  }, [loadData, loadStatus])

  return {
    index, reload,
    documents, staleDocIds, documentsLoaded, stats, loadError,
    selectedDocId, documentCopy, draftContent, setDraftContent, documentBusy, dirty,
    openDocument, saveDocument,
    searchQuery, setSearchQuery, topK, setTopK, changeLimit, searchResults, setSearchResults, searchedQuery, clearResults, searching, search,
    clearing, clearAll,
    importing, importPlanningMaterials,
  }
}
