import type { NovelConfig, ProjectData, ProjectSessionContext } from '../shared/ipc-channels'
import { createProjectArchTabId } from '../components/editor/arch-file-refresh-policy'
import { STAGE_NAMES, stageTabName } from '../components/stage/stage-text'
import { ipc } from '../services/ipc-client'
import { characterCardFromRosterEntry } from '../services/character-roster-client'
import { readCoreContent } from '../services/resource-protocol'
import { loadDirectoryBlueprints } from '../services/workflows/directory-workflow'
import { DRAFT_STATUS_INFO, type DraftStatus } from '../shared/draft-status'
import { parseResourceUri, resourceWriteAllowed } from '../shared/project-paths'
import { LEDGER_KEYS, ledgerEntries, planRestore, type LedgerKey, type RosterRevisions, type SavedWork, type UnsavedEdits, type UnsavedEditsProblem, type UnsavedTab } from '../shared/unsaved-edits'
import { useEditorStore, type EditorTab } from './editor-store'
import { useLocaleStore } from './locale-store'
import { ledgerCopyText, unsavedCopyName } from './unsaved-copy-text'
import { claimUnsavedEdits } from './unsaved-edits-mirror'

interface SavedResource {
  content: string
  editable: boolean
  draft?: { draftId: number; chapterNumber: number; draftStatus: DraftStatus }
}

export interface UnsavedEditsToRestore {
  session: ProjectSessionContext
  edits: UnsavedEdits
  resources: ReadonlyMap<string, SavedResource>
  saved: Omit<SavedWork, 'resources' | 'openLedgers'>
}

async function readSavedResource(uri: string, session: ProjectSessionContext): Promise<SavedResource | null> {
  const resource = parseResourceUri(uri)
  if (resource?.kind !== 'draft') return { content: await readCoreContent(uri, session), editable: resourceWriteAllowed(uri) }
  const draft = await ipc.invokeWithProjectSession(session, 'db:draft-get-full', resource.id, session.projectPath)
  return draft && {
    content: draft.content,
    editable: !DRAFT_STATUS_INFO[draft.status].readOnly,
    draft: { draftId: draft.id, chapterNumber: draft.chapterNumber, draftStatus: draft.status },
  }
}

function orCopy<T>(reading: Promise<T>): Promise<T | undefined> {
  return reading.catch(error => {
    console.error('[UnsavedEdits] 已保存的内容读不出，这一处没保存的内容改为副本:', error)
    return undefined
  })
}

function unreadable(error: unknown): 'unreadable' {
  console.error('[UnsavedEdits] 上次没保存的内容取不回，留存不动，下次打开再试:', error)
  return 'unreadable'
}

function restoreProblem(edits: UnsavedEdits, error: unknown): UnsavedEditsProblem {
  const { text } = useLocaleStore.getState()
  try {
    planRestore(edits, { resources: new Map(), openLedgers: new Set() })
    edits.tabs.forEach(tab => unsavedCopyName(tab.name, text))
    edits.ledgers.forEach(ledger => ledgerCopyText(ledger, text))
  } catch (damage) {
    console.error('[UnsavedEdits] 留存的内容不完整，改名保留:', damage)
    return 'damaged'
  }
  return unreadable(error)
}

export async function readUnsavedEditsToRestore(project: ProjectData, session: ProjectSessionContext): Promise<UnsavedEditsToRestore | UnsavedEditsProblem> {
  const stored = await ipc.invoke('unsaved-edits:read', session.projectId).catch(unreadable)
  if (typeof stored === 'string') return stored
  const edits = stored ?? { version: 1, tabs: [], ledgers: [] }
  return readSavedWork(edits, project, session).catch(error => restoreProblem(edits, error))
}

async function readSavedWork(edits: UnsavedEdits, project: ProjectData, session: ProjectSessionContext): Promise<UnsavedEditsToRestore> {
  const uris = [...new Set(edits.tabs.flatMap(tab => tab.kind === 'resource' ? [tab.uri] : []))]
  const resources = new Map((await Promise.all(uris.map(async uri => {
    const resource = await orCopy(readSavedResource(uri, session))
    return resource ? [[uri, resource] as const] : []
  }))).flat())
  const has = (key: LedgerKey) => edits.ledgers.some(ledger => ledger.key === key)
  const [roster, blueprints] = await Promise.all([
    has('character-editor-drafts') ? orCopy(ipc.invokeWithProjectSession(session, 'db:character-roster-read', session.projectPath)) : undefined,
    has('chapter-card-editor') ? orCopy(loadDirectoryBlueprints(session.projectPath, session)) : undefined,
  ])
  return {
    session,
    edits,
    resources,
    saved: {
      config: project.novelConfig,
      roster: roster && {
        cards: roster.entries.map(characterCardFromRosterEntry),
        revisions: { rosterRevision: roster.revision, identityRevision: roster.identityRevision ?? null },
      },
      blueprints,
    },
  }
}

