import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { openCanonicalProjectFixture } from '../../test/helpers/canonical-project-fixture'
import type { KnowledgeRebuildUpdate } from '../../src/shared/ipc-channels'
import { closeProjectDatabase } from '../database'
import { backfillVectors, clearKnowledgeBase, getVectorlessCount, searchKnowledge } from '../knowledge-base'
import { onKnowledgeRebuildProgress, runKnowledgeRebuild, stopKnowledgeRebuild } from '../services/knowledge-rebuild'
import { addChunks, closeConnection, getConnection, getDocumentIntegrity, getEmbeddingSpaces, removeDocument } from '../vector-store'

const pauses = vi.hoisted((): number[] => [])
vi.mock('node:timers/promises', async original => {
  const real = await original<typeof import('node:timers/promises')>()
  return { ...real, setTimeout: (ms: number, value: unknown, options: object) => { pauses.push(ms); return real.setTimeout(ms > 60_000 ? 0 : ms, value, options) } }
})

const OLD = { provider: 'openai', baseUrl: 'https://embedding.example/v1', apiKey: 'old-key', modelName: 'model-old', embeddingOptions: { chunkSize: 500, chunkOverlap: 50, batchSize: 2 } }
const NEW = { ...OLD, apiKey: 'new-key', modelName: 'model-new' }
const OLD_SPACE = { modelFingerprint: 'openai|https://embedding.example/v1|model-old', distanceMetric: 'l2' }
const passage = (index: number) => `第${index}处渡口有一座灯塔。`
const vectorOf = (text: string) => [0, 1, 2, 3].map(axis => Math.fround(Math.cos([...text].reduce((sum, char) => sum + char.codePointAt(0)!, axis * 7))))
const embeddings = (texts: string[]) => JSON.stringify({ data: texts.map((text, index) => ({ index, embedding: vectorOf(text) })) })
const answer = (texts: string[]) => new Response(embeddings(texts), { status: 200 })

type Request = { url: string; model: string; key: string; texts: string[] }
let projectPath = ''
let requests: Request[] = []
let respond: (request: Request, turn: number) => Response | Promise<Response>

const asked = () => requests.flatMap(({ texts }) => texts)
const never = () => new Promise<Response>(() => {})
const rebuild = (model = NEW, configured?: Parameters<typeof backfillVectors>[3]) => backfillVectors(projectPath, 'openai', model, configured)
const spaces = async () => (await getEmbeddingSpaces(projectPath)).spaces.map(({ modelFingerprint, status }) => [modelFingerprint.split('|')[2], status])
const missing = async (model = NEW) => (await getVectorlessCount(projectPath, 'openai', model)).count
const eventually = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 30_000 })
const write = (docId: string, texts: string[]) => addChunks(projectPath, docId, `${docId}.txt`, texts)

async function library(count: number): Promise<void> {
  const texts = Array.from({ length: count }, (_, index) => passage(index))
  expect(await addChunks(projectPath, 'old', 'old.txt', texts, { vectors: texts.map(vectorOf), embeddingSpace: OLD_SPACE })).toMatchObject({ success: true })
}

beforeAll(() => { fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true }) })

beforeEach(() => {
  projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache/kb-rebuild-'))
  openCanonicalProjectFixture(projectPath)
  requests = []
  pauses.length = 0
  respond = ({ texts }) => answer(texts)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
    const { model, input } = JSON.parse(String(init.body)) as { model: string; input: string[] }
    const request = { url, model, key: new Headers(init.headers).get('authorization')!.replace('Bearer ', ''), texts: input }
    requests.push(request)
    const aborted = new Promise<never>((_resolve, reject) => { init.signal?.addEventListener('abort', () => { reject(init.signal!.reason) }) })
    return Promise.race([respond(request, requests.length), aborted])
  }))
})

afterEach(async () => {
  await stopKnowledgeRebuild(projectPath)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  closeProjectDatabase()
  closeConnection(projectPath)
  fs.rmSync(projectPath, { recursive: true, force: true })
})

