import type { BlueprintBridge } from './blueprint-bridge-fields'
import { findRelationReversals, findUndecidedRelations } from './blueprint-relation-conflict'
import { firstVisibleChapter, latestNodesBefore, supersedesNode, knownBeforeWriting, withoutOutcomesAdoptedFrom, type CharacterStateNode, type ContinuityNode, type LatestContinuityNodes } from './character-continuity'
import { isAliveState, isDeathState } from './character-death-state'
import { characterRosterIdentityKey } from './character-roster'
import type { FinalizedContinuityProjection, PendingFinalizedRelationCandidate } from './finalized-continuity'

export interface ConsistencyExemption {
  stableFactKey: string
  reason: string
  revoked: boolean
  chapterNumber: number | null
}

export interface ConsistencyExemptionSaveInput {
  stableFactKey: string
  reason: string
  chapterNumber: number | null
}

export interface ConsistencyExemptionRevokeInput {
  stableFactKey: string
  chapterNumber: number | null
}

interface FindingText { zhCN: string; enUS: string; jaJP?: string }

export interface ConsistencyFinding {
  stableFactKey: string
  severity: 'warning'
  sourceChapter: number
  authorSetting?: true
  evidence: string
  issue: FindingText
  suggestion: FindingText
}

export interface ReviewLike {
  summary?: string
  items?: Array<Record<string, unknown>>
  [key: string]: unknown
}

export interface BlueprintForPreflight extends BlueprintBridge {
  chapterNumber: number
  title: string
  role: string
  purpose: string
  keyEvents: string
  characters: string[]
  suspenseHook: string
  userGuidance: string
  notes: string
  relationshipHints?: unknown
}

