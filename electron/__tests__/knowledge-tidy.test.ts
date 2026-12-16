import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import type { Connection, Table } from '@lancedb/lancedb'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { openCanonicalProjectFixture } from '../../test/helpers/canonical-project-fixture'
import { matchedPassages, version1Snapshot, version2Snapshot } from '../../test/helpers/captured-knowledge'
import type { KnowledgeTidyUpdate } from '../../src/shared/ipc-channels'
import { closeProjectDatabase } from '../database'
import { backfillVectors, importPlanningMaterial, readDocumentCopy, saveDocumentCopy, searchKnowledge } from '../knowledge-base'
import { verifyGenerationKnowledge } from '../services/generation-knowledge-source'
import { knowledgeTidySettled, onKnowledgeTidyProgress, requestKnowledgeTidyStop, stopKnowledgeTidy } from '../services/knowledge-tidy'
import { withKnowledgeSourceGate } from '../services/knowledge-source-gate'
import { getProjectDataRoot } from '../services/project-data-locator'
import { addChunks, clearAll, closeConnection, getConnection, listDocuments, removeDocument } from '../vector-store'

const MODEL = { provider: 'openai', baseUrl: 'https://embedding.example/v1', apiKey: 'test-key-not-persisted', modelName: 'model-a' }
const EMBEDDING_SPACE = { modelFingerprint: 'openai|https://embedding.example/v1|model-a', distanceMetric: 'l2' }
const TEXT_TABLES = ['chunks', 'documents']
const LIMIT = 50

const vectorOf = (text: string) => [0, 1, 2, 3].map(axis => Math.fround(Math.cos([...text].reduce((sum, char) => sum + char.codePointAt(0)!, axis * 7))))
const passage = (index: number) => `第${index}处渡口有一座灯塔，守塔人姓${'赵钱孙李周吴郑王'[index % 8]}。`

let projectPath = ''
let db: Connection
let table: Table
let slowFirstStep = false

async function write(index: number, count = 1): Promise<void> {
  for (let next = index; next < index + count; next += 1) {
    const text = passage(next)
    expect(await addChunks(projectPath, `doc-${next}`, `资料${next}.txt`, [text], { vectors: [vectorOf(text)], embeddingSpace: EMBEDDING_SPACE }, undefined, { corpusKind: 'project-knowledge' }))
      .toMatchObject({ success: true })
  }
}

async function inspect<T>(read: (table: Table) => Promise<T>): Promise<Record<string, T>> {
  const result: Record<string, T> = {}
  for (const name of await db.tableNames()) {
    const opened = await db.openTable(name)
    try { result[name] = await read(opened) } finally { opened.close() }
  }
  return result
}
const fragments = () => inspect(async opened => (await opened.stats()).fragmentStats.numFragments)
const versions = () => inspect(async opened => (await opened.listVersions()).length)
const revision = () => inspect(opened => opened.version())
const textRevision = async () => Object.entries(await revision()).filter(([name]) => TEXT_TABLES.includes(name))

const storage = () => getProjectDataRoot(projectPath)
const search = () => ({ projectStorageRoot: storage(), query: '灯塔 守塔人', topK: 10 })
const capture = () => withKnowledgeSourceGate(storage(), async () => [await version1Snapshot(search()), version2Snapshot(await matchedPassages(search()), 1)] as const)
const verify = async (snapshots: Awaited<ReturnType<typeof capture>>) => { for (const snapshot of snapshots) await verifyGenerationKnowledge({ projectStorageRoot: storage(), snapshot }) }
const results = async () => ({
  words: await matchedPassages(search()),
  meaning: await searchKnowledge('灯塔', projectPath, 'openai', MODEL, 10),
})

function holdOptimize(atCall: number): { reached: Promise<void>; release: () => void } {
  const prototype = Object.getPrototypeOf(table) as Table
  const original = prototype.optimize
  let calls = 0, release!: () => void, arrive!: () => void
  const reached = new Promise<void>(resolve => { arrive = resolve })
  const blocker = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(prototype, 'optimize').mockImplementation(async function (this: Table, options) {
    calls += 1
    if (calls === atCall) { arrive(); await blocker }
    return original.call(this, options)
  })
  return { reached, release }
}

beforeAll(() => { fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true }) })

