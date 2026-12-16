import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openCanonicalProjectFixture } from '../../test/helpers/canonical-project-fixture'
import { matchedPassages } from '../../test/helpers/captured-knowledge'
import { writingKnowledgeQuery } from '../../src/shared/knowledge-query'
import { closeProjectDatabase } from '../database'
import { backfillVectors, captureKnowledge, clearKnowledgeBase, fillDocumentVectors, getVectorlessCount, importPlanningMaterial, importText, listDocuments, listStaleDocuments, readDocumentCopy, removeDocument, saveDocumentCopy, searchKnowledge, searchKnowledgeFTS } from '../knowledge-base'
import { stopKnowledgeTidy } from '../services/knowledge-tidy'
import { stopKnowledgeFill } from '../services/knowledge-fill'
import { deactivateProjectData, getProjectDataRoot } from '../services/project-data-locator'
import { removeDirectoryWithWindowsRetry } from '../utils/remove-directory'
import { closeConnection, getConnection, getDocumentIntegrity, getEmbeddingSpaces, readKnowledgeCopy, writeKnowledgeCopy } from '../vector-store'

const MODEL = { provider: 'custom', baseUrl: 'https://embedding.example/v1', apiKey: 'fixture-key', modelName: 'model-a' }
const NO_MODEL = { provider: '', baseUrl: '', apiKey: '' }
const AXES = [['灯塔', '夜航照明'], ['茶馆', '歇脚饮水'], ['铁匠', '锻造兵刃']]
const meaningOf = (text: string) => {
  const axis = AXES.findIndex(words => words.some(word => text.includes(word)))
  return [0, 1, 2, 3].map(index => Number(index === (axis < 0 ? 3 : axis)))
}
const answer = (texts: string[]) => new Response(JSON.stringify({ data: texts.map((text, index) => ({ index, embedding: meaningOf(text) })) }), { status: 200 })

let projectPath = ''
let requests: Array<{ url: string; authorization: string | null; texts: string[] }> = []
let respond: (texts: string[]) => Response | Promise<Response>
const asked = () => requests.flatMap(({ texts }) => texts)

const importChapter = async (text: string, fileName: string) => (await importText(text, fileName, projectPath, 'openai', MODEL, 'finalized-chapter')).docId!
const importMaterial = async (text: string, fileName = '地点.txt', model: typeof NO_MODEL = MODEL) =>
  (await importPlanningMaterial(text, fileName, projectPath, 'openai', model, new Map(), [])).docId!
const store = async (docId: string, content: string, model: typeof NO_MODEL = MODEL) =>
  saveDocumentCopy(docId, content, (await readDocumentCopy(docId, projectPath)).contentHash!, projectPath, model)
const fill = (docId: string, model: typeof NO_MODEL = MODEL, guard = {}) => fillDocumentVectors(docId, projectPath, 'openai', model, guard)
const save = async (docId: string, content: string, model: typeof NO_MODEL = MODEL) => {
  const saved = await store(docId, content, model)
  await fill(docId, model)
  return saved
}
const byWords = async (query: string) => (await searchKnowledgeFTS(query, projectPath, 5)).map(({ text }) => text)
const byMeaning = async (query: string) => (await searchKnowledge(query, projectPath, 'openai', MODEL, 1)).map(({ text }) => text)
const missing = async () => (await getVectorlessCount(projectPath, 'openai', MODEL)).count
const staleNames = async () => {
  const stale = await listStaleDocuments(projectPath)
  return (await listDocuments(projectPath)).filter(({ id }) => stale.includes(id)).map(({ fileName }) => fileName)
}
const writingFinds = async (keyEvents: string) => {
  const { outcome, passages } = await captureKnowledge({ projectPath, purpose: { kind: 'chapter-draft', chapterNumber: 9 }, query: writingKnowledgeQuery({ title: '', keyEvents, characters: [] }),
    linkedChapters: new Map(), embedding: { protocol: 'openai', model: MODEL }, rerank: { kind: 'none', reason: 'not-configured' } })
  return { outcome: outcome.kind, texts: passages.map(({ text }) => text) }
}

