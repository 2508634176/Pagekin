import fs from 'node:fs'
import path from 'node:path'
import type { Connection, Table } from '@lancedb/lancedb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openCanonicalProjectFixture } from '../../test/helpers/canonical-project-fixture'
import { textSearch } from '../../test/helpers/captured-knowledge'
import { fullTextFilter, rankFullText } from '../../test/helpers/row-by-row-word-ranking'
import { knowledgeTerms, textKnowledgeQuery } from '../../src/shared/knowledge-query'
import { closeProjectDatabase } from '../database'
import { recallKnowledgeCandidates } from '../services/generation-knowledge-source'
import { outsideKnowledgeSourceGate } from '../services/knowledge-source-gate'
import { knowledgeTidySettled } from '../services/knowledge-tidy'
import { getProjectDataRoot } from '../services/project-data-locator'
import { addChunks, closeConnection, getConnection, removeDocument, search } from '../vector-store'

const WORDS = ['渡口', '灯塔', '账本', '旧船', '守夜人', '雾', '的', '林岚', '沈渡', '盐引', 'A3', '2049', 'Lantern', '，', '。', '\n', '、', '“', '”', '𠮷', '哈哈哈哈', '第12号仓', 'file_name', 'fileXname', '100%', '1000']
const QUERIES: Record<string, string> = {
  单字: '雾',
  几乎每段都有的字: '的',
  单个词: '渡口',
  叠字: '哈哈',
  生僻字: '𠮷',
  多个二字词: '渡口 灯塔 账本',
  一句话: '守夜人在渡口的旧船里藏了账本，林岚和沈渡去灯塔找盐引',
  混英文数字: '林岚 A3 2049 Lantern 第12号仓',
  带标点: '“渡口”、灯塔。',
  带下划线和百分号: 'file_name 100% a_b %雾% 渡口 灯塔 账本',
  只有标点: '，。',
  查不到: '骆驼 沙漠',
}

function wordsFrom(seed: number): () => number {
  let state = seed
  return () => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return state / 2_147_483_648 }
}

let projectPath = '', db: Connection
const chunksOf: Record<string, number> = {}

async function write(id: string, texts: string[], corpusKind: 'project-knowledge' | 'reference' = 'project-knowledge') {
  expect(await addChunks(projectPath, id, `${id}.txt`, texts, undefined, undefined, { corpusKind })).toMatchObject({ success: true })
  if (corpusKind !== 'reference') chunksOf[id] = texts.length
}

async function rowByRow(query: string, documentIds?: readonly string[]) {
  const table = await db.openTable('chunks')
  try {
    const terms = knowledgeTerms(textKnowledgeQuery(query)), scope = documentIds ? `\`docId\` IN (${documentIds.map(id => `'${id}'`).join(', ')})` : "`corpusKind` NOT IN ('reference')"
    const rows = (await table.query().where(`${fullTextFilter(terms)} AND ${scope}`).toArray()).map(row => ({ id: row.id as string, docId: row.docId as string, text: row.text as string, fileName: row.fileName as string }))
    return rankFullText(rows, terms, await table.countRows(scope)).map(({ row }) => row)
  } finally { table.close() }
}

const firstOf = <T>(items: readonly T[], key: (item: T) => string) => [...new Map([...items].reverse().map(item => [key(item), item])).values()].reverse()

function countTextsRead(table: Table): () => number {
  let read = 0
  for (const query of [table.query(), table.takeRowIds([0])]) {
    const prototype = Object.getPrototypeOf(query) as ReturnType<Table['query']>
    const rowsWithText = (rows: Record<string, unknown>[]) => rows[0] && 'text' in rows[0] ? rows.length : 0
    const { toArray, toArrow } = prototype
    vi.spyOn(prototype, 'toArray').mockImplementation(async function (this: typeof prototype, ...args) {
      const rows = await toArray.apply(this, args)
      read += rowsWithText(rows)
      return rows
    })
    vi.spyOn(prototype, 'toArrow').mockImplementation(async function (this: typeof prototype, ...args) {
      const rows = await toArrow.apply(this, args)
      read += rows.schema.fields.some(field => field.name === 'text') ? rows.numRows : 0
      return rows
    })
  }
  return () => read
}

beforeEach(async () => {
  fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
  projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache/kb-words-'))
  openCanonicalProjectFixture(projectPath)
  db = await getConnection(projectPath)
  for (const id of Object.keys(chunksOf)) delete chunksOf[id]
})