beforeEach(async () => {
  projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache/kb-tidy-'))
  openCanonicalProjectFixture(projectPath)
  slowFirstStep = false
  const realNow = performance.now.bind(performance)
  let skipped = 0
  vi.spyOn(performance, 'now').mockImplementation(() => slowFirstStep ? realNow() + (skipped += 60_000) : realNow())
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body)) as { input: string[] }
    return new Response(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: vectorOf(text) })) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
  await write(0)
  db = await getConnection(projectPath)
  table = await db.openTable('chunks')
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await knowledgeTidySettled(projectPath)
  table.close()
  closeProjectDatabase()
  closeConnection(projectPath)
  fs.rmSync(projectPath, { recursive: true, force: true })
})

describe('改完资料点保存', () => {
  async function openMaterialInFragmentedLibrary() {
    const { docId } = await importPlanningMaterial('海岬上有一座灯塔。', '地点.txt', projectPath, 'openai', MODEL, new Map(), []) as { docId: string }
    const failing = vi.spyOn(Object.getPrototypeOf(table) as Table, 'optimize').mockRejectedValue(new Error('整理没做成'))
    await write(1, LIMIT)
    failing.mockRestore()
    expect(Math.min(...Object.values(await fragments()))).toBeGreaterThanOrEqual(LIMIT)
    const { contentHash } = await readDocumentCopy(docId, projectPath)
    return () => saveDocumentCopy(docId, '渡口开着一家茶馆。', contentHash!, projectPath, MODEL)
  }

  it('整理还没做完，保存就返回；随后照常整理完', async () => {
    const save = await openMaterialInFragmentedLibrary()
    const held = holdOptimize(1)
    expect(await save()).toMatchObject({ success: true, copy: { indexStatus: 'current' } })
    await held.reached
    expect(Math.max(...Object.values(await fragments()))).toBeGreaterThan(1)

    held.release()
    await withKnowledgeSourceGate(storage(), () => {})
    await knowledgeTidySettled(projectPath)
    expect(Math.max(...Object.values(await fragments()))).toBe(1)
  })

  it('保存后马上换作品：还没轮到的整理不再做', async () => {
    const save = await openMaterialInFragmentedLibrary()
    const optimize = vi.spyOn(Object.getPrototypeOf(table) as Table, 'optimize')
    await withKnowledgeSourceGate(storage(), async () => {
      expect(await save()).toMatchObject({ success: true })
      requestKnowledgeTidyStop(projectPath)
    })
    await withKnowledgeSourceGate(storage(), () => {})
    await knowledgeTidySettled(projectPath)

    expect(optimize).not.toHaveBeenCalled()
  })

  it('保存后马上删作品：整理停下以后不再动这个库', async () => {
    const save = await openMaterialInFragmentedLibrary()
    const held = holdOptimize(1)
    expect(await save()).toMatchObject({ success: true })
    await held.reached
    const stopping = stopKnowledgeTidy(projectPath)
    held.release()
    await stopping

    const stopped = await revision()
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(await revision()).toEqual(stopped)
  })
})

describe('写满一定份数后自动整理知识库', () => {
  it('没写满时不整理，写满后每张表的碎片和旧版本都收掉，查到的内容不变', async () => {
    await write(1, LIMIT - 2)
    expect(Math.min(...Object.values(await fragments()))).toBe(LIMIT - 1)
    const before = await results()

    await write(LIMIT)
    await knowledgeTidySettled(projectPath)

    expect(await fragments()).toEqual({ chunks: 1, documents: 1, chunks__space_1: 1 })
    expect(Math.max(...Object.values(await versions()))).toBe(1)
    expect(await removeDocument(projectPath, `doc-${LIMIT}`)).toBe(true)
    expect(await results()).toEqual(before)
    expect(await listDocuments(projectPath)).toHaveLength(LIMIT - 1)
  }, 60_000)

  it('整理失败时导入照样成功，下一次导入接着整理', async () => {
    await write(1, LIMIT - 2)
    const failing = vi.spyOn(Object.getPrototypeOf(table) as Table, 'optimize').mockRejectedValue(new Error('disk full'))
    await write(LIMIT)
    expect(failing).toHaveBeenCalled()
    expect(await listDocuments(projectPath)).toHaveLength(LIMIT)

    failing.mockRestore()
    await write(LIMIT + 1)
    await knowledgeTidySettled(projectPath)
    expect(Math.max(...Object.values(await fragments()))).toBe(1)
  }, 60_000)

  it('库里留着打不开的向量表时，其余的表照样整理', async () => {
    await write(1, LIMIT - 2)
    const broken = path.join(storage(), 'lancedb', 'chunks__space_0.lance')
    fs.mkdirSync(broken)
    expect(await db.tableNames()).toContain('chunks__space_0')

    await write(LIMIT)
    await knowledgeTidySettled(projectPath)

    fs.rmdirSync(broken)
    expect(await fragments()).toEqual({ chunks: 1, documents: 1, chunks__space_1: 1 })
  }, 60_000)

  it('整理之后删除失败，资料一行不少', async () => {
    await write(1, LIMIT - 1)
    await knowledgeTidySettled(projectPath)
    const prototype = Object.getPrototypeOf(table) as Table
    const original = prototype.delete
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(prototype, 'delete').mockImplementation(function (this: Table, filter) {
      return this.name === 'documents' ? Promise.reject(new Error('locked')) : original.call(this, filter)
    })

    expect(await removeDocument(projectPath, 'doc-3')).toBe(false)

    expect(Object.values(await inspect(opened => opened.countRows()))).toEqual([LIMIT, LIMIT, LIMIT])
  }, 60_000)
})

