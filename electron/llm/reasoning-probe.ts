import { ignoreFailure } from '../../src/shared/ignore-failure'
import type { ModelProfile } from '../../src/shared/ipc-channels'
import { resolveReasoningRequestFingerprint } from '../../src/shared/openai-compatible-endpoint'
import { isLocalModelEndpoint } from '../../src/shared/provider-presets'
import type {
  ProviderReasoningDirective,
  ReasoningProbeAttempt,
  ReasoningProbeBaseline,
  ReasoningProbeOutcome,
  ReasoningProbeResult,
  VerifiedReasoningMapping,
} from '../../src/shared/reasoning-types'
import { postOpenAIChatCompletion, serializeOpenAIChatRequestBody } from './openai-provider'
import { InBandReasoningStream } from './provider.interface'
import { withoutKeys } from './provider-http-failure'
import { VisibleStreamFilter } from './visible-stream'

const PROBE_MAX_TOKENS = 512
const CLOUD_CALL_TIMEOUT_MS = 25_000
const LOCAL_CALL_TIMEOUT_MS = 45_000
export const REASONING_PROBE_TOTAL_DEADLINE_MS = 90_000
const BASELINE_EARLY_ABORT_CHARS = 1_200
const OFF_EARLY_ABORT_CHARS = 200
const UNOBSERVABLE_TTFT_MS = 8_000
const ERROR_LIMIT = 240

const PROBE_PROMPT = [
  '请检查下面两段小说正文是否存在前后矛盾，仅返回 JSON：{"conflict":true,"reason":"..."}（reason 不超过 40 字）。',
  '',
  '第一段：清晨诊所里，医生刚给林晚的右手打上厚重的石膏，再三叮嘱她一个月内右臂绝不能受力，连端水杯都要换左手。',
  '第二段：傍晚回到家，林晚独自坐在桌前，右手稳稳端起滚烫的茶杯，指尖一松没晃，平静地抿了一口热茶。',
].join('\n')

const PROBE_MESSAGES = [{ role: 'user', content: PROBE_PROMPT }]

interface ProbeCandidate {
  axis: 'off' | 'low'
  effort: 'off' | 'low'
  mapping: VerifiedReasoningMapping
  directive: ProviderReasoningDirective
  wireSummary: string
}

const OFF_CANDIDATES: readonly ProbeCandidate[] = [
  {
    axis: 'off',
    effort: 'off',
    mapping: {
      adapter: 'openai-reasoning-effort',
      supportedEfforts: ['off'],
      providerValues: { off: 'none' },
    },
    directive: { adapter: 'openai-reasoning-effort', reasoningEffort: 'none' },
    wireSummary: 'reasoning_effort=none',
  },
  {
    axis: 'off',
    effort: 'off',
    mapping: {
      adapter: 'openai-thinking-budget',
      supportedEfforts: ['off'],
      providerValues: { off: 0 },
    },
    directive: { adapter: 'openai-thinking-budget', thinkingBudget: 0 },
    wireSummary: 'enable_thinking=false',
  },
  {
    axis: 'off',
    effort: 'off',
    mapping: {
      adapter: 'deepseek-v4-thinking',
      supportedEfforts: ['off'],
      providerValues: { off: 'disabled' },
    },
    directive: { adapter: 'deepseek-v4-thinking', thinking: 'disabled' },
    wireSummary: 'thinking={type:disabled}',
  },
]

const LOW_EFFORT_CANDIDATE: ProbeCandidate = {
  axis: 'low',
  effort: 'low',
  mapping: {
    adapter: 'openai-reasoning-effort',
    supportedEfforts: ['low'],
    providerValues: { low: 'low' },
  },
  directive: { adapter: 'openai-reasoning-effort', reasoningEffort: 'low' },
  wireSummary: 'reasoning_effort=low',
}

