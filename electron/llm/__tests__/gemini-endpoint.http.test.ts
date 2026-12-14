import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'

import { embedGemini } from '../../embedding'
import { GeminiProvider } from '../gemini-provider'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { GenerationTransportDiagnostics } from '../../../src/shared/generation-contract'
import { connectionFailureCode } from '../../../src/shared/connection-failure'
import { networkFailureNote } from '../../../src/services/generation/prompt-budget-failure'

const servers: Server[] = []
const messages = [{ role: 'user', content: '写正文' }]

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const requests: IncomingMessage[] = []
  const server = createServer((req, res) => { requests.push(req); req.resume(); handler(req, res) })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests }
}

const profile = (baseUrl: string): ModelProfile => ({
  id: 'gemini', name: 'Gemini', provider: 'custom', protocol: 'gemini', modelName: 'gemini-3.5-flash', apiKey: 'relay-key-7f3a',
  baseUrl, temperature: 0.7, maxTokens: 64, purposes: ['generation'],
})

async function stream(model: ModelProfile) {
  const onError = vi.fn<(error: string) => void>()
  let diagnostics: GenerationTransportDiagnostics | undefined
  await new GeminiProvider().generateStream(model, messages, {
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

it.each([
  ['', '', ''],
  ['/relay/', '/relay', ''],
  ['/relay?tenant=a&key=b', '/relay', 'tenant=a&key=b'],
])('Base URL 后面是「%s」时，生成、流式、检索的路径都拼在查询串前面', async (suffix, root, query) => {
  const { origin, requests } = await listen((_req, res) => { res.writeHead(500); res.end('{}') })
  const model = profile(`${origin}${suffix}`)

  await new GeminiProvider().generate(model, messages, { temperature: 0.7, maxTokens: 64 })
  await stream(model)
  await embedGemini(['第一段'], model).catch(() => undefined)

  const path = `${root}/v1beta/models/gemini-3.5-flash`
  const tail = (...parts: string[]) => parts.filter(Boolean).length ? `?${parts.filter(Boolean).join('&')}` : ''
  expect(requests.map(request => request.url)).toEqual([
    `${path}:generateContent${tail(query)}`,
    `${path}:streamGenerateContent${tail(query, 'alt=sse')}`,
    `${path}:batchEmbedContents${tail(query)}`,
  ])
})

it('地址跳转到别处时，生成、流式、检索都不跟过去，并说明是跳转', async () => {
  const elsewhere = await listen((_req, res) => { res.writeHead(500); res.end() })
  const configured = await listen((req, res) => { res.writeHead(307, { Location: `${elsewhere.origin}${req.url}` }); res.end() })
  const model = profile(configured.origin)

  const refused = [
    await new GeminiProvider().generate(model, messages, { temperature: 0.7, maxTokens: 64 }).catch((error: unknown) => error),
    await embedGemini(['第一段'], model).catch((error: unknown) => error),
  ]
  const streamed = await stream(model)

  expect(configured.requests).toHaveLength(3)
  expect(elsewhere.requests).toHaveLength(0)
  expect(refused.map(connectionFailureCode)).toEqual(['CONNECTION_REDIRECTED', 'CONNECTION_REDIRECTED'])
  expect(streamed.error).toBe('LLM_STREAM_NETWORK_FAILED')
  expect(networkFailureNote({ failureCode: 'NETWORK_ERROR', diagnostics: streamed.diagnostics })?.key).toBe('error.connectionRedirected')
})
