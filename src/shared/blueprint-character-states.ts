import { STATE_LABELS, withTimelessBaselineRelations } from './character-timeline-prompt'
import { latestNodesBefore, pairKey, sameStatement, withoutAuthorRepeats, withoutOutcomesAdoptedFrom, type CharacterRelationPair, type CharacterStateNode, type ContinuityNode, type LatestContinuityNodes } from './character-continuity'
import type { CharacterStateTextField } from './character-roster'
import { plotOutlineEntriesText } from './plot-outline-contract'
import { writingLanguageText, type WritingLanguage } from './writing-language'

export const BLUEPRINT_CHARACTER_STATES_INPUT_ID = 'directory:character-states'

const FIELDS: readonly CharacterStateTextField[] = ['physicalState', 'keyItems', 'powerLevel']
const MAX_CHARACTERS = 20
const MAX_RELATIONS_PER_CHARACTER = 5
const MAX_VALUE_CHARS = 80
const MAX_REMOVED = 40

export interface BlueprintCharacterStatesSegment { fromChapter: number; lines: string[]; omitted: number; removed?: string[] }

const isAuthored = ({ provenance }: ContinuityNode) => provenance.kind === 'author' || provenance.kind === 'adopted' || provenance.kind === 'legacy'
const hasKnownSource = (node: CharacterStateNode) => node.provenance.kind !== 'legacy' || node.provenance.authorChapter !== undefined

function clipped(text: string): string {
  const chars = [...text.replace(/\s+/gu, ' ').trim().replace(/[。；;]+$/u, '')]
  return chars.length > MAX_VALUE_CHARS ? `${chars.slice(0, MAX_VALUE_CHARS - 1).join('')}…` : chars.join('')
}

const undecided = ({ lines, conflict }: CharacterRelationPair) => conflict && lines.filter(isAuthored).length !== 1

const aspectLabel = (node: ContinuityNode): readonly [string, string] => node.aspect === 'relation'
  ? [`与${node.targetName}的关系`, `relationship with ${node.targetName}`] : STATE_LABELS[node.aspect]

function entryText(node: ContinuityNode, language: WritingLanguage, conflict = false): string {
  const say = (zhCN: string, enUS: string) => writingLanguageText(language, zhCN, enUS)
  const [zhAspect, enAspect] = aspectLabel(node)
  const chapter = node.provenance.kind === 'legacy' ? node.provenance.authorChapter ?? 0 : node.effectiveChapter
  const authorSource = chapter > 0 ? say(`作者设定，第${chapter}章起`, `author-set, from chapter ${chapter}`) : say('作者设定', 'author-set')
  const source = isAuthored(node) ? authorSource : say(`第${chapter}章定稿`, `finalized chapter ${chapter}`)
  return say(
    `${zhAspect}（${source}${conflict ? '，几种说法并存，未裁定' : ''}）：${clipped(node.value)}`,
    `${enAspect} (${source}${conflict ? '; several versions coexist, undecided' : ''}): ${clipped(node.value)}`,
  )
}

function keptRelationPairs(pairs: readonly CharacterRelationPair[]): CharacterRelationPair[] {
  const counts = new Map<string, number>()
  const authored = (pair: CharacterRelationPair) => pair.lines.some(isAuthored) ? 1 : 0
  const latest = (pair: CharacterRelationPair) => Math.max(...pair.lines.map(line => line.effectiveChapter))
  return [...pairs].sort((left, right) => authored(right) - authored(left) || latest(right) - latest(left)).filter(({ lines }) => {
    const next = new Map<string, number>()
    for (const { subjectId } of lines) next.set(subjectId, (next.get(subjectId) ?? counts.get(subjectId) ?? 0) + 1)
    if ([...next.values()].some(count => count > MAX_RELATIONS_PER_CHARACTER)) return false
    for (const [subjectId, count] of next) counts.set(subjectId, count)
    return true
  })
}

const nodesAtStartOf = (nodes: readonly ContinuityNode[], chapter: number) =>
  latestNodesBefore(withTimelessBaselineRelations(withoutOutcomesAdoptedFrom(nodes, chapter)), chapter)

