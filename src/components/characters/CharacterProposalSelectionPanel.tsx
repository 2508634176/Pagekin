import type { LocalizedText } from '../../i18n/core'
import { directoryProposalChapter, type CharacterProposalBatch, type CharacterProposalItem } from '../../shared/character-proposal'
import { extractProposalAliases, extractProposalStatePreview, type ProposalStatePreview } from '../../shared/character-proposal-state'
import { CHARACTER_STATE_TEXT_FIELDS } from '../../shared/character-roster'
import { CHARACTER_ROLES, getCharacterRoleLabels } from '../../shared/character-role'
import { adoptedRelationships, type CharacterProposalChoices } from '../../services/character-proposal-choices'
import { proposalRelations, sameRelationship } from '../../shared/character-proposal-preview'
import { useLocaleStore } from '../../stores/locale-store'
import { NativeSelect } from '../ui/NativeSelect'
import { STATE_FIELD_LABELS } from './use-pending-state-candidates'

const editableFields = [
  ['name', '姓名', 'Name', '名前'], ['gender', '性别', 'Gender', '性別'], ['age', '年龄', 'Age', '年齢'],
  ['appearance', '外貌', 'Appearance', '外見'], ['personality', '性格', 'Personality', '性格'],
  ['background', '背景', 'Background', '背景'], ['abilities', '能力', 'Abilities', '能力'],
  ['motivation', '动机', 'Motivation', '動機'], ['arc', '弧光', 'Arc', 'キャラクターアーク'], ['notes', '备注', 'Notes', 'メモ'],
] as const

function proposalItemSubtitle(
  batch: CharacterProposalBatch,
  item: CharacterProposalItem,
  sourceChapter: number | undefined,
  text: LocalizedText,
): string {
  if (item.fields.background) return item.fields.background
  if (batch.source.kind === 'directory') {
    const chapter = directoryProposalChapter(item.selectionKey)
    return text(`第 ${chapter} 章蓝图首次出场`, `First appears in the chapter ${chapter} blueprint`, `第${chapter}章のブループリントで初登場`)
  }
  if (batch.source.kind === 'finalized-generation') {
    return sourceChapter !== undefined
      ? text(`来自第 ${sourceChapter} 章定稿`, `From finalized chapter ${sourceChapter}`, `第${sourceChapter}章の定稿より`)
      : text('来自定稿章节', 'From finalized chapter', '定稿の章より')
  }
  return item.sourceId
}

function statePreviewHeading(
  sourceKind: CharacterProposalBatch['source']['kind'],
  sourceChapter: number | undefined,
  text: LocalizedText,
): string {
  if (sourceKind === 'finalized-generation') {
    return sourceChapter !== undefined
      ? text(`第 ${sourceChapter} 章状态更新`, `Chapter ${sourceChapter} state update`, `第${sourceChapter}章の状態更新`)
      : text('本章状态更新', 'Chapter state update', '本章の状態更新')
  }
  return text('当前状态', 'Current state', '現在の状態')
}

function ProposalStatePreviewCard({ sourceKind, sourceChapter, preview, text }: {
  sourceKind: CharacterProposalBatch['source']['kind']
  sourceChapter?: number
  preview: ProposalStatePreview
  text: LocalizedText
}) {
  const stateFields = CHARACTER_STATE_TEXT_FIELDS.filter(field => Object.hasOwn(preview.fields, field))
  if (!stateFields.length) return null
  return (
    <div className="space-y-1 rounded-[var(--radius)] border border-[var(--rule)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink-2)]">
      <div className="font-medium text-[var(--ink)]">{statePreviewHeading(sourceKind, sourceChapter, text)}</div>
      <ul className="space-y-1">
        {stateFields.map(field => (
          <li key={field}>
            <span className="text-[var(--ink-3)]">{text(...STATE_FIELD_LABELS[field])}{text('：', ': ', '：')}</span>
            <span className="text-[var(--ink)]">{preview.fields[field]}</span>
          </li>
        ))}
      </ul>
      {preview.evidenceText && (
        <blockquote className="border-l-2 border-[var(--rule)] pl-2 text-[var(--ink-2)]">{preview.evidenceText}</blockquote>
      )}
    </div>
  )
}