describe('重建途中断开，已算好的不白做', () => {
  it('途中导入资料，已算好的照样留下，新资料一并补上', async () => {
    await library(12)
    let imported: Promise<unknown> | undefined
    respond = async ({ texts }, turn) => {
      if (turn === 3) {
        imported = write('late', ['新来的茶馆。'])
        await imported
      }
      return answer(texts)
    }

    expect(await rebuild()).toEqual({ success: true, processed: 13, failed: 0 })

    expect(imported).toBeDefined()
    expect(asked().sort()).toEqual([...Array.from({ length: 12 }, (_, index) => passage(index)), '新来的茶馆。'].sort())
    expect(await spaces()).toEqual([['model-old', 'inactive'], ['model-new', 'active']])
  })

  it('服务商中途不给用了，停下说明；再点一次只补剩下的', async () => {
    await library(20)
    respond = ({ texts }, turn) => turn <= 4 ? answer(texts) : new Response('{"message":"insufficient balance"}', { status: 403 })

    const stopped = await rebuild()
    expect(stopped).toMatchObject({ success: false, error: 'EMBEDDING_NO_BALANCE' })
    expect(stopped.processed).toBeGreaterThanOrEqual(5)
    expect(stopped.failed).toBe(20 - stopped.processed)
    expect(await missing()).toBe(stopped.failed)

    requests = []
    respond = ({ texts }) => answer(texts)
    expect(await rebuild()).toEqual({ success: true, processed: stopped.failed, failed: 0 })
    expect(asked()).toHaveLength(stopped.failed)
  })

  it.each([
    ['软件被强行结束', '', "process.send('stored')"],
    ['点停止后立刻关软件', ", stopKnowledgeRebuild", "{ void stopKnowledgeRebuild(process.argv[2]); process.exit() }"],
  ])('%s，重新打开后只补没存下的', async (_name, imported, onStored) => {
    const count = 40
    await library(count)
    closeConnection(projectPath)
    const received: string[][] = []
    const server = http.createServer((request, response) => {
      let body = ''
      request.on('data', part => { body += part }).on('end', () => {
        const { input } = JSON.parse(body) as { input: string[] }
        received.push(input)
        if (received.length <= 8) response.end(embeddings(input))
      })
    })
    let child: ChildProcess | undefined
    try {
      await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
      const model = { ...NEW, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }
      const script = path.join(projectPath, 'rebuild.cjs')
      await build({
        stdin: { contents: `import { backfillVectors } from './electron/knowledge-base.ts'\nimport { activateCanonicalProjectData } from './electron/services/project-data-locator.ts'\nimport { onKnowledgeRebuildProgress${imported} } from './electron/services/knowledge-rebuild.ts'\nonKnowledgeRebuildProgress(update => { if (update.done > 0) ${onStored} })\nactivateCanonicalProjectData(process.argv[2])\nvoid backfillVectors(process.argv[2], 'openai', JSON.parse(process.argv[3]))`, resolveDir: process.cwd(), loader: 'ts' },
        outfile: script, bundle: true, platform: 'node', format: 'cjs', target: 'node22', packages: 'external', logLevel: 'error',
        define: { 'import.meta.url': JSON.stringify(pathToFileURL(path.resolve('electron/knowledge-base.ts')).href) },
      })
      child = fork(script, [projectPath, JSON.stringify(model)], { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
      const exited = once(child, 'exit')
      child.once('message', () => { child!.kill('SIGKILL') })
      await exited

      const left = await missing(model)
      expect(left).toBeLessThan(count)
      expect(await spaces()).toEqual([['model-old', 'active'], ['model-new', 'building']])
      expect(await rebuild(model)).toEqual({ success: true, processed: left, failed: 0 })
      expect(asked()).toHaveLength(left)
      expect(await missing(model)).toBe(0)
    } finally {
      child?.kill('SIGKILL')
      server.closeAllConnections()
      server.close()
    }
  }, 90_000)

  const registryFile = () => path.join(projectPath, '.ai-novel', 'embedding-spaces.json')
  const addUnborn = (...tables: Array<[generation: number, tableName: string]>) => {
    const registry = JSON.parse(fs.readFileSync(registryFile(), 'utf8'))
    const unborn = tables.map(([generation, tableName]) => ({ ...registry.spaces[0], modelFingerprint: 'openai|https://embedding.example/v1|model-new', generation, tableName, status: 'building' }))
    fs.writeFileSync(registryFile(), JSON.stringify({ ...registry, spaces: [...registry.spaces, ...unborn] }))
  }
  const halfMadeTable = () => {
    addUnborn([2, 'chunks__space_2'])
    const directory = path.join(projectPath, '.ai-novel', 'lancedb', 'chunks__space_2.lance')
    fs.mkdirSync(path.join(directory, '_versions'), { recursive: true })
    return directory
  }

  it('建表途中被结束，留下的空目录不挡住下一次', async () => {
    await library(2)
    const directory = halfMadeTable()

    expect(await missing()).toBe(2)
    expect(fs.existsSync(directory)).toBe(false)
    expect(await rebuild()).toEqual({ success: true, processed: 2, failed: 0 })
  })

  it('建表途中被结束，重新打开后第一次就能删掉资料', async () => {
    await library(2)
    halfMadeTable()

    expect(await removeDocument(projectPath, 'old')).toBe(true)
  })

  it('建表途中被结束，重新打开后仍能核对资料是否完整', async () => {
    await library(2)
    halfMadeTable()

    expect(await getDocumentIntegrity(projectPath, 'old')).toMatchObject({ complete: true })
  })

  it('清单里的表名不是本软件起的，或还有别的登记在用，只去掉登记，不动磁盘', async () => {
    await library(2)
    const { spaces: [{ generation, tableName }] } = await getEmbeddingSpaces(projectPath)
    const lancedb = path.join(projectPath, '.ai-novel', 'lancedb')
    const strangers = ['稿件备份', '../稿件备份', 'chunks__space_7/../../稿件备份']
    const kept = [...strangers.map(name => path.join(lancedb, `${name}.lance`, '原稿.txt')), path.join(lancedb, `${tableName}.lance`, '原稿.txt')]
    for (const file of kept) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, '第一章')
    }
    fs.rmSync(path.join(lancedb, `${tableName}.lance`, '_versions'), { recursive: true })
    closeConnection(projectPath)
    addUnborn(...strangers.map((name, index): [number, string] => [index + 7, name]), [generation, tableName])

    expect(await spaces()).toEqual([['model-old', 'active']])
    for (const file of kept) expect(fs.readFileSync(file, 'utf8')).toBe('第一章')
  })
})

