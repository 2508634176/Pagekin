import { globalDispatcher, type Dispatcher } from '../global-dispatcher'
import { parseModelUrl } from '../../src/shared/model-url'

const waitingUpTo = (silenceMs: number): Dispatcher => ({
  dispatch: (options, handler) => globalDispatcher().dispatch({ ...options, headersTimeout: silenceMs, bodyTimeout: silenceMs }, handler),
})

const NO_LIMIT = 0

export async function modelFetch(url: string, init: RequestInit, silenceMs = NO_LIMIT): Promise<Response> {
  const { username, password } = parseModelUrl(url)
  if (username || password) throw new TypeError('The model URL contains a username or password.')
  return fetch(url, { ...init, dispatcher: waitingUpTo(silenceMs) } as RequestInit)
}