beforeEach(async () => {
  fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
  projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache/kb-save-'))
  openCanonicalProjectFixture(projectPath)
  respond = answer
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const texts = (JSON.parse(String(init.body)) as { input: string[] }).input
    requests.push({ url: String(url), authorization: new Headers(init.headers).get('authorization'), texts })
    const aborted = new Promise<never>((_resolve, reject) => { init.signal?.addEventListener('abort', () => { reject(init.signal!.reason) }) })
    return Promise.race([respond(texts), aborted])
  }))
  await importChapter('第一章写到铁匠开炉。', '第1章 开炉.txt')
  requests = []
})

afterEach(async () => {
  requests = []
  await stopKnowledgeFill(projectPath)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await stopKnowledgeTidy(projectPath)
  closeConnection(projectPath)
  closeProjectDatabase()
  await removeDirectoryWithWindowsRetry(projectPath)
})

describe('改完资料点保存', () => {
  it('不点别的，按字词、按意思、写作时都查到新内容，查不到旧内容', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')

    expect(await save(docId, '渡口开着一家茶馆。')).toMatchObject({ success: true, copy: { content: '渡口开着一家茶馆。', edited: true, indexStatus: 'current' } })

    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
    expect(await byWords('灯塔')).toEqual([])
    expect(await byMeaning('歇脚饮水')).toEqual(['渡口开着一家茶馆。'])
    expect((await writingFinds('歇脚饮水')).texts).toContain('渡口开着一家茶馆。')
    expect(await missing()).toBe(0)
    expect(await staleNames()).toEqual([])
    expect((await getDocumentIntegrity(projectPath, docId))?.complete).toBe(true)
  })

  it('没配检索模型时字词照样更新，不发请求', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    requests = []

    expect(await save(docId, '渡口开着一家茶馆。', NO_MODEL)).toMatchObject({ success: true, copy: { indexStatus: 'current' } })

    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
    expect(requests).toEqual([])
  })

  it.each([
    ['断网', () => Promise.reject(new TypeError('fetch failed'))],
    ['撞限额', () => new Response('{"message":"TPM limit reached"}', { status: 429 })],
    ['密钥错', () => new Response('unauthorized', { status: 401 })],
  ])('%s时文字存住、字词能查，变了的段记在缺的里，之后能补全', async (_name, fail) => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    respond = fail

    expect(await save(docId, '渡口开着一家茶馆。')).toMatchObject({ success: true, copy: { indexStatus: 'current' } })

    expect((await readDocumentCopy(docId, projectPath)).content).toBe('渡口开着一家茶馆。')
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
    expect(await byWords('灯塔')).toEqual([])
    expect(await missing()).toBe(1)
    expect(await staleNames()).toEqual([])
    respond = answer
    expect(await backfillVectors(projectPath, 'openai', MODEL)).toMatchObject({ success: true, processed: 1 })
    expect(await byMeaning('歇脚饮水')).toEqual(['渡口开着一家茶馆。'])
  })

  it('更新检索失败时文字存住，列表标出这一份，原样再存一次就好', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const db = await getConnection(projectPath)
    const open = db.openTable.bind(db)
    const broken = vi.spyOn(db, 'openTable').mockImplementation(async (...args) => {
      const table = await open(...args)
      if (args[0] === 'documents') vi.spyOn(table, 'update').mockRejectedValue(new Error('CATALOG_WRITE_FAILED'))
      return table
    })

    expect(await save(docId, '渡口开着一家茶馆。')).toMatchObject({ success: true, copy: { content: '渡口开着一家茶馆。', indexStatus: 'stale' }, searchError: 'CATALOG_WRITE_FAILED' })
    broken.mockRestore()

    expect(await staleNames()).toEqual(['地点.txt'])
    expect(await byWords('茶馆')).toEqual([])
    expect(await byWords('灯塔')).toEqual([])
    expect(await writingFinds('歇脚饮水的茶馆')).toEqual({ outcome: 'searched', texts: [] })

    expect(await save(docId, '渡口开着一家茶馆。')).toMatchObject({ success: true, copy: { indexStatus: 'current' } })
    expect(await staleNames()).toEqual([])
    expect(await byMeaning('歇脚饮水')).toEqual(['渡口开着一家茶馆。'])
  })

  it('更新完之后副本一时读不出来，也照样回报存住了、查得到', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const { contentHash } = await readDocumentCopy(docId, projectPath)
    const read = fs.readFileSync
    vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof read>) => {
      const content = read(...args)
      if (String(args[0]).includes('knowledge-copies') && String(content).includes('茶馆')) throw new Error('EBUSY')
      return content
    }) as typeof read)

    expect(await saveDocumentCopy(docId, '渡口开着一家茶馆。', contentHash!, projectPath, MODEL))
      .toMatchObject({ success: true, copy: { content: '渡口开着一家茶馆。', edited: true, indexStatus: 'current' } })
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
  })

  it('旧作品带来的过期资料原样存一次就能查到，不算改过', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const root = getProjectDataRoot(projectPath)
    writeKnowledgeCopy(root, docId, { ...readKnowledgeCopy(root, docId)!, content: '渡口开着一家茶馆。', indexedHash: '', indexDirty: true })
    expect(await staleNames()).toEqual(['地点.txt'])

    expect(await save(docId, '渡口开着一家茶馆。')).toMatchObject({ success: true, copy: { edited: false, indexStatus: 'current' } })

    expect(await staleNames()).toEqual([])
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
  })

  it('清空文字也存得住，旧内容查不到，列表标出这一份', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')

    expect(await save(docId, '')).toMatchObject({ success: true, copy: { content: '', indexStatus: 'stale' }, searchError: 'KNOWLEDGE_BASE_COPY_EMPTY' })

    expect(await byWords('灯塔')).toEqual([])
    expect(await staleNames()).toEqual(['地点.txt'])
  })

  it('过期的资料重新导入相同内容时，也当场补到能按意思查', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const root = getProjectDataRoot(projectPath)
    writeKnowledgeCopy(root, docId, { ...readKnowledgeCopy(root, docId)!, content: '渡口开着一家茶馆。', indexDirty: true })

    expect(await importMaterial('渡口开着一家茶馆。')).toBe(docId)

    expect(await byMeaning('歇脚饮水')).toEqual(['渡口开着一家茶馆。'])
    expect(await missing()).toBe(0)
  })
})

