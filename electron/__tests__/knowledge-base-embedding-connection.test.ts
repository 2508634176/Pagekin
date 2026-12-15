import { openCanonicalProjectFixture } from '../../test/helpers/canonical-project-fixture'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { shown as shownLocale } from '../../src/i18n/__tests__/shown-locale'
import { resultFailure } from '../../src/i18n/app-errors'
import { workflowMainProcessError } from '../../src/services/workflows/workflow-project-session'
import { closeProjectDatabase } from '../database'
import { backfillVectors, importText } from '../knowledge-base'
import { applyNetworkProxy } from '../network-proxy'
import { closeConnection } from '../vector-store'
import { refused } from './proxy-failure-fixture'

vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof import('node:http') }>()
  const { setGlobalProxyFromEnv } = await import('./proxy-failure-fixture')
  return { ...actual, default: { ...actual.default, setGlobalProxyFromEnv } }
})

let projectPath = ''

async function closedPort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as net.AddressInfo
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

const localModel = (baseUrl: string) => ({ provider: 'custom', baseUrl, apiKey: 'test-key', modelName: 'local-embed' })

async function rebuildFailureShown(locale: 'zh-CN' | 'en-US', baseUrl: string): Promise<string> {
  await importText('林岚核对潮位表。', '第1章 旧港.txt', projectPath, 'openai', { ...localModel('https://api.example.com/v1'), apiKey: '' }, 'finalized-chapter')
  const result = await backfillVectors(projectPath, 'openai', localModel(baseUrl))
  expect(result.success).toBe(false)
  return workflowMainProcessError(shownLocale(locale), resultFailure(result), '重建检索失败', 'Could not rebuild search.', '検索を再構築できませんでした。').message
}

beforeAll(() => { fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true }) })

beforeEach(() => {
  projectPath = fs.mkdtempSync(path.join(path.resolve('.runtime/.cache'), 'ai-novel-kb-embedding-connection-'))
  openCanonicalProjectFixture(projectPath)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  applyNetworkProxy({ enabled: false, type: 'http', host: '', port: 0 })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  closeProjectDatabase()
  closeConnection(projectPath)
  fs.rmSync(projectPath, { recursive: true, force: true })
})

describe('rebuilding search when the retrieval model cannot be reached', () => {
  it('tells a Chinese author nothing is answering at the Base URL instead of showing "fetch failed"', async () => {
    const shown = await rebuildFailureShown('zh-CN', `http://127.0.0.1:${await closedPort()}/v1`)

    expect(shown).not.toMatch(/fetch failed|ECONNREFUSED|[A-Z]{2,}_[A-Z]/u)
    expect(shown).toBe('重建检索失败：连不上模型服务，请确认它已启动、端口没填错。')
  })

  it('tells an English author the same reason instead of only the summary', async () => {
    const shown = await rebuildFailureShown('en-US', `http://127.0.0.1:${await closedPort()}/v1`)

    expect(shown).toBe('Could not rebuild search. Cannot reach the model service. Make sure it is running and the port is right.')
  })

  it('blames the stopped proxy, not the Base URL, when a cloud retrieval model goes through it', async () => {
    applyNetworkProxy({ enabled: true, type: 'http', host: '127.0.0.1', port: 7890 })
    vi.stubGlobal('fetch', vi.fn(async () => { throw refused('127.0.0.1', 7890) }))

    const shown = await rebuildFailureShown('zh-CN', 'https://api.example.com/v1')

    expect(shown).toBe('重建检索失败：连不上代理，请打开代理软件，或到「设置 → 网络代理」关掉。')
  })

  it('still names the Base URL when a proxy is set but the local model itself refuses', async () => {
    applyNetworkProxy({ enabled: true, type: 'http', host: '127.0.0.1', port: 7890 })
    vi.stubGlobal('fetch', vi.fn(async () => { throw refused('127.0.0.1', 11434) }))

    const shown = await rebuildFailureShown('zh-CN', 'http://127.0.0.1:11434/v1')

    expect(shown).toBe('重建检索失败：连不上模型服务，请确认它已启动、端口没填错。')
  })

  it('names a server that cannot be found', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }) }))

    const shown = await rebuildFailureShown('zh-CN', 'http://127.0.0.1:9/v1')

    expect(shown).toBe('重建检索失败：找不到服务器，请检查 Base URL 和网络。')
  })

  it('explains a connect timeout', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }) }))

    const shown = await rebuildFailureShown('zh-CN', 'http://127.0.0.1:9/v1')

    expect(shown).toBe('重建检索失败：连接模型服务超时，请检查网络或代理。')
  })

  it('points at the retrieval model settings for a network failure it cannot classify', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed', { cause: new Error('other side closed') }) }))

    const zh = await rebuildFailureShown('zh-CN', 'http://127.0.0.1:9/v1')
    const en = await rebuildFailureShown('en-US', 'http://127.0.0.1:9/v1')

    expect(zh).toBe('重建检索失败：连不上检索模型，索引没变。请到「设置 → 检索模型」检查。')
    expect(en).toBe('Could not rebuild search. Cannot reach the retrieval model. The index is unchanged. Check Settings > Retrieval model.')
  })

  it('does not take an inherited property for a cause code it does not know', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed', { cause: { code: 'constructor' } }) }))

    const shown = await rebuildFailureShown('zh-CN', 'http://127.0.0.1:9/v1')

    expect(shown).toBe('重建检索失败：连不上检索模型，索引没变。请到「设置 → 检索模型」检查。')
  })

  it.each([401, 403, 404])('keeps the request-failed advice for HTTP %i', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('denied', { status })))

    const shown = await rebuildFailureShown('zh-CN', 'http://127.0.0.1:9/v1')

    expect(shown).toBe('重建检索失败：检索模型报错，请到「设置 → 检索模型」测试连接。')
  })
})
