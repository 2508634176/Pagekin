import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { openCanonicalProjectFixture } from '../../test/helpers/canonical-project-fixture'
import { closeProjectDatabase } from '../database'
import { backfillVectors, getVectorlessCount, importPlanningMaterial, importReferenceText, importText, readDocumentCopy, saveDocumentCopy, searchKnowledge, searchKnowledgeFTS } from '../knowledge-base'
import { stopKnowledgeTidy } from '../services/knowledge-tidy'
import { ImportRunRepository } from '../repositories/import-run-repository'
import { addChunks, closeConnection, getEmbeddingSpaces, listDocuments } from '../vector-store'

const MODEL = { provider: 'openai', baseUrl: 'https://embedding.example/v1', apiKey: 'test-key-not-persisted', modelName: 'model-a' }
const SPACE = { modelFingerprint: 'openai|https://embedding.example/v1|model-a', distanceMetric: 'l2' }
const MEANINGS = [['灯塔', '夜航照明'], ['茶馆', '歇脚饮水'], ['铁匠', '锻造兵刃']]
const meaningOf = (text: string) => {
  const axis = MEANINGS.findIndex(words => words.some(word => text.includes(word)))
  return [0, 1, 2, 3].map(index => Number(index === (axis < 0 ? 3 : axis)))
}

function deferred<T = void>() {
  let resolve!: (value: T) => void
  return { promise: new Promise<T>(done => { resolve = done }), resolve }
}

let projectPath = ''
let embedded: string[] = []
let respond: (texts: string[]) => Response | Promise<Response>
const vectorsFor = (texts: string[]) => new Response(JSON.stringify({ data: texts.map((text, index) => ({ index, embedding: meaningOf(text) })) }),
  { status: 200, headers: { 'Content-Type': 'application/json' } })

const importMaterial = (text: string, fileName: string, replaces: Parameters<typeof importPlanningMaterial>[6] = [], model = MODEL) =>
  importPlanningMaterial(text, fileName, projectPath, 'openai', model, new Map(), replaces)
const importChapter = (text: string, fileName: string, model = MODEL) => importText(text, fileName, projectPath, 'openai', model, 'finalized-chapter')
const byMeaning = async (query: string) => (await searchKnowledge(query, projectPath, 'openai', MODEL, 1)).map(({ text }) => text)
const byWords = async (query: string) => (await searchKnowledgeFTS(query, projectPath, 5)).map(({ text }) => text)
const activeGeneration = async () => (await getEmbeddingSpaces(projectPath)).activeGeneration
const missing = async () => (await getVectorlessCount(projectPath, 'openai', MODEL)).count

async function indexedProject(): Promise<number> {
  await importChapter('第一章写到铁匠开炉。', '第1章 开炉.txt')
  const generation = await activeGeneration()
  expect(generation).not.toBeNull()
  embedded = []
  return generation!
}

function reference(content: string, runId: string) {
  const prepared = ImportRunRepository.prepare({
    runId, purpose: 'reference', locale: 'zh-CN',
    sourceFingerprint: createHash('sha256').update(runId).digest('hex'),
    sourceDisplay: [{ displayName: '参考.txt', mediaType: 'text/plain', size: Buffer.byteLength(content) }],
    chapters: [{ number: 1, title: '参考', content, contentSize: Buffer.byteLength(content), contentFingerprint: createHash('sha256').update(content).digest('hex') }],
  })
  const { execution } = ImportRunRepository.startOrResume(prepared.run!.id, 'owner')
  const authority = { owner: execution.owner, epoch: execution.epoch }
  const { stableKey } = ImportRunRepository.resolveReferenceImportAuthority(runId, authority, 1)
  return (model = MODEL) => importReferenceText(content, '参考.txt', stableKey, 1, runId, authority, projectPath, 'openai', model)
}

beforeAll(() => { fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true }) })

beforeEach(() => {
  projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache/kb-incremental-'))
  openCanonicalProjectFixture(projectPath)
  embedded = []
  respond = vectorsFor
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body)) as { input: string[] }
    embedded.push(...input)
    const aborted = new Promise<never>((_resolve, reject) => { init.signal?.addEventListener('abort', () => { reject(init.signal!.reason) }) })
    return Promise.race([respond(input), aborted])
  }))
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  closeProjectDatabase()
  await stopKnowledgeTidy(projectPath)
  closeConnection(projectPath)
  fs.rmSync(projectPath, { recursive: true, force: true })
})