afterEach(() => {
  vi.restoreAllMocks()
  closeProjectDatabase()
  closeConnection(projectPath)
  fs.rmSync(projectPath, { recursive: true, force: true })
})

describe.each([['短书', 0], ['长书', 6_000]])('字词查找的名次和逐行查一样：%s', (_size, longBook) => {
  beforeEach(async () => {
    const next = wordsFrom(7), passage = () => Array.from({ length: 3 + Math.floor(next() * 40) }, () => WORDS[Math.floor(next() * WORDS.length)]).join('')
    for (let index = 0; index < 12; index++) await write(`资料${index}`, Array.from({ length: 30 }, passage))
    if (longBook) await write('长书', Array.from({ length: longBook }, passage))
    await write('重复', ['渡口有雾。', '渡口有雾。', '灯塔的雾。'])
    await write('参考', Array.from({ length: 40 }, passage), 'reference')
    expect(await removeDocument(projectPath, '资料3')).toBe(true)
    delete chunksOf['资料3']
  }, 60_000)

  it.each(Object.entries(QUERIES))('%s', async (_name, query) => {
    const documentIds = Object.keys(chunksOf)
    for (const topK of [1, 5, 40, 400]) {
      const page = firstOf(await rowByRow(query), row => JSON.stringify([row.fileName, row.text])).slice(0, topK)
      expect(await search(projectPath, query, undefined, topK, ['reference'])).toEqual(page.map(({ text, fileName, docId }) => expect.objectContaining({ text, fileName, docId, score: 0.5 })))

      const [lane] = await recallKnowledgeCandidates({ ...textSearch({ projectStorageRoot: getProjectDataRoot(projectPath), query, topK }) })
      const expected = knowledgeTerms(textKnowledgeQuery(query)).length ? firstOf(await rowByRow(query, documentIds), row => JSON.stringify([row.docId, row.text])).slice(0, topK) : []
      expect(lane!.candidates.filter(({ matchedBy }) => matchedBy === 'words').map(({ chunkId, documentId, text }) => ({ chunkId, documentId, text })))
        .toEqual(expected.map(({ id, docId, text }) => ({ chunkId: id, documentId: docId, text })))
    }
  }, 60_000)
})

it('只读回可能排进前几名的段落，不把命中的全部读回来', async () => {
  const total = 8_000, next = wordsFrom(11)
  await write('长书', Array.from({ length: total }, (_, index) => `${index}${Array.from({ length: 30 }, () => WORDS[Math.floor(next() * 11)]).join('')}`))
  const table = await db.openTable('chunks'), textsRead = countTextsRead(table)

  expect(await search(projectPath, '守夜人在渡口的旧船里藏了账本，林岚和沈渡去灯塔找盐引', undefined, 5)).toHaveLength(5)

  expect(textsRead()).toBeGreaterThan(0)
  expect(textsRead()).toBeLessThan(total / 2)
  table.close()
}, 60_000)

it.each(['渡口 灯塔 账本 旧船 盐引 雾钟', '渡口', '雾钟 渡口'].flatMap(query => [[query, '短书', 1], [query, '长书', 8]] as const))('段落很长、词却只出现一次，又有大批同分段落时，名次和顺序不变：%s，%s', async (query, _size, times) => {
  const filler = '山里下雨没人说话'.repeat(60)
  await write('高估', Array.from({ length: 300 * times }, (_, index) => `渡口灯塔账本旧船盐引${filler}${index}`))
  await write('同分', Array.from({ length: 400 * times }, (_, index) => `${String(400 * times - 1 - index).padStart(4, '0')}渡口渡口渡口灯塔灯塔灯塔账本账本账本`))
  for (const id of ['乙', '甲', '丙']) await write(id, Array.from({ length: 150 * times }, () => '雾钟雾钟雾钟响了。'))

  const reference = await rowByRow(query)
  for (const topK of [1, 5, 60, 500]) {
    const page = firstOf(reference, row => JSON.stringify([row.fileName, row.text])).slice(0, topK)
    expect(await search(projectPath, query, undefined, topK)).toEqual(page.map(({ text, fileName, docId }) => expect.objectContaining({ text, fileName, docId, score: 0.5 })))
  }
  const [lane] = await recallKnowledgeCandidates(textSearch({ projectStorageRoot: getProjectDataRoot(projectPath), query, topK: 500 }))
  expect(lane!.candidates.map(({ chunkId }) => chunkId)).toEqual(firstOf(reference, row => JSON.stringify([row.docId, row.text])).slice(0, 500).map(({ id }) => id))
}, 60_000)

