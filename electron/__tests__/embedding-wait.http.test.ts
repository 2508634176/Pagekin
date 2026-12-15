import { afterEach, expect, it } from 'vitest'

import { embedGemini, embedOpenAI } from '../embedding'
import { globalDispatcher, replaceGlobalDispatcher } from '../global-dispatcher'
import { agent, closeServers, listen, type Agent } from './transport-fixture'

const TRANSPORT_DEFAULT_MS = 1_000
const LATE_MS = 3_000

const cleanups: (() => unknown)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
  await closeServers()
})

function impatient(): Agent {
  const transport = agent({ headersTimeout: TRANSPORT_DEFAULT_MS, bodyTimeout: TRANSPORT_DEFAULT_MS })
  cleanups.push(replaceGlobalDispatcher(transport), () => transport.destroy())
  return transport
}

const model = (port: number) => ({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: '', modelName: 'bge-m3' })

it.each([
  ['OpenAI', embedOpenAI, { data: [{ index: 0, embedding: [0.5] }] }],
  ['Gemini', embedGemini, { embeddings: [{ values: [0.5] }] }],
] as const)('%s 协议的检索请求等得过传输层的默认超时', async (_name, embed, reply) => {
  impatient()
  const port = await listen((_req, res) => { setTimeout(() => res.end(JSON.stringify(reply)), LATE_MS) })

  expect(await embed(['第一段'], model(port))).toEqual([[0.5]])
}, 20_000)

it('30 分钟没有动静才断，服务死掉时也会结束', async () => {
  const transport = impatient()
  const waits: unknown[] = []
  cleanups.unshift(replaceGlobalDispatcher({ dispatch: (options, handler) => {
    const { headersTimeout, bodyTimeout } = options as { headersTimeout: number; bodyTimeout: number }
    waits.push([headersTimeout, bodyTimeout])
    return transport.dispatch(options, handler)
  } }))
  const port = await listen((_req, res) => res.end(JSON.stringify({ data: [{ index: 0, embedding: [0.5] }] })))

  await embedOpenAI(['第一段'], model(port))

  expect(waits).toEqual([[1_800_000, 1_800_000]])
  expect(globalDispatcher()).not.toBe(transport)
})

it('取消后立即结束，并断开到服务的连接', async () => {
  impatient()
  let arrived = () => {}, closed = () => {}
  const requestArrived = new Promise<void>(resolve => { arrived = resolve })
  const socketClosed = new Promise<void>(resolve => { closed = resolve })
  const port = await listen(req => { req.socket.once('close', closed); arrived() })
  const controller = new AbortController()
  const pending = embedOpenAI(['第一段'], model(port), controller.signal).catch((error: unknown) => error)

  await requestArrived
  controller.abort()

  expect(await pending).toMatchObject({ name: 'AbortError' })
  await socketClosed
}, 20_000)
