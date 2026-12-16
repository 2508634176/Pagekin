import { expect, it } from 'vitest'
import { reviewKnowledgeQuery } from '../knowledge-query'
import { createHumanConfirmedReviewSnapshot } from '../human-confirmed-review'
import type { ReviewRevisionMaterials } from '../review-revision-generation'

const source = { id: 3, chapterNumber: 3, version: 1, status: 'draft' as const, content: '林岚登上北塔。' }
const blueprint = (chapterNumber: number, title: string, keyEvents: string, characters: string[]) => ({ chapterNumber, title, role: '', purpose: '', keyEvents, characters })
const materials = (extra: Partial<ReviewRevisionMaterials> = {}) => ({ operation: 'review-chapter', source, authorInputs: [],
  blueprints: [blueprint(3, '北塔', '林岚登塔，守塔人拦住她', ['林岚', '守塔人']), blueprint(4, '沉船', '潜水找到罗盘', ['陈默'])], ...extra }) as unknown as ReviewRevisionMaterials
const fields = (extra?: Partial<ReviewRevisionMaterials>) => reviewKnowledgeQuery(materials(extra))!.fields.map(field => [field.kind, field.text])
const CHAPTER = [['title', '北塔'], ['events', '林岚登塔，守塔人拦住她'], ['names', '林岚 守塔人']]

it('审稿只取被审这一章蓝图的标题、关键事件和人物，不带检查维度的名字', () => {
  expect(fields({ authorInputs: [{ id: 'review-focus', text: '剧情连贯性、角色状态' }] })).toEqual(CHAPTER)
})

it('直接修稿再加作者的修改要求', () => {
  expect(fields({ operation: 'refine-draft', authorInputs: [{ id: 'user-prompt', text: '钟舌的材质按设定改' }, { id: 'merged-guidance', text: '' }] }))
    .toEqual([...CHAPTER, ['author-request', '钟舌的材质按设定改']])
})

it('按意见修稿再加勾选要改的意见和总体指导，没勾的不带', () => {
  const item = { category: '设定', severity: 'warning' as const, origin: 'ai' as const }
  const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: 1, sourceDraft: source, summary: '', authorGuidance: '口令别改',
    items: [{ ...item, description: '钟舌写成了紫铜', decision: 'apply' }, { ...item, description: '楼层数对不上', decision: 'ignore' }] })!
  expect(fields({ operation: 'refine-from-review', confirmation: { reviewSourceId: 1, content: '', originalReviewContentHash: '', snapshot } }))
    .toEqual([...CHAPTER, ['author-request', '钟舌写成了紫铜 口令别改']])
})

it('定向复验不查', () => {
  expect(reviewKnowledgeQuery(materials({ recheck: { cycleId: 'c' } as never }))).toBeNull()
})

it('没有蓝图的章节照样给得出检索词', () => {
  expect(fields({ blueprints: [], operation: 'refine-draft', authorInputs: [{ id: 'user-prompt', text: '改钟舌' }] })).toEqual([['author-request', '改钟舌']])
})
