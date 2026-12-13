import { parseJsonOrUndefined } from './ignore-failure'
import { parseResourceUri } from './project-paths'

export type UnsavedTab =
  | { kind: 'resource'; uri: string; name: string; content: string; savedContent: string }
  | { kind: 'copy'; name: string; content: string }

export interface RosterRevisions {
  rosterRevision: number | null
  identityRevision: number | null
}

type LedgerEntry = Readonly<Record<string, unknown>>

export type UnsavedLedger =
  | { key: 'character-editor-drafts'; entry: LedgerEntry; revisions: RosterRevisions }
  | { key: 'config' | 'chapter-card-editor'; entry: LedgerEntry }

export interface UnsavedEdits {
  version: 1
  tabs: UnsavedTab[]
  ledgers: UnsavedLedger[]
}

export interface UnsavedEditsChannels {
  'unsaved-edits:read': { args: [projectId: string]; return: UnsavedEdits | null }
  'unsaved-edits:write': { args: [projectId: string, edits: UnsavedEdits | null]; return: { success: boolean } }
}

export interface EditorTabSource {
  name: string
  type: string
  projectKey?: string
  filePath?: string
  content?: string
  savedContent?: string
  dirty?: boolean
  planningRecovery?: unknown
  knowledgeDraft?: { content: string }
}

const LEDGER_KEYS = ['character-editor-drafts', 'config', 'chapter-card-editor'] as const
const LEDGER_TAB_TYPES: ReadonlySet<string> = new Set(['character', 'config', 'chapter-card'])

function unsavedTab(tab: EditorTabSource): UnsavedTab | null {
  if (!tab.dirty || tab.planningRecovery || LEDGER_TAB_TYPES.has(tab.type)) return null
  const content = tab.knowledgeDraft?.content ?? tab.content
  if (content === undefined) return null
  const resource = tab.filePath ? parseResourceUri(tab.filePath)?.kind : undefined
  return tab.filePath && tab.savedContent !== undefined && (resource === 'draft' || resource === 'core')
    ? { kind: 'resource', uri: tab.filePath, name: tab.name, content, savedContent: tab.savedContent }
    : { kind: 'copy', name: tab.name, content }
}

function changesNothing({ baseValue, draftValue }: LedgerEntry): boolean {
  return baseValue !== undefined && JSON.stringify(baseValue) === JSON.stringify(draftValue)
}

export function buildUnsavedEdits(source: {
  projectKeys: ReadonlySet<string>
  tabs: readonly EditorTabSource[]
  draftLedgers: Readonly<Record<string, string>>
  rosterRevisions: ReadonlyMap<string, RosterRevisions>
}): UnsavedEdits | null {
  const tabs = source.tabs.flatMap(tab => (
    tab.projectKey !== undefined && source.projectKeys.has(tab.projectKey) ? unsavedTab(tab) ?? [] : []
  ))
  const ledgers = LEDGER_KEYS.flatMap((key): UnsavedLedger[] => {
    const content = source.draftLedgers[key]
    const ledger = content ? parseJsonOrUndefined(content, `unreadable draft ledger: ${key}`) : undefined
    const projects = (ledger as { projects?: LedgerEntry[] } | undefined)?.projects ?? []
    return projects.flatMap(({ projectKey, ...entry }): UnsavedLedger[] => {
      if (typeof projectKey !== 'string' || !source.projectKeys.has(projectKey) || changesNothing(entry)) return []
      return key === 'character-editor-drafts'
        ? [{ key, entry, revisions: source.rosterRevisions.get(projectKey) ?? { rosterRevision: null, identityRevision: null } }]
        : [{ key, entry }]
    })
  })
  return tabs.length + ledgers.length > 0 ? { version: 1, tabs, ledgers } : null
}