const LOW_BUDGET_CANDIDATE: ProbeCandidate = {
  axis: 'low',
  effort: 'low',
  mapping: {
    adapter: 'openai-thinking-budget',
    supportedEfforts: ['low'],
    providerValues: { low: 512 },
  },
  directive: { adapter: 'openai-thinking-budget', thinkingBudget: 512 },
  wireSummary: 'enable_thinking=true; thinking_budget=512',
}

interface ProbeStreamOutcome {
  httpStatus: number | null
  elapsedMs: number
  firstVisibleMs: number | null
  reasoningTokens: number | null
  reasoningChars: number
  visibleText: string
  finishReason: string | null
  sawDone: boolean
  abortedEarly: boolean
  error?: string
}

function sanitizeError(error: unknown, model: ModelProfile): string {
  const raw = error instanceof Error ? error.message : String(error)
  return withoutKeys(raw, model).replace(/\s+/gu, ' ').trim().slice(0, ERROR_LIMIT) || 'PROBE_FAILED'
}

function parseNonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function hasValidConflictJson(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed)
  const candidate = fenced ? fenced[1].trim() : trimmed
  try {
    const parsed: unknown = JSON.parse(candidate)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      && typeof (parsed as Record<string, unknown>).conflict === 'boolean'
  } catch {
    return false
  }
}

function bodyCarriesDirective(body: Record<string, unknown>, directive: ProviderReasoningDirective): boolean {
  if (directive.adapter === 'openai-reasoning-effort') {
    return body.reasoning_effort === directive.reasoningEffort
  }
  if (directive.adapter === 'openai-thinking-budget') {
    return directive.thinkingBudget === 0
      ? body.enable_thinking === false
      : body.enable_thinking === true && body.thinking_budget === directive.thinkingBudget
  }
  if (directive.adapter === 'deepseek-v4-thinking') {
    const thinking = body.thinking
    return typeof thinking === 'object' && thinking !== null
      && (thinking as Record<string, unknown>).type === directive.thinking
  }
  return false
}