function removedItems(before: LatestContinuityNodes, now: LatestContinuityNodes, outline: string, language: WritingLanguage): string[] {
  const item = (node: ContinuityNode, note: (zhAspect: string, enAspect: string, value: string) => [string, string]) => {
    const [zhCN, enUS] = note(...aspectLabel(node), clipped(node.value))
    return { planned: outline.includes(node.subjectName), text: writingLanguageText(language, `- ${node.subjectName}：${zhCN}`, `- ${node.subjectName}: ${enUS}`) }
  }
  const ended = (node: ContinuityNode) => item(node, (zhAspect, enAspect, value) => [`${zhAspect}（原为：${value}）`, `${enAspect} (was: ${value})`])
  const endedLine = (node: ContinuityNode) => item(node, (zhAspect, enAspect, value) =>
    [`${zhAspect}中「${value}」这一条（两人另有关系仍成立）`, `only the “${value}” part of the ${enAspect} (they still have another relationship)`])
  const stateKey = (node: CharacterStateNode) => JSON.stringify([node.subjectId, node.aspect])
  const keptStates = new Set(now.states.map(stateKey))
  const keptLines = new Map(now.relations.map(({ lines }) => [pairKey(lines[0]!), lines]))
  const items = [
    ...before.states.filter(node => FIELDS.includes(node.aspect) && hasKnownSource(node) && !keptStates.has(stateKey(node))).map(ended),
    ...before.relations.flatMap(({ lines }) => {
      const kept = keptLines.get(pairKey(lines[0]!))
      if (!kept) return lines.map(ended)
      return lines.filter(line => !kept.some(other => other.relationshipId === line.relationshipId || sameStatement(line, other) || withoutAuthorRepeats([line, other]).length === 1)).map(endedLine)
    }),
  ].sort((left, right) => Number(right.planned) - Number(left.planned)).map(({ text }) => text)
  const omitted = items.length - MAX_REMOVED
  return omitted > 0 ? [...items.slice(0, MAX_REMOVED), writingLanguageText(language, `（另有 ${omitted} 项没有列出。）`, `(${omitted} more are not listed.)`)] : items
}

function characterStatesAt({ states, relations }: LatestContinuityNodes, chapter: number, outline: string, language: WritingLanguage): BlueprintCharacterStatesSegment {
  const characters = new Map<string, { name: string; latest: number; entries: string[] }>()
  const add = (node: ContinuityNode, text: string) => {
    const character = characters.get(node.subjectId) ?? { name: node.subjectName, latest: 0, entries: [] }
    character.latest = Math.max(character.latest, node.effectiveChapter)
    character.entries.push(text)
    characters.set(node.subjectId, character)
  }
  for (const field of FIELDS) for (const node of states) if (node.aspect === field && hasKnownSource(node)) add(node, entryText(node, language))
  const lines = keptRelationPairs(relations).flatMap(pair => pair.lines.map(node => ({ node, conflict: undecided(pair) })))
    .sort((left, right) => right.node.effectiveChapter - left.node.effectiveChapter)
  for (const { node, conflict } of lines) add(node, entryText(node, language, conflict))
  const planned = (name: string) => outline.includes(name) ? 1 : 0
  const ordered = [...characters.values()].sort((left, right) => planned(right.name) - planned(left.name) || right.latest - left.latest || (left.name < right.name ? -1 : 1))
  return {
    fromChapter: chapter,
    lines: ordered.slice(0, MAX_CHARACTERS).map(({ name, entries }) => `- ${name}${writingLanguageText(language, '：', ': ')}${entries.join(writingLanguageText(language, '；', '; '))}`),
    omitted: Math.max(0, ordered.length - MAX_CHARACTERS),
  }
}

