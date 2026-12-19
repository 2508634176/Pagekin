import type { LocalizedText } from '../i18n/core'
import {
  continuityCheckChapter,
  continuityCheckNode,
  isChapterAsChecked,
  type ContinuityCheckBlueprint,
  type ContinuityCheckNode,
} from '../shared/blueprint-continuity-check'
import { pendingRelationFactKey } from '../shared/blueprint-relation-conflict'
import {
  filterStateFindingsForPreflight,
  stateFactKey,
  stateFindingTitle,
  type StateFinding,
  type StateFindingSubject,
} from '../shared/blueprint-state-check'
import type { ContinuityNode } from '../shared/character-continuity'
import { deathFindingCharacterId, exemptedFactKeys, findBlueprintContinuityRisks } from '../shared/consistency-preflight'
import type {
  BlueprintForPreflight,
  ConsistencyExemption,
  ConsistencyExemptionRevokeInput,
  ConsistencyExemptionSaveInput,
  ConsistencyFinding,
} from '../shared/consistency-preflight'
import type { PendingFinalizedRelationCandidate } from '../shared/finalized-continuity'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import { readBlueprintStateFindings } from './blueprint-state-check'
import { ipc } from './ipc-client'

export interface StateFindingBasisItem {
  node: ContinuityCheckNode
  quote: string | null
}

export interface StateFindingExemptionTarget {
  stableFactKey: string
  subject: StateFindingSubject
  subjectName: string
  targetName?: string
}

export interface PreflightStateCheckDetail {
  issue: string
  eventIds: string[]
  basis: StateFindingBasisItem[]
  targets: StateFindingExemptionTarget[]
}

export type PreflightFinding = ConsistencyFinding & {
  chapterNumber: number
  characterId?: string
  stateCheck?: PreflightStateCheckDetail
}

export type PreflightStateFinding = PreflightFinding & {
  stateCheck: PreflightStateCheckDetail
}

export interface ConsistencyPreflightResult {
  findings: PreflightFinding[]
  exemptions: ConsistencyExemption[]
  statesUnread?: boolean
}

export interface ReadConsistencyPreflightOptions {
  includeStateFindings?: boolean
  persistedBlueprints?: ReadonlyMap<number, ContinuityCheckBlueprint | null>
}

export type ExemptionScope = 'chapter' | 'book'

type ExemptableFinding = Pick<PreflightFinding, 'stableFactKey' | 'chapterNumber' | 'stateCheck'>

export const exemptionChapter = (finding: ExemptableFinding, scope: ExemptionScope) => scope === 'book' ? null : finding.chapterNumber

export function stateExemptionReason(target: StateFindingExemptionTarget, text: LocalizedText): string {
  const { subject, subjectName, targetName } = target
  if (subject.aspect === 'physicalState') return `${subjectName} · ${text('身体状态', 'physical state', '身体の状態')}`
  if (subject.aspect === 'keyItems') return `${subjectName} · ${text('关键物品', 'key items', '重要な持ち物')}`
  if (subject.aspect === 'powerLevel') return `${subjectName} · ${text('实力', 'power level', '実力')}`
  if (targetName) {
    return `${subjectName} · ${text(`与${targetName}的关系`, `relationship with ${targetName}`, `${targetName}との関係`)}`
  }
  return `${subjectName} · ${text('关系', 'relationship', '関係')}`
}

export function toPreflightStateFinding(finding: StateFinding, nodes: readonly ContinuityNode[]): PreflightStateFinding {
  const byEventId = new Map(nodes.map(node => [node.eventId, node]))
  const nameById = new Map<string, string>()
  for (const node of nodes) {
    if (!nameById.has(node.subjectId)) nameById.set(node.subjectId, node.subjectName)
    if (node.aspect === 'relation' && !nameById.has(node.targetId)) nameById.set(node.targetId, node.targetName)
  }
  const basis: StateFindingBasisItem[] = []
  for (const eventId of finding.eventIds) {
    const node = byEventId.get(eventId)
    if (!node) continue
    basis.push({ node: continuityCheckNode(node), quote: node.quote?.text.trim() || null })
  }
  const targets: StateFindingExemptionTarget[] = finding.subjects.map(subject => ({
    stableFactKey: stateFactKey(subject),
    subject,
    subjectName: nameById.get(subject.subjectId) ?? subject.subjectId,
    ...(subject.aspect === 'relation' ? { targetName: nameById.get(subject.targetId) ?? subject.targetId } : {}),
  }))
  return {
    stableFactKey: targets.map(target => target.stableFactKey).join('|'),
    severity: 'warning',
    sourceChapter: finding.sourceChapter,
    evidence: basis.map(item => item.quote || item.node.value).filter(Boolean).join('；'),
    issue: stateFindingTitle(finding.sourceChapter),
    suggestion: { zhCN: '', enUS: '', jaJP: '' },
    chapterNumber: finding.chapterNumber,
    stateCheck: {
      issue: finding.issue,
      eventIds: finding.eventIds,
      basis,
      targets,
    },
  }
}

