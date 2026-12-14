import { globalDispatcher, type Dispatcher } from '../global-dispatcher'

const waitingUpTo = (silenceMs: number): Dispatcher => ({
  dispatch: (options, handler) => globalDispatcher().dispatch({ ...options, headersTimeout: silenceMs, bodyTimeout: silenceMs }, handler),
})

const NO_LIMIT = 0

export function modelFetch(url: string, init: RequestInit, silenceMs = NO_LIMIT): Promise<Response> {
  return fetch(url, { ...init, dispatcher: waitingUpTo(silenceMs) } as RequestInit)
}