describe('索引在用时导入资料', () => {
  it('创作资料导入后立刻能按意思查到，索引仍在用', async () => {
    const generation = await indexedProject()

    expect(await importMaterial('海岬上有一座灯塔。', '地点.txt')).toMatchObject({ success: true })

    expect(await activeGeneration()).toBe(generation)
    expect(embedded).toEqual(['海岬上有一座灯塔。'])
    expect(await byMeaning('夜航照明')).toEqual(['海岬上有一座灯塔。'])
  })

  it.each([
    ['连不上服务', () => { throw new TypeError('fetch failed') }],
    ['服务报错', () => new Response('busy', { status: 503 })],
    ['返回的不是向量', () => new Response('<html>login</html>', { status: 200 })],
  ])('%s时照样导入，索引仍在用，新资料按字词查得到', async (_name, failure) => {
    const generation = await indexedProject()
    respond = failure

    expect(await importMaterial('海岬上有一座灯塔。', '地点.txt')).toMatchObject({ success: true })

    respond = vectorsFor
    expect(await activeGeneration()).toBe(generation)
    expect(await byWords('灯塔')).toEqual(['海岬上有一座灯塔。'])
    expect(await byMeaning('锻造兵刃')).toEqual(['第一章写到铁匠开炉。'])
    expect(await missing()).toBe(1)
  })

  it('替换旧资料后，新的那份按意思查得到，旧的查不到', async () => {
    const generation = await indexedProject()
    const old = await importMaterial('海岬上有一座灯塔。', '地点.txt')
    const { contentHash } = await readDocumentCopy(old.docId!, projectPath)

    expect(await importMaterial('渡口开着一家茶馆。', '地点.txt', [{ id: old.docId!, contentHash: contentHash! }]))
      .toMatchObject({ success: true, replaced: [old.docId] })

    expect(await activeGeneration()).toBe(generation)
    expect(await byMeaning('歇脚饮水')).toEqual(['渡口开着一家茶馆。'])
    expect(await byWords('灯塔')).toEqual([])
    expect(await missing()).toBe(0)
  })

  it('替换途中嵌入失败，旧的换成新的，新的按字词查得到', async () => {
    const generation = await indexedProject()
    const old = await importMaterial('海岬上有一座灯塔。', '地点.txt')
    const { contentHash } = await readDocumentCopy(old.docId!, projectPath)
    respond = () => new Response('busy', { status: 503 })

    expect(await importMaterial('渡口开着一家茶馆。', '地点.txt', [{ id: old.docId!, contentHash: contentHash! }]))
      .toMatchObject({ success: true, replaced: [old.docId] })

    expect(await activeGeneration()).toBe(generation)
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
    expect((await listDocuments(projectPath)).map(({ fileName }) => fileName).sort()).toEqual(['地点.txt', '第1章 开炉.txt'])
  })

  it('同名两份都留时，两份都按意思查得到', async () => {
    await indexedProject()
    await importMaterial('海岬上有一座灯塔。', '地点.txt')
    await importMaterial('渡口开着一家茶馆。', '地点.txt')

    expect(await byMeaning('夜航照明')).toEqual(['海岬上有一座灯塔。'])
    expect(await byMeaning('歇脚饮水')).toEqual(['渡口开着一家茶馆。'])
    expect((await listDocuments(projectPath)).map(({ fileName }) => fileName).sort()).toEqual(['地点 (2).txt', '地点.txt', '第1章 开炉.txt'])
  })

  it('再导入内容相同的资料不请求服务商', async () => {
    await indexedProject()
    await importMaterial('海岬上有一座灯塔。', '地点.txt')
    embedded = []

    expect(await importMaterial('海岬上有一座灯塔。', '地点.txt')).toMatchObject({ success: true })
    expect(embedded).toEqual([])
  })

  it('等服务商返回时不占着知识库，别的资料照常能查', async () => {
    await indexedProject()
    const answered = deferred()
    respond = async texts => { await answered.promise; return vectorsFor(texts) }
    const importing = importMaterial('海岬上有一座灯塔。', '地点.txt')
    await vi.waitFor(() => expect(embedded).toEqual(['海岬上有一座灯塔。']))

    expect(await byWords('铁匠')).toEqual(['第一章写到铁匠开炉。'])
    answered.resolve()
    expect(await importing).toMatchObject({ success: true })
    expect(await byMeaning('夜航照明')).toEqual(['海岬上有一座灯塔。'])
  })
})

