import { STATE_FIELD_LABELS } from '../components/characters/use-pending-state-candidates'
import { POV_OPTIONS, STRUCTURE_OPTIONS } from '../components/stage/setup/setup-fields'
import { BLUEPRINT_BRIDGE_FIELDS } from '../shared/blueprint-bridge-fields'
import { sameSavedValue, type UnsavedLedger } from '../shared/unsaved-edits'
import { parseStructuredRelationships } from '../shared/relationship-presentation'
import { getChapterRoleLabels } from '../shared/chapter-role'
import { getCharacterRoleLabels } from '../shared/character-role'
import { chapterLabel } from '../shared/chapter-label'
import type { LocalizedText } from '../i18n/core'

type Label = readonly [zh: string, en: string, ja: string]
type Fields = Readonly<Record<string, unknown>>

const LABELS: Readonly<Record<UnsavedLedger['key'], Readonly<Record<string, Label>>>> = {
  config: {
    writingLanguage: ['写作语言', 'Writing language', '執筆言語'],
    genre: ['类型', 'Genre', 'ジャンル'],
    subGenre: ['细分类型', 'Subgenre', 'サブジャンル'],
    targetAudience: ['目标读者', 'Target readers', '想定読者'],
    totalChapters: ['总章数', 'Total chapters', '総章数'],
    wordsPerChapter: ['每章篇幅', 'Chapter length', '1章あたりの長さ'],
    plotStructure: ['故事结构', 'Story structure', 'プロット構成'],
    narrativePOV: ['叙事视角', 'Point of view', '語りの視点'],
    goldenFinger: ['金手指', 'Core hook', '特殊能力'],
    globalGuidance: ['全局写作要求', 'Global guidance', '作品全体の執筆指示'],
    coreOutline: ['核心大纲', 'Core outline', 'コアアウトライン'],
    worldSetting: ['世界观', 'World', '世界観'],
    protagonistProfile: ['主角人设', 'Protagonist', '主人公の設定'],
    writingStyle: ['文风', 'Writing style', '文体'],
    referenceWorks: ['参考作品', 'Reference works', '参考作品'],
    creativeStrategy: ['创作策略', 'Creative strategy', '執筆方針'],
    narrativeThreadDormantChapterThreshold: ['伏笔沉寂提醒（章）', 'Dormant thread reminder (chapters)', '伏線の停滞通知（章数）'],
  },
  'character-editor-drafts': {
    name: ['姓名', 'Name', '名前'],
    role: ['定位', 'Role', '役割'],
    gender: ['性别', 'Gender', '性別'],
    age: ['年龄', 'Age', '年齢'],
    appearance: ['外貌', 'Appearance', '外見'],
    personality: ['性格', 'Personality', '性格'],
    background: ['背景', 'Background', '背景'],
    motivation: ['动机', 'Motivation', '動機'],
    abilities: ['能力', 'Abilities', '能力'],
    relationships: ['关系网', 'Relationships', '人間関係'],
    arc: ['成长轨迹', 'Character arc', '成長の軌跡'],
    notes: ['备注', 'Notes', 'メモ'],
    ...STATE_FIELD_LABELS,
  },
  'chapter-card-editor': {
    title: ['章节标题', 'Chapter title', '章のタイトル'],
    role: ['章节定位', 'Chapter role', '章の役割'],
    characters: ['出场人物', 'Characters', '登場人物'],
    purpose: ['主角小目标', 'Protagonist goal', '主人公の小目標'],
    keyEvents: ['冲突与转折', 'Conflict and turn', '対立と転機'],
    suspenseHook: ['悬念钩子', 'Suspense hook', '次への引き'],
    userGuidance: ['作者微操指导', 'Author guidance', '作者の詳細な指示'],
    notes: ['章节要点', 'Chapter notes', '章の要点'],
    ...Object.fromEntries(BLUEPRINT_BRIDGE_FIELDS.map(({ key, label }) => [key, label])),
  },
}