describe('一次整理不完时', () => {
  it('剩下的在导入返回后接着做完', async () => {
    await write(1, LIMIT - 2)
    slowFirstStep = true
    const held = holdOptimize(3)
    await write(LIMIT)
    await held.reached
    expect(await fragments().then(all => [all.chunks, all.documents])).toEqual([1, 1])

    held.release()
    await knowledgeTidySettled(projectPath)
    expect(await fragments()).toEqual({ chunks: 1, documents: 1, chunks__space_1: 1 })
    expect(Math.max(...Object.values(await versions()))).toBe(1)
  }, 60_000)

  it('中间插进一次导入，之后开始写的那一章不会因为整理而作废', async () => {
    await write(1, LIMIT - 2)
    slowFirstStep = true
    const held = holdOptimize(3)
    await write(LIMIT)
    await held.reached
    const inserted = write(LIMIT + 1)
    const capturing = capture()
    held.release()
    await inserted
    const snapshots = await capturing
    expect(snapshots[0].canonicalRevision).toBe((await revision()).chunks)
    expect(snapshots[1].passages).toHaveLength(10)
    await knowledgeTidySettled(projectPath)

    await expect(verify(snapshots)).resolves.toBeUndefined()
  }, 60_000)

  it('停止后做完手上这一步就停，之后能关库', async () => {
    await write(1, LIMIT - 2)
    slowFirstStep = true
    const held = holdOptimize(3)
    await write(LIMIT)
    await held.reached
    expect(() => closeConnection(projectPath)).toThrow('GENERATION_KNOWLEDGE_BUSY')
    const stopped = stopKnowledgeTidy(projectPath)
    held.release()
    await stopped

    expect(() => closeConnection(projectPath)).not.toThrow()
    db = await getConnection(projectPath)
    table = await db.openTable('chunks')
    expect(await fragments()).toEqual({ chunks: 1, documents: 1, chunks__space_1: 1 })
    expect(Math.min(...Object.values(await versions()))).toBeGreaterThan(1)
  }, 60_000)

  it('第一步还没做完就停止，等它做完后能关库，后面的步骤不做', async () => {
    await write(1, LIMIT - 2)
    slowFirstStep = true
    const held = holdOptimize(1)
    const writing = write(LIMIT)
    await held.reached
    const stopped = stopKnowledgeTidy(projectPath)
    held.release()
    await stopped

    expect(() => closeConnection(projectPath)).not.toThrow()
    await writing
    db = await getConnection(projectPath)
    table = await db.openTable('chunks')
    expect(await fragments()).toEqual({ chunks: 1, documents: 1, chunks__space_1: LIMIT })
    expect(await listDocuments(projectPath)).toHaveLength(LIMIT)
  }, 60_000)

  it('项目清单读不出来时，停止照样返回，不挡住删除作品', async () => {
    fs.writeFileSync(path.join(storage(), 'project.json'), '{')
    await expect(stopKnowledgeTidy(projectPath)).resolves.toBeUndefined()
    expect(() => closeConnection(projectPath)).not.toThrow()
  }, 60_000)

  it('资料还没写完就停止，等写完后能关库', async () => {
    await write(1, LIMIT - 2)
    slowFirstStep = true
    const writing = write(LIMIT)
    await stopKnowledgeTidy(projectPath)

    expect(() => closeConnection(projectPath)).not.toThrow()
    await writing
    db = await getConnection(projectPath)
    table = await db.openTable('chunks')
    expect(await listDocuments(projectPath)).toHaveLength(LIMIT)
  }, 60_000)

  it('中间清空了知识库也不出错', async () => {
    await write(1, LIMIT - 2)
    slowFirstStep = true
    const held = holdOptimize(3)
    await write(LIMIT)
    await held.reached
    const cleared = clearAll(projectPath)
    held.release()

    expect(await cleared).toBe(true)
    await expect(knowledgeTidySettled(projectPath)).resolves.toBeUndefined()
    await write(LIMIT + 1)
    expect(await listDocuments(projectPath)).toHaveLength(1)
  }, 60_000)

  it('超过 3 秒才报进度，做完收起', async () => {
    await write(1, LIMIT - 2)
    const seen: KnowledgeTidyUpdate[] = []
    const off = onKnowledgeTidyProgress(progress => { seen.push(progress) })
    slowFirstStep = true
    const held = holdOptimize(3)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await write(LIMIT)
    await held.reached
    vi.advanceTimersByTime(2_999)
    expect(seen).toEqual([])
    vi.advanceTimersByTime(1)
    expect(seen).toEqual([{ projectPath, step: 2, total: 5, stopping: false }])

    held.release()
    await knowledgeTidySettled(projectPath)
    off()
    expect(seen.slice(1)).toEqual([...[3, 4, 5].map(step => ({ projectPath, step, total: 5, stopping: false })), { projectPath, ended: true }])
  }, 60_000)
})

