import { useCallback, useEffect, useRef, useState } from 'react'
import { authorErrorOr, caughtFailure, failureText, resultFailure } from '../../../i18n/app-errors'
import { isGenerationModel } from '../../../services/chapter-write-launch'
import { ipc } from '../../../services/ipc-client'
import { chapterTabName } from '../../../shared/chapter-label'
import { note } from '../../../shared/failure'
import { globalEventBus } from '../../../shared/event-bus'
import { sameProjectPathKey } from '../../../shared/project-session-context'
import { resolveWritingLanguage } from '../../../shared/writing-language'
import { useEditorStore } from '../../../stores/editor-store'
import { useLLMStore } from '../../../stores/llm-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore, type WorkflowContext } from '../../../stores/workflow-store'
import { CHAPTER_CARD_TAB_ID, getChapterCardProjectDraft, parseChapterCardDraftLedger } from '../../editor/chapter-card-draft-ledger'
import type { useDraftActions } from '../../editor/use-draft-actions'
import { captureProjectSession, isProjectSessionCurrent } from '../../project-session-gate'
import { toast } from '../../ui/Toast'
import { isChapterViewTab } from './chapter-tab-routing'

const RENAME_FAILED = note('章名没有改成，请再试一次。', 'The title was not changed. Please try again.', '章タイトルを変更できませんでした。もう一度お試しください。')

export type TitleChoice = 'current' | 'own' | { candidate: string }

export type TitleSuggestions =
  | { kind: 'reading' }
  | { kind: 'ready'; titles: string[] }
  | { kind: 'none' }
  | { kind: 'failed'; reason: string }
  | { kind: 'no-model' }
  | { kind: 'empty-body' }

export interface ChoosingTitle {
  kind: 'choosing'
  currentTitle: string
  suggestions: TitleSuggestions
  choice: TitleChoice
  own: string
  notice: string | null
  saving: boolean
}

export type ChapterRetitleState = { kind: 'blueprint-unsaved' } | ChoosingTitle

export function chosenTitle({ choice, own, currentTitle }: ChoosingTitle): string {
  if (choice === 'current') return currentTitle
  return choice === 'own' ? own.trim() : choice.candidate
}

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