async function runProbeCall(
  model: ModelProfile,
  candidate: ProbeCandidate | undefined,
  abortAtReasoningChars: number,
  timeoutMs: number,
  deadlineAt: number,
  callerSignal?: AbortSignal,
): Promise<ProbeStreamOutcome> {
  const startedAt = performance.now()
  const remainingMs = Math.max(0, deadlineAt - Date.now())
  if (remainingMs <= 0 || callerSignal?.aborted) {
    return {
      httpStatus: null,
      elapsedMs: 0,
      firstVisibleMs: null,
      reasoningTokens: null,
      reasoningChars: 0,
      visibleText: '',
      finishReason: null,
      sawDone: false,
      abortedEarly: false,
      error: callerSignal?.aborted ? 'PROBE_CANCELLED' : 'PROBE_TIMEOUT',
    }
  }

  const effectiveTimeoutMs = Math.min(timeoutMs, remainingMs)
  const callController = new AbortController()
  let abortedEarly = false
  let timedOut = false
  const onCallerAbort = () => callController.abort()
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    callController.abort()
  }, effectiveTimeoutMs)

  let httpStatus: number | null = null
  let firstVisibleMs: number | null = null
  let reasoningTokens: number | null = null
  let reasoningChars = 0
  let finishReason: string | null = null
  let sawDone = false
  let streamError: string | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined

  const visible = new VisibleStreamFilter()
  const countReasoning = (chunk: string) => {
    reasoningChars += chunk.length
    if (!abortedEarly && reasoningChars >= abortAtReasoningChars) {
      abortedEarly = true
      callController.abort()
    }
  }
  const inBandReasoning = new InBandReasoningStream(countReasoning)

  const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt))

  try {
    const opts = {
      temperature: undefined,
      maxTokens: PROBE_MAX_TOKENS,
      reasoning: candidate?.directive,
      signal: callController.signal,
    }
    const response = await postOpenAIChatCompletion(
      model,
      PROBE_MESSAGES,
      opts,
      true,
      candidate?.mapping,
      effectiveTimeoutMs,
    )
    httpStatus = response.status

    if (!response.ok) {
      let text = ''
      try { text = await response.text() } catch { text = '' }
      const masked = withoutKeys(text, model).replace(/\s+/gu, ' ').trim().slice(0, ERROR_LIMIT)
      return {
        httpStatus,
        elapsedMs: elapsed(),
        firstVisibleMs: null,
        reasoningTokens: null,
        reasoningChars: 0,
        visibleText: '',
        finishReason: null,
        sawDone: false,
        abortedEarly: false,
        error: masked || `HTTP ${httpStatus}`,
      }
    }

    reader = response.body?.getReader()
    if (!reader) {
      return {
        httpStatus,
        elapsedMs: elapsed(),
        firstVisibleMs: null,
        reasoningTokens: null,
        reasoningChars: 0,
        visibleText: '',
        finishReason: null,
        sawDone: false,
        abortedEarly: false,
        error: 'STREAM_UNREADABLE',
      }
    }

    const decoder = new TextDecoder()
    let lineBuffer = ''
    let dataLines: string[] = []

    const processEvent = (data: string) => {
      if (abortedEarly || sawDone || streamError) return
      const json = data.trim()
      if (!json) return
      if (json === '[DONE]') {
        sawDone = true
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(json)
      } catch {
        streamError = 'STREAM_INVALID'
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        streamError = 'STREAM_INVALID'
        return
      }
      const payload = parsed as Record<string, unknown>
      if (Object.hasOwn(payload, 'error')) {
        const rawErr = payload.error
        const detail = typeof rawErr === 'string'
          ? rawErr
          : rawErr && typeof rawErr === 'object' ? JSON.stringify(rawErr) : 'STREAM_PROVIDER_ERROR'
        streamError = sanitizeError(detail, model)
        return
      }

      const usage = payload.usage
      if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
        const details = (usage as Record<string, unknown>).completion_tokens_details
        if (details && typeof details === 'object' && !Array.isArray(details)) {
          const parsedTokens = parseNonNegativeInt((details as Record<string, unknown>).reasoning_tokens)
          if (parsedTokens !== null) reasoningTokens = parsedTokens
        }
      }

      if (!Array.isArray(payload.choices)) return
      const choice = payload.choices[0]
      if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return
      const choiceRecord = choice as Record<string, unknown>
      if (typeof choiceRecord.finish_reason === 'string') {
        finishReason = choiceRecord.finish_reason
      }
      const delta = choiceRecord.delta
      if (!delta || typeof delta !== 'object' || Array.isArray(delta)) return
      const deltaRecord = delta as Record<string, unknown>
      if (typeof deltaRecord.reasoning_content === 'string' && deltaRecord.reasoning_content.length > 0) {
        countReasoning(deltaRecord.reasoning_content)
      } else if (typeof deltaRecord.reasoning === 'string' && deltaRecord.reasoning.length > 0) {
        countReasoning(deltaRecord.reasoning)
      }
      if (typeof deltaRecord.content === 'string' && deltaRecord.content.length > 0) {
        inBandReasoning.push(deltaRecord.content)
        const emitted = visible.push(deltaRecord.content)
        if (emitted.length > 0 && firstVisibleMs === null) {
          firstVisibleMs = elapsed()
        }
      }
    }

    const processLine = (line: string) => {
      if (line === '') {
        if (dataLines.length > 0) processEvent(dataLines.join('\n'))
        dataLines = []
        return
      }
      if (line.startsWith(':')) return
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      if (field !== 'data') return
      let value = colon === -1 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      dataLines.push(value)
    }

    const processText = (text: string, final = false) => {
      lineBuffer += text
      let consumed = 0
      for (let index = 0; index < lineBuffer.length;) {
        const ch = lineBuffer[index]
        if (ch !== '\r' && ch !== '\n') {
          index += 1
          continue
        }
        if (ch === '\r' && index + 1 === lineBuffer.length && !final) break
        processLine(lineBuffer.slice(consumed, index))
        index += ch === '\r' && lineBuffer[index + 1] === '\n' ? 2 : 1
        consumed = index
        if (abortedEarly || sawDone || streamError) break
      }
      lineBuffer = lineBuffer.slice(consumed)
      if (final && !abortedEarly && !sawDone && !streamError) {
        if (lineBuffer) processLine(lineBuffer)
        lineBuffer = ''
        processLine('')
      }
    }

    while (!abortedEarly && !sawDone && !streamError) {
      const { done, value } = await reader.read()
      if (done) break
      processText(decoder.decode(value, { stream: true }))
    }

    if (!abortedEarly && !sawDone && !streamError) {
      processText(decoder.decode(), true)
    }

    return {
      httpStatus,
      elapsedMs: elapsed(),
      firstVisibleMs,
      reasoningTokens,
      reasoningChars,
      visibleText: visible.text,
      finishReason,
      sawDone,
      abortedEarly,
      ...(streamError ? { error: streamError } : {}),
    }
  } catch (error) {
    if (abortedEarly) {
      return {
        httpStatus,
        elapsedMs: elapsed(),
        firstVisibleMs,
        reasoningTokens,
        reasoningChars,
        visibleText: visible.text,
        finishReason,
        sawDone,
        abortedEarly: true,
      }
    }
    return {
      httpStatus,
      elapsedMs: elapsed(),
      firstVisibleMs,
      reasoningTokens,
      reasoningChars,
      visibleText: visible.text,
      finishReason,
      sawDone,
      abortedEarly: false,
      error: timedOut
        ? 'PROBE_TIMEOUT'
        : callerSignal?.aborted ? 'PROBE_CANCELLED' : sanitizeError(error, model),
    }
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
    if (reader && !callController.signal.aborted) {
      const cancellation = reader.cancel?.()
      if (cancellation) void ignoreFailure('Failed to cancel reasoning probe stream', () => cancellation)
    }
    reader?.releaseLock?.()
  }
}

