import type { LocalizedText } from '../i18n/core'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import type { BlueprintForPreflight, ConsistencyExemption, ConsistencyFinding } from '../shared/consistency-preflight'
import { pendingRelationFactKey } from '../shared/blueprint-relation-conflict'
import { deathFindingKey, findBlueprintContinuityRisks } from '../shared/consistency-preflight'
import type { PendingFinalizedRelationCandidate } from '../shared/finalized-continuity'
import { ipc } from './ipc-client'

export type PreflightFinding = ConsistencyFinding & { chapterNumber: number; characterId?: string }

export interface ConsistencyPreflightResult {
  findings: PreflightFinding[]
  exemptions: ConsistencyExemption[]
}

export type ExemptionScope = 'chapter' | 'book'

type ExemptableFinding = Pick<PreflightFinding, 'stableFactKey' | 'chapterNumber'>

export const exemptionChapter = (finding: ExemptableFinding, scope: ExemptionScope) => scope === 'book' ? null : finding.chapterNumber

export function saveFindingExemption(
  session: ProjectSessionContext,
  finding: ExemptableFinding,
  scope: ExemptionScope,
  text: LocalizedText,
) {
  const reason = scope === 'book'
    ? text('作者确认全书都是有意安排', 'The author confirmed this is intentional throughout the book.', '作品全体で意図した設定であると作者が確認しました。')
    : text('作者确认是有意安排', 'The author confirmed this is intentional.', '意図した設定であると作者が確認しました。')
  return ipc.invokeWithProjectSession(session, 'db:consistency-exemption-save', finding.stableFactKey, reason, exemptionChapter(finding, scope), session.projectPath)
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
  const nodes = await ipc.invokeWithProjectSession(session, 'db:character-continuity-preflight-nodes', session.projectPath)
  const pendingRelations = await ipc.invokeWithProjectSession(session, 'finalized-character:list-relation-candidates')
    .catch((): PendingFinalizedRelationCandidate[] => [])
  const subjects = new Map([
    ...nodes.flatMap(node => [[`relation:${node.eventId}`, node.subjectId], [deathFindingKey(node.subjectId), node.subjectId]] as const),
    ...pendingRelations.map(candidate => [pendingRelationFactKey(candidate.candidateKey), candidate.sourceId] as const),
  ])
  const findings = (await Promise.all(blueprints.map(async blueprint => {
    const projections = await ipc.invokeWithProjectSession(
      session, 'db:continuity-list-before', blueprint.chapterNumber, session.projectPath,
    )
    return findBlueprintContinuityRisks(projections, { ...blueprint, relationshipHints: hints[blueprint.chapterNumber] }, exemptions, nodes, pendingRelations)
      .map(finding => ({ ...finding, chapterNumber: blueprint.chapterNumber, characterId: subjects.get(finding.stableFactKey) }))
  }))).flat()
  return { findings, exemptions }
}
