import net from 'node:net'

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { hostNotFound, httpProxyWantsLogin, networkFailure, redirectRefused, refused, socksProxyWantsLogin } from '../../__tests__/proxy-failure-fixture'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>() }))

vi.mock('electron', () => ({
  app: { getLocale: () => 'zh-CN' },
  ipcMain: { handle: vi.fn((channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) }) },
}))

vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof import('node:http') }>()
  const { setGlobalProxyFromEnv } = await import('../../__tests__/proxy-failure-fixture')
  return { ...actual, default: { ...actual.default, setGlobalProxyFromEnv } }
})

vi.mock('../../utils/config-utils', () => ({
  MODELS_CONFIG_PATH: 'models.json',
  GLOBAL_CONFIG_PATH: 'config.json',
  DEFAULT_GLOBAL_CONFIG: {},
  readJsonFile: vi.fn((_path: string, fallback: unknown) => fallback),
  tryReadJsonFile: vi.fn(() => ({ status: 'missing' })),
  writeJsonFile: vi.fn(),
}))

import { applyNetworkProxy } from '../../network-proxy'
import { registerLLMController } from '../llm-controller'
import { rendered } from './rendered-failure'
import type { ConnectionTestResult } from '../../../src/shared/ipc-channels'

const PROXY_DOWN = '连不上代理'

async function closedPort() {
  const server = net.createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as net.AddressInfo
  await new Promise(resolve => server.close(resolve))
  return port
}

let proxyPort = 0
const fetchMock = vi.fn<typeof fetch>()

const profile = (overrides: Record<string, unknown>) => ({
  id: 'm', name: 'm', provider: 'custom', protocol: 'openai', modelName: 'm', apiKey: 'key',
  baseUrl: 'https://api.example.com/v1', temperature: 0.7, maxTokens: 256, purposes: ['generation'], ...overrides,
})
const testConnection = async (overrides: Record<string, unknown> = {}) =>
  rendered(await mocks.handlers.get('llm:test-connection')!({}, profile(overrides)) as { success: boolean; error?: string }, 'zh-CN')
const discover = () => mocks.handlers.get('llm:discover-models')!({}, {
  provider: 'custom', protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'key', purposes: ['generation'],
})

beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock)
  registerLLMController()
})

beforeEach(async () => {
  proxyPort = await closedPort()
  applyNetworkProxy({ enabled: true, type: 'http', host: '127.0.0.1', port: proxyPort })
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => { throw refused('127.0.0.1', proxyPort) })
})

describe('请求连不上代理：说明是代理', () => {
  it('测试生成模型', async () => {
    expect((await testConnection()).error).toMatch(new RegExp(`^${PROXY_DOWN}`))
  })

  it('测试检索模型', async () => {
    expect((await testConnection({ purposes: ['embedding'] })).error).toMatch(new RegExp(`^${PROXY_DOWN}`))
  })

  it('测试重排模型', async () => {
    expect((await testConnection({ purposes: ['rerank'] })).error).toMatch(new RegExp(`^${PROXY_DOWN}`))
  })

  it('Anthropic 档案同时能检索和重排，先测重排', async () => {
    expect((await testConnection({ protocol: 'anthropic', purposes: ['embedding', 'rerank'] })).error).toMatch(new RegExp(`^${PROXY_DOWN}`))
  })

  it('拉模型列表', async () => {
    await expect(discover()).resolves.toEqual({ success: false, reason: 'proxy' })
  })

  it('代理主机名写错，解析不出：叫作者先检查地址和端口，不只叫他关代理', async () => {
    applyNetworkProxy({ enabled: true, type: 'http', host: 'badproxyhost', port: proxyPort })
    fetchMock.mockImplementation(async () => { throw hostNotFound('badproxyhost') })
    expect((await testConnection()).error)
      .toBe('连不上代理，请打开代理软件，或到「设置 → 网络代理」关掉。')
  })
})

describe('代理也连不上，但这次失败另有原因：照原样说明', () => {
  it('Base URL 格式不对，没发请求', async () => {
    const result = await testConnection({ baseUrl: 'api.example.com/v1' })
    expect(result.success).toBe(false)
    expect(result.error).not.toContain('网络代理')
  })

  it('服务回了 HTTP 401', async () => {
    fetchMock.mockImplementation(async () => new Response('{"error":"bad key"}', { status: 401 }))
    expect((await testConnection()).error).toContain('API Key 不可用')
  })

  it('请求经代理 A 失败，此时作者已换成代理 B', async () => {
    const proxyA = proxyPort
    fetchMock.mockImplementation(async () => {
      applyNetworkProxy({ enabled: true, type: 'http', host: '127.0.0.1', port: await closedPort() })
      throw refused('127.0.0.1', proxyA)
    })
    expect((await testConnection()).error).not.toContain('网络代理')
  })

  it('解析不出的是模型地址，不是代理主机', async () => {
    applyNetworkProxy({ enabled: true, type: 'http', host: 'badproxyhost', port: proxyPort })
    fetchMock.mockImplementation(async () => { throw hostNotFound('api.example.com') })
    expect((await testConnection()).error).toMatch(/^找不到服务器/)
  })

  it('拉模型列表时服务回 503', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 503 }))
    await expect(discover()).resolves.toEqual({ success: false, reason: 'network' })
  })

  it('Anthropic 协议的检索模型没发请求', async () => {
    expect((await testConnection({ protocol: 'anthropic', purposes: ['embedding'] })).error).toContain('Anthropic')
  })

  it('Kimi 官方接口温度超范围，没发请求', async () => {
    expect((await testConnection({ modelName: 'moonshot-v1-8k', baseUrl: 'https://api.moonshot.cn/v1', temperature: 1.5 })).error)
      .toContain('温度只能填 0 到 1')
  })
})

