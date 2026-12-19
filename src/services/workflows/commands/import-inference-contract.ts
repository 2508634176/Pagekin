import type { CharacterRosterEntry } from '../../../shared/character-roster'
import { CHARACTER_ROSTER_ROLES, characterRosterIdentityKey, normalizeCharacterAliases } from '../../../shared/character-roster'
import {
  sortRecoveryTargetsByFrequency,
  type ManuscriptCastIndex,
} from '../../../shared/import-cast-index'
import { StructuredContractDiagnostic } from '../../../shared/structured-contract-diagnostic'
import type { NovelConfig } from '../../../shared/ipc-channels'
import type { WritingLanguage } from '../../../shared/writing-language'
import { promptLanguageText } from '../../prompt-language'

type InferredNovelConfig = Omit<NovelConfig, 'totalChapters' | 'wordsPerChapter'>

export interface ImportInferenceResult {
  novelConfig: InferredNovelConfig
  architectureFiles: {
    premise: string
    worldbuilding: string
    synopsis: string
  }
  characterCards: CharacterRosterEntry[]
}

export const IMPORT_INFERENCE_ROUNDS = 2
const PLOT_STRUCTURES = ['three_act', 'heros_journey', 'save_the_cat', 'kishotenketsu', 'multi_thread', 'freeform'] as const
const NARRATIVE_POVS = ['third_limited', 'first_person', 'third_omniscient', 'multi_pov'] as const
const EDGE_INVISIBLE_WRAPPER_RESIDUE = new Set(['\uFEFF', '\u200B', '\u200C', '\u200D', '\u2060'])

export const IMPORT_INFERENCE_JSON_CONTRACT = `
【不可变导入推演 JSON 合同】
只输出一个直接 JSON 对象（禁止 Markdown 围栏和解释），完整包含：
{
  "novelConfig": {
    "genre": "非空文本", "subGenre": "非空文本", "targetAudience": "非空文本",
    "plotStructure": "three_act | heros_journey | save_the_cat | kishotenketsu | multi_thread | freeform",
    "narrativePOV": "third_limited | first_person | third_omniscient | multi_pov",
    "coreOutline": "非空文本", "worldSetting": "非空文本", "goldenFinger": "非空文本",
    "protagonistProfile": "非空文本", "globalGuidance": "非空文本"
  },
  "architectureFiles": {
    "premise": "非空文本", "worldbuilding": "非空文本", "synopsis": "非空文本"
  },
  "characterCards": [{
    "name": "非空角色规范本名", "aliases": ["可选：笔名/艺名/字号/绰号/称呼，无则省略或空数组"],
    "role": "protagonist | antagonist | supporting | minor",
    "gender": "非空文本", "age": "非空文本或有限数字", "appearance": "非空文本",
    "personality": "非空文本", "background": "非空文本", "abilities": "非空文本",
    "motivation": "非空文本", "relationships": [{"target":"characterCards 或 otherCharacters 中另一角色的规范 name","relation":"非空关系文本"}],
    "arc": "非空文本", "notes": "非空文本",
    "currentState": {"location":"非空文本","powerLevel":"非空文本","physicalState":"非空文本","mentalState":"非空文本","keyItems":"非空文本","recentEvents":"非空文本","updatedAtChapter":0}
  }],
  "otherCharacters": [{"name":"非空角色规范本名","aliases":["可选别名数组"],"evidenceChapters":[1,5],"role":"protagonist | antagonist | supporting | minor","note":"一句话身份"}],
  "excludedCandidates": [{"rawName":"被合并或排除的原始名","reason":"alias-merged | system-ui | non-character | incidental","mergedInto":"可选：合并进的规范 name"}]
}
characterCards 写最核心的主角与关键配角/反派（一般不超过 8 位，原文只有一两位就照实写，不要凑数；至少一个 protagonist）。全书其余所有有出场或参与情节的具名人物全部按出场频次从高到低列进 otherCharacters（没有就给空数组），不得遗漏，也不得与 characterCards 重复。
【同人归并与去重规则】
1. 同一人的本名、笔名、艺名、字号、绰号、关系称呼（如“母亲”“赵姐”“老陈”）必须合并为一条记录：以正文出现过的正式本名作 name，其余全部填入 aliases；仅当全文从未给出本名时，才保留称呼或绰号作 name。
2. 确为不同人物重名时保留两条独立记录并在 note 写清区分身份，不得按同名强行合并。
3. 无独立人格的系统界面/外挂面板（如“系统”）归入 novelConfig.goldenFinger，列入 excludedCandidates（reason 为 system-ui），不得建角色卡。
4. 若输入提供了全书出场人物原始名录，每个名字都必须明确落入 characterCards、otherCharacters 或 excludedCandidates 之一。
name 和关系 target 只是待作者确认的原始称呼，不是角色身份；同名关系保留为待确认提议。唯一名称不得自指，target 必须是 characterCards 或 otherCharacters 里的 name。不得省略字段、使用中文枚举或以近义字段替代。`

