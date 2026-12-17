import { ignoreFailure } from '../../src/shared/ignore-failure'
import { parseProviderContextLength } from '../../src/shared/provider-context-length'

export const PROVIDER_FAILURE_CODES = ['LLM_CONTEXT_LENGTH_EXCEEDED', 'LLM_AUTH_FAILED', 'LLM_REQUEST_FAILED'] as const
export type ProviderFailureCode = typeof PROVIDER_FAILURE_CODES[number]

export const PROVIDER_CONTENT_FILTERED = 'LLM_CONTENT_FILTERED'
const CONTENT_FILTER_CODES: ReadonlySet<unknown> = new Set(['content_filter', 'data_inspection_failed', 'DataInspectionFailed'])
const ZHIPU_SENSITIVE_CONTENT = '1301'

const record = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}

function contentFiltered(body: string): boolean {
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch { return false }
  const reply = record(parsed)
  const error = record(reply.error)
  return [error.code, error.type, reply.code].some(code => CONTENT_FILTER_CODES.has(code))
    || String(error.code) === ZHIPU_SENSITIVE_CONTENT && String(error.message).includes('敏感内容')
}

const NEEDS_KEY_OR_BALANCE = new Set([401, 402, 403])

export async function providerFailureCode(response: Response, options: { signal: AbortSignal; onContextWindow?: (tokens: number) => void }): Promise<ProviderFailureCode | typeof PROVIDER_CONTENT_FILTERED> {
  if (response.status !== 400) {
    const cancellation = response.body?.cancel()
    if (cancellation) void ignoreFailure('Failed to discard provider error response body', () => cancellation)
    return NEEDS_KEY_OR_BALANCE.has(response.status) ? 'LLM_AUTH_FAILED' : 'LLM_REQUEST_FAILED'
  }
  let body = ''
  try { body = await response.text() }
  catch (error) {
    if (options.signal.aborted) throw error
  }
  if (contentFiltered(body)) return PROVIDER_CONTENT_FILTERED
  const { exceeded, windowTokens } = parseProviderContextLength(body)
  if (windowTokens !== null) options.onContextWindow?.(windowTokens)
  return exceeded ? 'LLM_CONTEXT_LENGTH_EXCEEDED' : 'LLM_REQUEST_FAILED'
}