it('保存后这份资料在列表里还在原来的位置', async () => {
  const first = await importMaterial('海岬上有一座灯塔。', '地点.txt')
  await importMaterial('守塔人姓周。', '人物.txt')
  const names = async () => (await listDocuments(projectPath)).map(({ fileName }) => fileName).slice(-2)
  expect(await names()).toEqual(['地点.txt', '人物.txt'])

  await save(first, '渡口开着一家茶馆。')

  expect(await names()).toEqual(['地点.txt', '人物.txt'])
})

describe('保存花钱', () => {
  const places = Array.from({ length: 120 }, (_, index) => `第${index + 1}处：${'沿岸的石阶通向旧码头，'.repeat(1 + index * index % 11)}守塔人每天记潮汐。`)

  it('内容没变不请求，也不重写', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    requests = []
    const chunks = await (await getConnection(projectPath)).openTable('chunks')
    const version = await chunks.version()

    expect(await save(docId, '海岬上有一座灯塔。')).toMatchObject({ success: true, copy: { edited: false, indexStatus: 'current' } })

    expect(requests).toEqual([])
    await chunks.checkoutLatest()
    expect(await chunks.version()).toBe(version)
  })

  it('长资料只改一处，只请求文字变了的段，没变的照样能按意思查', async () => {
    const docId = await importMaterial([...places, '海岬上有一座灯塔。'].join('\n\n'))
    const total = asked().length
    requests = []

    await save(docId, [...places.slice(0, 60), `${places[60]}潮退了。`, ...places.slice(61), '海岬上有一座灯塔。'].join('\n\n'))

    expect(asked().length).toBeGreaterThan(0)
    expect(asked().length).toBeLessThan(total / 4)
    expect(await missing()).toBe(0)
    expect((await byMeaning('夜航照明'))[0]).toContain('海岬上有一座灯塔。')
    expect((await getDocumentIntegrity(projectPath, docId))?.complete).toBe(true)
  })

  it('按检索模型设的分段长度重新分段，和导入时一致', async () => {
    const model = { ...MODEL, embeddingOptions: { chunkSize: 200, chunkOverlap: 20, batchSize: 50 } }
    const docId = await importMaterial(places.join('\n\n'), '地点.txt', model)
    const total = asked().length
    requests = []

    await save(docId, [...places, '渡口开着一家茶馆。'].join('\n\n'), model)

    expect(asked().length).toBeLessThan(total / 4)
  })

  it('请求只发往当前配置的检索模型，密钥随它走', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    requests = []

    await save(docId, '渡口开着一家茶馆。')

    expect(requests).toEqual([{ url: 'https://embedding.example/v1/embeddings', authorization: 'Bearer fixture-key', texts: ['渡口开着一家茶馆。'] }])
  })

  it('检索模型换了、还没重建时不请求', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    requests = []

    await save(docId, '渡口开着一家茶馆。', { ...MODEL, modelName: 'model-b' } as typeof MODEL)

    expect(requests).toEqual([])
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
  })
})

