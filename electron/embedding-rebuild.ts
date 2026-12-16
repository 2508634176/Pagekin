import { setTimeout as delay } from 'node:timers/promises'
import { embeddingBatchSize, type EmbeddingModel } from '../src/shared/embedding-options'
import { generateEmbeddings } from './embedding'
import { EmbeddingRequestError } from './services/embedding-response-error'
import type { KnowledgeRebuildJob } from './services/knowledge-rebuild'
import {
  getEmbeddingProbe,
  openEmbeddingRebuild,
  readChunkTexts,
  storeRebuiltVectors,
  tidyForRebuild,
  usableVectors,
  type EmbeddedChunk,
  type EmbeddingRebuildRound,
  type KnownEmbeddingSpace,
} from './vector-store'

const REQUESTS_AT_ONCE = 4
const WRITE_AT_CHUNKS = 500
const WRITE_WITHIN_MS = 5_000
const LIMIT_PAUSE_MS = 15_000
const LONGEST_PAUSE_MS = 60_000
const GIVE_UP_AFTER_MS = 10 * 60_000
const HICCUP_RETRIES = 3

export interface EmbeddingRebuildRequest {
  projectPath: string
  space: KnownEmbeddingSpace
  protocol: 'openai' | 'gemini'
  currentModel: () => EmbeddingModel
}

const backoff = (attempt: number) => 1_000 * 2 ** attempt

function isHiccup(error: unknown): boolean {
  return error instanceof EmbeddingRequestError ? error.status >= 500 : error instanceof TypeError && error.message === 'fetch failed'
}

async function untilAnswered<T>(job: KnowledgeRebuildJob, signal: AbortSignal, request: () => Promise<T>, beforePause: () => Promise<void>): Promise<T> {
  let limits = 0
  let hiccups = 0
  for (;;) {
    signal.throwIfAborted()
    try {
      return await job.ask(request)
    } catch (error) {
      signal.throwIfAborted()
      const limited = error instanceof EmbeddingRequestError && error.refusal === 'EMBEDDING_RATE_LIMITED'
      if (limited && performance.now() - job.lastStoredAt < GIVE_UP_AFTER_MS) {
        await beforePause()
        await job.waitForLimit(Math.min(LONGEST_PAUSE_MS, error.retryAfterMs ?? Math.min(LIMIT_PAUSE_MS, backoff(limits++))), signal)
      } else if (job.stored > 0 && hiccups < HICCUP_RETRIES && isHiccup(error)) {
        await beforePause()
        await delay(backoff(hiccups++), undefined, { signal })
      } else throw error
    }
  }
}

export async function rebuildEmbeddings(request: EmbeddingRebuildRequest, job: KnowledgeRebuildJob): Promise<void> {
  const { projectPath, space, protocol, currentModel } = request
  const embed = async (texts: string[], signal: AbortSignal, beforePause: () => Promise<void>, dimension?: number) => {
    const vectors = await untilAnswered(job, signal, () => {
      const model = currentModel()
      return generateEmbeddings(texts, protocol, model, model.embeddingOptions?.batchSize, undefined, signal)
    }, beforePause)
    return usableVectors(texts, vectors, dimension)
  }

  await tidyForRebuild(projectPath, 'text')
  const probe = await getEmbeddingProbe(projectPath, space)
  if (!probe) return
  job.found(probe.total, probe.missing)
  const [vector] = await embed([probe.chunk.text], job.signal, async () => {})
  const ready: EmbeddedChunk[] = [{ id: probe.chunk.id, vector }]

  let previous: EmbeddingRebuildRound | undefined
  let storedBefore = 0
  for (;;) {
    job.signal.throwIfAborted()
    currentModel()
    const round = await openEmbeddingRebuild(projectPath, space, vector.length)
    if (!round) return
    job.found(round.total, round.missing.length)
    if (round.missing.length === 0) break
    if (previous && madeNoHeadway(previous, round, job.stored - storedBefore)) throw new Error('EMBEDDING_SPACE_VERIFY_FAILED')
    previous = round
    storedBefore = job.stored
    await fillRound(round, ready.splice(0).filter(({ id }) => round.missing.includes(id)))
  }
  if (job.stored > 0) await tidyForRebuild(projectPath, 'vectors')

  async function fillRound(round: EmbeddingRebuildRound, waiting: EmbeddedChunk[]): Promise<void> {
    const failed = new AbortController()
    const fail = (error: unknown) => { failed.abort(error) }
    const signal = AbortSignal.any([job.signal, failed.signal])
    let timer: NodeJS.Timeout | undefined
    let writing = Promise.resolve()
    const write = () => {
      clearTimeout(timer)
      timer = undefined
      const embedded = waiting.splice(0)
      if (embedded.length > 0) writing = writing.then(async () => { job.wrote(await storeRebuiltVectors(projectPath, round.space, embedded)) }).catch(fail)
      return writing
    }

    const embeddedIds = new Set(waiting.map(({ id }) => id))
    const todo = round.missing.filter(id => !embeddedIds.has(id))
    const batchSize = embeddingBatchSize(protocol, currentModel().embeddingOptions?.batchSize)
    let next = 0
    const work = async () => {
      while (next < todo.length) {
        signal.throwIfAborted()
        const chunks = await readChunkTexts(projectPath, todo.slice(next, next += batchSize))
        if (chunks.length === 0) continue
        const vectors = await embed(chunks.map(({ text }) => text), signal, write, round.space.vectorDimension)
        waiting.push(...chunks.map(({ id }, index) => ({ id, vector: vectors[index] })))
        if (waiting.length >= WRITE_AT_CHUNKS) await write()
        else timer ??= setTimeout(() => { void write() }, WRITE_WITHIN_MS)
      }
    }
    await Promise.all(Array.from({ length: REQUESTS_AT_ONCE }, () => work().catch(fail)))
    await write()
    signal.throwIfAborted()
  }
}

function madeNoHeadway(previous: EmbeddingRebuildRound, round: EmbeddingRebuildRound, stored: number): boolean {
  if (round.space.generation !== previous.space.generation) return true
  const before = new Set(previous.missing)
  return stored === 0 && round.missing.some(id => before.has(id))
}
