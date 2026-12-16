import { globalDispatcher, type Dispatcher } from '../global-dispatcher'
import { MODEL_ENDPOINT_INVALID, parseModelUrl } from '../../src/shared/model-url'

const waitingUpTo = (silenceMs: number): Dispatcher => ({
  dispatch: (options, handler) => globalDispatcher().dispatch({ ...options, headersTimeout: silenceMs, bodyTimeout: silenceMs }, handler),
})

const NO_LIMIT = 0

export async function modelFetch(url: string, init: Omit<RequestInit, 'redirect'>, silenceMs = NO_LIMIT): Promise<Response> {
  const { username, password } = parseModelUrl(url)
  if (username || password) throw new Error(MODEL_ENDPOINT_INVALID)
  return fetch(url, { ...init, redirect: 'error', dispatcher: waitingUpTo(silenceMs) } as RequestInit)
}
