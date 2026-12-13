import { useCallback, useEffect, useRef, useState } from 'react'
import { authorErrorOr, catalogNote, caughtFailure, failureText, resultFailure } from '../../../i18n/app-errors'
import { ipc } from '../../../services/ipc-client'
import { chapterTabName } from '../../../shared/chapter-label'
import type { Failure } from '../../../shared/failure'
import { globalEventBus } from '../../../shared/event-bus'
import { sameProjectPathKey } from '../../../shared/project-session-context'
import { resolveWritingLanguage } from '../../../shared/writing-language'
import { useEditorStore } from '../../../stores/editor-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore, type WorkflowContext } from '../../../stores/workflow-store'
import { CHAPTER_CARD_TAB_ID, getChapterCardProjectDraft, parseChapterCardDraftLedger } from '../../editor/chapter-card-draft-ledger'
import type { useDraftActions } from '../../editor/use-draft-actions'
import { captureProjectSession, isProjectSessionCurrent } from '../../project-session-gate'
import { toast } from '../../ui/Toast'
import { isChapterViewTab } from './chapter-tab-routing'

export type ChapterRetitleState =
  | { kind: 'blueprint-unsaved' }
  | { kind: 'reading' }
  | { kind: 'choosing'; currentTitle: string; titles: string[]; picked: string; notice: string | null; saving: boolean }
  | { kind: 'no-candidates' }
  | { kind: 'failed'; reason: string; saysUnchanged: boolean }

const CODES_SAYING_UNCHANGED = ['GENERATION_CONTEXT_LENGTH_EXCEEDED', 'GENERATION_MATERIAL_DECISION_INVALID']

function failedState(error: unknown): ChapterRetitleState {
  const failure = caughtFailure(error)
  const saysUnchanged = (reason: Failure | undefined): boolean => Boolean(reason)
    && (CODES_SAYING_UNCHANGED.includes(reason?.code ?? '') || saysUnchanged(reason?.because))
  return { kind: 'failed', reason: failureText(currentInterfaceLocale(), failure), saysUnchanged: saysUnchanged(failure) }
}

const choices = (currentTitle: string, titles: string[], notice: string | null = null): ChapterRetitleState => titles.length
  ? { kind: 'choosing', currentTitle, titles, picked: currentTitle, notice, saving: false }
  : { kind: 'no-candidates' }

function blueprintUnsaved(chapterNumber: number, projectKey: string): boolean {
  const ledger = parseChapterCardDraftLedger(useEditorStore.getState().draftLedgers[CHAPTER_CARD_TAB_ID])
  return getChapterCardProjectDraft(ledger, projectKey)?.dirtyChapterNumbers.includes(chapterNumber) ?? false
}

function renameChapterTabs(chapterNumber: number, projectKey: string, name: string): void {
  useEditorStore.setState(state => ({
    tabs: state.tabs.map(tab => tab.chapterNumber === chapterNumber && tab.projectKey && sameProjectPathKey(tab.projectKey, projectKey) && isChapterViewTab(tab)
      ? { ...tab, name }
      : tab),
  }))
}

export function useChapterRetitle({ chapterNumber, projectKey, draft }: {
  chapterNumber: number
  projectKey: string
  draft: Pick<ReturnType<typeof useDraftActions>, 'meta' | 'freezeDraftSourceForAI' | 'reload'>
}) {
  const [state, setState] = useState<ChapterRetitleState | null>(null)
  const active = useRef<WorkflowContext | null>(null)

  const cancel = useCallback(() => {
    if (active.current) active.current.cancelled = true
    active.current = null
  }, [])
  useEffect(() => cancel, [cancel])

  const close = () => {
    cancel()
    setState(null)
  }

  const read = async () => {
    cancel()
    const project = useProjectStore.getState().currentProject
    const projectSession = captureProjectSession(project)
    if (!project || !projectSession || !draft.meta) return
    if (blueprintUnsaved(chapterNumber, projectKey)) {
      setState({ kind: 'blueprint-unsaved' })
      return
    }
    const context: WorkflowContext = {
      runId: `retitle-chapter:${crypto.randomUUID()}`,
      projectPath: projectSession.projectPath,
      projectSession,
      writingLanguage: resolveWritingLanguage(project.novelConfig.writingLanguage),
      uiLocale: useLocaleStore.getState().locale,
      interfaceLocale: currentInterfaceLocale(),
      data: {},
      cancelled: false,
    }
    active.current = context
    const live = () => active.current === context && isProjectSessionCurrent(projectSession)
    setState({ kind: 'reading' })
    try {
      const source = await draft.freezeDraftSourceForAI(projectSession)
      if (!live()) return
      if (!source) {
        close()
        return
      }
      const { RetitleChapterCommand } = await import('../../../services/workflows/commands/retitle-chapter.command')
      if (!live()) return
      const { currentTitle, titles } = await new RetitleChapterCommand({
        chapterNumber, draftId: source.sourceDraft.id, body: source.body, globalGuidance: project.novelConfig.globalGuidance ?? '',
      }).execute({
        step: {},
        context,
        callbacks: { log: message => useWorkflowStore.getState().addLog('info', message), setProgress: () => {}, appendText: () => {} },
      })
      if (live()) setState(choices(currentTitle, titles))
    } catch (error) {
      if (live()) setState(failedState(error))
    } finally {
      if (active.current === context) active.current = null
    }
  }

  const apply = async (): Promise<boolean> => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (state?.kind !== 'choosing' || !projectSession) return false
    if (blueprintUnsaved(chapterNumber, projectKey)) {
      setState({ kind: 'blueprint-unsaved' })
      return false
    }
    const { text } = useLocaleStore.getState()
    const { currentTitle, titles, picked } = state
    setState({ ...state, notice: null, saving: true })
    try {
      const result = await ipc.invokeWithProjectSession(projectSession, 'db:blueprint-set-title', { chapterNumber, expectedTitle: currentTitle, title: picked }, projectSession.projectPath)
      if (!isProjectSessionCurrent(projectSession)) return false
      if (!result.success) throw authorErrorOr(currentInterfaceLocale(), resultFailure(result), catalogNote('error.unregisteredCode'))
      if (result.status === 'batch') {
        setState({ ...state, saving: false, notice: text('这一章还在批量写作里，写完再改。', 'This chapter is still part of a batch run. Retitle it when the run finishes.', 'この章は一括執筆の途中です。完了してから付け直してください。') })
        return false
      }
      if (result.status === 'changed') {
        const latest = await ipc.invokeWithProjectSession(projectSession, 'db:blueprint-get', chapterNumber, projectSession.projectPath)
        if (!isProjectSessionCurrent(projectSession)) return false
        const latestTitle = latest?.title ?? currentTitle
        setState(choices(latestTitle, titles.filter(title => title !== latestTitle), text('章名刚才改过了，没有替换。', 'The title was just changed elsewhere, so it was not replaced.', '章タイトルが別の場所で変更されたため、置き換えませんでした。')))
        return false
      }
      renameChapterTabs(chapterNumber, projectKey, chapterTabName(chapterNumber, picked, text))
      globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: projectSession.projectPath, projectSession })
      draft.reload()
      toast.success(text(`章名已改为《${picked}》`, `Title changed to “${picked}”`, `章タイトルを「${picked}」に変更しました`))
      setState(null)
      return true
    } catch (error) {
      if (isProjectSessionCurrent(projectSession)) setState(failedState(error))
      return false
    }
  }

  const pick = (title: string) => setState(current => current?.kind === 'choosing' ? { ...current, picked: title } : current)

  return { state, read, pick, apply, close }
}
