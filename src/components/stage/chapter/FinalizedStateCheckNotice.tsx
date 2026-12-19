import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readBlueprintStateFindings } from '../../../services/blueprint-state-check'
import { ipc } from '../../../services/ipc-client'
import {
  filterStateFindingsForPreflight,
  summarizeStateFindingsAfterChapter,
  type StateFinding,
} from '../../../shared/blueprint-state-check'
import type { ContinuityNode } from '../../../shared/character-continuity'
import type { ConsistencyExemption } from '../../../shared/consistency-preflight'
import { globalEventBus } from '../../../shared/event-bus'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import { pluralEn } from '../../../shared/plural-en'
import { sameProjectSessionContext } from '../../../shared/project-session-context'
import { useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'

interface StateStore {
  session: ProjectSessionContext
  rawFindings: StateFinding[]
  exemptions: ConsistencyExemption[]
  nodes: ContinuityNode[]
  exemptionsLoaded: boolean
}

function sessionFor(projectKey: string): ProjectSessionContext | null {
  const session = captureProjectSession(useProjectStore.getState().currentProject)
  return session && isProjectSessionPath(session, projectKey) ? session : null
}

export default function FinalizedStateCheckNotice({
  projectKey,
  chapterNumber,
}: {
  projectKey: string
  chapterNumber: number
}) {
  const text = useLocaleStore(s => s.text)
  const sessionLease = useProjectStore(s => s.currentProject?.sessionLease)
  const [stateStore, setStateStore] = useState<StateStore | null>(null)
  const stateReads = useRef(new LatestRequestGate())

  const loadStateFindings = useCallback(async (session: ProjectSessionContext) => {
    const request = stateReads.current.begin()
    const findingsResult = await readBlueprintStateFindings(session)
      .then(list => ({ ok: true as const, list }))
      .catch(() => ({ ok: false as const }))
    if (!stateReads.current.isLatest(request) || !isProjectSessionCurrent(session)) return
    if (!findingsResult.ok) return
    const rawFindings = findingsResult.list
    if (rawFindings.length === 0) {
      setStateStore(current => current && current.exemptionsLoaded && sameProjectSessionContext(current.session, session)
        ? { ...current, rawFindings: [] }
        : { session, rawFindings: [], exemptions: [], nodes: [], exemptionsLoaded: false })
      return
    }
    const [exemptionsResult, nodes] = await Promise.all([
      ipc.invokeWithProjectSession(session, 'db:consistency-exemption-list', session.projectPath)
        .then(list => (Array.isArray(list) ? { ok: true as const, list } : { ok: false as const }))
        .catch(() => ({ ok: false as const })),
      ipc.invokeWithProjectSession(session, 'db:character-continuity-preflight-nodes', session.projectPath)
        .then(list => (Array.isArray(list) ? list : []))
        .catch((): ContinuityNode[] => []),
    ])
    if (!stateReads.current.isLatest(request) || !isProjectSessionCurrent(session)) return
    setStateStore(current => {
      if (!exemptionsResult.ok) {
        if (current && current.exemptionsLoaded && sameProjectSessionContext(current.session, session)) {
          return { ...current, rawFindings, nodes }
        }
        return { session, rawFindings: [], exemptions: [], nodes: [], exemptionsLoaded: false }
      }
      return { session, rawFindings, exemptions: exemptionsResult.list, nodes, exemptionsLoaded: true }
    })
  }, [])

  useEffect(() => {
    const session = sessionFor(projectKey)
    if (!session) return
    let active = true
    void Promise.resolve().then(() => { if (active) void loadStateFindings(session) })
    return () => { active = false }
  }, [projectKey, sessionLease, chapterNumber, loadStateFindings])

  useEffect(() => {
    const refreshIfCurrent = (projectSession: ProjectSessionContext) => {
      const session = sessionFor(projectKey)
      if (!session || !sameProjectSessionContext(session, projectSession) || !isProjectSessionCurrent(session)) return
      void loadStateFindings(session)
    }
    const offState = globalEventBus.on('STATE_CHECK_UPDATED', ({ projectSession }) => refreshIfCurrent(projectSession))
    const offFinalize = globalEventBus.on('FINALIZE_COMPLETE', ({ projectSession }) => refreshIfCurrent(projectSession))
    const offRefresh = globalEventBus.on('REFRESH_RESOURCE', ({ projectSession, resources }) => {
      if (resources.some(kind => kind === 'blueprints' || kind === 'drafts' || kind === 'characterCards' || kind === 'all')) {
        refreshIfCurrent(projectSession)
      }
    })
    return () => { offState(); offFinalize(); offRefresh() }
  }, [projectKey, loadStateFindings])

  const summary = useMemo(() => {
    if (
      !stateStore
      || !stateStore.exemptionsLoaded
      || stateStore.rawFindings.length === 0
      || stateStore.session.leaseId !== sessionLease
      || !isProjectSessionCurrent(stateStore.session)
    ) return null
    const candidates = stateStore.rawFindings.filter(
      finding => finding.chapterNumber > chapterNumber && finding.sourceChapter <= chapterNumber,
    )
    const visible = filterStateFindingsForPreflight(candidates, [], stateStore.exemptions, {
      nodes: stateStore.nodes,
    })
    return summarizeStateFindingsAfterChapter(visible, chapterNumber)
  }, [stateStore, sessionLease, chapterNumber])

  if (!summary) return null
  const { affectedChapterCount: count, firstAffectedChapter: first } = summary
  return (
    <Notice
      tone="warn"
      title={text(
        `后面 ${count} 章还按旧状态写。`,
        `${count} later ${pluralEn(count, 'chapter')} still ${pluralEn(count, 'uses', 'use')} old character states.`,
        `この先の ${count} 章が古い状態のままです。`,
      )}
      actions={(
        <Button
          variant="text"
          size="sm"
          onClick={() => navigate({ kind: 'stage', stage: 'blueprint', chapterNumber: first })}
        >
          {text(`看第 ${first} 章`, `Open chapter ${first}`, `第${first}章を見る`)}
        </Button>
      )}
    />
  )
}
