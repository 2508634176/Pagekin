import type { Connection, Table } from '@lancedb/lancedb'
import { ignoreFailure } from '../../src/shared/ignore-failure'
import type { KnowledgeTidyProgress } from '../../src/shared/ipc-channels'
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
  stopping: boolean
  announce: () => void
  settled: Promise<void>
}

const jobs = new Map<string, TidyJob>()
const listeners = new Set<(progress: KnowledgeTidyProgress | null) => void>()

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

export async function tidyKnowledgeTables(projectPath: string, connect: () => Promise<Connection>, tablesIn: (names: readonly string[]) => KnowledgeTables): Promise<void> {
  if (jobs.has(projectPathKey(projectPath)!)) return
  try {
    const db = await connect()
    const tables = await tablesToTidy(db, tablesIn(await db.tableNames()))
    if (!tables) return
    const steps = tidySteps(tables)
    const startedAt = performance.now()
    let done = 0
    do {
      await steps[done](db)
      done += 1
    } while (done < steps.length && performance.now() - startedAt < LOCK_BUDGET_MS)
    if (done < steps.length) continueAfterWrite(projectPath, connect, steps, done)
  } catch (error) {
    console.warn('[AI Novel VectorStore] 资料已保存，整理知识库未完成:', error)
  }
}

function continueAfterWrite(projectPath: string, connect: () => Promise<Connection>, steps: readonly TidyStep[], alreadyDone: number): void {
  const key = projectPathKey(projectPath)!
  const projectStorageRoot = getProjectDataRoot(projectPath)
  let done = alreadyDone
  let shown = false
  const announce = () => { if (shown) publish({ projectPath, step: done + 1, total: steps.length, stopping: job.stopping }) }
  const timer = setTimeout(() => { shown = true; announce() }, QUIET_MS)
  const finishSteps = async () => {
    try {
      while (done < steps.length && !job.stopping) {
        announce()
        await withKnowledgeSourceGate(projectStorageRoot, async () => { if (!job.stopping) await steps[done](await connect()) })
        done += 1
      }
    } catch (error) {
      console.warn('[AI Novel VectorStore] 整理知识库中断，下次写入时再整理:', error)
    } finally {
      clearTimeout(timer)
      jobs.delete(key)
      if (shown) publish(null)
    }
  }
  const job: TidyJob = { stopping: false, announce, settled: Promise.resolve() }
  jobs.set(key, job)
  job.settled = outsideKnowledgeSourceGate(finishSteps)
}

export async function stopKnowledgeTidy(projectPath: string): Promise<void> {
  const job = jobs.get(projectPathKey(projectPath) ?? '')
  if (!job) return
  job.stopping = true
  job.announce()
  await job.settled
}

export async function knowledgeTidySettled(projectPath: string): Promise<void> {
  await jobs.get(projectPathKey(projectPath) ?? '')?.settled
}

export function onKnowledgeTidyProgress(listener: (progress: KnowledgeTidyProgress | null) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function publish(progress: KnowledgeTidyProgress | null): void {
  for (const listener of listeners) listener(progress)
}