function classifyOffOutcome(call: ProbeStreamOutcome, baseline: ReasoningProbeBaseline): ReasoningProbeOutcome {
  if (call.httpStatus === 400 || call.httpStatus === 422) return 'rejected'
  if (call.httpStatus !== 200 || call.error) return 'error'
  if (call.abortedEarly || call.reasoningChars > 64 || (call.reasoningTokens !== null && call.reasoningTokens > 16)) {
    return 'silent-ignore'
  }
  const tokenBaseline = baseline.reasoningTokens !== null && baseline.reasoningTokens > 0
  if (tokenBaseline && call.reasoningTokens === null) return 'silent-ignore'
  if (call.finishReason !== 'stop' || !hasValidConflictJson(call.visibleText)) return 'invalid-output'
  return 'passed'
}

function classifyLowOutcome(call: ProbeStreamOutcome, baseline: ReasoningProbeBaseline): ReasoningProbeOutcome {
  if (call.httpStatus === 400 || call.httpStatus === 422) return 'rejected'
  if (call.httpStatus !== 200 || call.error) return 'error'
  if (call.abortedEarly) return 'silent-ignore'
  let reduced = false
  if (baseline.reasoningTokens !== null && baseline.reasoningTokens > 0 && call.reasoningTokens !== null) {
    reduced = call.reasoningTokens < baseline.reasoningTokens * 0.65
      && call.reasoningTokens <= Math.max(128, baseline.reasoningTokens * 0.35)
  } else if (baseline.reasoningTokens === null && call.reasoningTokens !== null) {
    reduced = call.reasoningTokens <= 128
      && baseline.reasoningChars > 0
      && call.reasoningChars < baseline.reasoningChars * 0.65
      && call.reasoningChars <= Math.max(400, baseline.reasoningChars * 0.35)
  } else if (baseline.reasoningChars > 0) {
    reduced = call.reasoningChars < baseline.reasoningChars * 0.65
      && call.reasoningChars <= Math.max(400, baseline.reasoningChars * 0.35)
  }
  if (!reduced) return 'silent-ignore'
  if (call.finishReason !== 'stop' || !hasValidConflictJson(call.visibleText)) return 'invalid-output'
  return 'passed'
}