const EN_US_IMPORT_INFERENCE_JSON_CONTRACT = `
[Immutable import-inference JSON contract]
Output one direct JSON object only, with no Markdown fence or explanation. It must contain:
{
  "novelConfig": {
    "genre": "non-empty text", "subGenre": "non-empty text", "targetAudience": "non-empty text",
    "plotStructure": "three_act | heros_journey | save_the_cat | kishotenketsu | multi_thread | freeform",
    "narrativePOV": "third_limited | first_person | third_omniscient | multi_pov",
    "coreOutline": "non-empty text", "worldSetting": "non-empty text", "goldenFinger": "non-empty text",
    "protagonistProfile": "non-empty text", "globalGuidance": "non-empty text"
  },
  "architectureFiles": {
    "premise": "non-empty text", "worldbuilding": "non-empty text", "synopsis": "non-empty text"
  },
  "characterCards": [{
    "name": "non-empty canonical character name", "aliases": ["optional pen names, nicknames, or titles"],
    "role": "protagonist | antagonist | supporting | minor",
    "gender": "non-empty text", "age": "non-empty text or finite number", "appearance": "non-empty text",
    "personality": "non-empty text", "background": "non-empty text", "abilities": "non-empty text",
    "motivation": "non-empty text", "relationships": [{"target":"canonical name of another character in characterCards or otherCharacters","relation":"non-empty relationship text"}],
    "arc": "non-empty text", "notes": "non-empty text",
    "currentState": {"location":"non-empty text","powerLevel":"non-empty text","physicalState":"non-empty text","mentalState":"non-empty text","keyItems":"non-empty text","recentEvents":"non-empty text","updatedAtChapter":0}
  }],
  "otherCharacters": [{"name":"non-empty canonical character name","aliases":["optional aliases"],"evidenceChapters":[1,5],"role":"protagonist | antagonist | supporting | minor","note":"one-line identity"}],
  "excludedCandidates": [{"rawName":"merged or excluded raw name","reason":"alias-merged | system-ui | non-character | incidental","mergedInto":"optional canonical name"}]
}
characterCards holds the core protagonist and key major characters (typically up to 8; if the manuscript has only one or two, list just those and do not pad; include at least one protagonist). List every other named character who takes part in the plot in otherCharacters ordered from highest to lowest appearance frequency (an empty array when there are none); leave no one out and do not repeat anyone from characterCards.
[Consolidation and deduplication rules]
1. Merge the same person's real name, pen names, stage names, nicknames, and kinship titles into ONE entry: put the canonical real name in name and every alternate label in aliases. Only use a title or nickname as name if the manuscript never reveals a real name.
2. When two genuinely different people share a name, keep both as separate entries and distinguish them in note; never merge different people by name.
3. Non-sentient system interfaces or cheat panels belong in novelConfig.goldenFinger and excludedCandidates (reason: system-ui), never in characterCards or otherCharacters.
4. When a whole-book cast index is provided, account for every raw name in characterCards, otherCharacters, or excludedCandidates.
Names and relationship targets are original labels awaiting author confirmation, not character identities. Preserve ambiguous same-name relationships as proposals. A unique name may not self-reference, and every target must be a name in characterCards or otherCharacters. Do not omit fields, translate enum values, or substitute synonym field names.`

export function importInferenceJsonContract(writingLanguage: WritingLanguage): string {
  return promptLanguageText(
    writingLanguage,
    IMPORT_INFERENCE_JSON_CONTRACT,
    EN_US_IMPORT_INFERENCE_JSON_CONTRACT,
  )
}

function trimEdgeWrapperResidue(content: string): string {
  let start = 0
  let end = content.length
  while (start < end && (/\s/u.test(content[start]!) || EDGE_INVISIBLE_WRAPPER_RESIDUE.has(content[start]!))) {
    start += 1
  }
  while (end > start && (/\s/u.test(content[end - 1]!) || EDGE_INVISIBLE_WRAPPER_RESIDUE.has(content[end - 1]!))) {
    end -= 1
  }
  return content.slice(start, end)
}

function normalizeImportInferenceJsonContent(content: string): string {
  return extractSingleCompleteJsonObject(trimEdgeWrapperResidue(content))
}

function findCompleteJsonObjectEnd(source: string, start: number): number | undefined {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < source.length; index += 1) {
    const character = source[index]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (character === '\\') {
        escaped = true
      } else if (character === '"') {
        inString = false
      }
      continue
    }
    if (character === '"') {
      inString = true
    } else if (character === '{') {
      depth += 1
    } else if (character === '}') {
      depth -= 1
      if (depth === 0) return index
      if (depth < 0) return undefined
    }
  }
  return undefined
}

function extractSingleCompleteJsonObject(source: string): string {
  const candidates: string[] = []
  let searchFrom = 0
  while (searchFrom < source.length) {
    const start = source.indexOf('{', searchFrom)
    if (start === -1) break
    const end = findCompleteJsonObjectEnd(source, start)
    if (end === undefined) throw new StructuredContractDiagnostic('invalid_json', '$')

    const candidate = source.slice(start, end + 1)
    try {
      record(JSON.parse(candidate), '$')
    } catch {
      throw new StructuredContractDiagnostic('invalid_json', '$')
    }
    candidates.push(candidate)
    searchFrom = end + 1
  }
  if (candidates.length !== 1) throw new StructuredContractDiagnostic('invalid_json', '$')
  return candidates[0]
}