function alreadyExemptForScope(
  exemptions: readonly ConsistencyExemption[],
  chapterNumber: number,
  scope: ExemptionScope,
): Set<string> {
  if (scope === 'chapter') return exemptedFactKeys(exemptions, chapterNumber)
  return new Set(
    exemptions
      .filter(exemption => !exemption.revoked && exemption.chapterNumber === null)
      .map(exemption => exemption.stableFactKey),
  )
}

export async function saveFindingExemption(
  session: ProjectSessionContext,
  finding: ExemptableFinding,
  scope: ExemptionScope,
  text: LocalizedText,
  existingExemptions: readonly ConsistencyExemption[] = [],
) {
  const chapter = exemptionChapter(finding, scope)
  if (finding.stateCheck && finding.stateCheck.targets.length > 0) {
    const covered = alreadyExemptForScope(existingExemptions, finding.chapterNumber, scope)
    const missing = finding.stateCheck.targets.filter(target => !covered.has(target.stableFactKey))
    if (missing.length === 0) {
      return { success: true, savedKeys: [] as string[], savedExemptions: [] as ConsistencyExemption[] }
    }
    const entries: ConsistencyExemptionSaveInput[] = missing.map(target => ({
      stableFactKey: target.stableFactKey,
      reason: stateExemptionReason(target, text),
      chapterNumber: chapter,
    }))
    const result = entries.length === 1
      ? await ipc.invokeWithProjectSession(session, 'db:consistency-exemption-save', entries[0]!.stableFactKey, entries[0]!.reason, chapter, session.projectPath)
      : await ipc.invokeWithProjectSession(session, 'db:consistency-exemption-save-many', entries, session.projectPath)
    const savedExemptions: ConsistencyExemption[] = result.success
      ? entries.map(entry => ({ ...entry, revoked: false }))
      : []
    return { ...result, savedKeys: savedExemptions.map(entry => entry.stableFactKey), savedExemptions }
  }
  const reason = scope === 'book'
    ? text('作者确认全书都是有意安排', 'The author confirmed this is intentional throughout the book.', '作品全体で意図した設定であると作者が確認しました。')
    : text('作者确认是有意安排', 'The author confirmed this is intentional.', '意図した設定であると作者が確認しました。')
  const result = await ipc.invokeWithProjectSession(session, 'db:consistency-exemption-save', finding.stableFactKey, reason, chapter, session.projectPath)
  const savedExemptions: ConsistencyExemption[] = result.success
    ? [{ stableFactKey: finding.stableFactKey, reason, revoked: false, chapterNumber: chapter }]
    : []
  return { ...result, savedKeys: savedExemptions.map(entry => entry.stableFactKey), savedExemptions }
}

export async function revokeFindingExemption(
  session: ProjectSessionContext,
  finding: ExemptableFinding,
  scope: ExemptionScope,
  keysToRevoke?: readonly string[],
) {
  const chapter = exemptionChapter(finding, scope)
  const keys = keysToRevoke
    ? [...keysToRevoke]
    : finding.stateCheck && finding.stateCheck.targets.length > 0
      ? finding.stateCheck.targets.map(target => target.stableFactKey)
      : [finding.stableFactKey]
  if (keys.length === 0) return { success: true }
  if (keys.length === 1) {
    return ipc.invokeWithProjectSession(session, 'db:consistency-exemption-revoke', keys[0]!, chapter, session.projectPath)
  }
  const entries: ConsistencyExemptionRevokeInput[] = keys.map(stableFactKey => ({ stableFactKey, chapterNumber: chapter }))
  return ipc.invokeWithProjectSession(session, 'db:consistency-exemption-revoke-many', entries, session.projectPath)
}

