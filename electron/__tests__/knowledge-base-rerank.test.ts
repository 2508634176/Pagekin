import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openCanonicalProjectFixture } from '../../test/helpers/canonical-project-fixture'
import { closeProjectDatabase } from '../database'
import { captureKnowledge, importText, listDocuments, readDocumentCopy, removeDocument, saveDocumentCopy } from '../knowledge-base'
import { stopKnowledgeTidy } from '../services/knowledge-tidy'
import { verifyGenerationKnowledge } from '../services/generation-knowledge-source'
import { version1Snapshot } from '../../test/helpers/captured-knowledge'
import { textKnowledgeQuery } from '../../src/shared/knowledge-query'
import type { GenerationKnowledgeSnapshot, KnowledgeLane, KnowledgePassage } from '../../src/shared/generation-knowledge'
import { getProjectDataRoot } from '../services/project-data-locator'
import { closeConnection, getConnection } from '../vector-store'
import { resolveRerankConfig, type RerankConfig } from '../../src/shared/rerank-config'

const MODEL = { provider: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', apiKey: '', modelName: 'BAAI/bge-m3' }
const RERANK: RerankConfig = {
  kind: 'explicit', profileId: 'rerank',
  endpoint: { baseUrl: 'https://rerank.example/v1', apiKey: 'sk-fake-rerank', modelName: 'my-reranker' },
}
const PASSAGES = Array.from({ length: 7 }, (_, index) => `第${index + 1}段：林岚在旧港核对潮位表，记下第${index + 1}次涨潮。`)

let projectPath = ''
const fetchMock = vi.fn()

beforeAll(() => { fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true }) })

beforeEach(async () => {
  projectPath = fs.mkdtempSync(path.join(path.resolve('.runtime/.cache'), 'ai-novel-kb-rerank-'))
  openCanonicalProjectFixture(projectPath)
  for (const [index, text] of PASSAGES.entries()) {
    await expect(importText(text, `第${index + 1}章.md`, projectPath, 'openai', MODEL, 'finalized-chapter')).resolves.toMatchObject({ success: true })
  }
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  closeProjectDatabase()
  await stopKnowledgeTidy(projectPath)
  closeConnection(projectPath)
  fs.rmSync(projectPath, { recursive: true, force: true })
})

async function capture(query: string, rerank: RerankConfig) {
  const linkedChapters = new Map((await listDocuments(projectPath)).filter(doc => doc.materialRole === 'finalized-chapter').map(doc => [doc.id, Number(/第(\d+)章/u.exec(doc.fileName)![1])]))
  return captureKnowledge({ projectPath, purpose: { kind: 'chapter-draft', chapterNumber: 100 }, query: textKnowledgeQuery(query), linkedChapters, embedding: null, rerank })
}
const NO_RERANK: RerankConfig = { kind: 'none', reason: 'not-configured' }
const texts = (passages: readonly KnowledgePassage[], lane: KnowledgeLane) => passages.filter(passage => passage.lane === lane).map(passage => passage.text)
const ranks = (passages: readonly KnowledgePassage[], lane: KnowledgeLane) => passages.filter(passage => passage.lane === lane).map(passage => passage.rank)
const FIRST_FIVE = PASSAGES.slice(0, 5)
const verify = (snapshot: GenerationKnowledgeSnapshot) => verifyGenerationKnowledge({ projectStorageRoot: getProjectDataRoot(projectPath), snapshot })
const sentDocuments = () => (JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as { documents: string[] }).documents