function toAttempt(candidate: ProbeCandidate, call: ProbeStreamOutcome, outcome: ReasoningProbeOutcome): ReasoningProbeAttempt {
  return {
    axis: candidate.axis,
    adapter: candidate.mapping.adapter,
    effort: candidate.effort,
    wireSummary: candidate.wireSummary,
    httpStatus: call.httpStatus,
    elapsedMs: call.elapsedMs,
    reasoningTokens: call.reasoningTokens,
    reasoningChars: call.reasoningChars,
    visibleChars: call.visibleText.trim().length,
    outcome,
  }
}

function mergeWinningMappings(
  offWinner: ProbeCandidate | null,
  lowWinner: ProbeCandidate | null,
): VerifiedReasoningMapping | null {
  if (offWinner?.mapping.adapter === 'openai-reasoning-effort' && lowWinner?.mapping.adapter === 'openai-reasoning-effort') {
    return {
      adapter: 'openai-reasoning-effort',
      supportedEfforts: ['off', 'low'],
      providerValues: { off: 'none', low: 'low' },
    }
  }
  if (lowWinner?.mapping.adapter === 'openai-reasoning-effort') {
    return lowWinner.mapping
  }
  if (offWinner) {
    return offWinner.mapping
  }
  if (lowWinner) {
    return lowWinner.mapping
  }
  return null
}

