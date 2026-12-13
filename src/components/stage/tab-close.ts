import { discardAndCloseEditorTab } from '../../stores/editor-discard'
import { useEditorStore, type EditorTab } from '../../stores/editor-store'
import type { useLocaleStore } from '../../stores/locale-store'
import { useStageStore } from '../../stores/navigation/stage-store'
import { useProjectStore } from '../../stores/project-store'
import { captureProjectSession, isProjectSessionCurrent } from '../project-session-gate'
import { commandLabel } from './shortcut-keys'

export const STAGE_CONTENT_ID = 'stage-content'

export function discardAdvice(tabs: readonly EditorTab[], text: ReturnType<typeof useLocaleStore.getState>['text']): { recoverability: string; cancelLabel: string } {
  const copies = tabs.filter(tab => tab.unsavedCopy).length
  const save = commandLabel('s')
  if (copies > 0 && copies === tabs.length) return {
    recoverability: text('丢弃后无法恢复。副本不能保存，想保留就先复制。', 'This cannot be undone. Copies cannot be saved, so copy what you want to keep first.', '破棄すると復元できません。コピーは保存できないため、残したい部分は先にコピーしてください。'),
    cancelLabel: text('返回', 'Go back', '戻る'),
  }
  return {
    recoverability: copies > 0
      ? text(`丢弃后无法恢复。想保留就选「继续编辑」：副本先复制，其他的按 ${save} 保存。`, `This cannot be undone. To keep them, choose “Keep editing”, copy from the unsaved copies, and press ${save} to save the rest.`, `破棄した変更は復元できません。残すには「編集を続ける」を選び、未保存のコピーは内容をコピーし、ほかは${save}で保存してください。`)
      : text(`丢弃后无法恢复。想保留就选「继续编辑」，再按 ${save} 保存。`, `This cannot be undone. Choose “Keep editing” and press ${save} to keep them.`, `破棄した変更は復元できません。残すには「編集を続ける」を選び、${save}で保存してください。`),
    cancelLabel: text('继续编辑', 'Keep editing', '編集を続ける'),
  }
}

function focusContent(): void {
  requestAnimationFrame(() => {
    const active = document.activeElement
    if (active && active !== document.body && active.isConnected) return
    document.getElementById(STAGE_CONTENT_ID)?.focus({ preventScroll: true })
  })
}

export function requestCloseTab(tabId: string): void {
  const tab = useEditorStore.getState().tabs.find(candidate => candidate.id === tabId)
  if (!tab || tab.pinned) return
  if (tab.dirty) {
    useStageStore.setState({ closingTabId: tabId })
    return
  }
  useEditorStore.getState().closeTab(tabId)
  focusContent()
}

export function confirmCloseTab(): void {
  const { closingTabId } = useStageStore.getState()
  const session = captureProjectSession(useProjectStore.getState().currentProject)
  if (closingTabId && session && isProjectSessionCurrent(session)) discardAndCloseEditorTab(closingTabId, session)
  useStageStore.setState({ closingTabId: null })
  focusContent()
}

export function cancelCloseTab(): void {
  useStageStore.setState({ closingTabId: null })
}

export function closeCleanTabs(tabIds: readonly string[]): string[] {
  const editor = useEditorStore.getState()
  const dirty: string[] = []
  for (const tabId of tabIds) {
    const tab = editor.tabs.find(candidate => candidate.id === tabId)
    if (!tab || tab.pinned) continue
    if (tab.dirty) dirty.push(tabId)
    else useEditorStore.getState().closeTab(tabId)
  }
  if (dirty.length < tabIds.length) focusContent()
  return dirty
}

export function discardAndCloseTabs(tabIds: readonly string[]): void {
  const session = captureProjectSession(useProjectStore.getState().currentProject)
  if (!session || !isProjectSessionCurrent(session)) return
  for (const tabId of tabIds) discardAndCloseEditorTab(tabId, session)
  focusContent()
}
