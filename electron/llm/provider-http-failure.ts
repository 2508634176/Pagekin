import type { LLMFinishReason, ModelProfile, TokenUsage } from '../../src/shared/ipc-channels'
import type { LLMResponse } from './provider.interface'

const SHOWN_BODY_LIMIT = 2_000

type JsonRecord = Record<string, unknown>

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function shown(body: string): string {
  const text = body.trim()
  if (text.length <= SHOWN_BODY_LIMIT) return text
  const cut = SHOWN_BODY_LIMIT - 1
  const end = /[\uD800-\uDBFF]/u.test(text[cut - 1]!) ? cut - 1 : cut
  return `${text.slice(0, end)}…`
}

function parsedJson(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

const KEY_MASK = '***'
const KEY_SHAPES = /sk-[\w-]{20,}|AIza[\w-]{30,}/gu

type Range = readonly [start: number, end: number]

function* shapeRanges(text: string): Generator<Range> {
  for (const match of text.matchAll(KEY_SHAPES)) {
    if (!match[0].startsWith('sk-') || /\d/u.test(match[0])) yield [match.index, match.index + match[0].length]
  }
}

function* literalRanges(text: string, literal: string): Generator<Range> {
  for (let at = text.indexOf(literal); at >= 0; at = text.indexOf(literal, at + 1)) yield [at, at + literal.length]
}

type Credentials = Pick<ModelProfile, 'apiKey' | 'baseUrl'>

const SHORTEST_STANDALONE_SECRET = 8

const SECRET_PARAMETER = /key|token|secret|sig|auth|pass|pwd/iu

function namedForms(name: string, value: string): string[] {
  const inJson = [name, value].map(part => JSON.stringify(part))
  return [`${name}=${value}`, new URLSearchParams([[name, value]]).toString(), [name, value].map(encodeURIComponent).join('='), inJson.join(':'), inJson.join(': ')]
}

function configuredSecrets({ apiKey, baseUrl }: Credentials): string[] {
  const endpoint = URL.canParse(baseUrl.trim()) ? new URL(baseUrl.trim()) : null
  if (!endpoint) return [apiKey]
  const parameters = [...endpoint.searchParams].filter(([name, value]) => value && SECRET_PARAMETER.test(name))
    .flatMap(([name, value]) => value.length < SHORTEST_STANDALONE_SECRET ? namedForms(name, value) : value)
  return [apiKey, endpoint.password, ...parameters]
}

function inUrlPath(key: string): string {
  const url = new URL('http://host')
  url.pathname = key
  return url.pathname.slice(1)
}

function secretForms(secret: string): string[] {
  const key = secret.trim()
  if (!key) return []
  const escaped = JSON.stringify(key).slice(1, -1)
  const inQuery = new URLSearchParams({ key }).toString().slice('key='.length)
  return [...new Set([key, escaped, escaped.replaceAll('/', '\\/'), inUrlPath(key), encodeURIComponent(key), inQuery])].filter(Boolean)
}

function* earliestFirst(streams: Iterator<Range>[]): Generator<Range> {
  const heads = streams.map(stream => stream.next())
  for (;;) {
    let first = -1
    heads.forEach((head, index) => {
      if (!head.done && (first < 0 || head.value[0] < (heads[first].value as Range)[0])) first = index
    })
    if (first < 0) return
    yield heads[first].value as Range
    heads[first] = streams[first].next()
  }
}

function withoutKeys(text: string, model: Credentials): string {
  const ranges = earliestFirst([shapeRanges(text), ...configuredSecrets(model).flatMap(secretForms).map(form => literalRanges(text, form))])
  let shown = ''
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start >= cursor) shown += `${text.slice(cursor, start)}${KEY_MASK}`
    cursor = Math.max(cursor, end)
  }
  return shown + text.slice(cursor)
}

export function shownRequestUrl(requestUrl: string, model: Credentials): string {
  const url = new URL(requestUrl)
  url.username = ''
  url.password = ''
  url.search = ''
  url.hash = ''
  return withoutKeys(url.toString(), model)
}

const httpReply = (status: number, body: string, model: Credentials) => ({ status, body: shown(withoutKeys(body, model)) })

export function requestFailed(status: number, body: string, model: Credentials): LLMResponse {
  return { success: false, content: '', finishReason: 'error', error: 'LLM_REQUEST_FAILED', httpFailure: httpReply(status, body, model) }
}

interface ModelAnswer {
  content: string
  finishReason: LLMFinishReason
  usage: TokenUsage | undefined
  thinking: boolean
}

interface ProviderReply {
  ok: true
  data: JsonRecord
  settle: (answer: ModelAnswer) => LLMResponse
}

export async function readProviderJson(res: Response, model: Credentials): Promise<ProviderReply | { ok: false; failure: LLMResponse }> {
  const body = await res.text()
  if (res.ok && !body.trim()) {
    return { ok: false, failure: { success: false, content: '', finishReason: 'error', error: 'LLM_RESPONSE_EMPTY', httpFailure: httpReply(res.status, body, model) } }
  }
  const data = parsedJson(body)
  const error = isRecord(data) ? data.error : undefined
  const detail = errorDetail(error)
  if (res.ok && isRecord(data) && detail === null) {
    const settle = ({ content, finishReason, usage, thinking }: ModelAnswer): LLMResponse => {
      if (finishReason === 'stop' && content.trim()) return { success: true, content, finishReason, usage }
      const error = finishReason === 'stop' ? 'LLM_RESPONSE_EMPTY' : 'LLM_RESPONSE_INCOMPLETE'
      return { success: false, content, finishReason, thinking, error, usage, httpFailure: httpReply(res.status, body, model) }
    }
    return { ok: true, data, settle }
  }
  const describes = typeof error === 'string' || typeof error === 'object'
  const shownDetail = detail !== null && describes && body.trim().length > SHOWN_BODY_LIMIT ? detail : body
  return { ok: false, failure: requestFailed(res.status, shownDetail, model) }
}

function errorDetail(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (!value) return null
  if (typeof value === 'object' && Object.keys(value).length === 0) return null
  return JSON.stringify(value)
}