const CONFIG_CHOICES: Readonly<Record<string, readonly (readonly [string, Label])[]>> = {
  narrativePOV: POV_OPTIONS,
  plotStructure: STRUCTURE_OPTIONS,
  creativeStrategy: [
    ['auto', ['自动', 'Auto', '自動']],
    ['fluent-drafting', ['流畅起草', 'Fluent drafting', 'テンポよく起草']],
    ['consistency-first', ['一致性优先', 'Consistency first', '一貫性を優先']],
    ['deep-planning', ['深度规划', 'Deep planning', '綿密に計画']],
  ],
  writingLanguage: [
    ['zh-CN', ['简体中文', 'Simplified Chinese', '中国語（簡体字）']],
    ['en-US', ['English', 'English', 'English']],
  ],
}

function valueText(key: string, field: string, value: unknown, text: LocalizedText): string {
  if (Array.isArray(value)) return value.join(text('、', ', ', '、'))
  if (key === 'config') {
    const choice = CONFIG_CHOICES[field]?.find(([option]) => option === value)?.[1]
    if (choice) return text(...choice)
  }
  if (key === 'character-editor-drafts' && field === 'role') {
    const { zhCN, enUS, jaJP } = getCharacterRoleLabels(value)
    return text(zhCN, enUS, jaJP)
  }
  if (key === 'chapter-card-editor' && field === 'role') {
    const labels = getChapterRoleLabels(value)
    if (labels) return text(labels.zhCN, labels.enUS, labels.jaJP)
  }
  if (key === 'character-editor-drafts' && field === 'relationships') {
    const relationships = String(value ?? '')
    return parseStructuredRelationships(relationships)?.map(({ target, relation }) => `${target}${text('：', ': ', '：')}${relation}`).join('\n') ?? relationships
  }
  return String(value ?? '')
}

function changedLines(key: UnsavedLedger['key'], value: Fields, base: Fields | undefined, text: LocalizedText): string[] {
  return Object.entries(LABELS[key])
    .filter(([field]) => !sameSavedValue({ value: value[field] }, { value: base?.[field] }))
    .map(([field, label]) => `${text(...label)}${text('：', ': ', '：')}${valueText(key, field, value[field], text)}`)
}

function withState(card: Fields): Fields {
  return { ...card, ...(card.currentState as Fields | undefined) }
}

export function ledgerCopyText(ledger: UnsavedLedger, text: LocalizedText): string {
  const { key, entry } = ledger
  const section = (heading: string, value: Fields, base: Fields | undefined) => {
    const lines = changedLines(key, value, base, text)
    return lines.length > 0 ? [[heading, ...lines].join('\n')] : []
  }
  if (key === 'config') return changedLines(key, entry.draftValue as Fields, entry.baseValue as Fields, text).join('\n')
  if (key === 'character-editor-drafts') {
    const base = new Map((entry.baseValue as Fields[]).map(card => [card.characterId ?? card.name, withState(card)]))
    const kept = new Set((entry.draftValue as Fields[]).map(card => card.characterId ?? card.name))
    const removed = [...base].filter(([id]) => !kept.has(id)).map(([, card]) => `${card.name}\n${text('已删除', 'Deleted', '削除済み')}`)
    return [...(entry.draftValue as Fields[])
      .flatMap(card => section(String(card.name), withState(card), base.get(card.characterId ?? card.name))), ...removed]
      .join('\n\n')
  }
  const dirty = new Set(entry.dirtyChapterNumbers as number[])
  const base = new Map(((entry.savedBlueprints ?? []) as Fields[]).map(blueprint => [blueprint.chapterNumber, blueprint]))
  return (entry.blueprints as Fields[])
    .filter(({ chapterNumber }) => dirty.has(chapterNumber as number))
    .flatMap(blueprint => section(chapterLabel(blueprint.chapterNumber as number, text), blueprint, base.get(blueprint.chapterNumber)))
    .join('\n\n')
}

const COPY_SUFFIX: Label = [' · 未保存副本', ' · Unsaved copy', ' · 未保存のコピー']

export function unsavedCopyName(name: string, text: LocalizedText): string {
  return COPY_SUFFIX.some(suffix => name.endsWith(suffix)) ? name : `${name}${text(...COPY_SUFFIX)}`
}