describe('排队等着补的时候情况变了', () => {
  it('换到了别的检索模型，就不再发给原来的服务商', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    await store(docId, '渡口开着一家茶馆。')
    requests = []

    await fill(docId, MODEL, { configured: () => ({ protocol: 'openai', model: { ...MODEL, baseUrl: 'https://other.example/v1' } }) })

    expect(requests).toEqual([])
    expect(await missing()).toBe(1)
  })

  it('同一个模型换了密钥，就用新的密钥', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    await store(docId, '渡口开着一家茶馆。')
    requests = []

    await fill(docId, MODEL, { configured: () => ({ protocol: 'openai', model: { ...MODEL, apiKey: 'rotated-fixture-key' } }) })

    expect(requests.map(({ authorization }) => authorization)).toEqual(['Bearer rotated-fixture-key'])
    expect(await missing()).toBe(0)
  })

  it('每批的段数改小了，就按新的段数发', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    await store(docId, Array.from({ length: 5 }, (_, index) => `第${index + 1}处：${'沿岸的石阶通向旧码头，'.repeat(40)}`).join('\n\n'))
    requests = []

    await fill(docId, MODEL, { configured: () => ({ protocol: 'openai', model: { ...MODEL, embeddingOptions: { chunkSize: 500, chunkOverlap: 50, batchSize: 2 } } }) })

    expect(requests.length).toBeGreaterThan(2)
    expect(Math.max(...requests.map(({ texts }) => texts.length))).toBe(2)
    expect(await missing()).toBe(0)
  })

  it('Gemini 一批请求还没回来时作者清空了文字，剩下的文字不再发出去', async () => {
    const gemini = { provider: 'gemini', baseUrl: 'https://gemini.example/v1beta', apiKey: 'fixture-key', modelName: 'gemini-embedding-001' }
    const sent: number[] = []
    let onRequest = async () => {}
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const { requests: passages } = JSON.parse(String(init.body)) as { requests: unknown[] }
      sent.push(passages.length)
      await onRequest()
      return new Response(JSON.stringify({ embeddings: passages.map(() => ({ values: [1, 0, 0, 0] })) }), { status: 200 })
    }))
    await clearKnowledgeBase(projectPath)
    const docId = (await importPlanningMaterial('海岬上有一座灯塔。', '地点.txt', projectPath, 'gemini', gemini, new Map(), [])).docId!
    await store(docId, Array.from({ length: 120 }, (_, index) => `第${index + 1}处：${'沿岸的石阶通向旧码头，'.repeat(40)}`).join('\n\n'), gemini)
    sent.length = 0
    onRequest = async () => { onRequest = async () => {}; await store(docId, '', gemini) }

    await fillDocumentVectors(docId, projectPath, 'gemini', gemini)

    expect(sent).toEqual([100])
  })

  it('作者又把文字清空，删掉的文字不再发出去', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    await store(docId, '渡口开着一家茶馆。')
    await store(docId, '')
    requests = []

    await fill(docId)

    expect(requests).toEqual([])
  })
})