export function useChapterRetitle({ chapterNumber, projectKey, body, draft }: {
  chapterNumber: number
  projectKey: string
  body: string
  draft: Pick<ReturnType<typeof useDraftActions>, 'meta' | 'freezeDraftSourceForAI' | 'reload'>
}) {
  const [state, setState] = useState<ChapterRetitleState | null>(null)
  const active = useRef<WorkflowContext | null>(null)
  const update = (change: (current: ChoosingTitle) => Partial<ChoosingTitle>) =>
    setState(current => current?.kind === 'choosing' ? { ...current, ...change(current) } : current)

  const cancel = useCallback(() => {
    if (active.current) active.current.cancelled = true
    active.current = null
  }, [])
  useEffect(() => cancel, [cancel])

  const close = () => {
    cancel()
    setState(null)
  }

  const suggest = async () => {
    cancel()
    const project = useProjectStore.getState().currentProject
    const projectSession = captureProjectSession(project)
    if (!project || !projectSession || !draft.meta) return
    const show = (suggestions: TitleSuggestions) => update(() => ({ suggestions }))
    const { loaded, models } = useLLMStore.getState()
    if (!body.trim()) return show({ kind: 'empty-body' })
    if (loaded && !models.some(isGenerationModel)) return show({ kind: 'no-model' })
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
    update(({ choice }) => ({ suggestions: { kind: 'reading' }, choice: typeof choice === 'object' ? 'current' : choice }))
    try {
      const source = await draft.freezeDraftSourceForAI(projectSession)
      if (!live()) return
      if (!source) return show({ kind: 'none' })
      const { RetitleChapterCommand } = await import('../../../services/workflows/commands/retitle-chapter.command')
      if (!live()) return
      const titles = await new RetitleChapterCommand({
        chapterNumber, draftId: source.sourceDraft.id, body: source.body, globalGuidance: project.novelConfig.globalGuidance ?? '',
      }).execute({
        step: {},
        context,
        callbacks: { log: message => useWorkflowStore.getState().addLog('info', message), setProgress: () => {}, appendText: () => {} },
      })
      if (live()) show(titles.length ? { kind: 'ready', titles } : { kind: 'none' })
    } catch (error) {
      if (live()) show({ kind: 'failed', reason: failureText(currentInterfaceLocale(), caughtFailure(error)) })
    } finally {
      if (active.current === context) active.current = null
    }
  }

  const open = (currentTitle: string) => {
    if (blueprintUnsaved(chapterNumber, projectKey)) {
      setState({ kind: 'blueprint-unsaved' })
      return
    }
    setState({ kind: 'choosing', currentTitle, suggestions: { kind: 'reading' }, choice: 'current', own: '', notice: null, saving: false })
    void suggest()
  }

  const apply = async (): Promise<string | undefined> => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (state?.kind !== 'choosing' || !projectSession) return
    if (blueprintUnsaved(chapterNumber, projectKey)) {
      cancel()
      setState({ kind: 'blueprint-unsaved' })
      return
    }
    const { text } = useLocaleStore.getState()
    const title = chosenTitle(state)
    const refuse = (notice: string) => update(() => ({ saving: false, notice }))
    update(() => ({ notice: null, saving: true }))
    try {
      const result = await ipc.invokeWithProjectSession(projectSession, 'db:blueprint-set-title', { chapterNumber, expectedTitle: state.currentTitle, title }, projectSession.projectPath)
      if (!isProjectSessionCurrent(projectSession)) return
      if (!result.success) throw authorErrorOr(currentInterfaceLocale(), resultFailure(result), RENAME_FAILED)
      switch (result.status) {
        case 'batch':
          return void refuse(text('这一章还在批量写作里，写完再改。', 'This chapter is still part of a batch run. Rename it when the run finishes.', 'この章は一括執筆の途中です。完了してから変更してください。'))
        case 'recovery':
          return void refuse(text('这一章有恢复稿还没处理，先处理它再改。', 'This chapter has a recovery draft waiting. Resolve it first, then rename.', 'この章には未処理の復元稿があります。先に処理してから変更してください。'))
        case 'too-long':
          return void refuse(text('章名太长，没有改。', 'The title is too long, so it was not changed.', '章タイトルが長すぎるため、変更しませんでした。'))
        case 'changed': {
          const latest = await ipc.invokeWithProjectSession(projectSession, 'db:blueprint-get', chapterNumber, projectSession.projectPath)
          if (!isProjectSessionCurrent(projectSession)) return
          update(({ currentTitle, choice }) => {
            const latestTitle = latest?.title ?? currentTitle
            return {
              currentTitle: latestTitle,
              choice: typeof choice === 'object' && choice.candidate === latestTitle ? 'current' : choice,
              saving: false,
              notice: text('章名刚才改过了，没有替换。', 'The title was just changed elsewhere, so it was not replaced.', '章タイトルが別の場所で変更されたため、置き換えませんでした。'),
            }
          })
          return
        }
      }
      renameChapterTabs(chapterNumber, projectKey, chapterTabName(chapterNumber, title, text))
      globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: projectSession.projectPath, projectSession })
      draft.reload()
      toast.success(text(`章名已改为《${title}》`, `Title changed to “${title}”`, `章タイトルを「${title}」に変更しました`))
      close()
      return title
    } catch (error) {
      if (isProjectSessionCurrent(projectSession)) refuse(failureText(currentInterfaceLocale(), caughtFailure(error), { fallback: RENAME_FAILED }))
    }
  }

  const choose = (choice: TitleChoice) => update(() => ({ choice }))
  const write = (own: string) => update(() => ({ own, choice: 'own' }))

  return { state, open, suggest, choose, write, apply, close }
}