describe('清单里没建完的登记指着别人的表', () => {
  it.each([
    ['换成新模型', NEW, 3],
    ['只检查正在用的', OLD, 0],
  ])('%s，正文和正在用的索引一段不少', async (_name, model, processed) => {
    await library(3)
    const [{ generation, tableName, ...active }] = (await getEmbeddingSpaces(projectPath)).spaces
    const file = path.join(projectPath, '.ai-novel', 'embedding-spaces.json')
    const strays = ['chunks', tableName].flatMap((name, index) => ['model-new', 'model-old'].map((modelName, offset) => (
      { ...active, modelFingerprint: `openai|https://embedding.example/v1|${modelName}`, generation: 5 + index * 2 + offset, tableName: name, status: 'building' })))
    fs.writeFileSync(file, JSON.stringify({ version: 1, activeGeneration: generation, spaces: [{ generation, tableName, ...active }, ...strays] }))
    const rows = async (name: string) => (await (await getConnection(projectPath)).openTable(name)).countRows()

    expect(await rebuild(model)).toEqual({ success: true, processed, failed: 0 })

    expect([await rows('chunks'), await rows(tableName)]).toEqual([3, 3])
    expect((await getEmbeddingSpaces(projectPath)).spaces.filter(({ status }) => status === 'building')).toEqual([])
    expect(await missing(model)).toBe(0)
  })
})

