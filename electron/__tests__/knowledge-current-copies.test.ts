import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareCanonicalStorageFixture } from '../../test/helpers/canonical-project-fixture'
import { captureGenerationKnowledge } from '../services/generation-knowledge-source'
import { getProjectDataRoot } from '../services/project-data-locator'
import { removeDirectoryWithWindowsRetry } from '../utils/remove-directory'
import { addChunks, closeConnection, currentCopyHits, getConnection, KNOWLEDGE_COPY_MARKER, search, writeKnowledgeCopy } from '../vector-store'

const space = { modelFingerprint: 'openai|https://a.example|emb-a', distanceMetric: 'l2' }
const projects: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const project of projects.splice(0)) {
    closeConnection(project)
    await removeDirectoryWithWindowsRetry(project)
  }
})
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

interface Material { name: string; text: string; distance?: number; stale?: boolean; fileName?: string }
async function library(materials: readonly Material[]) {
  fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
  const project = fs.mkdtempSync(path.resolve('.runtime/.cache', 'current-copies-'))
  projects.push(project)
  prepareCanonicalStorageFixture(project)
  for (const { name, text, distance = 0, stale = false, fileName = name } of materials) {
    writeKnowledgeCopy(getProjectDataRoot(project), name, { content: text, indexedHash: sha256(text), edited: stale, indexDirty: stale })
    await addChunks(project, name, fileName, [text], { vectors: [[distance, 0]], embeddingSpace: space }, `${KNOWLEDGE_COPY_MARKER}${name}`, { corpusKind: 'project-knowledge' })
  }
  return project
}

type Find = (project: string, query: string, topK: number, byMeaning: boolean) => Promise<string[]>
const surfaces: [string, Find][] = [
  ['写章取材', async (project, query, topK, byMeaning) => (await captureGenerationKnowledge({
    projectStorageRoot: getProjectDataRoot(project), query, topK, ...(byMeaning ? { queryVector: [0, 0], embeddingSpace: space } : {}),
  })).items.map(item => item.fileName)],
  ['知识库页查找', async (project, query, topK, byMeaning) =>
    (await search(project, query, byMeaning ? { queryVector: [0, 0], embeddingSpace: space } : undefined, topK)).map(item => item.fileName)],
]

describe.each(surfaces)('%s只核对查到的资料副本（#1312）', (_surface, find) => {
  it.each([['按字词', false], ['字词加按意思', true]])('%s查时，读的副本数不随资料份数增长', async (_name, byMeaning) => {
    const copiesRead = async (size: number) => {
      const project = await library(Array.from({ length: size }, (_, index) => ({ name: `资料${index}`, text: `星砂港第${index}条`, distance: index + 1 })))
      const read = vi.spyOn(fs.promises, 'readFile')
      expect(await find(project, '星砂港', 2, byMeaning)).toHaveLength(2)
      const files = read.mock.calls.map(([file]) => String(file)).filter(file => file.includes(`${path.sep}knowledge-copies${path.sep}`))
      read.mockRestore()
      return new Set(files).size
    }
    const small = await copiesRead(4)
    expect(small).toBeGreaterThan(0)
    expect(await copiesRead(12)).toBe(small)
  })

  it('排在前面的资料过期时补足条数，字词第一名仍在结果里', async () => {
    const project = await library([
      { name: '过期甲', text: '星砂港星砂港星砂港', distance: 1, stale: true },
      { name: '过期乙', text: '星砂港星砂港的灯', distance: 2, stale: true },
      { name: '过期丙', text: '星砂港星砂港的船', distance: 3, stale: true },
      { name: '早市', text: '码头的早市', distance: 4 },
      { name: '晚市', text: '码头的晚市', distance: 5 },
      { name: '潮汐表', text: '星砂港的潮汐表', distance: 9 },
    ])

    expect(await find(project, '星砂港', 2, true)).toEqual(['潮汐表', '早市'])
    expect(await find(project, '星砂港', 2, false)).toEqual(['潮汐表'])
  })

  it('查到的资料全部过期时返回空', async () => {
    const project = await library(Array.from({ length: 12 }, (_, index) => ({ name: `过期${index}`, text: `星砂港第${index}条`, distance: index, stale: true })))

    expect(await find(project, '星砂港', 2, true)).toEqual([])
    expect(await find(project, '星砂港', 2, false)).toEqual([])
  })
})

it('同名同文的两份资料里一份过期时，仍查得到没过期的那份', async () => {
  const project = await library([
    { name: '旧', fileName: '潮汐表', text: '星砂港的潮汐表', stale: true },
    { name: '新', fileName: '潮汐表', text: '星砂港的潮汐表' },
  ])

  expect((await search(project, '星砂港', undefined, 5)).map(hit => hit.fileName)).toEqual(['潮汐表'])
})

it('整库过期时，按意思补足的查询次数随资料份数按对数增长', async () => {
  const size = 24
  const project = await library(Array.from({ length: size }, (_, index) => ({ name: `过期${index}`, text: `码头第${index}条`, distance: index, stale: true })))
  const db = await getConnection(project), open = db.openTable.bind(db)
  const vectorSearch = vi.fn()
  vi.spyOn(db, 'openTable').mockImplementation(async (...args) => {
    const table = await open(...args), searchTable = table.search.bind(table)
    vi.spyOn(table, 'search').mockImplementation((...query) => { vectorSearch(); return searchTable(...query) })
    return table
  })

  expect(await search(project, '……', { queryVector: [0, 0], embeddingSpace: space }, 1)).toEqual([])
  expect(vectorSearch.mock.calls.length).toBeLessThanOrEqual(Math.ceil(Math.log2(size)) + 1)
})

it('同名同文的资料很多、去重后不够数时，一次查找里每份副本只核对一次', async () => {
  const project = await library(Array.from({ length: 12 }, (_, index) => ({ name: `重复${index}`, fileName: '潮汐表', text: '星砂港的潮汐表' })))
  const checked = vi.spyOn(fs.promises, 'lstat')

  expect((await search(project, '星砂港', undefined, 2)).map(hit => hit.fileName)).toEqual(['潮汐表'])

  const files = checked.mock.calls.map(([file]) => String(file)).filter(file => file.endsWith('.json'))
  expect(new Set(files).size).toBe(12)
  expect(files).toHaveLength(12)
})

it.each([[0, []], [Number.NaN, []], [2.5, ['甲', '乙']], [2, ['甲', '乙']]])('要的条数是 %s 时，查找会自己停下', async (topK, expected) => {
  const hits = ['甲', '乙', '丙']
  let rounds = 0

  expect(await currentCopyHits('', [], { topK, documentId: hit => hit, ranked: async count => {
    if (++rounds > 10) throw new Error('查找停不下来')
    return hits.slice(0, count)
  } })).toEqual(expected)
})