export function parseImportInferenceJsonObject(content: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(normalizeImportInferenceJsonContent(content))
  } catch {
    throw new StructuredContractDiagnostic('invalid_json', '$')
  }
  return record(parsed, '$')
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new StructuredContractDiagnostic('invalid_type', path)
  }
  return value as Record<string, unknown>
}

function required(value: Record<string, unknown>, field: string, path: string): unknown {
  if (!Object.hasOwn(value, field)) throw new StructuredContractDiagnostic('missing_field', `${path}.${field}`)
  return value[field]
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new StructuredContractDiagnostic('invalid_type', path)
  const normalized = value.trim()
  if (!normalized) throw new StructuredContractDiagnostic('invalid_value', path)
  return normalized
}

function age(value: unknown, path: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return text(value, path)
}

function currentState(value: unknown, path: string): NonNullable<CharacterRosterEntry['currentState']> {
  const state = record(value, path)
  const updatedAtChapter = required(state, 'updatedAtChapter', path)
  if (!Number.isSafeInteger(updatedAtChapter) || (updatedAtChapter as number) < 0) {
    throw new StructuredContractDiagnostic('invalid_value', `${path}.updatedAtChapter`)
  }
  return {
    location: text(required(state, 'location', path), `${path}.location`),
    powerLevel: text(required(state, 'powerLevel', path), `${path}.powerLevel`),
    physicalState: text(required(state, 'physicalState', path), `${path}.physicalState`),
    mentalState: text(required(state, 'mentalState', path), `${path}.mentalState`),
    keyItems: text(required(state, 'keyItems', path), `${path}.keyItems`),
    recentEvents: text(required(state, 'recentEvents', path), `${path}.recentEvents`),
    updatedAtChapter: updatedAtChapter as number,
  }
}

function decodeOptionalAliases(card: Record<string, unknown>, primaryName: string, path: string): string[] | undefined {
  if (!Object.hasOwn(card, 'aliases') || card.aliases === undefined) return undefined
  if (!Array.isArray(card.aliases) || card.aliases.some(item => typeof item !== 'string')) {
    throw new StructuredContractDiagnostic('invalid_type', `${path}.aliases`)
  }
  return normalizeCharacterAliases(card.aliases, primaryName)
}

function decodeCards(value: unknown, occurrences: ReadonlyMap<string, number>): CharacterRosterEntry[] {
  if (!Array.isArray(value)) throw new StructuredContractDiagnostic('invalid_type', 'characterCards')
  const cards = value.map((raw, index): CharacterRosterEntry => {
    const path = `characterCards[${index}]`
    const card = record(raw, path)
    const name = text(required(card, 'name', path), `${path}.name`)
    const aliases = decodeOptionalAliases(card, name, path)
    const role = required(card, 'role', path)
    if (typeof role !== 'string' || !(CHARACTER_ROSTER_ROLES as readonly string[]).includes(role)) {
      throw new StructuredContractDiagnostic('invalid_value', `${path}.role`)
    }
    const rawRelationships = required(card, 'relationships', path)
    if (!Array.isArray(rawRelationships)) throw new StructuredContractDiagnostic('invalid_type', `${path}.relationships`)
    const relationships = rawRelationships.map((rawRelationship, relationshipIndex) => {
      const relationshipPath = `${path}.relationships[${relationshipIndex}]`
      const relationship = record(rawRelationship, relationshipPath)
      return {
        target: text(required(relationship, 'target', relationshipPath), `${relationshipPath}.target`),
        relation: text(required(relationship, 'relation', relationshipPath), `${relationshipPath}.relation`),
      }
    })
    return {
      name,
      ...(aliases ? { aliases } : {}),
      role: role as CharacterRosterEntry['role'],
      gender: text(required(card, 'gender', path), `${path}.gender`),
      age: age(required(card, 'age', path), `${path}.age`),
      appearance: text(required(card, 'appearance', path), `${path}.appearance`),
      personality: text(required(card, 'personality', path), `${path}.personality`),
      background: text(required(card, 'background', path), `${path}.background`),
      abilities: text(required(card, 'abilities', path), `${path}.abilities`),
      motivation: text(required(card, 'motivation', path), `${path}.motivation`),
      relationships,
      arc: text(required(card, 'arc', path), `${path}.arc`),
      notes: text(required(card, 'notes', path), `${path}.notes`),
      currentState: currentState(required(card, 'currentState', path), `${path}.currentState`),
    }
  })
  const names = new Set(cards.map(card => card.name))
  if (!cards.some(card => card.role === 'protagonist')) {
    throw new StructuredContractDiagnostic('missing_item', 'characterCards.protagonist')
  }
  for (const [index, card] of cards.entries()) {
    for (const [relationshipIndex, relationship] of card.relationships.entries()) {
      const path = `characterCards[${index}].relationships[${relationshipIndex}].target`
      const people = Math.max(cards.filter(candidate => candidate.name === card.name).length, occurrences.get(card.name) ?? 0)
      if (relationship.target === card.name && people === 1) {
        throw new StructuredContractDiagnostic('relationship_self_reference', path)
      }
      if (!names.has(relationship.target)) {
        throw new StructuredContractDiagnostic('relationship_endpoint_not_in_characters', path)
      }
    }
  }
  return cards
}