describe('索引和当前检索模型对不上时', () => {
  it.each([
    ['换了模型名', { ...MODEL, modelName: 'model-b' }],
    ['模型名没变、服务地址变了', { ...MODEL, baseUrl: 'https://other.example/v1' }],
  ])('%s，导入不请求服务商，只存文本，原索引不动', async (_name, model) => {
    await indexedProject()
    const before = await getEmbeddingSpaces(projectPath)

    expect(await importMaterial('海岬上有一座灯塔。', '地点.txt', [], model)).toMatchObject({ success: true })
    expect(await importChapter('第二章写到茶馆。', '第2章 茶馆.txt', model)).toMatchObject({ success: true })
    expect(await reference('参考书里也有灯塔。', 'changed-model')(model)).toMatchObject({ success: true })

    expect(embedded).toEqual([])
    expect(await getEmbeddingSpaces(projectPath)).toEqual(before)
    expect(await byWords('灯塔')).toEqual(expect.arrayContaining(['海岬上有一座灯塔。', '参考书里也有灯塔。']))
  })

  it('等服务商返回的工夫索引换成了别的模型，新资料只存文本', async () => {
    await indexedProject()
    const answered = deferred()
    respond = async texts => { if (texts[0].includes('灯塔')) await answered.promise; return vectorsFor(texts) }
    const importing = importMaterial('海岬上有一座灯塔。', '地点.txt')
    await vi.waitFor(() => expect(embedded).toEqual(['海岬上有一座灯塔。']))
    await expect(backfillVectors(projectPath, 'openai', { ...MODEL, modelName: 'model-b' })).resolves.toMatchObject({ success: true })
    const rebuilt = await getEmbeddingSpaces(projectPath)
    answered.resolve()

    expect(await importing).toMatchObject({ success: true })
    expect(await getEmbeddingSpaces(projectPath)).toEqual(rebuilt)
    expect(await byWords('灯塔')).toEqual(['海岬上有一座灯塔。'])
  })

  it('服务换了向量长度时，新资料只存文本，导入仍成功', async () => {
    const generation = await indexedProject()
    respond = texts => new Response(JSON.stringify({ data: texts.map((_text, index) => ({ index, embedding: [1, 0] })) }))

    expect(await importMaterial('海岬上有一座灯塔。', '地点.txt')).toMatchObject({ success: true })
    expect(await activeGeneration()).toBe(generation)
    expect(await byWords('灯塔')).toEqual(['海岬上有一座灯塔。'])
  })
})

it('改一份资料并保存后，索引仍在用，别的资料还能按意思查到', async () => {
  const generation = await indexedProject()
  const material = await importMaterial('海岬上有一座灯塔。', '地点.txt')
  const { contentHash } = await readDocumentCopy(material.docId!, projectPath)
  expect(await saveDocumentCopy(material.docId!, '渡口开着一家茶馆。', contentHash!, projectPath, MODEL)).toMatchObject({ success: true, copy: { indexStatus: 'current' } })

  expect(await activeGeneration()).toBe(generation)
  expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
  expect(await byMeaning('锻造兵刃')).toEqual(['第一章写到铁匠开炉。'])
  expect(await missing()).toBe(1)
})

it('索引缺着几段时再写入带向量的资料，索引仍在用', async () => {
  const generation = await indexedProject()
  await addChunks(projectPath, 'text-only', '旧资料.txt', ['渡口开着一家茶馆。'])

  expect(await addChunks(projectPath, 'embedded', '新资料.txt', ['海岬上有一座灯塔。'], { vectors: [meaningOf('灯塔')], embeddingSpace: SPACE })).toMatchObject({ success: true })

  expect(await activeGeneration()).toBe(generation)
  expect(await byMeaning('夜航照明')).toEqual(['海岬上有一座灯塔。'])
  expect(await missing()).toBe(1)
})