export async function readConsistencyPreflight(
  session: ProjectSessionContext,
  blueprints: readonly BlueprintForPreflight[],
  options: ReadConsistencyPreflightOptions = {},
): Promise<ConsistencyPreflightResult> {
  const includeStateFindings = options.includeStateFindings ?? true
  const [rawExemptions, rawHints, rawStoredNodes, rawPendingRelations, rawStateFindings] = await Promise.all([
    ipc.invokeWithProjectSession(session, 'db:consistency-exemption-list', session.projectPath),
    ipc.invokeWithProjectSession(session, 'db:blueprint-relationship-hints', [...blueprints], session.projectPath)
      .catch((): Record<number, unknown> => ({})),
    ipc.invokeWithProjectSession(session, 'db:character-continuity-preflight-nodes', session.projectPath)
      .catch((): null => null),
    ipc.invokeWithProjectSession(session, 'finalized-character:list-relation-candidates')
      .catch((): PendingFinalizedRelationCandidate[] => []),
    includeStateFindings
      ? readBlueprintStateFindings(session).catch((): StateFinding[] => [])
      : Promise.resolve<StateFinding[]>([]),
  ])
  const exemptions = Array.isArray(rawExemptions) ? rawExemptions : []
  const hints = rawHints ?? {}
  const storedNodes = Array.isArray(rawStoredNodes) ? rawStoredNodes : null
  const nodes = storedNodes ?? []
  const pendingRelations = Array.isArray(rawPendingRelations) ? rawPendingRelations : []
  const stateFindingsInput = Array.isArray(rawStateFindings) ? rawStateFindings : []
  const subjects = new Map([
    ...nodes.map(node => [`relation:${node.eventId}`, node.subjectId] as const),
    ...pendingRelations.map(candidate => [pendingRelationFactKey(candidate.candidateKey), candidate.sourceId] as const),
  ])
  let projectionsUnread = false
  const fixedGroups = await Promise.all(blueprints.map(async blueprint => {
    const rawProjections = await ipc.invokeWithProjectSession(
      session, 'db:continuity-list-before', blueprint.chapterNumber, session.projectPath,
    )
    const projections = Array.isArray(rawProjections) ? rawProjections : []
    if (!Array.isArray(rawProjections)) projectionsUnread = true
    const blueprintWithHints = { ...blueprint, relationshipHints: hints[blueprint.chapterNumber] }
    const decorate = (finding: ConsistencyFinding): PreflightFinding => ({
      ...finding,
      chapterNumber: blueprint.chapterNumber,
      characterId: deathFindingCharacterId(finding.stableFactKey) ?? subjects.get(finding.stableFactKey),
    })
    const visible = findBlueprintContinuityRisks(projections, blueprintWithHints, exemptions, nodes, pendingRelations).map(decorate)
    const raw = stateFindingsInput.length > 0
      ? findBlueprintContinuityRisks(projections, blueprintWithHints, [], nodes, pendingRelations).map(decorate)
      : visible
    return { visible, raw }
  }))
  const fixedFindings = fixedGroups.flatMap(group => group.visible)
  const rawFixedFindings = fixedGroups.flatMap(group => group.raw)
  const stateChapters = new Set(stateFindingsInput.map(finding => finding.chapterNumber))
  const eligibleChapters = new Set<number>()
  if (stateChapters.size > 0) {
    await Promise.all(blueprints.map(async blueprint => {
      if (!stateChapters.has(blueprint.chapterNumber)) return
      const persisted = options.persistedBlueprints?.has(blueprint.chapterNumber)
        ? options.persistedBlueprints.get(blueprint.chapterNumber) ?? null
        : await ipc.invokeWithProjectSession(session, 'db:blueprint-get', blueprint.chapterNumber, session.projectPath)
          .catch(() => null)
      if (persisted !== null && isChapterAsChecked(continuityCheckChapter(persisted), blueprint)) {
        eligibleChapters.add(blueprint.chapterNumber)
      }
    }))
  }
  const stateFindings = filterStateFindingsForPreflight(stateFindingsInput, rawFixedFindings, exemptions, {
    chapters: eligibleChapters,
    nodes,
  }).map(finding => toPreflightStateFinding(finding, nodes))
  const findings = [...fixedFindings, ...stateFindings].sort((left, right) => left.chapterNumber - right.chapterNumber)
  return { findings, exemptions, statesUnread: storedNodes === null || projectionsUnread }
}
