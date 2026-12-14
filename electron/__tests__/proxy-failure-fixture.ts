const connectRefused = (address: string, port: number) =>
  Object.assign(new Error(`connect ECONNREFUSED ${address}:${port}`), { code: 'ECONNREFUSED', errno: -4078, syscall: 'connect', address, port })

export const refused = (address: string, port: number) =>
  Object.assign(new TypeError('fetch failed'), { cause: connectRefused(address, port) })

export const refusedLocalhost = (port: number) =>
  Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new AggregateError([connectRefused('::1', port), connectRefused('127.0.0.1', port)], ''), { code: 'ECONNREFUSED' }),
  })

export const hostNotFound = (hostname: string) => Object.assign(new TypeError('fetch failed'), {
  cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { errno: -3008, code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname }),
})

const tunnelAnswered = (status: number) => Object.assign(new TypeError('fetch failed'), {
  cause: Object.assign(new Error('Request was cancelled.'), {
    code: 0,
    cause: Object.assign(new Error(`Proxy response (${status}) !== 200 when HTTP Tunneling`), { name: 'AbortError', code: 'UND_ERR_ABORTED' }),
  }),
})

export const tunnelRefused = () => tunnelAnswered(502)

export const httpProxyWantsLogin = () => tunnelAnswered(407)

export const socksProxyWantsLogin = () => Object.assign(new TypeError('fetch failed'), {
  cause: Object.assign(new Error('No acceptable authentication method'), { name: 'Socks5ProxyError', code: 'UND_ERR_SOCKS5_AUTH_REJECTED' }),
})

export const redirectRefused = () => Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') })

export const networkFailure = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) })

export const dispatcher = { proxy: null as string | null }

export function setGlobalProxyFromEnv(env: { HTTP_PROXY?: string }) {
  new URL(env.HTTP_PROXY!)
  const previous = dispatcher.proxy
  dispatcher.proxy = env.HTTP_PROXY!
  return () => { dispatcher.proxy = previous }
}