describe('补全', () => {
  async function projectMissingTwo(): Promise<number> {
    const generation = await indexedProject()
    await addChunks(projectPath, 'missing', '资料.txt', ['海岬上有一座灯塔。', '渡口开着一家茶馆。'])
    embedded = []
    return generation
  }

  it('只把缺的段发给服务商，原来的代继续用', async () => {
    const generation = await projectMissingTwo()

    await expect(backfillVectors(projectPath, 'openai', MODEL)).resolves.toEqual({ success: true, processed: 2, failed: 0 })

    expect(embedded.sort()).toEqual(['海岬上有一座灯塔。', '渡口开着一家茶馆。'].sort())
    expect(await activeGeneration()).toBe(generation)
    expect(await byMeaning('歇脚饮水')).toEqual(['渡口开着一家茶馆。'])
    expect(await missing()).toBe(0)
  })

  function holdSecondRequest() {
    const answered = deferred()
    let requests = 0
    respond = async texts => {
      requests += 1
      if (requests === 2) await answered.promise
      return vectorsFor(texts)
    }
    return { answered, held: () => vi.waitFor(() => expect(requests).toBe(2)) }
  }

  it('补全途中资料被换掉，没了的段跳过，新的接着补上，索引仍在用', async () => {
    const generation = await projectMissingTwo()
    const request = holdSecondRequest()
    const filling = backfillVectors(projectPath, 'openai', MODEL)
    await request.held()
    await addChunks(projectPath, 'replacement', '资料.txt', ['新的资料。'], undefined, undefined, { supersedes: document => document.id === 'missing' })
    request.answered.resolve()

    await expect(filling).resolves.toEqual({ success: true, processed: 1, failed: 0 })
    expect(await activeGeneration()).toBe(generation)
    expect(await missing()).toBe(0)
    expect(await byMeaning('锻造兵刃')).toEqual(['第一章写到铁匠开炉。'])
  })

  it('补全途中又存进一份没有向量的资料，一并补上', async () => {
    await projectMissingTwo()
    const request = holdSecondRequest()
    const filling = backfillVectors(projectPath, 'openai', MODEL)
    await request.held()
    await addChunks(projectPath, 'late', '新资料.txt', ['新的资料。'])
    request.answered.resolve()

    await expect(filling).resolves.toEqual({ success: true, processed: 3, failed: 0 })
    expect(await missing()).toBe(0)
    expect(await byMeaning('歇脚饮水')).toEqual(['渡口开着一家茶馆。'])
  })

  it('检查时服务商返回的向量不能用，报的是真实的缺失段数', async () => {
    await projectMissingTwo()
    respond = () => new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })

    await expect(backfillVectors(projectPath, 'openai', MODEL)).resolves.toMatchObject({ success: false, processed: 0, failed: 2, error: 'EMBEDDING_RESPONSE_INVALID' })
  })

  it('补全途中索引换成了别的模型，这批向量不写入，新索引不动', async () => {
    await projectMissingTwo()
    const request = holdSecondRequest()
    const filling = backfillVectors(projectPath, 'openai', MODEL)
    await request.held()
    await expect(backfillVectors(projectPath, 'openai', { ...MODEL, modelName: 'model-b' })).resolves.toMatchObject({ success: true })
    const rebuilt = await getEmbeddingSpaces(projectPath)
    request.answered.resolve()

    await expect(filling).resolves.toMatchObject({ success: false, error: 'EMBEDDING_SPACE_CHANGED' })
    expect(await getEmbeddingSpaces(projectPath)).toEqual(rebuilt)
  })
})

it('没有向量的拆书参考算导入完整，重复导入认得出是同一份', async () => {
  await indexedProject()
  respond = () => new Response('busy', { status: 503 })
  const importReference = reference('参考书里也有灯塔。', 'reference-text-only')

  expect(await importReference()).toMatchObject({ success: true, idempotent: false })
  expect(await importReference()).toMatchObject({ success: true, idempotent: true })
  expect(await byWords('灯塔')).toEqual(['参考书里也有灯塔。'])
})

it('拆书参考碰上返回格式不对的服务商，文本照样存下，算进缺失段数，之后补全会补上', async () => {
  await indexedProject()
  respond = () => new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
  const importReference = reference('参考书里也有灯塔。', 'reference-invalid-response')

  expect(await importReference()).toMatchObject({ success: true, idempotent: false })
  expect(await missing()).toBe(1)
  expect(await importReference()).toMatchObject({ success: true, idempotent: true })

  respond = vectorsFor
  await expect(backfillVectors(projectPath, 'openai', MODEL)).resolves.toEqual({ success: true, processed: 1, failed: 0 })
  expect(await missing()).toBe(0)
})