describe('保存途中', () => {
  const hold = () => {
    let release!: () => void
    const released = new Promise<void>(resolve => { release = resolve })
    let reached!: () => void
    const waiting = new Promise<void>(resolve => { reached = resolve })
    respond = async texts => { reached(); await released; return answer(texts) }
    return { waiting, release }
  }

  it('字词先更新，不等检索模型回话', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const { waiting, release } = hold()

    const saving = save(docId, '渡口开着一家茶馆。')
    await waiting
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
    expect(await staleNames()).toEqual([])
    release()
    await saving
    expect(await missing()).toBe(0)
  })

  it('连续存两次，以后一次为准，前一次的文字不会写回来', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const { waiting, release } = hold()

    const first = save(docId, '渡口开着一家茶馆。')
    await waiting
    const second = save(docId, '街尾住着铁匠。')
    await vi.waitFor(async () => expect(await byWords('街尾')).toEqual(['街尾住着铁匠。']))
    release()
    await Promise.all([first, second])

    expect(await byWords('茶馆')).toEqual([])
    expect(await missing()).toBe(0)
    expect(asked().filter(text => text === '街尾住着铁匠。')).toHaveLength(1)
    expect((await getDocumentIntegrity(projectPath, docId))?.complete).toBe(true)
  })

  it('存的时候文字已经被别处改过，就不覆盖', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const { contentHash } = await readDocumentCopy(docId, projectPath)
    await save(docId, '渡口开着一家茶馆。')

    expect(await saveDocumentCopy(docId, '街尾住着铁匠。', contentHash!, projectPath, MODEL)).toEqual({ success: false, error: 'KNOWLEDGE_BASE_COPY_CHANGED' })
    expect((await readDocumentCopy(docId, projectPath)).content).toBe('渡口开着一家茶馆。')
  })

  it('这份资料被删掉，就不再写回来', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const { waiting, release } = hold()

    const saving = save(docId, '渡口开着一家茶馆。')
    await waiting
    expect(await removeDocument(docId, projectPath)).toBe(true)
    release()
    await saving

    expect(await getDocumentIntegrity(projectPath, docId)).toBeNull()
    expect(await missing()).toBe(0)
  })

  it('换了作品就停下请求，字词已经更新，缺的照常计数', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const { waiting } = hold()

    const saving = save(docId, '渡口开着一家茶馆。')
    await waiting
    await stopKnowledgeFill(projectPath)
    await saving

    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
    expect(await missing()).toBe(1)
  })

  it('换到别的检索模型的重建正在跑，新文字由重建带上，保存不另外请求', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const next = { ...MODEL, modelName: 'model-b' } as typeof MODEL
    const { waiting, release } = hold()
    requests = []

    const rebuilding = backfillVectors(projectPath, 'openai', next)
    await waiting
    const saving = save(docId, '渡口开着一家茶馆。', next)
    await vi.waitFor(async () => expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。']))
    release()
    expect(await rebuilding).toMatchObject({ success: true })
    await saving

    expect((await getVectorlessCount(projectPath, 'openai', next)).count).toBe(0)
    expect(asked().filter(text => text === '渡口开着一家茶馆。')).toHaveLength(1)
  })

  it.each([
    ['重建在跑', false],
    ['前一份资料的补全在等重建', true],
  ])('%s时重新导入还没更新成的资料，导入不等重建，新文字随后补上', async (_situation, saveFirst) => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const root = getProjectDataRoot(projectPath)
    writeKnowledgeCopy(root, docId, { ...readKnowledgeCopy(root, docId)!, content: '渡口开着一家茶馆。', indexDirty: true })
    const next = { ...MODEL, modelName: 'model-b' } as typeof MODEL
    const { waiting, release } = hold()
    const rebuilding = backfillVectors(projectPath, 'openai', next)
    await waiting
    const filling = saveFirst ? fill(docId, next) : Promise.resolve()

    const importing = importPlanningMaterial('渡口开着一家茶馆。', '地点.txt', projectPath, 'openai', next, new Map(), [])
    const first = await Promise.race([importing.then(() => '导入先返回'), new Promise(resolve => setTimeout(resolve, 5_000, '导入还在等'))])
    release()

    expect(first).toBe('导入先返回')
    expect(await importing).toMatchObject({ success: true, docId })
    expect(await rebuilding).toMatchObject({ success: true })
    await filling
    expect((await getVectorlessCount(projectPath, 'openai', next)).count).toBe(0)
  })
})

