import { version as appVersion } from '../../package.json'

export function isOpencodeGoBaseUrl(baseUrl: string): boolean {
  const trimmed = baseUrl.trim()
  if (!URL.canParse(trimmed)) return false
  const { origin, pathname } = new URL(trimmed)
  return origin === 'https://opencode.ai' && /^\/(?:zen|inference)\/go(?:\/|$)/u.test(pathname)
}

export function opencodeGoHeaders(baseUrl: string, conversationId?: string): Record<string, string> {
  return isOpencodeGoBaseUrl(baseUrl)
    ? { 'x-opencode-session': conversationId || crypto.randomUUID(), 'User-Agent': `ai-novel-writer/${appVersion}` }
    : {}
}
