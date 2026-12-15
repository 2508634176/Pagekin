import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openCanonicalProjectFixture } from '../../test/helpers/canonical-project-fixture'
import { writingKnowledgeQuery } from '../../src/shared/knowledge-query'
import { closeProjectDatabase } from '../database'
import { captureKnowledge, importText } from '../knowledge-base'
import { withKnowledgeSourceGate } from '../services/knowledge-source-gate'
import { getProjectDataRoot } from '../services/project-data-locator'
import { closeConnection, getConnection } from '../vector-store'
import { removeDirectoryWithWindowsRetry } from '../utils/remove-directory'

const MODEL = { provider: 'openai', baseUrl: 'https://embedding.example/v1', apiKey: 'test-only', modelName: 'fixture' }
const MEANINGS = [/钥匙|开锁|铜锁/u, /钟楼|钟声/u, /铺子|集市/u]
const embed = (text: string) => [...MEANINGS.map(meaning => meaning.test(text) ? 1 : 0), 0.1]
const CHAPTER_TEXT = (chapter: number) => `沈砚第${chapter}次登上钟楼，钟楼的钟声又响了。`
const KEY_NOTE = '开锁的人必须是守钟人的后代，别人一碰就会听见潮声。'

let projectPath = ''
const linkedChapters = new Map<string, number>()

beforeEach(() => {
  fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
  projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache', 'kb-lanes-'))
  openCanonicalProjectFixture(projectPath)
  linkedChapters.clear()
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body)) as { input: string[] }
    return new Response(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: embed(text) })) }))
  }))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  closeProjectDatabase()
  closeConnection(projectPath)
  await removeDirectoryWithWindowsRetry(projectPath)
})

async function add(text: string, fileName: string, chapter?: number) {
  const imported = await importText(text, fileName, projectPath, 'openai', MODEL, chapter === undefined ? 'author-material' : 'finalized-chapter')
  expect(imported.success).toBe(true)
  if (chapter !== undefined) linkedChapters.set(imported.docId!, chapter)
  return imported
}
async function found(chapterNumber: number, query: { title: string; keyEvents: string }, embedding = true) {
  const snapshot = await captureKnowledge({ projectPath, purpose: { kind: 'chapter-draft', chapterNumber }, query: writingKnowledgeQuery({ ...query, characters: ['沈砚'] }),
    linkedChapters, embedding: embedding ? { protocol: 'openai', model: MODEL } : null, rerank: { kind: 'none', reason: 'not-configured' } })
  const lane = (name: 'author' | 'history') => snapshot.passages.filter(passage => passage.lane === name)
  return { snapshot, author: lane('author'), history: lane('history') }
}

it('走向量时，定稿再多也挤不掉只有意思相近的创作资料', async () => {
  for (let chapter = 1; chapter <= 12; chapter++) await add(CHAPTER_TEXT(chapter), `第${chapter}章 夜探.txt`, chapter)
  for (let index = 1; index <= 20; index++) await add(`旧城第${index}条街的铺子。`, `街巷${index}.md`)
  await add(KEY_NOTE, '门规.md')

  const { author, history } = await found(13, { title: '夜探钟楼', keyEvents: '沈砚登上钟楼，用钥匙打开暗门。' })

  expect(author[0]).toMatchObject({ fileName: '门规.md', text: KEY_NOTE, matchedBy: 'meaning', rank: 1 })
  expect(author).toHaveLength(16)
  expect(history).toHaveLength(5)
})

it('本章和之后的定稿不进资料，空出的名额由更早的章补上', async () => {
  for (let chapter = 1; chapter <= 12; chapter++) await add(CHAPTER_TEXT(chapter), `第${chapter}章 夜探.txt`, chapter)
  const { history } = await found(4, { title: '夜探钟楼', keyEvents: '沈砚登上钟楼。' })
  expect(history.map(passage => passage.fileName).sort()).toEqual(['第1章 夜探.txt', '第2章 夜探.txt', '第3章 夜探.txt'])
})