function normalizedKeyPart(value: string): string {
  return value.trim().replace(/\s+/gu, ' ')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function isExplicitTerminalSubject(statement: string, entity: string): boolean {
  const subject = escapeRegExp(entity)
  const divider = String.raw`[\s|:：,，、—-]*`
  const chinese = new RegExp(
    `${subject}${divider}(?:(?:已经|已|被确认(?:为)?|被证实(?:为)?)${divider})?(?:死亡|身亡|牺牲|去世)`,
    'u',
  )
  const english = new RegExp(
    String.raw`${subject}[\s|:,-]+(?:(?:is|was|has(?: been)?)\s+)?(?:dead|died|deceased)\b`,
    'iu',
  )
  return chinese.test(statement) || english.test(statement)
}

export function continuityStableFactKey(fact: {
  category: string
  sourceChapter: number
  entities: string[]
  statement: string
}): string {
  const identity = [
    fact.category,
    fact.sourceChapter,
    fact.entities.map(normalizedKeyPart).sort().join(','),
    normalizedKeyPart(fact.statement),
  ].join(':')
  return `fact:${factHash(identity)}`
}

export function factHash(identity: string): string {
  let hash = 0xcbf29ce484222325n
  for (const character of identity) {
    hash ^= BigInt(character.codePointAt(0) ?? 0)
    hash = BigInt.asUintN(64, hash * 0x100000001b3n)
  }
  return hash.toString(16).padStart(16, '0')
}

interface BlueprintRuleContext {
  blueprint: BlueprintForPreflight
  projections: readonly FinalizedContinuityProjection[]
  exempted: ReadonlySet<string>
  nodes: readonly ContinuityNode[]
  continuity: LatestContinuityNodes
  pendingRelations: readonly PendingFinalizedRelationCandidate[]
}

interface DeathFact { subject: string; finding: ConsistencyFinding }

function scheduledDeathFacts(projections: readonly FinalizedContinuityProjection[], blueprint: BlueprintForPreflight): DeathFact[] {
  const characters = new Set(blueprint.characters.map(normalizedKeyPart))
  return projections.flatMap(projection => (
    projection.sourceStatus === 'current' ? (projection.facts ?? []) : []
  ).flatMap((fact) => {
    if (fact.category !== 'character-state') return []
    const subject = fact.entities
      .map(normalizedKeyPart)
      .find(entity => characters.has(entity) && isExplicitTerminalSubject(fact.statement, entity))
    if (!subject) return []
    return [{ subject, finding: {
      stableFactKey: continuityStableFactKey(fact),
      severity: 'warning' as const,
      sourceChapter: fact.sourceChapter,
      evidence: fact.evidence,
      issue: {
        zhCN: `定稿正文绑定的派生索引提示“${subject}”处于死亡终态，但当前蓝图仍将其列为出场角色。请对照原文确认语义。`,
        enUS: `A derived index bound to finalized prose marks “${subject}” as dead, but the current blueprint still schedules the character to appear. Confirm the meaning against the prose.`,
      },
      suggestion: {
        zhCN: '调整蓝图，或说明这是回忆、幻象等刻意安排。',
        enUS: 'Adjust the blueprint, or record an intentional device such as a flashback or vision.',
      },
    } }]
  }))
}

export function frozenDeathFactFindings(projections: readonly FinalizedContinuityProjection[], blueprint: BlueprintForPreflight,
  exemptions: readonly ConsistencyExemption[]): ConsistencyFinding[] {
  const exempted = exemptedFactKeys(exemptions, blueprint.chapterNumber)
  return scheduledDeathFacts(projections, blueprint).map(fact => fact.finding).filter(finding => !exempted.has(finding.stableFactKey))
}

export const deathFindingKey = (characterId: string, chapter: number) => `death:${chapter}:${characterId}`
export const deathFindingCharacterId = (stableFactKey: string) => /^death:\d+:(.+)$/su.exec(stableFactKey)?.[1]

function deathFinding(name: string, basis: Pick<ConsistencyFinding, 'stableFactKey' | 'sourceChapter' | 'authorSetting' | 'evidence'>): ConsistencyFinding {
  const chapter = basis.authorSetting ? 0 : basis.sourceChapter
  return {
    ...basis,
    severity: 'warning',
    issue: {
      zhCN: `${name}${chapter ? `第 ${chapter} 章` : ''}已死，这一章仍安排其出场。`,
      enUS: `${name} ${chapter ? `died in chapter ${chapter}` : 'is already dead'} but is still cast in this chapter.`,
      jaJP: `${name}は${chapter ? `第${chapter}章で` : 'すでに'}死亡していますが、この章にまだ登場します。`,
    },
    suggestion: {
      zhCN: `从出场人物里去掉${name}；写的是回忆就点「这是有意安排」。`,
      enUS: `Remove ${name} from the characters, or choose “This is intentional” for a flashback.`,
      jaJP: `登場人物から${name}を外すか、回想なら「意図した設定です」を選んでください。`,
    },
  }
}

interface LifeRecord { chapter: number; rank: number; life: 'dead' | 'alive' | 'unclear'; node?: CharacterStateNode; fact?: DeathFact }

function bodyStatesAtStartOf(nodes: readonly ContinuityNode[], chapter: number): CharacterStateNode[] {
  const latest = new Map<string, CharacterStateNode>()
  for (const node of withoutOutcomesAdoptedFrom(nodes, chapter)) {
    if (node.aspect !== 'physicalState' || firstVisibleChapter(node) > chapter) continue
    const key = JSON.stringify([node.subjectId, node.effectiveChapter])
    const current = latest.get(key)
    if (!current || supersedesNode(node, current)) latest.set(key, node)
  }
  return [...latest.values()]
}

function lifeOf({ value, subjectName, provenance }: CharacterStateNode): LifeRecord['life'] {
  if (isDeathState(value, subjectName)) return 'dead'
  return isAliveState(value, subjectName) || (provenance.kind === 'author' && value === '') ? 'alive' : 'unclear'
}

function currentDeath(records: readonly LifeRecord[]): LifeRecord[] {
  const known = records.filter(record => record.life !== 'unclear').sort((left, right) => left.chapter - right.chapter || left.rank - right.rank)
  return known.slice(known.map(record => record.life).lastIndexOf('alive') + 1)
}

function deathBasis(death: readonly LifeRecord[], characterId: string | undefined): Parameters<typeof deathFinding>[1] {
  const { chapter, node, fact } = death[0]!
  if (!node) {
    const { stableFactKey, sourceChapter, evidence } = fact!.finding
    return { stableFactKey: characterId === undefined ? stableFactKey : deathFindingKey(characterId, chapter), sourceChapter, evidence }
  }
  const unknownChapter = node.provenance.kind === 'legacy' && node.provenance.authorChapter === undefined
  return {
    stableFactKey: deathFindingKey(node.subjectId, chapter), sourceChapter: unknownChapter ? 0 : chapter,
    ...(node.provenance.kind === 'author' || (node.provenance.kind === 'legacy' && !unknownChapter) ? { authorSetting: true as const } : {}), evidence: node.quote?.text.trim() || node.value,
  }
}

function deadCharacterScheduled({ blueprint, projections, exempted, nodes }: BlueprintRuleContext): ConsistencyFinding[] {
  const cast = new Set(blueprint.characters.map(characterRosterIdentityKey))
  const characters = new Map<string, { name: string; id?: string; records: LifeRecord[] }>()
  const add = (name: string, record: LifeRecord) => {
    const identity = characterRosterIdentityKey(name)
    if (!cast.has(identity)) return
    const character = characters.get(identity) ?? { name, records: [] }
    character.id ??= record.node?.subjectId
    character.records.push(record)
    characters.set(identity, character)
  }
  for (const node of bodyStatesAtStartOf(nodes, blueprint.chapterNumber)) {
    add(node.subjectName, { chapter: node.effectiveChapter, rank: node.provenance.kind === 'derived' ? 0 : 2, life: lifeOf(node), node })
  }
  for (const fact of scheduledDeathFacts(projections, blueprint)) add(fact.subject, { chapter: fact.finding.sourceChapter, rank: 1, life: 'dead', fact })
  return [...characters.values()].flatMap(({ name, id, records }) => {
    const death = currentDeath(records)
    if (!death.length || death.some(({ fact }) => fact && exempted.has(fact.finding.stableFactKey))) return []
    return [deathFinding(name, deathBasis(death, id))]
  })
}

const BLUEPRINT_CONTINUITY_RULES: ReadonlyArray<(context: BlueprintRuleContext) => ConsistencyFinding[]> = [
  deadCharacterScheduled,
  ({ blueprint, continuity }) => findRelationReversals(blueprint, continuity),
  ({ blueprint, pendingRelations }) => findUndecidedRelations(blueprint, pendingRelations),
]

export function exemptedFactKeys(exemptions: readonly ConsistencyExemption[], chapterNumber: number): Set<string> {
  return new Set(exemptions
    .filter(exemption => !exemption.revoked && (exemption.chapterNumber === null || exemption.chapterNumber === chapterNumber))
    .map(exemption => exemption.stableFactKey))
}

export function findBlueprintContinuityRisks(
  projections: readonly FinalizedContinuityProjection[],
  blueprint: BlueprintForPreflight,
  exemptions: readonly ConsistencyExemption[],
  nodes: readonly ContinuityNode[] = [],
  pendingRelations: readonly PendingFinalizedRelationCandidate[] = [],
): ConsistencyFinding[] {
  const exempted = exemptedFactKeys(exemptions, blueprint.chapterNumber)
  const context = { blueprint, projections, exempted, nodes, continuity: latestNodesBefore(knownBeforeWriting(nodes, blueprint.chapterNumber), blueprint.chapterNumber), pendingRelations }
  return BLUEPRINT_CONTINUITY_RULES.flatMap(rule => rule(context)).filter(finding => !exempted.has(finding.stableFactKey))
}

export function mergeConsistencyFindingsIntoReview(
  review: ReviewLike,
  findings: readonly ConsistencyFinding[],
  locale: 'zh-CN' | 'en-US',
): ReviewLike & { items: Array<Record<string, unknown>> } {
  const mapped = findings.map(finding => ({
    category: locale === 'en-US' ? 'Deterministic continuity preflight' : '确定性一致性预检',
    severity: finding.severity,
    description: locale === 'en-US' ? finding.issue.enUS : finding.issue.zhCN,
    quote: finding.evidence,
    stableFactKey: finding.stableFactKey,
    sourceChapter: finding.sourceChapter,
  }))
  return { ...review, items: [...(Array.isArray(review.items) ? review.items : []), ...mapped] }
}
