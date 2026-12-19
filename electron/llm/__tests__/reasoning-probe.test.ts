import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { probeOpenAIReasoning } from '../reasoning-probe'
import { resolveReasoningRequestFingerprint } from '../../../src/shared/openai-compatible-endpoint'
import type { ModelProfile } from '../../../src/shared/ipc-channels'

const SECRET_KEY = 'sk-probe-secret-1234567890abcdef'

function makeModel(baseUrl: string, overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: 'probe-model',
    name: 'Probe Model',
    provider: 'custom',
    protocol: 'openai',
    modelName: 'test-reasoning-model',
    apiKey: SECRET_KEY,
    baseUrl,
    temperature: 0.7,
    maxTokens: 4096,
    purposes: ['generation'],
    ...overrides,
  }
}

function sseChunks(
  res: http.ServerResponse,
  events: Array<Record<string, unknown>>,
  delayMs = 0,
): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  return new Promise((resolve) => {
    let idx = 0
    const send = () => {
      if (res.writableEnded || res.destroyed) {
        resolve()
        return
      }
      if (idx >= events.length) {
        res.write('data: [DONE]\n\n')
        res.end()
        resolve()
        return
      }
      res.write(`data: ${JSON.stringify(events[idx++])}\n\n`)
      if (delayMs > 0) setTimeout(send, delayMs)
      else queueMicrotask(send)
    }
    send()
  })
}

const VALID_JSON = '{"conflict":true,"reason":"右手骨折却端起茶杯"}'

function normalEvents(options: {
  reasoning?: string
  reasoningTokens?: number
  content?: string
  chunkCount?: number
}) {
  const events: Array<Record<string, unknown>> = []
  if (options.reasoning) {
    const count = options.chunkCount ?? 1
    const size = Math.ceil(options.reasoning.length / count)
    for (let i = 0; i < count; i += 1) {
      const piece = options.reasoning.slice(i * size, (i + 1) * size)
      if (piece) events.push({ choices: [{ delta: { reasoning_content: piece } }] })
    }
  }
  events.push({ choices: [{ delta: { content: options.content ?? VALID_JSON }, finish_reason: 'stop' }] })
  if (options.reasoningTokens !== undefined) {
    events.push({
      choices: [],
      usage: {
        prompt_tokens: 100,
        completion_tokens: options.reasoningTokens + 20,
        total_tokens: 120 + options.reasoningTokens,
        completion_tokens_details: { reasoning_tokens: options.reasoningTokens },
      },
    })
  }
  return events
}

const servers: http.Server[] = []

async function startServer(
  handler: (body: Record<string, unknown>, req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>,
): Promise<string> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      let body: Record<string, unknown> = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { body = {} }
      void handler(body, req, res)
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as AddressInfo
  return `http://127.0.0.1:${port}/v1`
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
})