function rankBy(relevance: (text: string) => number, before: () => Promise<unknown> = async () => undefined) {
  fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
    await before()
    const { documents, top_n } = JSON.parse(String(init.body)) as { documents: string[]; top_n: number }
    const scored = documents.map((text, index) => ({ index, relevance_score: relevance(text) }))
    return new Response(JSON.stringify({ results: scored.sort((a, b) => b.relevance_score - a.relevance_score).slice(0, top_n) }))
  })
}
const sectionNumber = (otherwise: number) => (text: string) => Number(/第(\d+)段/u.exec(text)?.[1] ?? otherwise)
async function importDamaged() {
  const damaged = await importText(`残卷：潮位表的旧抄本。${'旧'.repeat(700)}`, '残卷.md', projectPath, 'openai', MODEL, 'author-material')
  const chunks = await (await getConnection(projectPath)).openTable('chunks')
  await chunks.delete(`\`docId\` = '${damaged.docId}' AND \`chunkIndex\` = 1`)
  chunks.close()
  for (let index = 1; index <= 17; index++) await importText(`旧城第${index}条街。潮位照常。`, `街巷${index}.md`, projectPath, 'openai', MODEL, 'author-material')
}

describe('写章资料的重排', () => {
  it('没配重排时不发请求，前文章节按原顺序取前五段', async () => {
    const snapshot = await capture('潮位', NO_RERANK)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(texts(snapshot.passages, 'history')).toEqual(FIRST_FIVE)
    expect(ranks(snapshot.passages, 'history')).toEqual([1, 2, 3, 4, 5])
  })

  it('只存了硅基流动的检索模型时不发重排请求', async () => {
    const config = resolveRerankConfig({ defaultRerankModelId: undefined, models: [], embedding: { ...MODEL, apiKey: 'sk-fake-embedding' } })
    expect(texts((await capture('潮位', config)).passages, 'history')).toEqual(FIRST_FIVE)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('两道候选只发一次重排请求，各道按重排顺序取回', async () => {
    await importText('资料第8段：潮位表的用法。', '用法.md', projectPath, 'openai', MODEL, 'author-material')
    await importText('资料第9段：潮位表的来历。', '来历.md', projectPath, 'openai', MODEL, 'author-material')
    rankBy(sectionNumber(0))
    const snapshot = await capture('潮位', RERANK)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect([...sentDocuments()].sort()).toEqual([...PASSAGES, '资料第8段：潮位表的用法。', '资料第9段：潮位表的来历。'].sort())
    expect(snapshot.ranking).toEqual({ method: 'rerank', candidateCount: 9 })
    expect(texts(snapshot.passages, 'history')).toEqual([7, 6, 5, 4, 3].map(n => PASSAGES[n - 1]))
    expect(texts(snapshot.passages, 'author')).toEqual(['资料第9段：潮位表的来历。', '资料第8段：潮位表的用法。'])
    expect([ranks(snapshot.passages, 'history'), ranks(snapshot.passages, 'author')]).toEqual([[1, 2, 3, 4, 5], [1, 2]])
    await expect(verify(snapshot)).resolves.toHaveLength(7)
  })

  it('两道合计最多发 40 段，取回后仍守住每份资料的段数上限', async () => {
    for (let chapter = 8; chapter <= 20; chapter++) await importText(`第${chapter}段：潮位表又添一行。`, `第${chapter}章.md`, projectPath, 'openai', MODEL, 'finalized-chapter')
    for (let index = 1; index <= 10; index++) {
      const text = Array.from({ length: 6 }, (_, part) => `资料${index}之${part}：潮位表。${'记'.repeat(400)}`).join('\n\n')
      await expect(importText(text, `资料${index}.md`, projectPath, 'openai', MODEL, 'author-material')).resolves.toMatchObject({ chunkCount: 6 })
    }
    rankBy(text => text.includes('资料1之') ? 2 : 1)
    const snapshot = await capture('潮位', RERANK)

    expect(sentDocuments()).toHaveLength(40)
    expect(sentDocuments().filter(text => text.includes('资料'))).toHaveLength(28)
    expect(texts(snapshot.passages, 'author')).toHaveLength(16)
    expect(texts(snapshot.passages, 'author').filter(text => text.includes('资料1之'))).toHaveLength(4)
    expect(texts(snapshot.passages, 'history')).toHaveLength(5)
  })

  it('没被选上的候选所在文档损坏时，不影响取材', async () => {
    await importDamaged()
    rankBy(text => text.startsWith('残卷') ? 0 : 1)
    const snapshot = await capture('潮位', RERANK)

    expect(sentDocuments().some(text => text.startsWith('残卷'))).toBe(true)
    expect(snapshot.ranking?.method).toBe('rerank')
    expect(texts(snapshot.passages, 'author')).toHaveLength(16)
    await expect(verify(snapshot)).resolves.toHaveLength(21)
  })

  it('选中的段落所在文档损坏时报错', async () => {
    await importDamaged()
    rankBy(text => text.startsWith('残卷') ? 1 : 0)
    await expect(capture('潮位', RERANK)).rejects.toThrow('GENERATION_KNOWLEDGE_DOCUMENT_INCOMPLETE')
  })

  it('重排期间导入别的资料，沿用重排结果', async () => {
    rankBy(sectionNumber(0), () => importText('潮位表被人改过。', '新资料.md', projectPath, 'openai', MODEL, 'author-material'))
    const snapshot = await capture('潮位', RERANK)

    expect(snapshot.ranking).toEqual({ method: 'rerank', candidateCount: 7 })
    expect(texts(snapshot.passages, 'history')).toEqual([7, 6, 5, 4, 3].map(n => PASSAGES[n - 1]))
    await expect(verify(snapshot)).resolves.toHaveLength(5)
  })

  it.each<[string, (docId: string) => Promise<unknown>]>([
    ['改了', async docId => saveDocumentCopy(docId, '这一段被作者整个改写。', (await readDocumentCopy(docId, projectPath)).contentHash!, projectPath, MODEL)],
    ['删了', docId => removeDocument(docId, projectPath)],
  ])('重排期间用到的资料被%s，改按原顺序重新取', async (_name, change) => {
    const top = (await listDocuments(projectPath)).find(doc => doc.fileName === '第7章.md')!
    rankBy(sectionNumber(0), () => change(top.id))
    const snapshot = await capture('潮位', RERANK)

    expect(snapshot.ranking).toEqual({ method: 'original', candidateCount: 5, reason: 'source-changed' })
    expect(texts(snapshot.passages, 'history')).toEqual(FIRST_FIVE)
    await expect(verify(snapshot)).resolves.toHaveLength(5)
  })

  it('重排请求失败时按原顺序取', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fetchMock.mockResolvedValue(new Response('{}', { status: 500 }))
    const snapshot = await capture('潮位', RERANK)

    expect(snapshot.ranking).toEqual({ method: 'original', candidateCount: 7, reason: 'http-error' })
    expect(texts(snapshot.passages, 'history')).toEqual(FIRST_FIVE)
  })

  it('旧快照的名次与段落顺序对不上时拒绝', async () => {
    for (const index of [1, 2]) await importText(`潮位第${index}条。`, `潮位${index}.md`, projectPath, 'openai', MODEL, 'author-material')
    const snapshot = await version1Snapshot({ projectStorageRoot: getProjectDataRoot(projectPath), query: '潮位' })
    const ranked = { ...snapshot, items: snapshot.items.map((item, index) => ({ ...item, rank: index + 1 })) }
    expect(ranked.items.length).toBeGreaterThan(1)
    await expect(verify(ranked)).resolves.toBeUndefined()
    await expect(verify({ ...ranked, items: ranked.items.map(item => ({ ...item, rank: 1 })) })).rejects.toThrow('GENERATION_KNOWLEDGE_INVALID_SNAPSHOT')
  })

  it('段落还没有名次的旧快照仍通过复核', async () => {
    await importText('潮位照常。', '潮位.md', projectPath, 'openai', MODEL, 'author-material')
    const snapshot = await version1Snapshot({ projectStorageRoot: getProjectDataRoot(projectPath), query: '潮位' })
    expect(snapshot.items).toHaveLength(1)
    await expect(verify(snapshot)).resolves.toBeUndefined()
  })
})