it('保存途中换了作品，存住的照样说存住，后面的整理也不会卡住关作品', async () => {
  const docId = await importMaterial('海岬上有一座灯塔。')
  const db = await getConnection(projectPath)
  const open = db.openTable.bind(db)
  const closing = vi.spyOn(db, 'openTable').mockImplementation(async (...args) => {
    const table = await open(...args)
    if (args[0] === 'documents') {
      const update = table.update.bind(table) as (options: unknown) => ReturnType<typeof table.update>
      vi.spyOn(table, 'update').mockImplementation(async (options: unknown) => {
        const updated = await update(options)
        deactivateProjectData(projectPath)
        return updated
      })
    }
    return table
  })

  expect(await store(docId, '渡口开着一家茶馆。')).toMatchObject({ success: true, copy: { indexStatus: 'current' } })
  closing.mockRestore()

  expect(await Promise.race([stopKnowledgeTidy(projectPath).then(() => '停下了'), new Promise(resolve => setTimeout(resolve, 2_000, '还卡着'))])).toBe('停下了')
})

describe('向量表打不开', () => {
  const breakVectors = async () => {
    const db = await getConnection(projectPath)
    const open = db.openTable.bind(db)
    return vi.spyOn(db, 'openTable').mockImplementation((...args) =>
      args[0].startsWith('chunks__space_') ? Promise.reject(new Error('lance error: file is locked')) : open(...args))
  }

  it('字词照样更新；表又能打开后查不出旧文字，补全接着用原有的向量', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const broken = await breakVectors()

    expect(await save(docId, '渡口开着一家茶馆。')).toMatchObject({ success: true, copy: { indexStatus: 'current' } })
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
    expect(await writingFinds('歇脚饮水的茶馆')).toEqual({ outcome: 'searched', texts: expect.arrayContaining(['渡口开着一家茶馆。']) })
    broken.mockRestore()

    expect(await byMeaning('夜航照明')).not.toContain('海岬上有一座灯塔。')
    expect(await writingFinds('茶馆')).toEqual({ outcome: 'searched', texts: expect.arrayContaining(['渡口开着一家茶馆。']) })
    expect(await missing()).toBe(2)
    requests = []
    expect(await backfillVectors(projectPath, 'openai', MODEL)).toMatchObject({ success: true, processed: 1 })
    expect(asked()).toContain('渡口开着一家茶馆。')
    expect(await missing()).toBe(0)
    expect((await getEmbeddingSpaces(projectPath)).spaces).toHaveLength(1)
  })

  it('登记文件坏了但表都读得了时，字词照样更新', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const { contentHash } = await readDocumentCopy(docId, projectPath)
    fs.writeFileSync(path.join(getProjectDataRoot(projectPath), 'embedding-spaces.json'), '{')

    const saved = await saveDocumentCopy(docId, '渡口开着一家茶馆。', contentHash!, projectPath, MODEL)

    expect(saved).toMatchObject({ success: true, copy: { indexStatus: 'current' } })
    expect(saved.searchError).toBeUndefined()
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
  })

  it('后面的写入失败时，正在用的那一代恢复原样，没改的资料照样能按意思查', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const before = await getEmbeddingSpaces(projectPath)
    const db = await getConnection(projectPath)
    const open = db.openTable.bind(db)
    const broken = vi.spyOn(db, 'openTable').mockImplementation(async (...args) => {
      if (args[0].startsWith('chunks__space_')) throw new Error('lance error: file is locked')
      const table = await open(...args)
      if (args[0] === 'documents') vi.spyOn(table, 'update').mockRejectedValue(new Error('CATALOG_WRITE_FAILED'))
      return table
    })

    expect(await save(docId, '渡口开着一家茶馆。')).toMatchObject({ success: true, searchError: 'CATALOG_WRITE_FAILED' })
    broken.mockRestore()

    expect(await getEmbeddingSpaces(projectPath)).toEqual(before)
    expect(await byMeaning('铁匠')).toEqual(['第一章写到铁匠开炉。'])
  })

  it('表彻底坏了，也能从补全里重新建好', async () => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    const table = (await (await getConnection(projectPath)).tableNames()).find(name => name.startsWith('chunks__space_'))!
    closeConnection(projectPath)
    for (const folder of ['data', '_versions']) fs.rmSync(path.join(getProjectDataRoot(projectPath), 'lancedb', `${table}.lance`, folder), { recursive: true })

    expect(await save(docId, '渡口开着一家茶馆。')).toMatchObject({ success: true, copy: { indexStatus: 'current' } })
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
    expect(await missing()).toBe(2)

    expect(await backfillVectors(projectPath, 'openai', MODEL)).toMatchObject({ success: true, processed: 2 })
    expect(await byMeaning('歇脚饮水')).toEqual(['渡口开着一家茶馆。'])
  })
})

