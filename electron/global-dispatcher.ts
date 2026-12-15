export interface Dispatcher {
  dispatch(options: object, handler: object): boolean
}

const globals = globalThis as unknown as Record<symbol, Dispatcher | undefined>
const SLOTS = [Symbol.for('undici.globalDispatcher.2'), Symbol.for('undici.globalDispatcher.1')] as const

const installed = () => SLOTS.map(slot => globals[slot]).find(Boolean)

export function globalDispatcher(): Dispatcher {
  if (!installed()) void new Headers()
  return installed()!
}

export function replaceGlobalDispatcher(next: Dispatcher): () => void {
  const previous = SLOTS.map(slot => globals[slot])
  for (const slot of SLOTS) globals[slot] = next
  return () => SLOTS.forEach((slot, index) => { globals[slot] = previous[index] })
}
