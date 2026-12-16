import type { LocalizedText } from '../i18n/core'
import { knowledgeSourceId, type GenerationKnowledgeSnapshot } from './generation-knowledge'
import type { MaterialDecisionOmittedSource } from './generation-owner-contract'
import { pluralEn } from './plural-en'

export interface UsedMaterial { name: string; openings: string[] }
export type KnowledgeUse =
  | { kind: 'used'; materials: UsedMaterial[]; leftOut: number; staleDocuments: number }
  | { kind: 'left-out'; found: number; staleDocuments: number }
  | { kind: 'stale' | 'in-chapters'; staleDocuments: number }
  | { kind: 'no-material' | 'no-match' | 'unavailable' }
  | { kind: 'legacy'; found: number }

const OPENING_CHARS = 80

function openingOf(text: string): string {
  const chars = [...text.trim().replace(/\s+/gu, ' ')]
  return chars.length > OPENING_CHARS ? `${chars.slice(0, OPENING_CHARS).join('')}…` : chars.join('')
}

export function describeKnowledgeUse(
  snapshot: GenerationKnowledgeSnapshot | undefined,
  decision: { included: readonly { sourceId: string }[]; omitted: readonly Pick<MaterialDecisionOmittedSource, 'sourceId' | 'reason'>[] },
): KnowledgeUse | undefined {
  if (!snapshot) return undefined
  if (snapshot.version === 1) return snapshot.items.length ? { kind: 'legacy', found: snapshot.items.length } : undefined
  if (snapshot.outcome.kind === 'unavailable') return { kind: 'unavailable' }
  const found = snapshot.passages.filter(passage => passage.lane === 'author')
  const included = new Set(decision.included.map(source => source.sourceId))
  const overBudget = new Set(decision.omitted.filter(source => source.reason === 'budget').map(source => source.sourceId))
  const leftOut = found.filter(passage => overBudget.has(knowledgeSourceId(passage))).length
  const { documents, staleDocuments } = snapshot.lanes.find(({ lane }) => lane === 'author') ?? { documents: 0, staleDocuments: 0 }
  const materials = new Map<string, UsedMaterial>()
  for (const { documentId, fileName, text } of found.filter(passage => included.has(knowledgeSourceId(passage))).sort((left, right) => left.rank - right.rank)) {
    const material = materials.get(documentId) ?? { name: fileName.replace(/\.[^.]+$/, ''), openings: [] }
    material.openings.push(openingOf(text))
    materials.set(documentId, material)
  }
  if (materials.size) return { kind: 'used', materials: [...materials.values()], leftOut, staleDocuments }
  if (leftOut) return { kind: 'left-out', found: leftOut, staleDocuments }
  if (found.length) return { kind: 'in-chapters', staleDocuments }
  if (staleDocuments) return { kind: 'stale', staleDocuments }
  return { kind: documents ? 'no-match' : 'no-material' }
}

export function knowledgeUseText(use: KnowledgeUse, text: LocalizedText, stopped = false): string {
  switch (use.kind) {
    case 'used': {
      const count = use.materials.reduce((sum, { openings }) => sum + openings.length, 0), { leftOut } = use
      return text(`用了 ${count} 段创作资料`, `Used ${count} ${pluralEn(count, 'passage')} of planning material`, `創作資料を${count}か所使いました`)
        + (leftOut ? text(`，另有 ${leftOut} 段太长装不下`, `; ${leftOut} more ${pluralEn(leftOut, 'was', 'were')} too long to fit`, `。ほかの${leftOut}か所は長すぎて入りませんでした`) : '')
        + alsoStale(use.staleDocuments, text)
    }
    case 'left-out':
      return text(`找到 ${use.found} 段创作资料，太长装不下`, `Found ${use.found} ${pluralEn(use.found, 'passage')} of planning material, too long to fit`, `創作資料が${use.found}か所見つかりましたが、長すぎて入りませんでした`)
        + alsoStale(use.staleDocuments, text)
    case 'stale':
      return text(`有 ${use.staleDocuments} 份创作资料没用上，请到知识库页更新检索`, `${use.staleDocuments} planning ${pluralEn(use.staleDocuments, 'document')} ${pluralEn(use.staleDocuments, 'wasn’t', 'weren’t')} used. Update search in Knowledge base`, `創作資料${use.staleDocuments}件を使えませんでした。ナレッジベースで検索インデックスを更新してください`)
    case 'no-material': return text('还没有创作资料，可到知识库页导入', 'No planning material yet. Import some in Knowledge base', '創作資料がまだありません。ナレッジベースでインポートできます')
    case 'no-match': return text('创作资料里没找到相关内容', 'Nothing related in your planning material', '創作資料に関連する内容は見つかりませんでした')
    case 'in-chapters': return text('找到的创作资料，前文里已经有了', 'The planning material found is already in earlier chapters', '見つかった創作資料は、前の章にすでに書かれています') + alsoStale(use.staleDocuments, text)
    case 'unavailable': return stopped
      ? text('这次没查成资料', 'Material lookup failed', '資料を検索できませんでした')
      : text('这次没查成资料，正文照常写', 'Material lookup failed; writing continues', '資料を検索できませんでしたが、執筆は続けます')
    case 'legacy': return text(`找到 ${use.found} 段资料`, `Found ${use.found} ${pluralEn(use.found, 'passage')}`, `資料が${use.found}か所見つかりました`)
  }
}

function alsoStale(count: number, text: LocalizedText): string {
  return count ? text(`；还有 ${count} 份要先更新检索`, `. ${count} more ${pluralEn(count, 'document')} ${pluralEn(count, 'needs', 'need')} a search update`, `。また、${count}件は検索インデックスの更新が必要です`) : ''
}
