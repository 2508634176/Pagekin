import { describe, expect, it } from 'vitest'

import type { GenerationKnowledgeSnapshot, GenerationKnowledgeSnapshotV2, KnowledgePassage } from '../generation-knowledge'
import type { MaterialDecisionOmissionReason } from '../generation-owner-contract'
import { describeKnowledgeUse, knowledgeUseText, type KnowledgeUse } from '../knowledge-use'

const passage = (lane: 'author' | 'history', documentId: string, chunkIndex: number, rank: number, text = `${documentId}第${chunkIndex}段`): KnowledgePassage => ({
  lane, documentId, chunkId: `${documentId}:${chunkIndex}`, chunkIndex, fileName: `${documentId}.txt`, text,
  contentHash: '', documentChunkCount: 1, documentChunkSetHash: '', rank, score: 0.5, matchedBy: 'words',
})
const found = (passages: KnowledgePassage[], author = { documents: 3, staleDocuments: 0 }): GenerationKnowledgeSnapshotV2 => ({
  version: 2, purpose: 'chapter-draft', chapterNumber: 5, query: { version: 2, fields: [] }, outcome: { kind: 'searched' },
  lanes: [{ lane: 'author', ...author }, { lane: 'history', documents: 4, staleDocuments: 2 }], passages,
})
const sourceId = ({ documentId, chunkId }: KnowledgePassage) => `kb:${documentId}:${chunkId}`
const receipt = (included: KnowledgePassage[], omitted: [KnowledgePassage, MaterialDecisionOmissionReason][] = []) => ({
  included: [{ sourceId: 'chapter:required' }, { sourceId: 'reference:1' }, ...included.map(item => ({ sourceId: sourceId(item) }))],
  omitted: [{ sourceId: 'finalized:2', reason: 'budget' as const }, ...omitted.map(([item, reason]) => ({ sourceId: sourceId(item), reason }))],
})

const ferry = passage('author', '雾隐渡', 0, 1), ferryNext = passage('author', '雾隐渡', 1, 3), bell = passage('author', '雾钟', 0, 2)
const chapter = passage('history', '第3章', 0, 1)

describe('写章用了哪些创作资料', () => {
  it('只算收据里放进提示词的创作资料，按份归拢，定稿章节不算', () => {
    expect(describeKnowledgeUse(found([ferry, bell, ferryNext, chapter]), receipt([chapter, ferryNext, bell, ferry]))).toEqual({
      kind: 'used', leftOut: 0, staleDocuments: 0,
      materials: [{ name: '雾隐渡', openings: ['雾隐渡第0段', '雾隐渡第1段'] }, { name: '雾钟', openings: ['雾钟第0段'] }],
    })
  })

  it('没放下的只数因为放不下被省略的创作资料', () => {
    expect(describeKnowledgeUse(found([ferry, bell, ferryNext, chapter], { documents: 3, staleDocuments: 1 }),
      receipt([ferry], [[bell, 'budget'], [ferryNext, 'deduplicated-against-finalized'], [chapter, 'budget']]))).toEqual({
      kind: 'used', leftOut: 1, staleDocuments: 1, materials: [{ name: '雾隐渡', openings: ['雾隐渡第0段'] }],
    })
  })

  it.each<[string, GenerationKnowledgeSnapshot | undefined, ReturnType<typeof receipt>, KnowledgeUse | undefined]>([
    ['一段都没放下', found([ferry, bell, chapter]), receipt([chapter], [[ferry, 'budget'], [bell, 'budget']]), { kind: 'left-out', found: 2, staleDocuments: 0 }],
    ['知识库里没有创作资料，只有定稿进了提示词', found([chapter], { documents: 0, staleDocuments: 0 }), receipt([chapter]), { kind: 'no-material' }],
    ['有创作资料但没查到，只有定稿进了提示词', found([chapter]), receipt([chapter]), { kind: 'no-match' }],
    ['改过的那份还查不到', found([chapter], { documents: 3, staleDocuments: 2 }), receipt([chapter]), { kind: 'stale', staleDocuments: 2 }],
    ['查到的内容都已在放进去的前文里', found([ferry], { documents: 3, staleDocuments: 1 }), receipt([], [[ferry, 'deduplicated-against-finalized']]), { kind: 'in-chapters', staleDocuments: 1 }],
    ['没查成', { ...found([]), outcome: { kind: 'unavailable', reason: 'busy' }, lanes: [] }, receipt([]), { kind: 'unavailable' }],
    ['没有快照', undefined, receipt([]), undefined],
  ])('%s', (_name, snapshot, decision, expected) => {
    expect(describeKnowledgeUse(snapshot, decision)).toEqual(expected)
  })

  it('升级前开出的运行只说找到几段，没找到就不说', () => {
    const item = { ...ferry, revision: 3, corpusKind: 'project-knowledge' as const }
    const old = (items: typeof item[]): GenerationKnowledgeSnapshot => ({ version: 1, state: 'stored', storageState: 'present', query: '', topK: 5, canonicalRevision: 3, documentsRevision: 2, items })
    expect(describeKnowledgeUse(old([item, item]), receipt([]))).toEqual({ kind: 'legacy', found: 2 })
    expect(describeKnowledgeUse(old([]), receipt([]))).toBeUndefined()
  })

  it('段首把换行并成空格，太长就截断，不截断半个字', () => {
    const long = passage('author', '长文', 0, 1, `  第一行\n\n第二行${'𠮷'.repeat(200)}`)
    const use = describeKnowledgeUse(found([long]), receipt([long]))
    const [opening] = use?.kind === 'used' ? use.materials[0]!.openings : []
    expect(opening).toMatch(/^第一行 第二行𠮷+…$/u)
    expect([...opening!].length).toBeLessThanOrEqual(81)
  })
})