describe('撞上限额', () => {
  const limited = (headers = {}) => new Response('{"message":"TPM limit reached"}', { status: 429, headers })

  it('等一会儿自动接着做，不报失败，等待时告诉作者在等', async () => {
    await library(6)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const seen: KnowledgeRebuildUpdate[] = []
    const off = onKnowledgeRebuildProgress(update => { seen.push(update) })
    respond = ({ texts }, turn) => turn === 1 ? answer(texts) : turn <= 10 ? limited({ 'retry-after': '1' }) : answer(texts)

    const running = rebuild()
    const ticking = setInterval(() => { vi.advanceTimersByTime(500) }, 10)
    try {
      expect(await running).toEqual({ success: true, processed: 6, failed: 0 })
    } finally {
      clearInterval(ticking)
      off()
    }

    expect(seen).toContainEqual({ projectPath, done: 1, total: 6, waiting: true })
    expect(seen.at(-2)).toMatchObject({ done: 6, total: 6, waiting: false })
    expect(seen.at(-1)).toEqual({ projectPath, ended: true })
  })

  it('最后一批先做完、其余还在等限额时，仍告诉作者在等', async () => {
    await library(8)
    const seen: KnowledgeRebuildUpdate[] = []
    const off = onKnowledgeRebuildProgress(update => { seen.push(update) })
    let finishLast!: () => void
    const others = new Promise<void>(resolve => { finishLast = resolve })
    let refused = 0
    respond = async ({ texts }, turn) => {
      if (turn === 1) return answer(texts)
      if (turn === 2) { await others; return answer(texts) }
      if (++refused === 3) setTimeout(finishLast, 1_500)
      return limited({ 'retry-after': '60' })
    }

    const running = rebuild()
    try {
      await eventually(() => { expect(seen.at(-1)).toMatchObject({ done: 3, total: 8, waiting: true }) })
    } finally { off() }
    await stopKnowledgeRebuild(projectPath)
    await running
  })

  it('等限额时点停止，立刻停下，已算好的留着', async () => {
    await library(6)
    respond = ({ texts }, turn) => turn === 1 ? answer(texts) : limited({ 'retry-after': '60' })
    const running = rebuild()
    await eventually(async () => { expect(await missing()).toBe(5) })

    await stopKnowledgeRebuild(projectPath)

    expect(await running).toEqual({ success: true, stopped: true, processed: 1, failed: 5 })
  })

  it('服务说要等两分钟，就等满两分钟再问', async () => {
    await library(3)
    respond = ({ texts }, turn) => turn === 2 ? limited({ 'retry-after': '120' }) : answer(texts)

    expect(await rebuild()).toEqual({ success: true, processed: 3, failed: 0 })
    expect(pauses).toEqual([120_000])
  })

  it('服务说要等的时间超过 10 分钟，立刻停下说明，不再去问', async () => {
    await library(3)
    respond = ({ texts }, turn) => turn === 1 ? answer(texts) : limited({ 'retry-after': '3600' })

    expect(await rebuild()).toMatchObject({ success: false, processed: 1, failed: 2, error: 'EMBEDDING_RATE_LIMITED' })
    expect(requests).toHaveLength(2)
  })

  it('服务说免费模型只能在 OpenCode 里用，等也没用，立刻停下说明', async () => {
    await library(3)
    const refusal = '{"error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going."}}'
    respond = () => new Response(refusal, { status: 429, headers: { 'retry-after': '1' } })

    expect(await rebuild()).toMatchObject({ success: false, processed: 0, error: 'EMBEDDING_FREE_MODEL_OPENCODE_ONLY' })
    expect(pauses).toEqual([])
  })

  it('等了 10 分钟一段都没进，就停下说明', async () => {
    await library(4)
    const now = performance.now.bind(performance)
    let skipped = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now() + skipped)
    respond = ({ texts }, turn) => {
      if (turn === 1) return answer(texts)
      if (turn > 5) skipped = 11 * 60_000
      return limited()
    }

    expect(await rebuild()).toMatchObject({ success: false, processed: 1, failed: 3, error: 'EMBEDDING_RATE_LIMITED' })
  })
})

