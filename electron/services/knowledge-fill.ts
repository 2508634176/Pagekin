import { projectPathKey } from '../../src/shared/project-session-context'

interface FillQueue {
  cancellation: AbortController
  settled: Promise<void>
}

const queues = new Map<string, FillQueue>()
const keyOf = (projectPath: string) => projectPathKey(projectPath) ?? ''

export function runKnowledgeFill(projectPath: string, fill: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const key = keyOf(projectPath)
  const ahead = queues.get(key)
  const cancellation = ahead && !ahead.cancellation.signal.aborted ? ahead.cancellation : new AbortController()
  const queue: FillQueue = { cancellation, settled: Promise.resolve() }
  queue.settled = (async () => {
    try {
      await ahead?.settled
      if (!cancellation.signal.aborted) await fill(cancellation.signal)
    } catch (error) {
      console.warn('[AI Novel KB] 资料已保存，有几段还没算好向量:', error)
    } finally {
      if (queues.get(key) === queue) queues.delete(key)
    }
  })()
  queues.set(key, queue)
  return queue.settled
}

export function knowledgeFillRunning(projectPath: string): boolean {
  return queues.has(keyOf(projectPath))
}

export async function stopKnowledgeFill(projectPath: string): Promise<void> {
  const queue = queues.get(keyOf(projectPath))
  queue?.cancellation.abort(new Error('KNOWLEDGE_FILL_STOPPED'))
  await queue?.settled
}