function nameOccurrences(root: Record<string, unknown>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const list of [root.characterCards, root.otherCharacters]) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const name = isRecord(item) ? decodedLabel(item.name) : undefined
      if (name !== undefined) counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  return counts
}

export function decodeImportInferenceJson(content: string, occurrences?: ReadonlyMap<string, number>): ImportInferenceResult {
  const root = parseImportInferenceJsonObject(content)
  const config = record(required(root, 'novelConfig', '$'), 'novelConfig')
  const architecture = record(required(root, 'architectureFiles', '$'), 'architectureFiles')
  const plotStructure = required(config, 'plotStructure', 'novelConfig')
  if (typeof plotStructure !== 'string' || !(PLOT_STRUCTURES as readonly string[]).includes(plotStructure)) {
    throw new StructuredContractDiagnostic('invalid_value', 'novelConfig.plotStructure')
  }
  const narrativePOV = required(config, 'narrativePOV', 'novelConfig')
  if (typeof narrativePOV !== 'string' || !(NARRATIVE_POVS as readonly string[]).includes(narrativePOV)) {
    throw new StructuredContractDiagnostic('invalid_value', 'novelConfig.narrativePOV')
  }
  return {
    novelConfig: {
      genre: text(required(config, 'genre', 'novelConfig'), 'novelConfig.genre'),
      subGenre: text(required(config, 'subGenre', 'novelConfig'), 'novelConfig.subGenre'),
      targetAudience: text(required(config, 'targetAudience', 'novelConfig'), 'novelConfig.targetAudience'),
      plotStructure: plotStructure as InferredNovelConfig['plotStructure'],
      narrativePOV: narrativePOV as InferredNovelConfig['narrativePOV'],
      coreOutline: text(required(config, 'coreOutline', 'novelConfig'), 'novelConfig.coreOutline'),
      worldSetting: text(required(config, 'worldSetting', 'novelConfig'), 'novelConfig.worldSetting'),
      goldenFinger: text(required(config, 'goldenFinger', 'novelConfig'), 'novelConfig.goldenFinger'),
      protagonistProfile: text(required(config, 'protagonistProfile', 'novelConfig'), 'novelConfig.protagonistProfile'),
      globalGuidance: text(required(config, 'globalGuidance', 'novelConfig'), 'novelConfig.globalGuidance'),
    },
    architectureFiles: {
      premise: text(required(architecture, 'premise', 'architectureFiles'), 'architectureFiles.premise'),
      worldbuilding: text(required(architecture, 'worldbuilding', 'architectureFiles'), 'architectureFiles.worldbuilding'),
      synopsis: text(required(architecture, 'synopsis', 'architectureFiles'), 'architectureFiles.synopsis'),
    },
    characterCards: decodeCards(required(root, 'characterCards', '$'), occurrences ?? nameOccurrences(root)),
  }
}

type UiText = (zhCNText: string, enUSText: string) => string