it.each([['走向量', true], ['只按字词', false]] as const)('一份很长的资料最多占四段，别的资料照样进来：%s', async (_name, embedding) => {
  const long = Array.from({ length: 20 }, (_, index) => `钟楼第${index + 1}层的规矩。${'守'.repeat(400)}`).join('\n\n')
  expect((await add(long, '钟楼志.md')).chunkCount).toBe(20)
  for (let index = 1; index <= 3; index++) await add(`钟楼的钟声一响，第${index}道门就关上。`, `门${index}.md`)

  const { author } = await found(1, { title: '夜探钟楼', keyEvents: '沈砚登上钟楼。' }, embedding)

  expect(author.filter(passage => passage.fileName === '钟楼志.md')).toHaveLength(4)
  expect(new Set(author.map(passage => passage.fileName))).toEqual(new Set(['钟楼志.md', '门1.md', '门2.md', '门3.md']))
})

it('两道资料都很多时，同时核对的资料副本不超过八份', async () => {
  for (let chapter = 1; chapter <= 8; chapter++) await add(CHAPTER_TEXT(chapter), `第${chapter}章 夜探.txt`, chapter)
  for (let index = 1; index <= 20; index++) await add(`钟楼第${index}层的规矩。`, `规矩${index}.md`)
  let reading = 0, most = 0
  const original = fs.promises.lstat
  vi.spyOn(fs.promises, 'lstat').mockImplementation(async (...args) => {
    if (!String(args[0]).endsWith('.json')) return original(...args)
    most = Math.max(most, ++reading)
    await new Promise(resolve => setTimeout(resolve, 5))
    try { return await original(...args) } finally { reading-- }
  })

  const { author, history } = await found(9, { title: '夜探钟楼', keyEvents: '沈砚登上钟楼。' }, false)

  expect([author.length, history.length]).toEqual([16, 5])
  expect(most).toBeGreaterThan(1)
  expect(most).toBeLessThanOrEqual(8)
})

it('一道报错时，等另一道也结束才关表、放开知识库', async () => {
  const note = (await add(KEY_NOTE, '门规.md')).docId!
  const chapter = (await add('铜锁挂在塔里。', '第1章 入塔.txt', 1)).docId!
  const connection = await getConnection(projectPath)
  const vectorTable = (await connection.tableNames()).find(name => !['chunks', 'documents'].includes(name))!
  const vectors = await connection.openTable(vectorTable)
  await vectors.update({ where: `\`docId\` = '${note}'`, values: { text: '和正文对不上。' } })
  const events: string[] = []
  const tableKind = Object.getPrototypeOf(vectors) as typeof vectors
  const { close, query, vectorSearch } = tableKind
  vi.spyOn(tableKind, 'close').mockImplementation(function (this: typeof vectors) { events.push('关表'); close.call(this) })
  let reached!: () => void, release!: () => void, compared!: () => void
  const historySearching = new Promise<void>(resolve => { reached = resolve })
  const historyReleased = new Promise<void>(resolve => { release = resolve })
  const authorCompared = new Promise<void>(resolve => { compared = resolve })
  vi.spyOn(tableKind, 'query').mockImplementation(function (this: typeof vectors) {
    const read = query.call(this), { where, toArray } = read
    read.where = filter => {
      if (filter.startsWith('`id` IN')) read.toArray = () => toArray.call(read).finally(compared)
      return where.call(read, filter)
    }
    return read
  })
  vi.spyOn(tableKind, 'vectorSearch').mockImplementation(function (this: typeof vectors, vector) {
    const search = vectorSearch.call(this, vector), { where, toArray } = search
    search.where = filter => {
      if (filter.includes(chapter)) search.toArray = async () => {
        reached()
        await historyReleased
        const rows = await toArray.call(search)
        events.push('定稿道查完')
        return rows
      }
      return where.call(search, filter)
    }
    return search
  })

  const searching = found(2, { title: '夜探', keyEvents: '找钥匙。' }).then(({ snapshot }) => snapshot.outcome, (error: Error) => error.message)
  await historySearching
  const gateOpened = withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => { events.push('放开知识库') })
  await authorCompared
  await new Promise(resolve => setImmediate(resolve))
  expect(events).toEqual([])
  release()
  await gateOpened

  expect(await searching).toBe('GENERATION_KNOWLEDGE_VECTOR_CANONICAL_MISMATCH')
  expect(events[0]).toBe('定稿道查完')
  expect(events.indexOf('关表')).toBeGreaterThan(0)
  expect(events.at(-1)).toBe('放开知识库')
})
