import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readBlueprintStateFindings } from '../../../services/blueprint-state-check'
import {
  exemptionChapter,
  readConsistencyPreflight,
  revokeFindingExemption,
  saveFindingExemption,
  stateExemptionReason,
  toPreflightStateFinding,
  type ExemptionScope,
  type PreflightFinding,
} from '../../../services/consistency-preflight'
import { ipc } from '../../../services/ipc-client'
import { filterStateFindingsForPreflight, type StateFinding } from '../../../shared/blueprint-state-check'
import type { ContinuityNode } from '../../../shared/character-continuity'
import type { BlueprintForPreflight, ConsistencyExemption } from '../../../shared/consistency-preflight'
import { globalEventBus } from '../../../shared/event-bus'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import { sameProjectSessionContext } from '../../../shared/project-session-context'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'
import { toast } from '../../ui/Toast'

interface Exempted { session: ProjectSessionContext; chapterNumber: number; finding: PreflightFinding; scope: ExemptionScope; savedKeys: string[] }
interface LatestCheck { session: ProjectSessionContext; blueprint: BlueprintForPreflight }
interface Notices { session: ProjectSessionContext; byChapter: ReadonlyMap<number, { findings: PreflightFinding[]; statesUnread?: boolean }> }
interface StateStore {
  session: ProjectSessionContext
  rawFindings: StateFinding[]
  exemptions: ConsistencyExemption[]
  nodes: ContinuityNode[]
}

function sessionFor(projectKey: string) {
  const session = captureProjectSession(useProjectStore.getState().currentProject)
  return session && isProjectSessionPath(session, projectKey) ? session : null
}

