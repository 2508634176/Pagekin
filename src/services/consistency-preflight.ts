import type { LocalizedText } from '../i18n/core'
import { continuityCheckChapter, continuityCheckNode, isChapterAsChecked, type ContinuityCheckNode } from '../shared/blueprint-continuity-check'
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
import type { BlueprintForPreflight, ConsistencyExemption, ConsistencyFinding } from '../shared/consistency-preflight'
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
  subjects: StateFindingSubject[]
  stableFactKeys: string[]
  basis: StateFindingBasisItem[]
  targets: StateFindingExemptionTarget[]
}

export type PreflightFinding = ConsistencyFinding & {
  chapterNumber: number
  characterId?: string
  stateCheck?: PreflightStateCheckDetail
}

export interface ConsistencyPreflightResult {
  findings: PreflightFinding[]
  exemptions: ConsistencyExemption[]
  statesUnread?: boolean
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

export function toPreflightStateFinding(finding: StateFinding, nodes: readonly ContinuityNode[]): PreflightFinding {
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
  const stableFactKeys = targets.map(target => target.stableFactKey)
  return {
    stableFactKey: stableFactKeys.join('|'),
    severity: 'warning',
    sourceChapter: finding.sourceChapter,
    evidence: basis.map(item => item.quote || item.node.value).filter(Boolean).join('；'),
    issue: stateFindingTitle(finding.sourceChapter),
    suggestion: { zhCN: '', enUS: '', jaJP: '' },
    chapterNumber: finding.chapterNumber,
    stateCheck: {
      issue: finding.issue,
      eventIds: finding.eventIds,
      subjects: finding.subjects,
      stableFactKeys,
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
    if (missing.length === 0) return { success: true, savedKeys: [] as string[] }
    const entries = missing.map(target => ({
      stableFactKey: target.stableFactKey,
      reason: stateExemptionReason(target, text),
      chapterNumber: chapter,
    }))
    const result = entries.length === 1
      ? await ipc.invokeWithProjectSession(session, 'db:consistency-exemption-save', entries[0]!.stableFactKey, entries[0]!.reason, chapter, session.projectPath)
      : await ipc.invokeWithProjectSession(session, 'db:consistency-exemption-save-many', entries, session.projectPath)
    return { ...result, savedKeys: result.success ? entries.map(entry => entry.stableFactKey) : [] }
  }
  const reason = scope === 'book'
    ? text('作者确认全书都是有意安排', 'The author confirmed this is intentional throughout the book.', '作品全体で意図した設定であると作者が確認しました。')
    : text('作者确认是有意安排', 'The author confirmed this is intentional.', '意図した設定であると作者が確認しました。')
  const result = await ipc.invokeWithProjectSession(session, 'db:consistency-exemption-save', finding.stableFactKey, reason, chapter, session.projectPath)
  return { ...result, savedKeys: result.success ? [finding.stableFactKey] : [] }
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
    : finding.stateCheck && finding.stateCheck.stableFactKeys.length > 0
      ? finding.stateCheck.stableFactKeys
      : [finding.stableFactKey]
  if (keys.length === 0) return { success: true }
  if (keys.length === 1) {
    return ipc.invokeWithProjectSession(session, 'db:consistency-exemption-revoke', keys[0]!, chapter, session.projectPath)
  }
  return ipc.invokeWithProjectSession(
    session,
    'db:consistency-exemption-revoke-many',
    keys.map(stableFactKey => ({ stableFactKey, chapterNumber: chapter })),
    session.projectPath,
  )
}

export async function readConsistencyPreflight(
  session: ProjectSessionContext,
  blueprints: readonly BlueprintForPreflight[],
): Promise<ConsistencyPreflightResult> {
  const exemptions = await ipc.invokeWithProjectSession(
    session, 'db:consistency-exemption-list', session.projectPath,
  )
  const hints = await ipc.invokeWithProjectSession(
    session, 'db:blueprint-relationship-hints', [...blueprints], session.projectPath,
  ).catch((): Record<number, unknown> => ({}))
  const storedNodes = await ipc.invokeWithProjectSession(session, 'db:character-continuity-preflight-nodes', session.projectPath)
    .catch((): null => null)
  const nodes = storedNodes ?? []
  const pendingRelations = await ipc.invokeWithProjectSession(session, 'finalized-character:list-relation-candidates')
    .catch((): PendingFinalizedRelationCandidate[] => [])
  const rawStateFindings = await readBlueprintStateFindings(session).catch((): StateFinding[] => [])
  const subjects = new Map([
    ...nodes.map(node => [`relation:${node.eventId}`, node.subjectId] as const),
    ...pendingRelations.map(candidate => [pendingRelationFactKey(candidate.candidateKey), candidate.sourceId] as const),
  ])
  const fixedFindings = (await Promise.all(blueprints.map(async blueprint => {
    const projections = await ipc.invokeWithProjectSession(
      session, 'db:continuity-list-before', blueprint.chapterNumber, session.projectPath,
    )
    return findBlueprintContinuityRisks(projections, { ...blueprint, relationshipHints: hints[blueprint.chapterNumber] }, exemptions, nodes, pendingRelations)
      .map(finding => ({ ...finding, chapterNumber: blueprint.chapterNumber, characterId: deathFindingCharacterId(finding.stableFactKey) ?? subjects.get(finding.stableFactKey) }))
  }))).flat()
  const stateChapters = new Set(rawStateFindings.map(finding => finding.chapterNumber))
  const eligibleChapters = new Set<number>()
  await Promise.all(blueprints.map(async blueprint => {
    if (!stateChapters.has(blueprint.chapterNumber)) return
    const persisted = await ipc.invokeWithProjectSession(session, 'db:blueprint-get', blueprint.chapterNumber, session.projectPath)
      .catch(() => undefined)
    if (persisted === undefined || (persisted !== null && isChapterAsChecked(continuityCheckChapter(persisted), { ...blueprint, notesUpdatedAt: persisted.notesUpdatedAt }))) {
      eligibleChapters.add(blueprint.chapterNumber)
    }
  }))
  const stateFindings = filterStateFindingsForPreflight(rawStateFindings, fixedFindings, exemptions, eligibleChapters)
    .map(finding => toPreflightStateFinding(finding, nodes))
  const findings = [...fixedFindings, ...stateFindings].sort((left, right) => left.chapterNumber - right.chapterNumber)
  return { findings, exemptions, statesUnread: storedNodes === null }
}
