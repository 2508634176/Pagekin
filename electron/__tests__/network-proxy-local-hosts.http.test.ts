import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { replaceGlobalDispatcher } from '../global-dispatcher'
import { agentReaching, closeServers, listen, type Agent } from './transport-fixture'

const proxyAgent = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof import('node:http') }>()
  const { replaceGlobalDispatcher: replace } = await import('../global-dispatcher')
  return { ...actual, default: { ...actual.default, setGlobalProxyFromEnv: () => replace(proxyAgent.current as Agent) } }
})
vi.mock('../utils/config-utils', () => ({ GLOBAL_CONFIG_PATH: 'config.json', DEFAULT_GLOBAL_CONFIG: {}, readJsonFile: vi.fn() }))

import { applyNetworkProxy } from '../network-proxy'

const REDIRECTS: Record<string, string> = { '/to-public': 'http://api.example.com:8080/', '/to-lan': 'http://192.168.1.20:8080/' }
const PROXY_OFF = { enabled: false, type: 'http' as const, host: '', port: 0 }
let direct: string[], proxied: string[]
let agents: Agent[]
let restore: () => void

beforeEach(async () => {
  direct = []
  proxied = []
  const port = await listen((req, res) => {
    const target = REDIRECTS[req.url!]
    if (target) res.writeHead(307, { Location: target })
    res.end('ok')
  })
  agents = [agentReaching(port, direct), agentReaching(port, proxied)]
  restore = replaceGlobalDispatcher(agents[0])
  proxyAgent.current = agents[1]
  applyNetworkProxy({ enabled: true, type: 'http', host: '127.0.0.1', port: 7890 })
})

afterEach(async () => {
  applyNetworkProxy(PROXY_OFF)
  restore()
  await Promise.all(agents.map(agent => agent.destroy()))
  await closeServers()
})

const get = async (url: string) => (await fetch(url)).text()

it.each(['localhost', '127.0.0.1', '10.0.0.9', '172.16.0.9', '192.168.1.20', 'studio.local'])('开着代理，%s 直连', async host => {
  expect(await get(`http://${host}:11434/v1/models`)).toBe('ok')
  expect({ direct, proxied }).toEqual({ direct: [host], proxied: [] })
})

it.each(['api.example.com', '8.8.8.8', '172.32.0.9', '10.example.com'])('开着代理，%s 走代理', async host => {
  expect(await get(`http://${host}:8080/`)).toBe('ok')
  expect({ direct, proxied }).toEqual({ direct: [], proxied: [host] })
})

it.each([
  ['局域网跳到公网', 'http://192.168.1.20:8080/to-public', { direct: ['192.168.1.20'], proxied: ['api.example.com'] }],
  ['公网跳到局域网', 'http://api.example.com:8080/to-lan', { direct: ['192.168.1.20'], proxied: ['api.example.com'] }],
] as const)('%s：每一跳按自己的主机决定走不走代理', async (_name, url, routes) => {
  expect(await get(url)).toBe('ok')
  expect({ direct, proxied }).toEqual(routes)
})

it('关掉代理后都直连', async () => {
  applyNetworkProxy(PROXY_OFF)
  await get('http://api.example.com:8080/')
  expect({ direct, proxied }).toEqual({ direct: ['api.example.com'], proxied: [] })
})