describe('第一步就很久时', () => {
  it('满 3 秒先报第 1 步，这时点停止也算数，做完这一步就停，资料照样存好', async () => {
    await write(1, LIMIT - 2)
    const seen: KnowledgeTidyUpdate[] = []
    const off = onKnowledgeTidyProgress(progress => { seen.push(progress) })
    const held = holdOptimize(1)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const writing = write(LIMIT)
    await held.reached
    vi.advanceTimersByTime(2_999)
    expect(seen).toEqual([])
    vi.advanceTimersByTime(1)
    requestKnowledgeTidyStop(projectPath)
    const first = { projectPath, step: 1, total: 5 }
    expect(seen).toEqual([{ ...first, stopping: false }, { ...first, stopping: true }])

    held.release()
    await writing
    off()
    expect(seen.slice(2)).toEqual([{ projectPath, ended: true }])
    expect(await fragments()).toEqual({ chunks: 1, documents: 1, chunks__space_1: LIMIT })
    expect(await listDocuments(projectPath)).toHaveLength(LIMIT)
  }, 60_000)
})

describe('只补向量时', () => {
  it('只整理向量表，不改文字表，正在写的那一章不作废', async () => {
    await write(1, LIMIT - 2)
    for (const name of TEXT_TABLES) {
      const opened = await db.openTable(name)
      await opened.optimize({ cleanupOlderThan: new Date(0) })
      opened.close()
    }
    vi.mocked(fetch).mockResolvedValueOnce(new Response('busy', { status: 503 }))
    expect(await importPlanningMaterial('海岬上还有一座茶馆。', '茶馆.txt', projectPath, 'openai', MODEL, new Map(), [])).toMatchObject({ success: true })
    expect(await fragments()).toEqual({ chunks: 2, documents: 2, chunks__space_1: LIMIT - 1 })
    const snapshots = await capture()
    const before = await textRevision()

    expect(await backfillVectors(projectPath, 'openai', MODEL)).toMatchObject({ success: true, processed: 1 })
    await knowledgeTidySettled(projectPath)

    expect((await fragments()).chunks__space_1).toBe(1)
    expect(await textRevision()).toEqual(before)
    await verify(snapshots)
  }, 60_000)

  it('从没整理过的旧库换模型重建，文字表原样不动，升级前开出的运行照样能接着写', async () => {
    const unavailable = vi.spyOn(Object.getPrototypeOf(table) as Table, 'optimize').mockRejectedValue(new Error('旧版没有整理'))
    await write(1, LIMIT)
    unavailable.mockRestore()
    expect(await fragments()).toEqual({ chunks: LIMIT + 1, documents: LIMIT + 1, chunks__space_1: LIMIT + 1 })
    const snapshots = await capture()
    const before = await textRevision()

    expect(await backfillVectors(projectPath, 'openai', { ...MODEL, modelName: 'model-new' })).toMatchObject({ success: true, processed: LIMIT + 1 })
    await knowledgeTidySettled(projectPath)

    expect(await textRevision()).toEqual(before)
    expect((await fragments()).chunks__space_1).toBe(LIMIT + 1)
    await verify(snapshots)
  }, 60_000)
})