function restoredTab(tab: UnsavedTab, { resources, session }: UnsavedEditsToRestore): EditorTab {
  const { text } = useLocaleStore.getState()
  if (tab.kind === 'copy') {
    return { id: `unsaved-copy:${crypto.randomUUID()}`, name: unsavedCopyName(tab.name, text), type: 'chapter', content: tab.content, dirty: true, unsavedCopy: true, projectKey: session.projectPath }
  }
  const draft = resources.get(tab.uri)?.draft
  return {
    ...(draft
      ? { ...draft, id: tab.uri, type: 'chapter', projectSessionLease: session.leaseId }
      : { id: createProjectArchTabId(session.projectPath, tab.uri), type: 'arch-file' }),
    name: tab.name,
    filePath: tab.uri,
    content: tab.content,
    savedContent: tab.savedContent,
    dirty: true,
    projectKey: session.projectPath,
  }
}

const LEDGER_PAGES: Readonly<Record<LedgerKey, (text: ReturnType<typeof useLocaleStore.getState>['text']) => string>> = {
  config: text => text(...STAGE_NAMES.setup),
  'character-editor-drafts': text => stageTabName({ type: 'character', name: '' }, text),
  'chapter-card-editor': text => text(...STAGE_NAMES.blueprint),
}

export interface RestoredEdits {
  problem?: UnsavedEditsProblem
  config?: NovelConfig
  rosterRevisions?: RosterRevisions
  openTabs: () => void
}

export function restoreUnsavedEdits(pending: UnsavedEditsToRestore | UnsavedEditsProblem): RestoredEdits {
  if (typeof pending === 'string') return { problem: pending, openTabs: () => undefined }
  try {
    return putBack(pending)
  } catch (error) {
    return { problem: restoreProblem(pending.edits, error), openTabs: () => undefined }
  }
}

export async function claimRestoredEdits(session: ProjectSessionContext, { problem, rosterRevisions }: RestoredEdits): Promise<UnsavedEditsProblem | undefined> {
  const left = problem === 'damaged'
    ? await ipc.invoke('unsaved-edits:set-aside', session.projectId).then(() => problem, unreadable)
    : problem
  if (left === undefined || left === 'damaged') claimUnsavedEdits(session, rosterRevisions)
  return left
}

function putBack(pending: UnsavedEditsToRestore): RestoredEdits {
  const projectKey = pending.session.projectPath
  const editor = useEditorStore.getState()
  const open = new Set(editor.tabs.filter(tab => tab.projectKey === projectKey).map(tab => tab.filePath))
  const entries = (key: LedgerKey) => editor.draftLedgers[key] ? ledgerEntries(key, editor.draftLedgers[key]) : []
  const plan = planRestore(pending.edits, {
    ...pending.saved,
    resources: new Map([...pending.resources].map(([uri, resource]) => [uri, { ...resource, editable: resource.editable && !open.has(uri) }])),
    openLedgers: new Set(LEDGER_KEYS.filter(key => entries(key).some(entry => entry.projectKey === projectKey))),
  })
  const { text } = useLocaleStore.getState()
  const copies = plan.changedLedgers.flatMap((ledger): UnsavedTab[] => {
    const content = ledgerCopyText(ledger, text)
    return content ? [{ kind: 'copy', name: LEDGER_PAGES[ledger.key](text), content }] : []
  })
  const tabs = [...plan.tabs, ...copies].map(tab => restoredTab(tab, pending))
  for (const { key, entry } of plan.ledgers) {
    editor.setDraftLedger(key, JSON.stringify({ version: 1, projects: [...entries(key), { ...entry, projectKey }] }))
  }
  return {
    config: plan.ledgers.find(({ key }) => key === 'config')?.entry.draftValue as NovelConfig | undefined,
    rosterRevisions: plan.ledgers.flatMap(ledger => ledger.key === 'character-editor-drafts' ? [ledger.revisions] : [])[0],
    openTabs: () => {
      const opened = tabs.map(tab => {
        useEditorStore.getState().openFile(tab)
        return useEditorStore.getState().activeTabId
      })
      if (opened[0]) useEditorStore.getState().setActiveTab(opened[0])
    },
  }
}