it('知识库页读正文途中来了写入和整理，查到的仍是查找开始时的段落', async () => {
  const next = wordsFrom(13), passage = () => Array.from({ length: 30 }, () => WORDS[Math.floor(next() * 11)]).join('')
  for (let index = 0; index < 49; index++) await write(`资料${index}`, Array.from({ length: 100 }, passage))
  const query = '守夜人在渡口的旧船里藏了账本，林岚和沈渡去灯塔找盐引', table = await db.openTable('chunks')
  const undisturbed = await search(projectPath, query, undefined, 5), fragments = async () => (await table.stats()).fragmentStats.numFragments
  expect(undisturbed).toHaveLength(5)
  expect(await fragments()).toBe(49)

  const order: string[] = [], takeRows = Object.getPrototypeOf(table.takeRowIds([0])) as ReturnType<Table['takeRowIds']>, { toArrow } = takeRows
  let writing: Promise<unknown> | undefined
  vi.spyOn(takeRows, 'toArrow').mockImplementation(async function (this: typeof takeRows, ...args) {
    writing ??= outsideKnowledgeSourceGate(() => write('途中写入', [passage()]).then(() => order.push('写入')))
    await new Promise(resolve => setTimeout(resolve, 500))
    return toArrow.apply(this, args)
  })
  const found = await search(projectPath, query, undefined, 5)
  order.push('查找')

  expect(found).toEqual(undisturbed)
  await writing
  await knowledgeTidySettled(projectPath)
  expect(order).toEqual(['查找', '写入'])
  await table.checkoutLatest()
  expect(await fragments()).toBe(1)
  table.close()
}, 60_000)

describe('分组扫描的几份结果行序不同', () => {
  const query = '守夜人在渡口的旧船里藏了账本，林岚和沈渡去灯塔找盐引'
  const rowsFor = (change: (length: number) => number[]) => {
    const prototype = Object.getPrototypeOf(scanned) as ReturnType<Table['query']>, { toArrow } = prototype
    vi.spyOn(prototype, 'toArrow').mockImplementation(async function (this: typeof prototype, ...args) {
      const rows = await toArrow.apply(this, args), names = rows.schema.fields.map(field => field.name)
      if (!names.some(name => /^term\d+$/.test(name)) || names.includes('length')) return rows
      const wanted = change(rows.numRows)
      return { numRows: wanted.length, schema: rows.schema, getChild: (name: string) => {
        const values = rows.getChild(name)!.toArray() as Int32Array | BigUint64Array
        return { toArray: () => values instanceof BigUint64Array ? BigUint64Array.from(wanted, row => values[row]!) : Int32Array.from(wanted, row => values[row]!) }
      } } as unknown as typeof rows
    })
  }
  let scanned: ReturnType<Table['query']>

  beforeEach(async () => {
    const next = wordsFrom(17)
    await write('长书', Array.from({ length: 4_000 }, () => Array.from({ length: 3 + Math.floor(next() * 40) }, () => WORDS[Math.floor(next() * WORDS.length)]).join('')))
    const table = await db.openTable('chunks')
    scanned = table.query()
    table.close()
  }, 60_000)

  it('打乱顺序时，名次仍和逐行查一样', async () => {
    const page = firstOf(await rowByRow(query), row => JSON.stringify([row.fileName, row.text])).slice(0, 40)
    rowsFor(length => Array.from({ length }, (_, row) => length - 1 - row))
    expect(await search(projectPath, query, undefined, 40)).toEqual(page.map(({ text, fileName, docId }) => expect.objectContaining({ text, fileName, docId, score: 0.5 })))
  }, 60_000)

  it.each<[string, (length: number) => number[]]>([
    ['少一行', length => Array.from({ length: length - 1 }, (_, row) => row)],
    ['多一行', length => [...Array.from({ length }, (_, row) => row), 0]],
    ['一行换成重复的另一行', length => Array.from({ length }, (_, row) => row || 1)],
  ])('%s时报错，不猜名次', async (_name, change) => {
    rowsFor(change)
    await expect(recallKnowledgeCandidates(textSearch({ projectStorageRoot: getProjectDataRoot(projectPath), query, topK: 5 }))).rejects.toThrow('GENERATION_KNOWLEDGE_READ_FAILED')
  }, 60_000)
})