describe('停止与继续', () => {
  async function stoppedHalfway(prepare = async () => {}): Promise<number> {
    await library(12)
    await prepare()
    const count = await missing()
    respond = ({ texts }, turn) => turn <= 3 ? answer(texts) : never()
    const running = rebuild()
    await eventually(() => { expect(requests).toHaveLength(7) })
    await stopKnowledgeRebuild(projectPath)
    const result = await running
    expect(result).toMatchObject({ success: true, stopped: true, processed: 5, failed: count - 5 })
    requests = []
    respond = ({ texts }) => answer(texts)
    return result.failed
  }

  it('停下后没建完的索引不参与查询，原来的索引照用，能看出可以继续', async () => {
    await stoppedHalfway()

    expect(await spaces()).toEqual([['model-old', 'active'], ['model-new', 'building']])
    expect((await searchKnowledge('灯塔', projectPath, 'openai', OLD, 3)).some(({ score }) => score > 0.5)).toBe(true)
    expect((await searchKnowledge('灯塔', projectPath, 'openai', NEW, 3)).every(({ score }) => score === 0.5)).toBe(true)
    expect(await getVectorlessCount(projectPath, 'openai', NEW)).toEqual({ count: 7, resumable: true })
  })

  it('继续时只补剩下的，补齐才切换', async () => {
    const left = await stoppedHalfway()

    expect(await rebuild()).toEqual({ success: true, processed: left, failed: 0 })
    expect(asked()).toHaveLength(left)
    expect(await spaces()).toEqual([['model-old', 'inactive'], ['model-new', 'active']])
  })

  it('换回原来的模型检查一次，停下的那份照样留着，再换过去只补剩下的', async () => {
    const left = await stoppedHalfway()

    expect(await rebuild(OLD)).toEqual({ success: true, processed: 0, failed: 0 })
    expect(await spaces()).toEqual([['model-old', 'active'], ['model-new', 'building']])
    requests = []
    expect(await rebuild()).toEqual({ success: true, processed: left, failed: 0 })
    expect(asked()).toHaveLength(left)
  })

  it('用着的索引补到一半停下，资料仍算完整', async () => {
    await library(2)
    await write('plain', Array.from({ length: 12 }, (_, index) => passage(index + 20)))
    respond = ({ texts }, turn) => turn <= 3 ? answer(texts) : never()
    const running = rebuild(OLD)
    await eventually(() => { expect(requests).toHaveLength(7) })
    await stopKnowledgeRebuild(projectPath)
    expect(await running).toMatchObject({ stopped: true, processed: 5 })

    const integrity = await getDocumentIntegrity(projectPath, 'plain')
    expect(integrity?.embeddingGenerations).toMatchObject([{ status: 'active', chunkCount: 5, complete: true }])
    expect(integrity?.complete).toBe(true)
  })

  it('停下期间删掉一份、改掉一份资料，继续时只补现在还在的段', async () => {
    await stoppedHalfway(async () => {
      await write('removed', ['要删掉的茶馆。'])
      await write('edited', ['要换掉的铁匠铺。'])
    })
    expect(await removeDocument(projectPath, 'removed')).toBe(true)
    expect(await removeDocument(projectPath, 'edited')).toBe(true)
    await write('edited', ['换成了药铺。'])

    expect(await rebuild()).toMatchObject({ success: true, failed: 0 })
    expect(asked()).toContain('换成了药铺。')
    expect(asked()).not.toContain('要删掉的茶馆。')
    const { spaces: all, activeGeneration } = await getEmbeddingSpaces(projectPath)
    const table = await (await getConnection(projectPath)).openTable(all.find(({ generation }) => generation === activeGeneration)!.tableName)
    expect((await table.query().select(['text']).toArray()).map(({ text }) => text as string).sort())
      .toEqual([...Array.from({ length: 12 }, (_, index) => passage(index)), '换成了药铺。'].sort())
    table.close()
  })

  it('途中删掉一份资料，还没发出的段不再发给服务商', async () => {
    await library(8)
    const removed = Array.from({ length: 40 }, (_, index) => `删掉的第${index}段写着旧账。`)
    expect(await write('removed', removed)).toMatchObject({ success: true })
    let sentBefore: number | undefined
    respond = async ({ texts }, turn) => {
      if (turn === 5) {
        await removeDocument(projectPath, 'removed')
        sentBefore = asked().length
      }
      while (turn > 1 && sentBefore === undefined) await new Promise(resolve => setTimeout(resolve, 5))
      return answer(texts)
    }

    expect(await rebuild()).toMatchObject({ success: true, failed: 0 })
    expect(asked().slice(sentBefore).filter(text => removed.includes(text))).toEqual([])
  })

  it('已退回字词检索、还没有索引的旧库，同样能停、能接着做', async () => {
    await write('plain', Array.from({ length: 8 }, (_, index) => passage(index)))
    respond = ({ texts }, turn) => turn <= 2 ? answer(texts) : never()
    const running = rebuild()
    await eventually(() => { expect(requests.length).toBeGreaterThanOrEqual(5) })
    await stopKnowledgeRebuild(projectPath)
    const { processed, failed } = await running
    expect(processed).toBeGreaterThan(0)

    requests = []
    respond = ({ texts }) => answer(texts)
    expect(await rebuild()).toEqual({ success: true, processed: failed, failed: 0 })
    expect(asked()).toHaveLength(failed)
    expect(await spaces()).toEqual([['model-new', 'active']])
  })

  it('同一个模型再点一次，并进正在跑的那次，不多花一次', async () => {
    await library(6)
    const [first, second] = await Promise.all([rebuild(), rebuild()])

    expect(second).toEqual(first)
    expect(asked()).toHaveLength(6)
  })

  it('换了模型重来，旧的停完之后才显示新的进度', async () => {
    const seen: KnowledgeRebuildUpdate[] = []
    const off = onKnowledgeRebuildProgress(update => { seen.push(update) })
    const done = { success: true, processed: 0, failed: 0 }
    let finishOld!: () => void
    const oldWork = new Promise<void>(resolve => { finishOld = resolve })
    const work = async (job: { found: (total: number, missing: number) => void }, until: Promise<void>) => { job.found(9, 9); await until; return done }
    try {
      const old = runKnowledgeRebuild(projectPath, 'old', job => work(job, oldWork))
      await eventually(() => { expect(seen).toHaveLength(1) })
      const next = runKnowledgeRebuild(projectPath, 'new', job => work(job, new Promise(resolve => { setTimeout(resolve, 1_500) })))
      await new Promise(resolve => setTimeout(resolve, 1_300))
      finishOld()
      await Promise.all([old, next])
    } finally { off() }

    const progress = { projectPath, done: 0, total: 9, waiting: false }
    expect(seen).toEqual([progress, { projectPath, ended: true }, progress, { projectPath, ended: true }])
  })

  it('停完再换另一部作品，已算好的一段不丢，两部都能照常读写，回来只补剩下的', async () => {
    await library(12)
    respond = ({ texts }, turn) => turn <= 3 ? answer(texts) : never()
    const running = rebuild()
    await eventually(() => { expect(requests).toHaveLength(7) })
    const other = fs.mkdtempSync(path.resolve('.runtime/.cache/kb-rebuild-'))
    try {
      await stopKnowledgeRebuild(projectPath)
      closeProjectDatabase()
      openCanonicalProjectFixture(other)
      expect(await addChunks(other, 'other', '另一部.txt', ['另一部作品的资料。'])).toMatchObject({ success: true })
      expect(await running).toEqual({ success: true, stopped: true, processed: 5, failed: 7 })
      expect((await getEmbeddingSpaces(other)).spaces).toEqual([])
      closeProjectDatabase()
      openCanonicalProjectFixture(projectPath)
      respond = ({ texts }) => answer(texts)
      requests = []
      expect(await rebuild()).toEqual({ success: true, processed: 7, failed: 0 })
      expect(asked()).toHaveLength(7)
      expect(await missing()).toBe(0)
    } finally {
      closeProjectDatabase()
      closeConnection(other)
      fs.rmSync(other, { recursive: true, force: true })
    }
  })

  it('清空知识库时先停下，之后不再写入', async () => {
    await library(6)
    respond = ({ texts }, turn) => turn === 1 ? answer(texts) : never()
    const running = rebuild()
    await eventually(() => { expect(requests.length).toBeGreaterThan(1) })

    expect(await clearKnowledgeBase(projectPath)).toBe(true)
    expect(await running).toMatchObject({ success: true, stopped: true })
    expect(await getEmbeddingSpaces(projectPath)).toMatchObject({ activeGeneration: null, spaces: [] })
  })
})