export function CharacterProposalSelectionPanel({ batch, choices, sourceChapter, onChange, disabled = false }: {
  batch: CharacterProposalBatch
  choices: CharacterProposalChoices
  sourceChapter?: number
  onChange(choices: CharacterProposalChoices): void
  disabled?: boolean
}) {
  const text = useLocaleStore(state => state.text)
  const roleLabel = (role: string | undefined) => {
    if (!role) return undefined
    const { zhCN, enUS, jaJP } = getCharacterRoleLabels(role)
    return text(zhCN, enUS, jaJP)
  }
  if (choices.proposalBatchId !== batch.proposalBatchId || choices.revision !== batch.revision) return <p role="alert">{text('提议已改变，请重新载入选择。', 'The proposals changed. Reload the choices.', '提案内容が変わりました。選択肢を再度読み込んでください。')}</p>
  const { identities } = choices
  const relations = proposalRelations(batch, identities, choices.selections)
  return <section className="space-y-3" aria-label={text('批量选择角色采用方式', 'Choose character adoption in one batch', 'キャラクター候補の採用方法を一括で選択')}>
    <p className="text-xs text-[var(--ink-2)]">{text('同名或共享别名不会自动合并。可选择对应角色、新建或暂不采用；最后一次确认统一保存。', 'Matching names or shared aliases are not merged automatically. Choose a character, create one, or keep unresolved, then confirm the batch once.', '名前や別名が一致しても、自動では統合されません。既存の人物に紐づける、新規作成する、または採用を保留できます。最後にまとめて確定すると保存されます。')}</p>
    {batch.items.map(item => {
      const choice = choices.selections.find(value => value.selectionKey === item.selectionKey)
      const editable = batch.source.kind === 'generation' && batch.source.inputKind === 'planning-material'
      const edit = choices.edits?.find(value => value.selectionKey === item.selectionKey)
      const updateField = (field: string, value: string) => {
        const changed = { ...edit?.fields } as Record<string, string>
        if (value === (item.fields[field as keyof typeof item.fields] ?? '')) delete changed[field]
        else changed[field] = value
        const edits = (choices.edits ?? []).filter(value => value.selectionKey !== item.selectionKey)
        if (Object.keys(changed).length) edits.push({ selectionKey: item.selectionKey, fields: changed })
        onChange({ ...choices, edits })
      }
      const aliases = extractProposalAliases(item.rawValue, item.fields.name)
      const statePreview = extractProposalStatePreview(batch.source.kind, item.rawValue)
      const candidateIds = item.resolution.status === 'resolved' ? [] : item.resolution.candidateIds
      const matchedNames = (batch.source.kind === 'finalized-generation' || batch.source.kind === 'import') && candidateIds.length > 0
        ? identities.filter(identity => candidateIds.includes(identity.characterId)).map(identity => identity.name)
        : []
      return <div className="block space-y-2" key={item.selectionKey}>
        <span>{item.fields.name} · {roleLabel(item.fields.role) ?? text('角色候选', 'Character candidate', 'キャラクター候補')}</span>
        <span className="block text-xs text-[var(--ink-2)]">{proposalItemSubtitle(batch, item, sourceChapter, text)}</span>
        {aliases.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-xs text-[var(--ink-3)]">
            <span>{text('别名：', 'Aliases: ', '別名：')}</span>
            {aliases.map(alias => (
              <span
                key={alias}
                className="rounded-[var(--radius-sm)] border border-[var(--rule)] bg-[var(--surface)] px-1.5 py-0.5 text-[var(--ink-2)]"
              >
                {alias}
              </span>
            ))}
          </div>
        )}
        {matchedNames.length > 0 && (
          <span className="block text-xs text-[var(--ink-3)]">
            {text(`已有同名角色：${matchedNames.join('、')}`, `Existing match: ${matchedNames.join(', ')}`, `既存の候補：${matchedNames.join('、')}`)}
          </span>
        )}
        {statePreview && (
          <ProposalStatePreviewCard
            sourceKind={batch.source.kind}
            sourceChapter={sourceChapter}
            preview={statePreview}
            text={text}
          />
        )}
        <NativeSelect aria-label={text(`采用方式：${item.fields.name} · ${item.selectionKey}`, `Adoption: ${item.fields.name} · ${item.selectionKey}`, `採用方法：${item.fields.name} · ${item.selectionKey}`)} disabled={disabled || batch.status !== 'pending-approval'}
          value={choice?.action === 'map' ? `map:${choice.characterId}` : choice?.action ?? 'keep-unresolved'}
          onChange={event => {
            const value = event.target.value
            const selection = value.startsWith('map:')
              ? { selectionKey: item.selectionKey, action: 'map' as const, characterId: value.slice(4) }
              : { selectionKey: item.selectionKey, action: value === 'create' ? 'create' as const : 'keep-unresolved' as const }
            const selections = choices.selections.filter(current => current.selectionKey !== item.selectionKey).concat(selection)
            onChange({ ...choices, selections,
              edits: selection.action === 'keep-unresolved' ? choices.edits?.filter(edit => edit.selectionKey !== item.selectionKey) : choices.edits,
              relationships: adoptedRelationships(batch, { ...choices, selections }) })
          }}>
          <option value="keep-unresolved">{text('暂不采用，保留候选', 'Keep unresolved', '採用を保留')}</option>
          <option value="create">{text('新建独立角色', 'Create a separate character', '新しい人物として追加')}</option>
          {identities.map(identity => <option key={identity.characterId} value={`map:${identity.characterId}`}>{identity.name} · {roleLabel(identity.role) ?? ''} · {identity.characterId.slice(-8)}</option>)}
        </NativeSelect>
        {editable && choice?.action !== 'keep-unresolved' && <details className="text-xs" onClick={event => event.stopPropagation()}>
          <summary className="cursor-pointer">{text('编辑导入候选', 'Edit imported candidate', '取り込んだ候補を編集')}</summary>
          <div className="grid grid-cols-1 gap-2 pt-2">
            {editableFields.map(([field, zh, en, ja]) => <label key={field} className="grid gap-1">
              <span>{text(zh, en, ja)}</span>
              <input aria-label={text(`编辑候选${zh}：${item.selectionKey}`, `Edit candidate ${en}: ${item.selectionKey}`, `候補の${ja}を編集：${item.selectionKey}`)}
                className="w-full rounded border border-[var(--rule-strong)] bg-[var(--surface)] px-2 py-1"
                disabled={disabled || batch.status !== 'pending-approval'}
                value={edit?.fields[field] ?? item.fields[field] ?? ''}
                onChange={event => updateField(field, event.target.value)} />
            </label>)}
            <label className="grid gap-1"><span>{text('角色定位', 'Role', '役割')}</span>
              <NativeSelect aria-label={text(`编辑候选角色定位：${item.selectionKey}`, `Edit candidate role: ${item.selectionKey}`, `候補の役割を編集：${item.selectionKey}`)}
                disabled={disabled || batch.status !== 'pending-approval'} value={edit?.fields.role ?? item.fields.role ?? ''}
                onChange={event => updateField('role', event.target.value)}>
                {!item.fields.role && !edit?.fields.role && <option value="" disabled>{text('未指定', 'Unspecified', '未指定')}</option>}
                {CHARACTER_ROLES.map(role => <option key={role} value={role}>{roleLabel(role)}</option>)}
              </NativeSelect>
            </label>
          </div>
        </details>}
      </div>
    })}
    {relations.map(({ edge, ...relation }, index) => <label className="flex gap-2 text-xs" key={`${relation.sourceSelectionKey}:${edge?.targetSelectionKey ?? edge?.targetCharacterId}:${index}`}>
      <input type="checkbox" disabled={disabled || batch.status !== 'pending-approval' || !relation.adoptable}
        checked={!!edge && choices.relationships.some(value => sameRelationship(value, edge))}
        onChange={event => { if (edge) onChange({ ...choices, relationships: event.target.checked ? adoptedRelationships(batch, { ...choices, relationships: [...choices.relationships, edge] }) : choices.relationships.filter(value => !sameRelationship(value, edge)) }) }} />
      {batch.items.find(item => item.selectionKey === relation.sourceSelectionKey)?.fields.name} → {batch.items.find(item => item.selectionKey === edge?.targetSelectionKey)?.fields.name ?? relation.targetName}：{relation.relation}
      {!edge && text('（关系对象未确定，暂不采用）', ' (The other character is unresolved; relationship not adopted)', '（相手が未確定のため、関係は保留）')}
    </label>)}
  </section>
}