describe('probeOpenAIReasoning', () => {
  it('returns unsupported-protocol for non-openai protocols without fetching', async () => {
    const result = await probeOpenAIReasoning(makeModel('http://127.0.0.1:1', { protocol: 'gemini' }))
    expect(result).toEqual({ status: 'unsupported-protocol', attempts: [] })
  })

  it('returns inconclusive when baseline emits visible text without [DONE] or finish_reason', async () => {
    const baseUrl = await startServer((_body, _req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: VALID_JSON } }] })}\n\n`)
      res.end()
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('inconclusive')
    expect(result.attempts).toEqual([])
  })

  it('returns inconclusive for truncated baseline stream even when TTFT exceeds unobservable threshold', async () => {
    const baseUrl = await startServer((_body, _req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: VALID_JSON } }] })}\n\n`)
      res.end()
    })
    let calls = 0
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
      calls += 1
      return calls === 1 ? 0 : 8_500
    })
    try {
      const result = await probeOpenAIReasoning(makeModel(baseUrl))
      expect(result.status).toBe('inconclusive')
      expect(result.baseline?.reasoningTokens).toBeNull()
      expect(result.baseline?.firstVisibleMs).toBeGreaterThanOrEqual(8_000)
      expect(result.attempts).toEqual([])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('returns inconclusive when baseline finishes with length and no observed reasoning', async () => {
    const baseUrl = await startServer(async (_body, _req, res) => {
      await sseChunks(res, [
        { choices: [{ delta: { content: VALID_JSON }, finish_reason: 'length' }] },
      ])
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('inconclusive')
    expect(result.attempts).toEqual([])
  })

  it('classifies a non-reasoning model without running axis probes', async () => {
    const seen: Record<string, unknown>[] = []
    const baseUrl = await startServer(async (body, _req, res) => {
      seen.push(body)
      await sseChunks(res, normalEvents({ reasoningTokens: 0 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('non-reasoning')
    expect(result.attempts).toEqual([])
    expect(seen).toHaveLength(1)
  })

  it('detects silent-ignore on off candidates and wins low via reasoning_effort=low', async () => {
    const seen: Record<string, unknown>[] = []
    const baseUrl = await startServer(async (body, _req, res) => {
      seen.push(body)
      if (body.reasoning_effort === 'low') {
        await sseChunks(res, normalEvents({ reasoning: '想'.repeat(80), reasoningTokens: 90 }))
        return
      }
      await sseChunks(res, normalEvents({ reasoning: '思'.repeat(1400), reasoningTokens: 900, chunkCount: 7 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('probed')
    expect(result.mapping).toEqual({
      adapter: 'openai-reasoning-effort',
      supportedEfforts: ['low'],
      providerValues: { low: 'low' },
    })
    expect(result.provenance).toMatchObject({
      source: 'probed',
      probedFor: {
        protocol: 'openai',
        requestUrl: resolveReasoningRequestFingerprint(makeModel(baseUrl)),
        modelName: 'test-reasoning-model',
      },
    })
    expect(result.attempts.map(a => [a.axis, a.adapter, a.outcome])).toEqual([
      ['off', 'openai-reasoning-effort', 'silent-ignore'],
      ['off', 'openai-thinking-budget', 'silent-ignore'],
      ['off', 'deepseek-v4-thinking', 'silent-ignore'],
      ['low', 'openai-reasoning-effort', 'passed'],
    ])
    expect(seen).toHaveLength(5)
  })

  it('returns only off when reasoning_effort=none works and low barely changes', async () => {
    const baseUrl = await startServer(async (body, _req, res) => {
      if (body.reasoning_effort === 'none') {
        await sseChunks(res, normalEvents({ reasoningTokens: 0 }))
        return
      }
      await sseChunks(res, normalEvents({ reasoning: '思'.repeat(900), reasoningTokens: 800, chunkCount: 3 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('probed')
    expect(result.mapping).toEqual({
      adapter: 'openai-reasoning-effort',
      supportedEfforts: ['off'],
      providerValues: { off: 'none' },
    })
    expect(result.attempts.map(a => [a.axis, a.adapter, a.outcome])).toEqual([
      ['off', 'openai-reasoning-effort', 'passed'],
      ['low', 'openai-reasoning-effort', 'silent-ignore'],
    ])
  })

  it('merges off and low when openai-reasoning-effort wins both axes', async () => {
    const baseUrl = await startServer(async (body, _req, res) => {
      if (body.reasoning_effort === 'none') {
        await sseChunks(res, normalEvents({ reasoningTokens: 0 }))
        return
      }
      if (body.reasoning_effort === 'low') {
        await sseChunks(res, normalEvents({ reasoning: '短'.repeat(60), reasoningTokens: 80 }))
        return
      }
      await sseChunks(res, normalEvents({ reasoning: '长'.repeat(900), reasoningTokens: 800 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('probed')
    expect(result.mapping).toEqual({
      adapter: 'openai-reasoning-effort',
      supportedEfforts: ['off', 'low'],
      providerValues: { off: 'none', low: 'low' },
    })
  })

  it('preserves low when reasoning_effort=none is rejected with HTTP 400', async () => {
    const baseUrl = await startServer(async (body, _req, res) => {
      if (body.reasoning_effort === 'none') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'none is not supported' } }))
        return
      }
      if (body.reasoning_effort === 'low') {
        await sseChunks(res, normalEvents({ reasoning: '短'.repeat(50), reasoningTokens: 60 }))
        return
      }
      await sseChunks(res, normalEvents({ reasoning: '长'.repeat(800), reasoningTokens: 700 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('probed')
    expect(result.mapping).toEqual({
      adapter: 'openai-reasoning-effort',
      supportedEfforts: ['low'],
      providerValues: { low: 'low' },
    })
    expect(result.attempts[0]).toMatchObject({
      axis: 'off',
      adapter: 'openai-reasoning-effort',
      httpStatus: 400,
      outcome: 'rejected',
    })
  })

  it('aborts heavy baseline early once reasoningChars reaches 1200', async () => {
    let chunksSent = 0
    const baseUrl = await startServer(async (_body, _req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (let i = 0; i < 40; i += 1) {
        if (res.destroyed) break
        chunksSent += 1
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '想'.repeat(300) } }] })}\n\n`)
        await new Promise(r => setTimeout(r, 15))
      }
      if (!res.destroyed) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: VALID_JSON }, finish_reason: 'stop' }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      }
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.baseline?.abortedEarly).toBe(true)
    expect(result.baseline!.reasoningChars).toBeGreaterThanOrEqual(1200)
    expect(chunksSent).toBeLessThan(20)
    expect(result.status).toBe('uncontrollable')
  })

  it('masks secret API key in HTTP error receipts', async () => {
    const baseUrl = await startServer((_body, _req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `Invalid key ${SECRET_KEY}` } }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('error')
    expect(JSON.stringify(result)).not.toContain(SECRET_KEY)
    expect(result.error).toContain('***')
  })

  it('classifies hidden reasoning with no usage and slow TTFT as unobservable', async () => {
    const baseUrl = await startServer(async (_body, _req, res) => {
      await new Promise(r => setTimeout(r, 8100))
      await sseChunks(res, normalEvents({}))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('unobservable')
    expect(result.baseline?.reasoningTokens).toBeNull()
    expect(result.baseline?.firstVisibleMs).toBeGreaterThanOrEqual(8000)
  }, 15_000)

  it('rejects ignored low responses that do not meaningfully reduce reasoning below baseline', async () => {
    const baseUrl = await startServer(async (_body, _req, res) => {
      await sseChunks(res, normalEvents({ reasoning: '想'.repeat(180), reasoningTokens: 80 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('uncontrollable')
    expect(result.attempts.find(a => a.axis === 'low')?.outcome).toBe('silent-ignore')
  })

  it('hashes query-string endpoint credentials out of successful probe receipts', async () => {
    const querySecret = 'query-demo-secret-12345678'
    const baseUrl = await startServer(async (body, _req, res) => {
      if (body.reasoning_effort === 'none') {
        await sseChunks(res, normalEvents({ reasoningTokens: 0 }))
        return
      }
      await sseChunks(res, normalEvents({ reasoning: '思'.repeat(900), reasoningTokens: 700 }))
    })
    const secretUrl = `${baseUrl}?api_key=${querySecret}`
    const result = await probeOpenAIReasoning(makeModel(secretUrl))
    expect(result.status).toBe('probed')
    expect(JSON.stringify(result)).not.toContain(querySecret)
    expect(result.provenance?.source === 'probed' && result.provenance.probedFor.requestUrl).toMatch(/^sha256:[0-9a-f]{64}$/u)
  })

  it('retries with max_completion_tokens when endpoint rejects max_tokens', async () => {
    const baseUrl = await startServer(async (body, _req, res) => {
      if ('max_tokens' in body) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { param: 'max_tokens', code: 'unsupported_parameter', message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." } }))
        return
      }
      await sseChunks(res, normalEvents({ reasoningTokens: 0 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('non-reasoning')
  })

  it('skips NovelAI instead of recording unsent reasoning parameters', async () => {
    let calls = 0
    const baseUrl = await startServer(async (_body, _req, res) => {
      calls += 1
      await sseChunks(res, normalEvents({ reasoningTokens: 0 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl, { provider: 'novelai' }))
    expect(result).toEqual({ status: 'unsupported-protocol', attempts: [] })
    expect(calls).toBe(0)
  })

  it('returns error instead of uncontrollable when every candidate request fails operationally', async () => {
    let calls = 0
    const baseUrl = await startServer(async (_body, _req, res) => {
      calls += 1
      if (calls === 1) {
        await sseChunks(res, normalEvents({ reasoning: '思'.repeat(900), reasoningTokens: 700 }))
        return
      }
      res.writeHead(429, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'rate limited' } }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('error')
    expect(result.attempts.length).toBeGreaterThan(0)
    expect(result.attempts.every(a => a.outcome === 'error')).toBe(true)
  })

  it('does not pass off when baseline reported hidden reasoning tokens and candidate omits usage', async () => {
    const baseUrl = await startServer(async (body, _req, res) => {
      if (body.reasoning_effort === 'none' || body.enable_thinking === false || (body.thinking as { type?: string } | undefined)?.type === 'disabled') {
        await sseChunks(res, normalEvents({}))
        return
      }
      await sseChunks(res, normalEvents({ reasoningTokens: 300 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.attempts.filter(a => a.axis === 'off').every(a => a.outcome === 'silent-ignore')).toBe(true)
    expect(result.status).toBe('uncontrollable')
  })

  it('does not fall back to reasoningChars when early-aborted baseline has null tokens and candidate reports >128 tokens', async () => {
    const baseUrl = await startServer(async (body, _req, res) => {
      if (body.reasoning_effort === 'low') {
        await sseChunks(res, normalEvents({ reasoning: '短'.repeat(200), reasoningTokens: 300 }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (let i = 0; i < 6; i += 1) {
        if (res.destroyed) break
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '想'.repeat(300) } }] })}\n\n`)
        await new Promise(r => setTimeout(r, 10))
      }
      if (!res.destroyed) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: VALID_JSON }, finish_reason: 'stop' }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      }
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.baseline?.reasoningTokens).toBeNull()
    expect(result.attempts.find(a => a.axis === 'low' && a.adapter === 'openai-reasoning-effort')?.outcome).toBe('silent-ignore')
  })

  it('returns inconclusive when candidate attempts mix negative evidence with operational errors or interruption', async () => {
    const mixedUrl = await startServer(async (body, _req, res) => {
      if (body.reasoning_effort === 'none') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'unsupported' } }))
        return
      }
      if (body.enable_thinking === false || (body.thinking as { type?: string } | undefined)?.type === 'disabled' || body.reasoning_effort === 'low' || body.enable_thinking === true) {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'unavailable' } }))
        return
      }
      await sseChunks(res, normalEvents({ reasoning: '思'.repeat(900), reasoningTokens: 700 }))
    })
    const mixed = await probeOpenAIReasoning(makeModel(mixedUrl))
    expect(mixed.status).toBe('inconclusive')

    const controller = new AbortController()
    let calls = 0
    const cancelUrl = await startServer(async (_body, _req, res) => {
      calls += 1
      if (calls === 1) {
        await sseChunks(res, normalEvents({ reasoning: '思'.repeat(900), reasoningTokens: 700 }))
        return
      }
      controller.abort()
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'aborted' } }))
    })
    const interrupted = await probeOpenAIReasoning(makeModel(cancelUrl), controller.signal)
    expect(interrupted.status).toBe('inconclusive')
  })

  it('marks non-selected off winner as selected=false when low wins via openai-reasoning-effort', async () => {
    const baseUrl = await startServer(async (body, _req, res) => {
      if (body.enable_thinking === false) {
        await sseChunks(res, normalEvents({ reasoningTokens: 0 }))
        return
      }
      if (body.reasoning_effort === 'low') {
        await sseChunks(res, normalEvents({ reasoning: '短'.repeat(50), reasoningTokens: 60 }))
        return
      }
      await sseChunks(res, normalEvents({ reasoning: '思'.repeat(900), reasoningTokens: 700 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.status).toBe('probed')
    expect(result.mapping?.adapter).toBe('openai-reasoning-effort')
    expect(result.attempts.find(a => a.adapter === 'openai-thinking-budget')).toMatchObject({ outcome: 'passed', selected: false })
    expect(result.attempts.find(a => a.adapter === 'openai-reasoning-effort' && a.axis === 'low')).toMatchObject({ outcome: 'passed', selected: true })
  })

  it.each([undefined, 32])('does not pass off when mixed tokens+chars baseline sees reasoningTokens=%s on candidate', async candidateTokens => {
    const baseUrl = await startServer(async (body, _req, res) => {
      if (body.reasoning_effort === 'none' || body.enable_thinking === false || (body.thinking as { type?: string } | undefined)?.type === 'disabled') {
        await sseChunks(res, normalEvents(candidateTokens === undefined ? {} : { reasoningTokens: candidateTokens }))
        return
      }
      await sseChunks(res, normalEvents({ reasoning: '思'.repeat(240), reasoningTokens: 300 }))
    })
    const result = await probeOpenAIReasoning(makeModel(baseUrl))
    expect(result.attempts.filter(a => a.axis === 'off').every(a => a.outcome === 'silent-ignore')).toBe(true)
    expect(result.status).toBe('uncontrollable')
  })
})