const IMPORT_ENDPOINT_DELTA_CARD_KEYS = [
  'abilities',
  'age',
  'appearance',
  'arc',
  'background',
  'currentState',
  'gender',
  'motivation',
  'name',
  'notes',
  'personality',
  'relationships',
  'role',
] as const
const IMPORT_ENDPOINT_DELTA_CURRENT_STATE_KEYS = [
  'keyItems',
  'location',
  'mentalState',
  'physicalState',
  'powerLevel',
  'recentEvents',
  'updatedAtChapter',
] as const
const IMPORT_ENDPOINT_DELTA_RELATIONSHIP_KEYS = ['relation', 'target'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function importInferenceCards(root: Record<string, unknown>, text: UiText): Array<Record<string, unknown>> {
  const cards = root.characterCards
  if (!Array.isArray(cards) || !cards.every(isRecord)) {
    throw new Error(text(
      '导入推演受限补卡校正缺少可比较的原始角色卡',
      'The bounded import correction is missing comparable original character cards.',
    ))
  }
  return cards
}

const IMPORT_ENDPOINT_DELTA_OPTIONAL_CARD_KEYS = new Set<string>(['aliases'])

function assertImportEndpointDeltaKeys(
  value: Record<string, unknown>,
  requiredKeys: readonly string[],
  path: string,
  text: UiText,
  optionalKeys?: ReadonlySet<string>,
): void {
  const requiredMissing = requiredKeys.some(key => !Object.hasOwn(value, key))
  const extraPresent = Object.keys(value).some(key => !requiredKeys.includes(key) && !optionalKeys?.has(key))
  if (requiredMissing || extraPresent) {
    throw new Error(text(
      `导入推演受限补卡校正 delta ${path} 包含缺失或额外字段`,
      `The bounded import correction delta at ${path} has missing or extra fields.`,
    ))
  }
}

function decodedLabel(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function decodedEvidenceChapters(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined
  const chapters = [...new Set(value.filter((item): item is number => typeof item === 'number' && Number.isSafeInteger(item) && item >= 1))]
    .sort((left, right) => left - right)
  return chapters.length > 0 ? chapters : undefined
}

interface CardIdentity {
  name?: string
  aliases?: string[]
}

function extractCardIdentities(cards: readonly Record<string, unknown>[]): CardIdentity[] {
  return cards.map(card => {
    const name = decodedLabel(card.name)
    return { name, aliases: name ? normalizeCharacterAliases(card.aliases, name) : undefined }
  })
}

function uniqueAliasOwnerMap(entries: readonly CardIdentity[]): Map<string, string> {
  const owners = new Map<string, Set<string>>()
  for (const entry of entries) {
    const primary = entry.name?.trim()
    if (!primary) continue
    for (const alias of entry.aliases ?? []) {
      const key = characterRosterIdentityKey(alias)
      if (!key) continue
      let set = owners.get(key)
      if (!set) {
        set = new Set()
        owners.set(key, set)
      }
      set.add(primary)
    }
  }
  const unique = new Map<string, string>()
  for (const [key, set] of owners) {
    if (set.size === 1) unique.set(key, [...set][0]!)
  }
  return unique
}

function hasDistinctOwnIdentity(
  candidateAliases: readonly string[] | undefined,
  ownerIdentityKeys: ReadonlySet<string>,
): boolean {
  if (!candidateAliases?.length) return false
  return candidateAliases.some(alias => !ownerIdentityKeys.has(characterRosterIdentityKey(alias)))
}

function identityKeySetForEntry(entry: CardIdentity): Set<string> {
  const keys = new Set<string>()
  if (entry.name) keys.add(characterRosterIdentityKey(entry.name))
  for (const alias of entry.aliases ?? []) keys.add(characterRosterIdentityKey(alias))
  return keys
}

export const IMPORT_CARD_BATCH_SIZE = 5
export const IMPORT_LEGACY_CARD_BATCH_SIZE = 3
export const IMPORT_CARD_RECOVERY_PURPOSE = 'import-inference:endpoint-card-recovery'

export interface ImportRecoveryTarget {
  name: string
  note?: string
  aliases?: string[]
  evidenceChapters?: number[]
}

interface ExcludedCastSummary {
  excludedKeys: Set<string>
  aliasMergedKeys: Set<string>
  mergedAliasesByTargetKey: Map<string, string[]>
}

function parseExcludedCandidates(root: Record<string, unknown>): ExcludedCastSummary {
  const excludedKeys = new Set<string>()
  const aliasMergedKeys = new Set<string>()
  const mergedAliasesByTargetKey = new Map<string, string[]>()
  if (!Array.isArray(root.excludedCandidates)) return { excludedKeys, aliasMergedKeys, mergedAliasesByTargetKey }
  for (const item of root.excludedCandidates) {
    if (!isRecord(item)) continue
    const rawName = decodedLabel(item.rawName)
    if (!rawName) continue
    const key = characterRosterIdentityKey(rawName)
    if (!key) continue
    excludedKeys.add(key)
    const reason = decodedLabel(item.reason)
    if (reason === 'alias-merged') {
      aliasMergedKeys.add(key)
      const mergedInto = decodedLabel(item.mergedInto)
      if (mergedInto) {
        const targetKey = characterRosterIdentityKey(mergedInto)
        const existing = mergedAliasesByTargetKey.get(targetKey) ?? []
        existing.push(rawName)
        mergedAliasesByTargetKey.set(targetKey, existing)
      }
    }
  }
  return { excludedKeys, aliasMergedKeys, mergedAliasesByTargetKey }
}

function applyMergedExcludedAliasesToCards(
  cards: readonly Record<string, unknown>[],
  mergedAliasesByTargetKey: ReadonlyMap<string, string[]>,
): Array<Record<string, unknown>> {
  if (mergedAliasesByTargetKey.size === 0) return [...cards]
  return cards.map(card => {
    const name = decodedLabel(card.name)
    if (!name) return card
    const extra = mergedAliasesByTargetKey.get(characterRosterIdentityKey(name))
    if (!extra?.length) return card
    if (card.aliases !== undefined && (!Array.isArray(card.aliases) || card.aliases.some(item => typeof item !== 'string'))) {
      return card
    }
    const currentAliases = Array.isArray(card.aliases) ? card.aliases : []
    const combined = normalizeCharacterAliases([...currentAliases, ...extra], name)
    return combined ? { ...card, aliases: combined } : card
  })
}

export function importEndpointRecoveryTargets(
  original: string,
  text: UiText,
  castIndex?: ManuscriptCastIndex,
): ImportRecoveryTarget[] {
  const root = parseImportInferenceJsonObject(original)
  const excluded = parseExcludedCandidates(root)
  const cards = applyMergedExcludedAliasesToCards(importInferenceCards(root, text), excluded.mergedAliasesByTargetKey)
  const mainIdentities = extractCardIdentities(cards)
  const mainPrimaryNames = new Set(mainIdentities.map(item => item.name).filter((name): name is string => name !== undefined))
  const mainAliasOwners = uniqueAliasOwnerMap(mainIdentities)
  const mainIdentityKeysByOwner = new Map<string, Set<string>>()
  for (const entry of mainIdentities) {
    if (!entry.name) continue
    const keys = mainIdentityKeysByOwner.get(entry.name) ?? new Set<string>()
    for (const key of identityKeySetForEntry(entry)) keys.add(key)
    mainIdentityKeysByOwner.set(entry.name, keys)
  }

  const parsedOthers = Array.isArray(root.otherCharacters) ? root.otherCharacters.flatMap((item): ImportRecoveryTarget[] => {
    if (!isRecord(item)) return []
    const name = decodedLabel(item.name)
    if (name === undefined) return []
    const note = decodedLabel(item.note)
    const extraMerged = excluded.mergedAliasesByTargetKey.get(characterRosterIdentityKey(name)) ?? []
    const rawAliases = Array.isArray(item.aliases) ? [...item.aliases, ...extraMerged] : extraMerged
    const aliases = normalizeCharacterAliases(rawAliases, name)
    const evidenceChapters = decodedEvidenceChapters(item.evidenceChapters)
    return [{
      name,
      ...(note !== undefined ? { note } : {}),
      ...(aliases ? { aliases } : {}),
      ...(evidenceChapters ? { evidenceChapters } : {}),
    }]
  }) : []

  const listed: ImportRecoveryTarget[] = []
  const otherPrimaryCounts = new Map<string, number>()
  for (const entry of parsedOthers) {
    const key = characterRosterIdentityKey(entry.name)
    otherPrimaryCounts.set(key, (otherPrimaryCounts.get(key) ?? 0) + 1)
  }
  const acceptedOtherEntries: CardIdentity[] = []
  const acceptedOtherIdentityKeysByOwner = new Map<string, Set<string>>()
  for (const target of parsedOthers) {
    const key = characterRosterIdentityKey(target.name)
    if (excluded.aliasMergedKeys.has(key)) continue
    if (!mainPrimaryNames.has(target.name)) {
      const mainOwner = mainAliasOwners.get(key)
      if (mainOwner && !hasDistinctOwnIdentity(target.aliases, mainIdentityKeysByOwner.get(mainOwner) ?? new Set())) {
        continue
      }
    }
    const acceptedAliasOwners = uniqueAliasOwnerMap(acceptedOtherEntries)
    const otherOwner = acceptedAliasOwners.get(key)
    if (
      otherOwner
      && characterRosterIdentityKey(otherOwner) !== key
      && (otherPrimaryCounts.get(key) ?? 0) === 1
      && !hasDistinctOwnIdentity(target.aliases, acceptedOtherIdentityKeysByOwner.get(otherOwner) ?? new Set())
    ) {
      continue
    }
    listed.push(target)
    const identity = { name: target.name, aliases: target.aliases }
    acceptedOtherEntries.push(identity)
    const ownerKeys = acceptedOtherIdentityKeysByOwner.get(target.name) ?? new Set<string>()
    for (const k of identityKeySetForEntry(identity)) ownerKeys.add(k)
    acceptedOtherIdentityKeysByOwner.set(target.name, ownerKeys)
  }

  const known = new Set([...mainPrimaryNames, ...listed.map(target => target.name)])
  const allAliasOwners = uniqueAliasOwnerMap([
    ...mainIdentities,
    ...listed.map(target => ({ name: target.name, aliases: target.aliases })),
  ])
  const references = new Map<string, number>()
  for (const card of cards) {
    const relationships = card.relationships
    if (!Array.isArray(relationships)) continue
    for (const relationship of relationships) {
      const target = isRecord(relationship) ? decodedLabel(relationship.target) : undefined
      if (target === undefined) continue
      const targetKey = characterRosterIdentityKey(target)
      if (!known.has(target) && !allAliasOwners.has(targetKey) && !excluded.excludedKeys.has(targetKey)) {
        references.set(target, (references.get(target) ?? 0) + 1)
      }
    }
  }
  const dangling = [...references.keys()].sort((a, b) => references.get(b)! - references.get(a)!)
  const unaccounted: ImportRecoveryTarget[] = []
  if (castIndex?.candidates.length) {
    const accountedKeys = new Set<string>()
    for (const name of known) accountedKeys.add(characterRosterIdentityKey(name))
    for (const name of dangling) accountedKeys.add(characterRosterIdentityKey(name))
    for (const entry of mainIdentities) {
      for (const alias of entry.aliases ?? []) accountedKeys.add(characterRosterIdentityKey(alias))
    }
    for (const target of listed) {
      for (const alias of target.aliases ?? []) accountedKeys.add(characterRosterIdentityKey(alias))
    }
    for (const key of excluded.excludedKeys) accountedKeys.add(key)
    for (const candidate of castIndex.candidates) {
      const key = characterRosterIdentityKey(candidate.rawName)
      if (!key || accountedKeys.has(key)) continue
      accountedKeys.add(key)
      unaccounted.push({
        name: candidate.rawName,
        ...(candidate.sampleEvents[0] ? { note: candidate.sampleEvents[0] } : {}),
        ...(candidate.chapters.length ? { evidenceChapters: candidate.chapters.slice(0, 6) } : {}),
      })
    }
  }
  const combined = [...listed, ...dangling.map(name => ({ name })), ...unaccounted]
  return castIndex ? sortRecoveryTargetsByFrequency(combined, castIndex) : combined
}

export function importRecoveryBatches(
  targets: readonly ImportRecoveryTarget[],
  batchSize = IMPORT_CARD_BATCH_SIZE,
): ImportRecoveryTarget[][] {
  const limit = Math.max(1, batchSize)
  const batches: ImportRecoveryTarget[][] = []
  for (const target of targets) {
    const batch = batches.at(-1)
    if (batch && batch.length < limit && !batch.some(other => other.name === target.name)) batch.push(target)
    else batches.push([target])
  }
  return batches
}

function parseImportEndpointCorrectionDelta(
  content: string,
  outstanding: readonly ImportRecoveryTarget[],
  text: UiText,
): Array<Record<string, unknown>> {
  const deltaRoot = parseImportInferenceJsonObject(content)
  assertImportEndpointDeltaKeys(deltaRoot, ['characterCards'], '$', text)
  const deltaCards = importInferenceCards(deltaRoot, text)
  for (const [index, deltaCard] of deltaCards.entries()) {
    const path = `characterCards[${index}]`
    assertImportEndpointDeltaKeys(deltaCard, IMPORT_ENDPOINT_DELTA_CARD_KEYS, path, text, IMPORT_ENDPOINT_DELTA_OPTIONAL_CARD_KEYS)
    if (Object.hasOwn(deltaCard, 'aliases') && deltaCard.aliases !== undefined
      && (!Array.isArray(deltaCard.aliases) || deltaCard.aliases.some(item => typeof item !== 'string'))) {
      throw new Error(text(
        `补卡结果 ${path}.aliases 须为字符串数组`,
        `The bounded import correction delta at ${path}.aliases must be a string array.`,
      ))
    }
    if (isRecord(deltaCard.currentState)) {
      assertImportEndpointDeltaKeys(
        deltaCard.currentState,
        IMPORT_ENDPOINT_DELTA_CURRENT_STATE_KEYS,
        `${path}.currentState`,
        text,
      )
    }
    const relationships = deltaCard.relationships
    if (Array.isArray(relationships)) {
      relationships.forEach((relationship, relationshipIndex) => {
        if (isRecord(relationship)) {
          assertImportEndpointDeltaKeys(
            relationship,
            IMPORT_ENDPOINT_DELTA_RELATIONSHIP_KEYS,
            `${path}.relationships[${relationshipIndex}]`,
            text,
          )
        }
      })
    }
  }
  const addedNames = deltaCards.map(card => decodedLabel(card.name))
  if (!addedNames.length || addedNames.some(name => name === undefined || !outstanding.some(target => target.name === name))) {
    throw new Error(text(
      '导入推演补卡只能补还没有角色卡的人',
      'An import card batch may add only people who still have no character card.',
    ))
  }
  if (new Set(addedNames).size !== addedNames.length) {
    throw new Error(text(
      '导入推演受限补卡校正 delta 包含重复缺失关系端点角色',
      'The bounded import correction delta contains duplicate missing-endpoint characters.',
    ))
  }
  return deltaCards
}

export interface DroppedImportRelationship {
  source: string
  target: string
  relation: string
}

export interface RecoveredImportInference {
  result: ImportInferenceResult
  droppedRelationships: DroppedImportRelationship[]
  missing: ImportRecoveryTarget[]
  nextBatch: ImportRecoveryTarget[]
  accepted: number
}

function decodeWithoutDanglingRelationships(
  root: Record<string, unknown>,
  cards: Array<Record<string, unknown>>,
): Omit<RecoveredImportInference, 'missing' | 'nextBatch' | 'accepted'> {
  const identities = extractCardIdentities(cards)
  const names = new Set(identities.map(item => item.name))
  const aliasOwners = uniqueAliasOwnerMap(identities)
  const occurrences = nameOccurrences(root)
  const droppedRelationships: DroppedImportRelationship[] = []
  const characterCards = cards.map((card) => {
    if (!Array.isArray(card.relationships)) return card
    const sourceName = decodedLabel(card.name) ?? ''
    const people = Math.max(cards.filter(candidate => decodedLabel(candidate.name) === sourceName).length, occurrences.get(sourceName) ?? 0)
    const relationships: unknown[] = []
    for (const relationship of card.relationships) {
      if (!isRecord(relationship)) {
        relationships.push(relationship)
        continue
      }
      const rawTarget = decodedLabel(relationship.target)
      const relation = decodedLabel(relationship.relation)
      if (rawTarget === undefined || relation === undefined) {
        relationships.push(relationship)
        continue
      }
      if (names.has(rawTarget)) {
        relationships.push(relationship)
        continue
      }
      const canonicalTarget = aliasOwners.get(characterRosterIdentityKey(rawTarget))
      if (canonicalTarget && names.has(canonicalTarget)) {
        if (canonicalTarget === sourceName && people === 1) continue
        relationships.push({ ...relationship, target: canonicalTarget })
        continue
      }
      droppedRelationships.push({
        source: String(card.name).trim(),
        target: rawTarget,
        relation,
      })
    }
    return { ...card, relationships }
  })
  return {
    result: decodeImportInferenceJson(JSON.stringify({ ...root, characterCards }), occurrences),
    droppedRelationships,
  }
}

function reconcileTargetsCoveredByCardAliases(
  cards: readonly Record<string, unknown>[],
  targets: readonly ImportRecoveryTarget[],
  filled: Set<ImportRecoveryTarget>,
): void {
  const identities = extractCardIdentities(cards)
  const primaryNames = new Set(identities.map(item => item.name).filter((name): name is string => name !== undefined))
  const aliasOwners = uniqueAliasOwnerMap(identities)
  const targetPrimaryCounts = new Map<string, number>()
  for (const target of targets) {
    const key = characterRosterIdentityKey(target.name)
    targetPrimaryCounts.set(key, (targetPrimaryCounts.get(key) ?? 0) + 1)
  }
  const identityKeysByOwner = new Map<string, Set<string>>()
  for (const entry of identities) {
    if (!entry.name) continue
    const keys = identityKeysByOwner.get(entry.name) ?? new Set<string>()
    for (const key of identityKeySetForEntry(entry)) keys.add(key)
    identityKeysByOwner.set(entry.name, keys)
  }
  for (const target of targets) {
    if (filled.has(target) || primaryNames.has(target.name)) continue
    const targetKey = characterRosterIdentityKey(target.name)
    if ((targetPrimaryCounts.get(targetKey) ?? 0) !== 1) continue
    const owner = aliasOwners.get(targetKey)
    if (owner && !hasDistinctOwnIdentity(target.aliases, identityKeysByOwner.get(owner) ?? new Set())) {
      filled.add(target)
    }
  }
}

export interface DecodeRecoveredImportOptions {
  batchSize?: number
  legacyReplay?: boolean
}

export function decodeRecoveredImportInference(
  original: string,
  deltas: readonly string[],
  text: UiText,
  castIndex?: ManuscriptCastIndex,
  batchSizeOrOptions: number | DecodeRecoveredImportOptions = IMPORT_CARD_BATCH_SIZE,
): RecoveredImportInference {
  const options: DecodeRecoveredImportOptions = typeof batchSizeOrOptions === 'number'
    ? { batchSize: batchSizeOrOptions }
    : batchSizeOrOptions
  const batchSize = options.batchSize ?? IMPORT_CARD_BATCH_SIZE
  const legacyReplay = options.legacyReplay === true
  const root = parseImportInferenceJsonObject(original)
  const excluded = parseExcludedCandidates(root)
  let cards = legacyReplay
    ? importInferenceCards(root, text)
    : applyMergedExcludedAliasesToCards(importInferenceCards(root, text), excluded.mergedAliasesByTargetKey)
  const targets = importEndpointRecoveryTargets(original, text, castIndex)
  const unbatchedLegacyReplay = legacyReplay && !Array.isArray(root.otherCharacters) && !castIndex
  const filled = new Set<ImportRecoveryTarget>()
  const attempted = new Set<ImportRecoveryTarget>()
  const nextBatchForRemaining = (forReplay: boolean) => {
    const remaining = targets.filter(target => !filled.has(target) && !attempted.has(target))
    if (remaining.length === 0) return []
    if (forReplay && unbatchedLegacyReplay) return remaining
    return importRecoveryBatches(remaining, batchSize)[0] ?? []
  }
  let accepted = 0
  for (const delta of deltas) {
    const batch = nextBatchForRemaining(true)
    let added: Array<Record<string, unknown>>
    let mergedAdded: Array<Record<string, unknown>>
    const batchFilled = new Set<ImportRecoveryTarget>()
    try {
      added = parseImportEndpointCorrectionDelta(delta, batch, text)
      mergedAdded = added.map(card => {
        const cardName = decodedLabel(card.name)!
        const target = batch.find(item => item.name === cardName && !filled.has(item) && !batchFilled.has(item))
        if (target) batchFilled.add(target)
        const cardAliases = Array.isArray(card.aliases) ? card.aliases : []
        const combined = normalizeCharacterAliases([...(target?.aliases ?? []), ...cardAliases], cardName)
        if (!combined) {
          const withoutEmpty = { ...card }
          delete withoutEmpty.aliases
          return withoutEmpty
        }
        return { ...card, aliases: combined }
      })
      decodeWithoutDanglingRelationships(root, [...cards, ...mergedAdded])
    } catch {
      break
    }
    cards = [...cards, ...mergedAdded]
    if (!unbatchedLegacyReplay) {
      for (const target of batch) attempted.add(target)
    }
    for (const target of batchFilled) filled.add(target)
    if (!legacyReplay && batchSize === IMPORT_CARD_BATCH_SIZE) {
      reconcileTargetsCoveredByCardAliases(cards, targets, filled)
    }
    accepted += 1
  }
  const missing = targets.filter(target => !filled.has(target))
  return {
    ...decodeWithoutDanglingRelationships(root, cards),
    missing,
    nextBatch: nextBatchForRemaining(false),
    accepted,
  }
}