export async function probeOpenAIReasoning(
  model: ModelProfile,
  signal?: AbortSignal,
): Promise<ReasoningProbeResult> {
  if (model.protocol !== 'openai' || model.provider === 'novelai') {
    return { status: 'unsupported-protocol', attempts: [] }
  }
  const requestFingerprint = resolveReasoningRequestFingerprint(model)
  if (!requestFingerprint) {
    return { status: 'error', attempts: [], error: 'MODEL_ENDPOINT_INVALID' }
  }

  const canSendCandidate = (candidate: ProbeCandidate) => bodyCarriesDirective(
    serializeOpenAIChatRequestBody(
      model,
      PROBE_MESSAGES,
      { temperature: undefined, maxTokens: PROBE_MAX_TOKENS, reasoning: candidate.directive },
      true,
      'max_tokens',
      candidate.mapping,
    ),
    candidate.directive,
  )

  const callTimeoutMs = isLocalModelEndpoint(model) ? LOCAL_CALL_TIMEOUT_MS : CLOUD_CALL_TIMEOUT_MS
  const deadlineAt = Date.now() + REASONING_PROBE_TOTAL_DEADLINE_MS

  const baselineCall = await runProbeCall(
    model,
    undefined,
    BASELINE_EARLY_ABORT_CHARS,
    callTimeoutMs,
    deadlineAt,
    signal,
  )

  if (baselineCall.httpStatus !== 200 || baselineCall.error) {
    return {
      status: 'error',
      attempts: [],
      error: baselineCall.error ?? `HTTP ${baselineCall.httpStatus ?? 'UNKNOWN'}`,
    }
  }

  const baseline: ReasoningProbeBaseline = {
    reasoningTokens: baselineCall.reasoningTokens,
    reasoningChars: baselineCall.reasoningChars,
    visibleChars: baselineCall.visibleText.trim().length,
    firstVisibleMs: baselineCall.firstVisibleMs,
    elapsedMs: baselineCall.elapsedMs,
    abortedEarly: baselineCall.abortedEarly,
  }

  const noObservedReasoning = !baseline.abortedEarly
    && (baseline.reasoningTokens === null || baseline.reasoningTokens === 0)
    && baseline.reasoningChars === 0
  if (noObservedReasoning) {
    const latency = baseline.firstVisibleMs ?? baseline.elapsedMs
    if (baseline.visibleChars === 0 || baselineCall.finishReason === 'length' || (!baselineCall.sawDone && baselineCall.finishReason === null)) {
      return { status: 'inconclusive', baseline, attempts: [] }
    }
    if (baseline.reasoningTokens === null && latency >= UNOBSERVABLE_TTFT_MS) {
      return { status: 'unobservable', baseline, attempts: [] }
    }
    return { status: 'non-reasoning', baseline, attempts: [] }
  }

  const tinyReasoning = !baseline.abortedEarly
    && (baseline.reasoningTokens ?? 0) < 40
    && baseline.reasoningChars < 120
  if (tinyReasoning) {
    return { status: 'inconclusive', baseline, attempts: [] }
  }

  const attempts: ReasoningProbeAttempt[] = []
  let offWinner: ProbeCandidate | null = null
  let interrupted = false
  let lastCandidateError: string | undefined

  const recordCandidate = async (candidate: ProbeCandidate, abortChars: number): Promise<ReasoningProbeOutcome | null> => {
    if (!canSendCandidate(candidate)) return null
    if (signal?.aborted || Date.now() >= deadlineAt) {
      interrupted = true
      return null
    }
    const call = await runProbeCall(model, candidate, abortChars, callTimeoutMs, deadlineAt, signal)
    const outcome = candidate.axis === 'off' ? classifyOffOutcome(call, baseline) : classifyLowOutcome(call, baseline)
    attempts.push(toAttempt(candidate, call, outcome))
    if (outcome === 'error') {
      lastCandidateError = call.error ?? (call.httpStatus !== null ? `HTTP ${call.httpStatus}` : 'PROBE_FAILED')
      if (call.error === 'PROBE_TIMEOUT' || call.error === 'PROBE_CANCELLED') interrupted = true
    }
    return outcome
  }

  for (const candidate of OFF_CANDIDATES) {
    const outcome = await recordCandidate(candidate, OFF_EARLY_ABORT_CHARS)
    if (outcome === 'passed') {
      offWinner = candidate
      break
    }
    if (interrupted) break
  }

  const lowAbortChars = Math.max(600, Math.floor(baseline.reasoningChars * 0.6))
  let lowWinner: ProbeCandidate | null = null
  if (!interrupted) {
    const outcome = await recordCandidate(LOW_EFFORT_CANDIDATE, lowAbortChars)
    if (outcome === 'passed') lowWinner = LOW_EFFORT_CANDIDATE
  }

  if (!interrupted && !offWinner && !lowWinner) {
    const outcome = await recordCandidate(LOW_BUDGET_CANDIDATE, lowAbortChars)
    if (outcome === 'passed') lowWinner = LOW_BUDGET_CANDIDATE
  }

  const merged = mergeWinningMappings(offWinner, lowWinner)
  if (!merged) {
    if (attempts.length === 0) {
      return { status: interrupted ? 'inconclusive' : 'unsupported-protocol', baseline, attempts }
    }
    if (interrupted) {
      return { status: 'inconclusive', baseline, attempts }
    }
    if (attempts.every(attempt => attempt.outcome === 'error')) {
      return { status: 'error', baseline, attempts, error: lastCandidateError ?? 'PROBE_FAILED' }
    }
    if (attempts.some(attempt => attempt.outcome === 'error')) {
      return { status: 'inconclusive', baseline, attempts }
    }
    return { status: 'uncontrollable', baseline, attempts }
  }

  for (const attempt of attempts) {
    if (attempt.outcome === 'passed') {
      attempt.selected = attempt.adapter === merged.adapter && merged.supportedEfforts.includes(attempt.effort)
    }
  }

  return {
    status: 'probed',
    baseline,
    attempts,
    mapping: merged,
    provenance: {
      source: 'probed',
      probedFor: {
        protocol: model.protocol,
        requestUrl: requestFingerprint,
        modelName: model.modelName.trim(),
      },
      probedAt: new Date().toISOString(),
    },
  }
}