describe('途中又换了检索模型', () => {
  const OTHER = { ...OLD, baseUrl: 'https://other.example/v1', apiKey: 'other-key', modelName: 'model-other' }

  it('不再向旧地址发请求，不切换，凭据只发给各自的服务商', async () => {
    await library(20)
    let current = NEW
    respond = ({ texts }, turn) => {
      if (turn === 3) current = OTHER
      return answer(texts)
    }

    expect(await rebuild(NEW, () => ({ protocol: 'openai', model: current }))).toMatchObject({ success: false, error: 'EMBEDDING_SPACE_CHANGED' })
    const sentToOld = requests.length
    expect(sentToOld).toBeLessThan(11)
    expect(await spaces()).toEqual([['model-old', 'active'], ['model-new', 'building']])

    expect(await rebuild(OTHER)).toMatchObject({ success: true, processed: 20 })
    expect(new Set(requests.map(({ url, key }) => `${new URL(url).host} ${key}`))).toEqual(new Set(['embedding.example new-key', 'other.example other-key']))
    expect(requests.filter(({ model }) => model === 'model-new')).toHaveLength(sentToOld)
    expect(await spaces()).toEqual([['model-old', 'inactive'], ['model-other', 'active']])
  })

  it('调小每批段数后又换了地址，拆开的后半批也不再发给旧地址', async () => {
    await library(20)
    let current = NEW
    let sentToOld: number | undefined
    respond = ({ texts }, turn) => {
      if (turn === 2) current = { ...NEW, embeddingOptions: { ...NEW.embeddingOptions, batchSize: 1 } }
      if (turn === 5) { current = OTHER; sentToOld = requests.length }
      return answer(texts)
    }

    expect(await rebuild(NEW, () => ({ protocol: 'openai', model: current }))).toMatchObject({ success: false, error: 'EMBEDDING_SPACE_CHANGED' })
    expect(requests).toHaveLength(sentToOld!)
  })

  it('同一个模型换了 Key，后面的请求用新 Key', async () => {
    await library(20)
    let apiKey = 'new-key'
    respond = ({ texts }, turn) => {
      if (turn === 2) apiKey = 'renewed-key'
      return answer(texts)
    }

    expect(await rebuild(NEW, () => ({ protocol: 'openai', model: { ...NEW, apiKey } }))).toMatchObject({ success: true, processed: 20 })
    expect(requests[0].key).toBe('new-key')
    expect(requests.at(-1)!.key).toBe('renewed-key')
  })
})

