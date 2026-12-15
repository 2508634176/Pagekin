import http from 'node:http'
import net from 'node:net'
import { readJsonFile, GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG } from './utils/config-utils'
import type { GlobalConfig } from '../src/shared/ipc-channels'
import { localHostOf, THIS_MACHINE_HOSTNAMES } from '../src/shared/local-host'
import { globalDispatcher, replaceGlobalDispatcher, type Dispatcher } from './global-dispatcher'

type ProxySettings = GlobalConfig['proxy']

let installed: { settings: ProxySettings; host: string; port: number; restore: () => void } | null = null

const LOOPBACK = new Set(['127.0.0.1', '::1'])
const MCP_INHERITED_PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'] as const

function connectLocalHostsDirectly(direct: Dispatcher): () => void {
  const proxied = globalDispatcher()
  return replaceGlobalDispatcher({
    dispatch: (options, handler) => {
      const { hostname } = new URL(String((options as { origin: string | URL }).origin))
      return (localHostOf(hostname) ? direct : proxied).dispatch(options, handler)
    },
  })
}

function install(proxy: ProxySettings): void {
  if (installed) {
    installed.restore()
    for (const key of MCP_INHERITED_PROXY_ENV_KEYS) delete process.env[key]
  }
  installed = null
  if (!proxy?.enabled || !proxy.host) return
  const host = proxy.host.replace(/^\[(.*)\]$/, '$1')
  const url = `${proxy.type === 'socks5' ? 'socks5' : 'http'}://${host.includes(':') ? `[${host}]` : host}:${proxy.port}`
  try {
    const direct = globalDispatcher()
    const restoreProxy = http.setGlobalProxyFromEnv({ HTTP_PROXY: url, HTTPS_PROXY: url, NO_PROXY: THIS_MACHINE_HOSTNAMES.join(',') } as http.ProxyEnv)
    const restoreDispatcher = connectLocalHostsDirectly(direct)
    const restore = () => {
      restoreDispatcher()
      restoreProxy()
    }
    installed = { settings: proxy, host, port: proxy.port, restore }
    for (const key of MCP_INHERITED_PROXY_ENV_KEYS) process.env[key] = url
  } catch {
    throw new Error('NETWORK_PROXY_INVALID')
  }
}

export function applyNetworkProxy(proxy: ProxySettings): () => void {
  const previous = installed?.settings
  try {
    install(proxy)
  } catch (error) {
    install(previous)
    throw error
  }
  return () => install(previous)
}

export function applySavedNetworkProxy(): void {
  try {
    applyNetworkProxy(readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG).proxy)
  } catch (error) {
    console.warn('[network-proxy] saved proxy not applied', error instanceof Error ? error.message : error)
  }
}

export const networkProxyInUse = (): boolean => installed !== null

type ConnectFailure = { syscall?: unknown; address?: unknown; port?: unknown; hostname?: unknown; errors?: ConnectFailure[] }
type ProxyRefusal = { code?: unknown; cause?: { message?: unknown } }
type ProxyFailureCode = 'PROXY_UNREACHABLE' | 'PROXY_LOGIN_REQUIRED'

const HTTP_PROXY_LOGIN = /^Proxy response \(407\)/u
const SOCKS_PROXY_LOGIN = 'UND_ERR_SOCKS5_AUTH_REJECTED'

export function proxyFailureCode(error: unknown): ProxyFailureCode | undefined {
  const refusal = (error as { cause?: ProxyRefusal } | null)?.cause
  if (networkProxyInUse() && (refusal?.code === SOCKS_PROXY_LOGIN || HTTP_PROXY_LOGIN.test(String(refusal?.cause?.message)))) return 'PROXY_LOGIN_REQUIRED'
  return failedAtProxy(error) ? 'PROXY_UNREACHABLE' : undefined
}

function failedAtProxy(error: unknown): boolean {
  const proxy = installed
  const cause = (error as { cause?: ConnectFailure } | null)?.cause
  if (!proxy || !cause) return false
  if (cause.syscall === 'getaddrinfo') return String(cause.hostname).toLowerCase() === proxy.host.toLowerCase()
  return [cause, ...(cause.errors ?? [])].some(failure => failure?.syscall === 'connect' && failure.port === proxy.port
    && (net.isIP(proxy.host) ? failure.address === proxy.host : LOOPBACK.has(String(failure.address)) === (proxy.host.toLowerCase() === 'localhost')))
}
