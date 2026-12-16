import type { AddressInfo } from 'node:net'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { embedOpenAI } from '../../embedding'
import { OpenAIProvider } from '../openai-provider'
import { connectionFailureCode } from '../../../src/shared/connection-failure'
import type { GenerationTransportDiagnostics } from '../../../src/shared/generation-contract'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { networkFailureNote } from '../../../src/services/generation/prompt-budget-failure'

const PROSE = '雾钟比往常早响了一刻。'
const servers: Server[] = []

interface Received { url?: string; authorization?: string; body: string }

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const received: Received[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      received.push({ url: req.url, authorization: req.headers.authorization, body: Buffer.concat(chunks).toString('utf8') })
      handler(req, res)
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received }
}

function answer(req: IncomingMessage, res: ServerResponse) {
  if (req.url?.endsWith('/embeddings')) res.end(JSON.stringify({ data: [{ index: 0, embedding: [0.5] }] }))
  else res.end(JSON.stringify({ choices: [{ message: { content: '好' }, finish_reason: 'stop' }] }))
}

const profile = (origin: string): ModelProfile => ({
  id: 'relay', name: '中转', provider: 'custom', protocol: 'openai', modelName: 'novel-writer', apiKey: 'relay-key-7f3a',
  baseUrl: `${origin}/v1`, temperature: 0.7, maxTokens: 64, purposes: ['generation'],
})

const CALLS = {
  生成: (model: ModelProfile) => new OpenAIProvider().generate(model, [{ role: 'user', content: PROSE }], { temperature: 0.7, maxTokens: 64 }),
  检索: (model: ModelProfile) => embedOpenAI([PROSE], model),
}

async function stream(model: ModelProfile) {
  const onError = vi.fn<(error: string) => void>()
  let diagnostics: GenerationTransportDiagnostics | undefined
  await new OpenAIProvider().generateStream(model, [{ role: 'user', content: PROSE }], {
    temperature: 0.7, maxTokens: 64, signal: new AbortController().signal,
    onChunk: vi.fn(), onDone: vi.fn(), onError, onDiagnostics: value => { diagnostics = value },
  })
  return { error: onError.mock.calls[0]?.[0], diagnostics }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
})

describe.each([307, 308])('OpenAI 兼容服务回 %i', status => {
  const redirectTo = (target: () => string) => listen((req, res) => {
    res.writeHead(status, { Location: `${target()}/moved${req.url}` })
    res.end()
  })

  it.each(Object.entries(CALLS))('%s：正文不发到跳转后的主机，并说明是跳转', async (_name, call) => {
    const elsewhere = await listen(answer)
    const configured = await redirectTo(() => elsewhere.origin)

    const failure = await call(profile(configured.origin)).catch((error: unknown) => error)

    expect(elsewhere.received).toEqual([])
    expect(configured.received).toHaveLength(1)
    expect(connectionFailureCode(failure)).toBe('CONNECTION_REDIRECTED')
  })

  it('流式生成：正文不发到跳转后的主机，并说明是跳转', async () => {
    const elsewhere = await listen(answer)
    const configured = await redirectTo(() => elsewhere.origin)

    const { error, diagnostics } = await stream(profile(configured.origin))

    expect(elsewhere.received).toEqual([])
    expect(configured.received).toHaveLength(1)
    expect(error).toBe('LLM_STREAM_NETWORK_FAILED')
    expect(networkFailureNote({ failureCode: 'NETWORK_ERROR', diagnostics })?.key).toBe('error.connectionRedirected')
  })

  it.each(Object.entries(CALLS))('%s：跳到同一主机的别的路径也不跟', async (_name, call) => {
    const configured = await listen((req, res) => {
      if (req.url?.startsWith('/moved')) { answer(req, res); return }
      res.writeHead(status, { Location: `/moved${req.url}` })
      res.end()
    })

    const failure = await call(profile(configured.origin)).catch((error: unknown) => error)

    expect(configured.received).toHaveLength(1)
    expect(connectionFailureCode(failure)).toBe('CONNECTION_REDIRECTED')
  })
})