const PURPOSES = ['generation', 'embedding', 'rerank'] as const
const LOGIN_REQUIRED = '代理要求登录，请到「设置 → 网络代理」换成不用登录的。'

describe('代理要求登录：单独说明', () => {
  it.each(PURPOSES.flatMap(purpose => [[purpose, 'HTTP 407', httpProxyWantsLogin], [purpose, 'SOCKS5', socksProxyWantsLogin]] as const))('测试 %s（%s）', async (purpose, _name, failure) => {
    fetchMock.mockImplementation(async () => { throw failure() })
    expect((await testConnection({ purposes: [purpose] })).error).toBe(LOGIN_REQUIRED)
  })

  it('拉模型列表', async () => {
    fetchMock.mockImplementation(async () => { throw httpProxyWantsLogin() })
    await expect(discover()).resolves.toEqual({ success: false, reason: 'proxy_login' })
  })
})

describe('重排模型测试连接失败时说清原因', () => {
  beforeEach(() => applyNetworkProxy({ enabled: false, type: 'http', host: '', port: 7890 }))

  it.each([
    ['地址会跳转', redirectRefused, 'CONNECTION_REDIRECTED'],
    ['被拒绝', () => networkFailure('ECONNREFUSED'), 'CONNECTION_REFUSED'],
    ['找不到主机', () => networkFailure('ENOTFOUND'), 'CONNECTION_HOST_NOT_FOUND'],
    ['证书有问题', () => networkFailure('CERT_HAS_EXPIRED'), 'CONNECTION_CERTIFICATE_INVALID'],
  ] as const)('%s：和另外两种模型同一个码', async (_name, failure, code) => {
    fetchMock.mockImplementation(async () => { throw failure() })
    for (const purpose of PURPOSES) expect(await testConnection({ purposes: [purpose] })).toMatchObject({ success: false, failure: { code } })
  })

  it('认不出原因：用重排自己的说明', async () => {
    fetchMock.mockImplementation(async () => { throw networkFailure('EWHATEVER') })
    expect(await testConnection({ purposes: ['rerank'] })).toMatchObject({ failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: { key: 'error.rerankTestRequestFailed' } } })
  })
})

describe('连不上云端、又没用代理：提示去填代理', () => {
  const useNoProxy = () => applyNetworkProxy({ enabled: false, type: 'http', host: '', port: 7890 })
  const suggestsProxy = async (overrides: Record<string, unknown> = {}) =>
    (await testConnection(overrides) as Extract<ConnectionTestResult, { success: false }>).suggestProxy === true
  const failWith = (code: string) => fetchMock.mockImplementation(async () => { throw networkFailure(code) })

  beforeEach(() => {
    useNoProxy()
    failWith('UND_ERR_CONNECT_TIMEOUT')
  })

  it.each(PURPOSES.flatMap(purpose => ['UND_ERR_CONNECT_TIMEOUT', 'ENOTFOUND', 'ECONNRESET', 'UND_ERR_SOCKET', 'ECONNREFUSED'].map(code => [purpose, code] as const)))('%s，%s：提示', async (purpose, code) => {
    failWith(code)
    expect(await suggestsProxy({ purposes: [purpose] })).toBe(true)
  })

  it.each(PURPOSES)('%s 一直没有回应，等到测试时限：提示', async purpose => {
    vi.useFakeTimers()
    const limit = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => limit.signal)
    try {
      fetchMock.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error))
      }))
      const result = suggestsProxy({ purposes: [purpose] })
      await vi.advanceTimersByTimeAsync(30_000)
      limit.abort(new DOMException('timed out', 'TimeoutError'))
      expect(await result).toBe(true)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('服务商选 Ollama、地址在云端：提示', async () => {
    expect(await suggestsProxy({ provider: 'ollama' })).toBe(true)
  })

  it('代理开关开着但没填地址，等于没用代理：提示', async () => {
    applyNetworkProxy({ enabled: true, type: 'http', host: '', port: 7890 })
    expect(await suggestsProxy()).toBe(true)
  })

  it('代理已经在用：不提示', async () => {
    applyNetworkProxy({ enabled: true, type: 'http', host: '127.0.0.1', port: proxyPort })
    expect(await suggestsProxy()).toBe(false)
  })

  it.each(['http://127.0.0.1:11434/v1', 'http://192.168.1.20:11434/v1', 'http://studio.local:1234/v1'])('本机或局域网地址 %s：不提示', async baseUrl => {
    for (const code of ['UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED']) {
      failWith(code)
      expect(await suggestsProxy({ baseUrl })).toBe(false)
    }
  })

  it.each([
    ['Key 被拒', 401, 'bad key'], ['余额不足', 402, 'Insufficient Balance'], ['服务商出错', 503, ''],
  ])('%s：不提示', async (_name, status, body) => {
    fetchMock.mockImplementation(async () => new Response(body, { status }))
    for (const purpose of PURPOSES) expect(await suggestsProxy({ purposes: [purpose] })).toBe(false)
  })

  it('证书有问题：不提示', async () => {
    failWith('CERT_HAS_EXPIRED')
    for (const purpose of PURPOSES) expect(await suggestsProxy({ purposes: [purpose] })).toBe(false)
  })
})