describe('资料用量的说法', () => {
  const used = (counts: number[], leftOut = 0, staleDocuments = 0): KnowledgeUse => ({ kind: 'used', leftOut, staleDocuments,
    materials: counts.map((count, index) => ({ name: `资料${index}`, openings: Array.from({ length: count }, () => '开头') })) })
  it.each<[KnowledgeUse, string, string, string]>([
    [used([2, 1]), '用了 3 段创作资料', 'Used 3 passages of planning material', '創作資料を3か所使いました'],
    [used([1]), '用了 1 段创作资料', 'Used 1 passage of planning material', '創作資料を1か所使いました'],
    [used([3], 2), '用了 3 段资料，另 2 段因篇幅不够没用上', 'Used 3 passages of planning material; no room for 2 more', '創作資料を3か所使いました。ほかの2か所は分量の上限で使えませんでした'],
    [used([3], 2, 1), '用了 3 段资料，另 2 段因篇幅不够没用上；有 1 份还查不到，请到知识库页重试', 'Used 3 passages of planning material; no room for 2 more. 1 more can’t be found yet; retry in Knowledge base', '創作資料を3か所使いました。ほかの2か所は分量の上限で使えませんでした。ほか1件はまだ検索できません。ナレッジベースで再試行してください'],
    [{ kind: 'left-out', found: 4, staleDocuments: 0 }, '找到 4 段创作资料，因篇幅不够没用上', 'Found 4 passages of planning material, but there was no room', '創作資料が4か所見つかりましたが、分量の上限で使えませんでした'],
    [{ kind: 'no-material' }, '还没有创作资料，可到知识库页导入', 'No planning material yet. Import some in Knowledge base', '創作資料がまだありません。ナレッジベースでインポートできます'],
    [{ kind: 'no-match' }, '创作资料里没找到相关内容', 'Nothing related in your planning material', '創作資料に関連する内容は見つかりませんでした'],
    [{ kind: 'stale', staleDocuments: 2 }, '有 2 份创作资料还查不到，请到知识库页重试', '2 planning documents can’t be found yet. Retry in Knowledge base', '創作資料2件はまだ検索できません。ナレッジベースで再試行してください'],
    [{ kind: 'in-chapters', staleDocuments: 0 }, '找到的创作资料，前文里已经有了', 'The planning material found is already in earlier chapters', '見つかった創作資料は、前の章にすでに書かれています'],
    [{ kind: 'in-chapters', staleDocuments: 1 }, '找到的创作资料，前文里已经有了；有 1 份还查不到，请到知识库页重试', 'The planning material found is already in earlier chapters. 1 more can’t be found yet; retry in Knowledge base', '見つかった創作資料は、前の章にすでに書かれています。ほか1件はまだ検索できません。ナレッジベースで再試行してください'],
    [{ kind: 'unavailable' }, '这次没查成资料，照常继续', 'Material lookup failed; continuing without it', '資料を検索できませんでしたが、そのまま続けます'],
    [{ kind: 'legacy', found: 3 }, '找到 3 段资料', 'Found 3 passages', '資料が3か所見つかりました'],
  ])('%j', (use, zh, en, ja) => {
    expect(knowledgeUseText(use, text => text)).toBe(zh)
    expect(knowledgeUseText(use, (_zh, text) => text)).toBe(en)
    expect(knowledgeUseText(use, (_zh, _en, text) => text)).toBe(ja)
  })
})