function statesText({ fromChapter: chapter, lines, omitted }: BlueprintCharacterStatesSegment, language: WritingLanguage): string {
  return [
    writingLanguageText(language,
      `【定稿后的人物状态】\n以下是定稿后整理的记录，说明第${chapter}章开始之前人物是什么状态，以原文为准。\n- 情节大纲与下列状态冲突时，以下列状态为准来写本批章节。已死的人物不再出场行动，不列入 characters，除非本章写的是回忆、梦境或旁人转述。\n- 有明确写出的后来变化时，照着写，不要压掉：情节大纲在本批章节里写了伤好、东西拿回来、复活、和解等；或前面章节的蓝图写了比下列章号更晚的变化。\n- 同一项既有「作者设定」又有「定稿」记录时，以「作者设定」为准。`,
      `[Character states after finalized chapters]\nThese records were compiled from finalized chapters and describe the characters before chapter ${chapter} begins; the manuscript itself is authoritative.\n- When the plot outline conflicts with a state below, plan these chapters from the state below. A dead character no longer acts and is not listed in characters, unless the chapter is a flashback, a dream, or someone's retelling.\n- Follow any later change that is explicitly written, and do not suppress it: the plot outline writes, inside these chapters, that a wound heals, an item is recovered, someone is resurrected or reconciled; or an earlier blueprint records a change later than the chapter cited below.\n- When the same item has both an author-set entry and a finalized entry, follow the author-set entry.`),
    ...lines,
    ...(omitted > 0 ? [writingLanguageText(language, `（另有 ${omitted} 个人物的状态没有列出。）`, `(States of ${omitted} more characters are not listed.)`)] : []),
  ].join('\n')
}

export function blueprintCharacterStates(input: {
  nodes: readonly ContinuityNode[]
  startChapter: number
  endChapter: number
  firstFinalizedChapter: number | null
  outline: string
  batchChapters: number
  language: WritingLanguage
}): BlueprintCharacterStatesSegment[] {
  const segments: BlueprintCharacterStatesSegment[] = []
  if (input.firstFinalizedChapter === null) return segments
  const firstChapter = Math.max(input.startChapter, input.firstFinalizedChapter + 1)
  let before = nodesAtStartOf(input.nodes, firstChapter - 1)
  for (let chapter = firstChapter; chapter <= input.endChapter; chapter += 1) {
    const outline = plotOutlineEntriesText(input.outline, chapter, Math.min(input.endChapter, chapter + input.batchChapters - 1))
    const now = nodesAtStartOf(input.nodes, chapter)
    const segment = characterStatesAt(now, chapter, outline, input.language)
    const removed = removedItems(before, now, outline, input.language)
    before = now
    if (segment.lines.length || removed.length) segments.push({ ...segment, ...(removed.length ? { removed } : {}) })
  }
  return segments
}

export function readBlueprintCharacterStates(frozen: string | undefined): BlueprintCharacterStatesSegment[] {
  return frozen ? JSON.parse(frozen) as BlueprintCharacterStatesSegment[] : []
}

export function blueprintCharacterStatesFor(segments: readonly BlueprintCharacterStatesSegment[], chapters: readonly number[], language: WritingLanguage): string {
  const say = (zhCN: string, enUS: string) => writingLanguageText(language, zhCN, enUS)
  const parts: string[] = []
  let known: string[] | undefined
  for (const segment of segments.filter(({ fromChapter }) => chapters.includes(fromChapter))) {
    const { fromChapter, lines, removed } = segment
    if (known) {
      const changed = lines.filter(line => !known!.includes(line))
      if (changed.length) parts.push([
        say(`【第${fromChapter}章开始之前又有变化】\n下列人物改用这里的状态，只用于第${fromChapter}章及以后，更早的章里还没有发生。`,
          `[Changes before chapter ${fromChapter} begins]\nFor these characters use the states here instead, only from chapter ${fromChapter} on; they have not happened yet in earlier chapters.`),
        ...changed].join('\n'))
      known = lines
    } else if (lines.length) {
      parts.push(statesText(segment, language))
      if (fromChapter > chapters[0]!) {
        parts.push(say(`以上状态从第${fromChapter}章起才成立，更早的章里还没有发生。`, `The states above hold only from chapter ${fromChapter}; they have not happened yet in earlier chapters.`))
      }
      known = lines
    }
    if (removed) parts.push([
      say(`从第${fromChapter}章开头起，下列旧状态已经不成立，不要再照着写；更早的章不受影响。`,
        `From the start of chapter ${fromChapter}, the old states below no longer hold; do not write from them any more. Earlier chapters are not affected.`),
      ...removed].join('\n'))
  }
  return parts.join('\n\n')
}
