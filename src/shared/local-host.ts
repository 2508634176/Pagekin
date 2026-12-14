export type LocalHost = 'this-machine' | 'private-network'

export const THIS_MACHINE_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'] as const

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u

function isPrivateIPv4(hostname: string): boolean {
  const octets = IPV4.exec(hostname)
  if (!octets) return false
  const first = Number(octets[1]), second = Number(octets[2])
  return first === 10 || first === 172 && second >= 16 && second <= 31 || first === 192 && second === 168
}

export function localHostOf(hostname: string): LocalHost | null {
  if (THIS_MACHINE_HOSTNAMES.some(name => name === hostname)) return 'this-machine'
  return isPrivateIPv4(hostname) || hostname.endsWith('.local') ? 'private-network' : null
}