it('短暂断线自动重试，一开始就连不上则立刻说明', async () => {
  await library(6)
  respond = () => { throw new TypeError('fetch failed') }
  expect(await rebuild()).toMatchObject({ success: false, processed: 0, failed: 6, error: 'EMBEDDING_CONNECTION_FAILED' })
  expect(requests).toHaveLength(1)

  requests = []
  respond = ({ texts }, turn) => {
    if (turn === 1) return answer(texts)
    if (turn <= 4) return new Response('{"message":"TPM limit reached"}', { status: 429 })
    if (turn === 5) throw new TypeError('fetch failed')
    return answer(texts)
  }
  expect(await rebuild()).toEqual({ success: true, processed: 6, failed: 0 })
})

it('第一次请求就被拒，不给很早的旧库补写清单', async () => {
  const db = await getConnection(projectPath)
  await db.createTable('chunks', [{ id: 'legacy', docId: 'legacy', fileName: 'legacy.txt', text: passage(0), vector: vectorOf(passage(0)), chunkIndex: 0, totalChunks: 1, importedAt: '2026-01-01T00:00:00.000Z' }])
  respond = () => new Response('{"message":"invalid api key"}', { status: 401 })

  expect(await rebuild()).toMatchObject({ success: false, error: 'EMBEDDING_KEY_REJECTED' })
  expect(fs.existsSync(path.join(projectPath, '.ai-novel', 'embedding-spaces.json'))).toBe(false)
})

it('满 15 秒并存下几段之后才给剩余时间', async () => {
  await library(6)
  const now = performance.now.bind(performance)
  let skipped = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now() + skipped)
  const seen: KnowledgeRebuildUpdate[] = []
  const off = onKnowledgeRebuildProgress(update => { seen.push(update) })
  respond = async ({ texts }, turn) => {
    if (turn === 1) await new Promise(resolve => { setTimeout(resolve, 1_100) })
    if (turn === 2) return new Response('{"message":"TPM limit reached"}', { status: 429, headers: { 'retry-after': '1' } })
    if (turn === 4) skipped = 30_000
    return answer(texts)
  }
  await rebuild()
  off()

  const shown = seen.filter(update => 'done' in update)
  expect(shown[0]).not.toHaveProperty('remainingMs')
  expect(shown.at(-1)).toMatchObject({ done: 6, remainingMs: 0 })
})