describe('保存后软件被强行结束', () => {
  it.each([
    ['文字刚落盘', 'copy', ['地点.txt'], []],
    ['向量行换好、字词还没换', 'vectors', ['地点.txt'], []],
    ['字词换好、还没记成已更新', 'chunks', ['地点.txt'], []],
    ['字词更新完、检索模型还没回话', 'asking', [], ['渡口开着一家茶馆。']],
  ])('%s，重新打开文字还在，查不出旧内容，再存一次就好', async (_name, moment, stale, found) => {
    const docId = await importMaterial('海岬上有一座灯塔。')
    closeConnection(projectPath)
    const script = path.join(projectPath, 'save.cjs')
    await build({
      stdin: { contents: `
        import fs from 'node:fs'
        import { fillDocumentVectors, readDocumentCopy, saveDocumentCopy } from './electron/knowledge-base.ts'
        import { getConnection } from './electron/vector-store.ts'
        import { activateCanonicalProjectData } from './electron/services/project-data-locator.ts'
        const [, , project, docId, moment, model] = process.argv
        const stop = () => { process.send('reached'); for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000) }
        globalThis.fetch = async () => stop()
        void (async () => {
          activateCanonicalProjectData(project)
          const { contentHash } = await readDocumentCopy(docId, project)
          const rename = fs.renameSync
          fs.renameSync = (from, to) => { rename(from, to); if (moment === 'copy' && String(to).includes('knowledge-copies')) stop() }
          const db = await getConnection(project), open = db.openTable.bind(db)
          db.openTable = async (...args) => {
            const table = await open(...args)
            if (moment === 'vectors' && args[0] === 'chunks') table.mergeInsert = () => stop()
            if (moment === 'chunks' && args[0] === 'documents') table.update = () => stop()
            return table
          }
          await saveDocumentCopy(docId, '渡口开着一家茶馆。', contentHash, project, JSON.parse(model))
          await fillDocumentVectors(docId, project, 'openai', JSON.parse(model))
        })()`, resolveDir: process.cwd(), loader: 'ts' },
      outfile: script, bundle: true, platform: 'node', format: 'cjs', target: 'node22', packages: 'external', logLevel: 'error',
      define: { 'import.meta.url': JSON.stringify(pathToFileURL(path.resolve('electron/knowledge-base.ts')).href) },
    })
    let child: ChildProcess | undefined
    try {
      child = fork(script, [projectPath, docId, moment, JSON.stringify(MODEL)], { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
      const exited = once(child, 'exit')
      await once(child, 'message')
      child.kill('SIGKILL')
      await exited
    } finally { child?.kill('SIGKILL') }

    expect((await readDocumentCopy(docId, projectPath)).content).toBe('渡口开着一家茶馆。')
    expect(await staleNames()).toEqual(stale)
    expect(await byWords('茶馆')).toEqual(found)
    expect(await byWords('灯塔')).toEqual([])
    expect(await byMeaning('夜航照明')).not.toContain('海岬上有一座灯塔。')
    expect((await writingFinds('夜航照明的灯塔')).outcome).toBe('searched')
    expect(await matchedPassages({ projectStorageRoot: getProjectDataRoot(projectPath), query: '灯塔' })).toEqual([])

    await save(docId, '渡口开着一家茶馆。')
    expect(await byWords('茶馆')).toEqual(['渡口开着一家茶馆。'])
    expect(await staleNames()).toEqual([])
    expect((await getDocumentIntegrity(projectPath, docId))?.complete).toBe(true)
  }, 60_000)
})
