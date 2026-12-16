import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { ModelProtocol } from '../../../src/shared/model-protocols'
import { LLMFactory } from '../llm-factory'

const GO = 'https://opencode.ai/inference/go'
const ENDPOINTS: Array<[ModelProtocol, string, string]> = [
  ['openai', `${GO}/openai/v1`, `${GO}/openai/v1/chat/completions`],
  ['openai-responses', `${GO}/openai/v1`, `${GO}/openai/v1/responses`],
  ['anthropic', `${GO}/anthropic`, `${GO}/anthropic/v1/messages`],
  ['gemini', `${GO}/google`, `${GO}/google/v1beta/models/writer:generateContent`],
  ['openai', 'https://opencode.ai/zen/go/v1', 'https://opencode.ai/zen/go/v1/chat/completions'],
  ['anthropic', 'https://opencode.ai/zen/go', 'https://opencode.ai/zen/go/v1/messages'],
]

const profile = (protocol: ModelProtocol, baseUrl: string): ModelProfile => ({
  id: 'go', name: 'Go', provider: 'custom', protocol, baseUrl, modelName: 'writer', apiKey: 'fixture-key',
  temperature: 0.7, maxTokens: 512, purposes: ['generation'],
})

function stubFetch(status = 401) {
  const fetchMock = vi.fn<typeof fetch>(async () => new Response('{"error":{"message":"Invalid credential"}}', { status }))
  vi.stubGlobal('fetch', fetchMock)
  return () => fetchMock.mock.calls.map(([url, init]) => {
    const headers = new Headers(init?.headers)
    return { url: String(url), session: headers.get('x-opencode-session'), agent: headers.get('user-agent') }
  })
}

const messages = [{ role: 'user', content: '你好' }]

async function send(model: ModelProfile, conversationId?: string) {
  const provider = LLMFactory.getProvider(model)
  await provider.generate(model, messages, { temperature: 0.7, maxTokens: 512, conversationId })
  await provider.generateStream(model, messages, {
    temperature: 0.7, maxTokens: 512, conversationId, signal: new AbortController().signal,
    onChunk: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('OpenCode Go 的请求', () => {
  it.each(ENDPOINTS)('%s 协议走 %s：一次创作里的普通和流式请求用同一个会话标识', async (protocol, baseUrl, url) => {
    const sent = stubFetch()
    await send(profile(protocol, baseUrl), 'chapter-run-1')
    expect(sent()[0].url).toBe(url)
    expect(sent().map(({ session }) => session)).toEqual(['chapter-run-1', 'chapter-run-1'])
    for (const { agent } of sent()) expect(agent).toMatch(/^ai-novel-writer\//u)
  })

  it.each(ENDPOINTS)('%s 协议走 %s：测试连接没有会话时每次各给一个标识', async (protocol, baseUrl) => {
    const sent = stubFetch()
    await send(profile(protocol, baseUrl))
    const sessions = sent().map(({ session }) => session)
    expect(sessions.every(Boolean)).toBe(true)
    expect(new Set(sessions).size).toBe(2)
  })

  it.each([
    'https://opencode.ai/inference/openai/v1',
    'https://opencode.ai/inference/gopher/openai/v1',
    'http://opencode.ai/inference/go/openai/v1',
    'https://opencode.ai.example.com/inference/go/openai/v1',
  ])('%s 不是 Go，不带会话标识', async baseUrl => {
    for (const protocol of ['openai', 'openai-responses', 'anthropic', 'gemini'] as const) {
      const sent = stubFetch()
      await send(profile(protocol, baseUrl), 'chapter-run-1')
      expect(sent().map(({ session }) => session)).toEqual([null, null])
    }
  })
})