export function useBlueprintContinuityNotice(projectKey: string) {
  const sessionLease = useProjectStore(s => s.currentProject?.sessionLease)
  const [notices, setNotices] = useState<Notices | null>(null)
  const [stateStore, setStateStore] = useState<StateStore | null>(null)
  const [exempted, setExempted] = useState<Exempted | null>(null)
  const [busy, setBusy] = useState(false)
  const latestChecks = useRef(new Map<number, LatestCheck>())
  const stateReads = useRef(new LatestRequestGate())

  const loadStateFindings = useCallback(async (session: ProjectSessionContext) => {
    const request = stateReads.current.begin()
    const rawFindings = await readBlueprintStateFindings(session).catch((): StateFinding[] => [])
    if (!stateReads.current.isLatest(request) || !isProjectSessionCurrent(session)) return
    if (rawFindings.length === 0) {
      setStateStore({ session, rawFindings: [], exemptions: [], nodes: [] })
      return
    }
    const [exemptions, nodes] = await Promise.all([
      ipc.invokeWithProjectSession(session, 'db:consistency-exemption-list', session.projectPath).catch((): ConsistencyExemption[] => []),
      ipc.invokeWithProjectSession(session, 'db:character-continuity-preflight-nodes', session.projectPath).catch((): ContinuityNode[] => []),
    ])
    if (!stateReads.current.isLatest(request) || !isProjectSessionCurrent(session)) return
    setStateStore({ session, rawFindings, exemptions, nodes })
  }, [])

  useEffect(() => {
    const session = sessionFor(projectKey)
    if (!session) return
    let active = true
    void Promise.resolve().then(() => { if (active) void loadStateFindings(session) })
    return () => { active = false }
  }, [projectKey, sessionLease, loadStateFindings])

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

  const check = useCallback(async (session: ProjectSessionContext, blueprints: readonly BlueprintForPreflight[]) => {
    const requests = blueprints.map((blueprint): LatestCheck => ({ session, blueprint }))
    for (const request of requests) latestChecks.current.set(request.blueprint.chapterNumber, request)
    const result = await readConsistencyPreflight(session, blueprints).catch((): null => null)
    if (!isProjectSessionCurrent(session)) return
    const fresh = requests.filter(request => latestChecks.current.get(request.blueprint.chapterNumber) === request)
    if (fresh.length === 0) return
    if (!result || result.statesUnread) {
      const { text } = useLocaleStore.getState()
      toast.warning(result
        ? text('人物状态没读到，这次没查完。', 'Character states could not be read, so this check is incomplete.', '人物の状態を読み込めず、確認は完了していません。')
        : text('前后矛盾没查成，下次保存会再查。', 'Couldn’t check for contradictions. The next save checks again.', '矛盾を確認できませんでした。次の保存時にもう一度確認します。'))
    }
    if (!result) return
    setNotices(current => {
      const byChapter = new Map(current && sameProjectSessionContext(current.session, session) ? current.byChapter : [])
      for (const { blueprint: { chapterNumber } } of fresh) {
        const previous = byChapter.get(chapterNumber)
        if (result.statesUnread && previous?.findings.length && !previous.statesUnread) continue
        byChapter.set(chapterNumber, {
          findings: result.findings.filter(finding => finding.chapterNumber === chapterNumber && !finding.stateCheck),
          statesUnread: result.statesUnread,
        })
      }
      return { session, byChapter }
    })
  }, [])

  const notice = useCallback((chapterNumber: number | undefined) => {
    if (chapterNumber === undefined || !notices || !isProjectSessionCurrent(notices.session)) return null
    return notices.byChapter.get(chapterNumber) ?? null
  }, [notices])

  const visibleStateByChapter = useMemo(() => {
    const byChapter = new Map<number, PreflightFinding[]>()
    if (!stateStore || stateStore.rawFindings.length === 0 || !isProjectSessionCurrent(stateStore.session)) return byChapter
    const fixedFindings = notices && sameProjectSessionContext(notices.session, stateStore.session)
      ? [...notices.byChapter.values()].flatMap(entry => entry.findings)
      : []
    const visible = filterStateFindingsForPreflight(stateStore.rawFindings, fixedFindings, stateStore.exemptions)
    for (const finding of visible) {
      const converted = toPreflightStateFinding(finding, stateStore.nodes)
      const list = byChapter.get(finding.chapterNumber)
      if (list) list.push(converted)
      else byChapter.set(finding.chapterNumber, [converted])
    }
    return byChapter
  }, [stateStore, notices])

  const visibleStateEventIds = useMemo(() => {
    const byChapter = new Map<number, StateFinding[]>()
    if (!stateStore || stateStore.rawFindings.length === 0 || !isProjectSessionCurrent(stateStore.session)) return byChapter
    const fixedFindings = notices && sameProjectSessionContext(notices.session, stateStore.session)
      ? [...notices.byChapter.values()].flatMap(entry => entry.findings)
      : []
    for (const finding of filterStateFindingsForPreflight(stateStore.rawFindings, fixedFindings, stateStore.exemptions)) {
      const list = byChapter.get(finding.chapterNumber)
      if (list) list.push(finding)
      else byChapter.set(finding.chapterNumber, [finding])
    }
    return byChapter
  }, [stateStore, notices])

  const exempt = async (chapterNumber: number, finding: PreflightFinding, scope: ExemptionScope) => {
    if (busy) return
    const session = finding.stateCheck
      ? (stateStore && isProjectSessionCurrent(stateStore.session) ? stateStore.session : sessionFor(projectKey))
      : (notice(chapterNumber) && notices ? notices.session : null)
    if (!session || !isProjectSessionCurrent(session)) return
    const { text } = useLocaleStore.getState()
    setBusy(true)
    try {
      const saved = await saveFindingExemption(session, finding, scope, text, finding.stateCheck ? stateStore?.exemptions : undefined).catch(() => null)
      if (!saved?.success) {
        toast.error(text('没记下，提示还在。再点一次试试。', 'Not saved. The reminder stays. Try again.', '記録できず、引き続き表示されます。もう一度お試しください。'))
        return
      }
      if (finding.stateCheck) {
        const chapter = exemptionChapter(finding, scope)
        const savedSet = new Set(saved.savedKeys)
        const added: ConsistencyExemption[] = finding.stateCheck.targets
          .filter(target => savedSet.has(target.stableFactKey))
          .map(target => ({
            stableFactKey: target.stableFactKey,
            reason: stateExemptionReason(target, text),
            revoked: false,
            chapterNumber: chapter,
          }))
        setExempted({ session, chapterNumber, finding, scope, savedKeys: saved.savedKeys })
        setStateStore(current => current && sameProjectSessionContext(current.session, session)
          ? { ...current, exemptions: [...current.exemptions, ...added] }
          : current)
      } else {
        for (const [number, entry] of latestChecks.current) {
          if (scope === 'book' || number === chapterNumber) latestChecks.current.set(number, { ...entry })
        }
        setExempted({ session, chapterNumber, finding, scope, savedKeys: saved.savedKeys })
        setNotices(current => current && { ...current, byChapter: new Map([...current.byChapter].map(([number, entry]) => [number,
          scope === 'book' || number === chapterNumber
            ? { ...entry, findings: entry.findings.filter(item => item.stableFactKey !== finding.stableFactKey) }
            : entry])) })
      }
    } finally {
      setBusy(false)
    }
  }

  const undo = async () => {
    if (!exempted || busy) return
    setBusy(true)
    try {
      const { session, chapterNumber, finding, scope, savedKeys } = exempted
      const revoked = await revokeFindingExemption(session, finding, scope, savedKeys).catch(() => null)
      if (!revoked?.success) {
        const { text } = useLocaleStore.getState()
        toast.error(text('没撤销，这条还是不提示。再点一次试试。', 'Not undone. This stays dismissed. Try again.', '取り消せなかったため、引き続き表示されません。もう一度お試しください。'))
        return
      }
      setExempted(null)
      if (finding.stateCheck) {
        const chapter = exemptionChapter(finding, scope)
        const revokedKeys = new Set(savedKeys)
        setStateStore(current => current && sameProjectSessionContext(current.session, session)
          ? {
            ...current,
            exemptions: current.exemptions.map(item => (
              revokedKeys.has(item.stableFactKey) && item.chapterNumber === chapter ? { ...item, revoked: true } : item
            )),
          }
          : current)
        await loadStateFindings(session)
      } else {
        const latest = [...latestChecks.current.values()].filter(entry => sameProjectSessionContext(entry.session, session))
        await check(session, latest.map(entry => entry.blueprint).filter(blueprint => scope === 'book' || blueprint.chapterNumber === chapterNumber))
      }
    } finally {
      setBusy(false)
    }
  }

  const clearExempted = useCallback(() => setExempted(null), [])
  const clear = useCallback(() => { latestChecks.current.clear(); setNotices(null); setExempted(null) }, [])

  return {
    busy,
    check,
    clear,
    clearExempted,
    findings: (chapterNumber: number | undefined) => notice(chapterNumber)?.findings ?? [],
    stateFindings: (chapterNumber: number | undefined) => (chapterNumber === undefined ? [] : visibleStateByChapter.get(chapterNumber) ?? []),
    visibleStateByChapter: visibleStateEventIds,
    exempted: (chapterNumber: number | undefined) => exempted && exempted.chapterNumber === chapterNumber && isProjectSessionCurrent(exempted.session) ? exempted : null,
    exempt,
    undo,
  }
}

export type BlueprintContinuityNotice = ReturnType<typeof useBlueprintContinuityNotice>
