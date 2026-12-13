import { ipc } from '../services/ipc-client'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import { buildUnsavedEdits, LEDGER_KEYS, ledgerEntries, type LedgerEntry, type LedgerKey, type RosterRevisions } from '../shared/unsaved-edits'
import { useCharacterStore } from './character-store'
import { useEditorStore } from './editor-store'

const WRITE_INTERVAL_MS = 3_000

type EditorContents = Pick<ReturnType<typeof useEditorStore.getState>, 'tabs' | 'draftLedgers'>

const projectIdByKey = new Map<string, string>()
const rosterRevisions = new Map<string, RosterRevisions>()
const parsedLedgers = new Map<LedgerKey, { content: string; entries: readonly LedgerEntry[] }>()
const writes = new Map<string, { content: string; done: Promise<void> }>()
let nextWrite: ReturnType<typeof setTimeout> | undefined
let unsubscribe: (() => void) | undefined

function rememberRosterRevisions(): void {
  const { dataProjectKey, rosterRevision, identityRevision } = useCharacterStore.getState()
  if (dataProjectKey && rosterRevision !== null) rosterRevisions.set(dataProjectKey, { rosterRevision, identityRevision })
}

function currentLedgers(): Partial<Record<LedgerKey, readonly LedgerEntry[]>> {
  const { draftLedgers } = useEditorStore.getState()
  return Object.fromEntries(LEDGER_KEYS.flatMap(key => {
    const content = draftLedgers[key]
    if (!content) return []
    const parsed = parsedLedgers.get(key)
    if (parsed?.content === content) return [[key, parsed.entries]]
    const entries = ledgerEntries(key, content)
    parsedLedgers.set(key, { content, entries })
    return [[key, entries]]
  }))
}

function writeProject(projectId: string): Promise<void> {
  const { tabs } = useEditorStore.getState()
  const projectKeys = new Set([...projectIdByKey].filter(([, id]) => id === projectId).map(([key]) => key))
  const edits = buildUnsavedEdits({ projectKeys, tabs, ledgers: currentLedgers(), rosterRevisions })
  const content = JSON.stringify(edits)
  const latest = writes.get(projectId)
  if (latest?.content === content) return latest.done
  const write = { content, done: Promise.resolve() }
  write.done = ipc.invoke('unsaved-edits:write', projectId, edits).then(({ success }) => {
    if (!success && writes.get(projectId) === write) writes.delete(projectId)
  }).catch(error => {
    if (writes.get(projectId) === write) writes.delete(projectId)
    console.error('[UnsavedEdits] 未保存内容没有写进本机留存:', error)
  })
  writes.set(projectId, write)
  return write.done
}

export async function flushUnsavedEdits(): Promise<void> {
  clearTimeout(nextWrite)
  nextWrite = undefined
  rememberRosterRevisions()
  await Promise.all([...new Set(projectIdByKey.values())].map(writeProject))
}

function ledgerItems(content: string): number {
  return content.split('"projectKey":').length - 1
}

function savedOrDiscarded(current: EditorContents, previous: EditorContents): boolean {
  return previous.tabs.some(tab => {
    if (!tab.dirty) return false
    const now = current.tabs.find(candidate => candidate.id === tab.id)
    return !now?.dirty || now.savedContent !== tab.savedContent
  }) || Object.entries(previous.draftLedgers).some(([key, content]) => {
    const now = current.draftLedgers[key] ?? ''
    return now.length < content.length && ledgerItems(now) < ledgerItems(content)
  })
}

export function claimUnsavedEdits({ projectPath, projectId }: ProjectSessionContext, restoredRevisions?: RosterRevisions): void {
  projectIdByKey.set(projectPath, projectId)
  if (restoredRevisions) rosterRevisions.set(projectPath, restoredRevisions)
  unsubscribe ??= useEditorStore.subscribe((current, previous) => {
    if (current.tabs === previous.tabs && current.draftLedgers === previous.draftLedgers) return
    rememberRosterRevisions()
    if (savedOrDiscarded(current, previous)) void flushUnsavedEdits()
    else nextWrite ??= setTimeout(() => void flushUnsavedEdits(), WRITE_INTERVAL_MS)
  })
  void flushUnsavedEdits()
}

export function stopUnsavedEditsMirror(): void {
  unsubscribe?.()
  unsubscribe = undefined
  clearTimeout(nextWrite)
  nextWrite = undefined
  projectIdByKey.clear()
  rosterRevisions.clear()
  parsedLedgers.clear()
  writes.clear()
}
