import { parseJsonOrUndefined } from './ignore-failure'
import { parseResourceUri } from './project-paths'

export type UnsavedTab =
  | { kind: 'resource'; uri: string; name: string; content: string; savedContent: string }
  | { kind: 'copy'; name: string; content: string }

export interface RosterRevisions {
  rosterRevision: number | null
  identityRevision: number | null
}

export type LedgerEntry = Readonly<Record<string, unknown>>

export type UnsavedLedger =
  | { key: 'character-editor-drafts'; entry: LedgerEntry; revisions: RosterRevisions }
  | { key: 'config' | 'chapter-card-editor'; entry: LedgerEntry }

export interface UnsavedEdits {
  version: 1
  tabs: UnsavedTab[]
  ledgers: UnsavedLedger[]
}

export type UnsavedEditsProblem = 'damaged' | 'newer' | 'unreadable'

export interface UnsavedEditsChannels {
  'unsaved-edits:read': { args: [projectId: string]; return: UnsavedEdits | Exclude<UnsavedEditsProblem, 'unreadable'> | null }
  'unsaved-edits:set-aside': { args: [projectId: string]; return: void }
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

export const LEDGER_KEYS = ['character-editor-drafts', 'config', 'chapter-card-editor'] as const
export type LedgerKey = typeof LEDGER_KEYS[number]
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

export function ledgerEntries(key: LedgerKey, content: string): readonly LedgerEntry[] {
  const ledger = parseJsonOrUndefined(content, `unreadable draft ledger: ${key}`) as { projects?: LedgerEntry[] } | undefined
  return ledger?.projects ?? []
}

export function buildUnsavedEdits(source: {
  projectKeys: ReadonlySet<string>
  tabs: readonly EditorTabSource[]
  ledgers: Readonly<Partial<Record<LedgerKey, readonly LedgerEntry[]>>>
  rosterRevisions: ReadonlyMap<string, RosterRevisions>
}): UnsavedEdits | null {
  const tabs = source.tabs.flatMap(tab => (
    tab.projectKey !== undefined && source.projectKeys.has(tab.projectKey) ? unsavedTab(tab) ?? [] : []
  ))
  const ledgers = LEDGER_KEYS.flatMap(key => (source.ledgers[key] ?? []).flatMap(({ projectKey, ...entry }): UnsavedLedger[] => {
    if (typeof projectKey !== 'string' || !source.projectKeys.has(projectKey) || changesNothing(entry)) return []
    return key === 'character-editor-drafts'
      ? [{ key, entry, revisions: source.rosterRevisions.get(projectKey) ?? { rosterRevision: null, identityRevision: null } }]
      : [{ key, entry }]
  }))
  return tabs.length + ledgers.length > 0 ? { version: 1, tabs, ledgers } : null
}

export interface SavedWork {
  resources: ReadonlyMap<string, { content: string; editable: boolean }>
  config?: unknown
  roster?: { cards: unknown; revisions: RosterRevisions }
  blueprints?: readonly { chapterNumber: number }[]
  openLedgers: ReadonlySet<LedgerKey>
}

export interface RestorePlan {
  tabs: UnsavedTab[]
  ledgers: UnsavedLedger[]
  changedLedgers: UnsavedLedger[]
}

function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable)
  if (!value || typeof value !== 'object') return value
  return Object.entries(value)
    .filter(([, field]) => field !== undefined && field !== null && field !== '')
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([key, field]) => [key, comparable(field)])
}

export function sameSavedValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(comparable(left)) === JSON.stringify(comparable(right))
}

function dirtyChapters({ dirtyChapterNumbers }: LedgerEntry): ReadonlySet<number> {
  if (!Array.isArray(dirtyChapterNumbers) || !dirtyChapterNumbers.every(Number.isInteger)) throw new Error('UNSAVED_EDITS_DIRTY_CHAPTERS_INVALID')
  return new Set(dirtyChapterNumbers)
}

function chaptersOf(blueprints: unknown, wanted: ReadonlySet<number>): unknown[] {
  return ((blueprints ?? []) as { chapterNumber: number }[])
    .filter(({ chapterNumber }) => wanted.has(chapterNumber))
    .sort((left, right) => left.chapterNumber - right.chapterNumber)
}

function ledgerState(ledger: UnsavedLedger, saved: SavedWork): { alreadySaved: boolean; baseUnchanged: boolean } {
  const { entry } = ledger
  switch (ledger.key) {
    case 'config':
      return { alreadySaved: sameSavedValue(saved.config, entry.draftValue), baseUnchanged: sameSavedValue(saved.config, entry.baseValue) }
    case 'character-editor-drafts':
      return { alreadySaved: sameSavedValue(saved.roster?.cards, entry.draftValue), baseUnchanged: sameSavedValue(saved.roster?.revisions, ledger.revisions) && sameSavedValue(saved.roster?.cards, entry.baseValue) }
    case 'chapter-card-editor': {
      const dirty = dirtyChapters(entry)
      const current = chaptersOf(saved.blueprints, dirty)
      return {
        alreadySaved: sameSavedValue(current, chaptersOf(entry.blueprints, dirty)),
        baseUnchanged: saved.blueprints !== undefined && sameSavedValue(current, chaptersOf(entry.savedBlueprints, dirty)),
      }
    }
  }
}

export function planRestore(edits: UnsavedEdits, saved: SavedWork): RestorePlan {
  const reconnected = new Set<string>()
  const reconnect = (key: string, allowed: boolean) => {
    if (!allowed || reconnected.has(key)) return false
    reconnected.add(key)
    return true
  }
  const tabs = edits.tabs.flatMap((tab): UnsavedTab[] => {
    if (tab.kind === 'copy') return [tab]
    const current = saved.resources.get(tab.uri)
    if (current?.content === tab.content) return []
    return [reconnect(tab.uri, current?.editable === true && current.content === tab.savedContent)
      ? tab
      : { kind: 'copy', name: tab.name, content: tab.content }]
  })
  const plan: RestorePlan = { tabs, ledgers: [], changedLedgers: [] }
  for (const ledger of edits.ledgers) {
    const { alreadySaved, baseUnchanged } = ledgerState(ledger, saved)
    if (alreadySaved) continue
    if (reconnect(ledger.key, baseUnchanged && !saved.openLedgers.has(ledger.key))) plan.ledgers.push(ledger)
    else plan.changedLedgers.push(ledger)
  }
  return plan
}
