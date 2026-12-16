import path from 'node:path'
import type { Connection, Table } from '@lancedb/lancedb'
import { ignoreFailure } from '../../src/shared/ignore-failure'
import type { KnowledgeTidyUpdate } from '../../src/shared/ipc-channels'
import { CANONICAL_PROJECT_DIRECTORY } from '../../src/shared/project-format'
import { projectPathKey } from '../../src/shared/project-session-context'
import { getProjectDataRoot } from './project-data-locator'
import { outsideKnowledgeSourceGate, withKnowledgeSourceGate } from './knowledge-source-gate'

const FRAGMENTS_BEFORE_TIDY = 50
const LOCK_BUDGET_MS = 1_000
const QUIET_MS = 3_000

export interface KnowledgeTables {
  text: readonly string[]
  vectors: readonly string[]
}

type TidyStep = (db: Connection) => Promise<void>

interface TidyJob {
  projectPath: string
  steps: readonly TidyStep[]
  done: number
  shown: boolean
  stopping: boolean
  timer?: NodeJS.Timeout
  settled: Promise<void>
}

const jobs = new Map<string, TidyJob>()
const listeners = new Set<(update: KnowledgeTidyUpdate) => void>()

const mergeFragments = (table: Table) => table.optimize({ cleanupOlderThan: new Date(0) })
const removeOldVersions = (table: Table) => table.optimize({ cleanupOlderThan: new Date() })

async function withTable<T>(db: Connection, name: string, action: (table: Table) => Promise<T>): Promise<T> {
  const table = await db.openTable(name)
  try { return await action(table) } finally { table.close() }
}

function tidySteps({ text, vectors }: KnowledgeTables): TidyStep[] {
  const mergedAt = new Map<string, number>()
  const mergeText: TidyStep = async db => {
    const merges = await Promise.allSettled(text.map(name => withTable(db, name, async table => {
      await mergeFragments(table)
      mergedAt.set(name, await table.version())
    })))
    for (const merge of merges) if (merge.status === 'rejected') throw merge.reason
  }
  return [
    ...(text.length > 0 ? [mergeText] : []),
    ...vectors.map((name): TidyStep => async db => { await withTable(db, name, mergeFragments) }),
    ...text.map((name): TidyStep => db => withTable(db, name, async table => {
      if (await table.version() === mergedAt.get(name)) await removeOldVersions(table)
    })),
    ...vectors.map((name): TidyStep => async db => { await withTable(db, name, removeOldVersions) }),
  ]
}

const countFragments = (db: Connection, name: string) =>
  withTable(db, name, async table => (await table.stats()).fragmentStats.numFragments)

async function tablesToTidy(db: Connection, { text, vectors }: KnowledgeTables): Promise<KnowledgeTables | undefined> {
  const readable: string[] = []
  let most = 0
  for (const name of text) most = Math.max(most, await countFragments(db, name))
  for (const name of vectors) {
    const fragments = await ignoreFailure(`向量表 ${name} 打不开，不整理这一张`, () => countFragments(db, name))
    if (fragments === undefined) continue
    readable.push(name)
    most = Math.max(most, fragments)
  }
  return most >= FRAGMENTS_BEFORE_TIDY ? { text, vectors: readable } : undefined
}

const unfinished = (job: TidyJob) => job.done < job.steps.length && !job.stopping

function announce({ projectPath, steps, done, shown, stopping }: TidyJob): void {
  if (shown) publish({ projectPath, step: done + 1, total: steps.length, stopping })
}

function endJob(job: TidyJob): void {
  clearTimeout(job.timer)
  jobs.delete(projectPathKey(job.projectPath)!)
  if (job.shown) publish({ projectPath: job.projectPath, ended: true })
}

function registerJob(projectPath: string): TidyJob | undefined {
  const key = projectPathKey(projectPath)!
  if (jobs.has(key)) return undefined
  const job: TidyJob = { projectPath, steps: [], done: 0, shown: false, stopping: false, settled: Promise.resolve() }
  jobs.set(key, job)
  return job
}

export async function tidyKnowledgeTables(projectPath: string, connect: () => Promise<Connection>, tablesIn: (names: readonly string[]) => KnowledgeTables): Promise<void> {
  const job = registerJob(projectPath)
  if (job) await startJob(job, connect, tablesIn)
}

export function queueKnowledgeTidy(projectPath: string, projectStorageRoot: string, connect: () => Promise<Connection>, tablesIn: (names: readonly string[]) => KnowledgeTables): void {
  const job = registerJob(projectPath)
  if (!job) return
  job.settled = outsideKnowledgeSourceGate(() => withKnowledgeSourceGate(projectStorageRoot, () => startJob(job, connect, tablesIn)))
}

async function startJob(job: TidyJob, connect: () => Promise<Connection>, tablesIn: (names: readonly string[]) => KnowledgeTables): Promise<void> {
  let continuing = false
  try {
    if (job.stopping) return
    const db = await connect()
    const tables = await tablesToTidy(db, tablesIn(await db.tableNames()))
    if (!tables) return
    job.steps = tidySteps(tables)
    job.timer = setTimeout(() => { job.shown = true; announce(job) }, QUIET_MS)
    const startedAt = performance.now()
    do {
      announce(job)
      await job.steps[job.done](db)
      job.done += 1
    } while (unfinished(job) && performance.now() - startedAt < LOCK_BUDGET_MS)
    continuing = unfinished(job)
    if (continuing) job.settled = outsideKnowledgeSourceGate(() => finishSteps(job, connect))
  } catch (error) {
    console.warn('[AI Novel VectorStore] 资料已保存，整理知识库未完成:', error)
  } finally {
    if (!continuing) endJob(job)
  }
}

async function finishSteps(job: TidyJob, connect: () => Promise<Connection>): Promise<void> {
  try {
    const projectStorageRoot = getProjectDataRoot(job.projectPath)
    while (unfinished(job)) {
      announce(job)
      await withKnowledgeSourceGate(projectStorageRoot, async () => { if (!job.stopping) await job.steps[job.done](await connect()) })
      job.done += 1
    }
  } catch (error) {
    console.warn('[AI Novel VectorStore] 整理知识库中断，下次写入时再整理:', error)
  } finally {
    endJob(job)
  }
}

export function requestKnowledgeTidyStop(projectPath: string): void {
  const job = jobs.get(projectPathKey(projectPath) ?? '')
  if (!job) return
  job.stopping = true
  announce(job)
}

export async function stopKnowledgeTidy(projectPath: string): Promise<void> {
  const projectStorageRoot = path.join(path.resolve(projectPath), CANONICAL_PROJECT_DIRECTORY)
  do {
    requestKnowledgeTidyStop(projectPath)
    await withKnowledgeSourceGate(projectStorageRoot, () => {})
  } while (jobs.has(projectPathKey(projectPath) ?? ''))
}

export async function knowledgeTidySettled(projectPath: string): Promise<void> {
  const job = jobs.get(projectPathKey(projectPath) ?? '')
  let settled: Promise<void> | undefined
  while (job && job.settled !== settled) {
    settled = job.settled
    await settled
  }
}

export function onKnowledgeTidyProgress(listener: (update: KnowledgeTidyUpdate) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function publish(update: KnowledgeTidyUpdate): void {
  for (const listener of listeners) listener(update)
}
