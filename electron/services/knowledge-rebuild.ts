import { setTimeout as delay } from 'node:timers/promises'
import type { AppErrorCode, KnowledgeRebuildProgress, KnowledgeRebuildUpdate } from '../../src/shared/ipc-channels'
import { projectPathKey } from '../../src/shared/project-session-context'

const QUIET_MS = 1_000
const ESTIMATE_AFTER_MS = 15_000

class RebuildStopped extends Error {}

export interface KnowledgeRebuildResult {
  success: boolean
  processed: number
  failed: number
  stopped?: true
  error?: string
  errorCode?: AppErrorCode
}

const jobs = new Map<string, KnowledgeRebuildJob>()
const listeners = new Set<(update: KnowledgeRebuildUpdate) => void>()

export class KnowledgeRebuildJob {
  readonly #cancellation = new AbortController()
  readonly #startedAt = performance.now()
  readonly #quiet: NodeJS.Timeout
  #shown = false
  #done = 0
  #total = 0
  #asking = 0
  #waiting = false
  stored = 0
  lastStoredAt = performance.now()
  result!: Promise<KnowledgeRebuildResult>

  constructor(readonly projectPath: string, readonly modelFingerprint: string) {
    this.#quiet = setTimeout(() => { this.#shown = true; this.#announce() }, QUIET_MS)
  }

  get signal(): AbortSignal { return this.#cancellation.signal }
  get stopped(): boolean { return this.signal.reason instanceof RebuildStopped }
  get missing(): number { return this.#total - this.#done }

  abort(reason: Error = new RebuildStopped()): void { this.#cancellation.abort(reason) }

  found(total: number, missing: number): void {
    this.#total = total
    this.#done = total - missing
    this.#announce()
  }

  wrote(count: number): void {
    this.stored += count
    this.#done += count
    this.lastStoredAt = performance.now()
    this.#announce()
  }

  async ask<T>(request: () => Promise<T>): Promise<T> {
    this.#asking += 1
    try {
      const answer = await request()
      this.#setWaiting(false)
      return answer
    } finally { this.#asking -= 1 }
  }

  async waitForLimit(ms: number, signal: AbortSignal): Promise<void> {
    if (this.#asking === 0) this.#setWaiting(true)
    await delay(ms, undefined, { signal })
  }

  progress(): KnowledgeRebuildProgress | undefined {
    if (!this.#shown) return undefined
    const elapsed = performance.now() - this.#startedAt
    const predictable = !this.#waiting && this.stored > 0 && elapsed >= ESTIMATE_AFTER_MS
    return {
      projectPath: this.projectPath,
      done: this.#done,
      total: this.#total,
      waiting: this.#waiting,
      ...(predictable ? { remainingMs: Math.round(this.missing * elapsed / this.stored) } : {}),
    }
  }

  end(): void {
    clearTimeout(this.#quiet)
    if (this.#shown) publish({ projectPath: this.projectPath, ended: true })
  }

  #setWaiting(waiting: boolean): void {
    if (this.#waiting === waiting) return
    this.#waiting = waiting
    this.#announce()
  }

  #announce(): void {
    const progress = this.progress()
    if (progress) publish(progress)
  }
}

const keyOf = (projectPath: string) => projectPathKey(projectPath) ?? ''

export function runKnowledgeRebuild(
  projectPath: string,
  modelFingerprint: string,
  run: (job: KnowledgeRebuildJob) => Promise<KnowledgeRebuildResult>,
): Promise<KnowledgeRebuildResult> {
  const key = keyOf(projectPath)
  const running = jobs.get(key)
  if (running && !running.signal.aborted && running.modelFingerprint === modelFingerprint) return running.result
  running?.abort(new Error('EMBEDDING_SPACE_CHANGED'))
  const job = new KnowledgeRebuildJob(projectPath, modelFingerprint)
  jobs.set(key, job)
  job.result = (async () => {
    try {
      await running?.result
      return await run(job)
    } finally {
      if (jobs.get(key) === job) jobs.delete(key)
      job.end()
    }
  })()
  return job.result
}

export function knowledgeRebuildProgress(projectPath: string): KnowledgeRebuildProgress | undefined {
  return jobs.get(keyOf(projectPath))?.progress()
}

export async function stopKnowledgeRebuild(projectPath: string): Promise<void> {
  const job = jobs.get(keyOf(projectPath))
  job?.abort()
  await job?.result
}

export function onKnowledgeRebuildProgress(listener: (update: KnowledgeRebuildUpdate) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function publish(update: KnowledgeRebuildUpdate): void {
  for (const listener of listeners) listener(update)
}
