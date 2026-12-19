import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      mocks.handlers.set(channel, handler)
    }),
  },
}))

let fixtureRoot = ''
let velaHome = ''

function handler(channel: string): IpcHandler {
  const registered = mocks.handlers.get(channel)
  if (!registered) throw new Error(`Missing IPC handler: ${channel}`)
  return registered
}

beforeEach(async () => {
  vi.resetModules()
  mocks.handlers.clear()
  velaHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-model-config-corrupt-'))
  fixtureRoot = velaHome
    velaHome = await (await import('../../services/__tests__/global-data-fixture')).prepareGlobalDataFixture(fixtureRoot)
  const { registerLLMController } = await import('../llm-controller')
  registerLLMController()
})

afterEach(() => {
  delete process.env.AI_NOVEL_VELA_HOME
    delete process.env.AI_NOVEL_APP_DATA_HOME
  fs.rmSync(fixtureRoot, { recursive: true, force: true })
})

describe('model configuration corruption boundary', () => {
  it('persists a numeric thinking mapping across reload and refuses an off value that enables thinking', async () => {
    const profile = { id: 'numeric', protocol: 'openai', reasoningOverride: 'medium', reasoningMapping: {
      adapter: 'openai-thinking-budget', supportedEfforts: ['off', 'medium'], providerValues: { off: 0, medium: 4096 },
    } }
    await expect(handler('llm:save-model')({}, profile)).resolves.toEqual({ success: true })
    const file = path.join(velaHome, 'models.json')
    const before = fs.readFileSync(file)
    vi.resetModules()
    await (await import('../../services/__tests__/global-data-fixture')).prepareGlobalDataFixture(fixtureRoot)
    ;(await import('../llm-controller')).registerLLMController()
    const reloaded = await handler('llm:list-models')({})
    expect(reloaded).toEqual([expect.objectContaining(profile)])
    await expect(handler('llm:save-model')({}, { ...profile, reasoningMapping: {
      ...profile.reasoningMapping, providerValues: { off: 4096, medium: 4096 },
    } })).resolves.toMatchObject({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } })
    expect(fs.readFileSync(file)).toEqual(before)
  })
  it('saves a validated advanced mapping and rejects malformed mappings without changing the file', async () => {
    const profile = { id: 'mapped', protocol: 'openai', reasoningMapping: {
      adapter: 'openai-reasoning-effort', supportedEfforts: ['xhigh'], providerValues: { xhigh: 'Extra' },
    } }
    await expect(handler('llm:save-model')({}, profile)).resolves.toEqual({ success: true })
    const file = path.join(velaHome, 'models.json')
    const before = fs.readFileSync(file)
    expect(JSON.parse(before.toString())[0].reasoningMapping).toEqual(profile.reasoningMapping)
    await expect(handler('llm:save-model')({}, { ...profile, reasoningMapping: {
      ...profile.reasoningMapping, providerValues: { xhigh: 100 },
    } })).resolves.toMatchObject({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } })
    expect(fs.readFileSync(file)).toEqual(before)
  })
  it('saves a Gemini thinking-level mapping only on the Gemini protocol and only with documented levels', async () => {
    const mapping = { adapter: 'gemini-thinking-level', supportedEfforts: ['off', 'high'], providerValues: { off: 'minimal', high: 'high' } }
    await expect(handler('llm:save-model')({}, { id: 'gemini-3', protocol: 'gemini', reasoningMapping: mapping }))
      .resolves.toEqual({ success: true })
    const file = path.join(velaHome, 'models.json')
    const before = fs.readFileSync(file)
    for (const rejected of [
      { id: 'gemini-3', protocol: 'openai', reasoningMapping: mapping },
      { id: 'gemini-3', protocol: 'gemini', reasoningMapping: { ...mapping, providerValues: { off: 'low', high: 'high' } } },
      { id: 'gemini-3', protocol: 'gemini', reasoningMapping: { ...mapping, providerValues: { off: 'minimal', high: 'ultra' } } },
    ]) {
      await expect(handler('llm:save-model')({}, rejected))
        .resolves.toMatchObject({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } })
    }
    expect(fs.readFileSync(file)).toEqual(before)
  })
  it('refuses to overwrite an existing malformed models file when saving a model', async () => {
    const modelsPath = path.join(velaHome, 'models.json')
    const originalBytes = Buffer.from('{BROKEN_MODELS_SECRET_MARKER', 'utf8')
    fs.writeFileSync(modelsPath, originalBytes)

    await expect(handler('llm:save-model')({}, {
      id: 'model-1',
      name: 'Model 1',
    })).resolves.toMatchObject({ success: false, failure: { code: 'LLM_MODEL_CONFIG_CORRUPT' } })
    expect(fs.readFileSync(modelsPath)).toEqual(originalBytes)
  })

  it.each([
    ['llm:set-default-model', 'model-1'],
    ['llm:set-default-embedding-model', 'embedding-1'],
  ])('refuses to overwrite malformed config through %s', async (channel, modelId) => {
    const configPath = path.join(velaHome, 'config.json')
    const originalBytes = Buffer.from('{BROKEN_DEFAULTS_SECRET_MARKER', 'utf8')
    fs.writeFileSync(configPath, originalBytes)

    await expect(handler(channel)({}, modelId)).resolves.toMatchObject({
      success: false,
      failure: { code: 'LLM_GLOBAL_CONFIG_CORRUPT' },
    })
    expect(fs.readFileSync(configPath)).toEqual(originalBytes)
  })

  it.each(['llm:get-default-model', 'llm:get-default-embedding-model', 'llm:get-default-rerank-model'])('%s：旧配置里没有这一项时返回 null', async channel => {
    fs.writeFileSync(path.join(velaHome, 'config.json'), '{}')
    await expect(handler(channel)({})).resolves.toBeNull()
  })

  it('creates missing model and defaults files through the same public handlers', async () => {
    await expect(handler('llm:save-model')({}, {
      id: 'model-1',
      name: 'Model 1',
    })).resolves.toEqual({ success: true })
    await expect(handler('llm:set-default-model')({}, 'model-1')).resolves.toEqual({ success: true })

    expect(JSON.parse(fs.readFileSync(path.join(velaHome, 'models.json'), 'utf8')))
      .toEqual([expect.objectContaining({ id: 'model-1' })])
    expect(JSON.parse(fs.readFileSync(path.join(velaHome, 'config.json'), 'utf8')))
      .toMatchObject({ defaultModelId: 'model-1' })
  })

  it('validates reasoningMappingProvenance, strips orphan provenance, and loads legacy profiles without provenance', async () => {
    const legacy = {
      id: 'legacy-manual',
      protocol: 'openai',
      provider: 'custom',
      baseUrl: 'https://relay.example/v1',
      modelName: 'legacy-model',
      reasoningMapping: { adapter: 'openai-reasoning-effort', supportedEfforts: ['low'], providerValues: { low: 'low' } },
    }
    const file = path.join(velaHome, 'models.json')
    fs.writeFileSync(file, JSON.stringify([legacy]))
    const loaded = await handler('llm:list-models')({}) as Array<Record<string, unknown>>
    expect(loaded[0].reasoningMappingProvenance).toBeUndefined()

    await expect(handler('llm:save-model')({}, {
      ...legacy,
      reasoningMappingProvenance: { source: 'probed', probedFor: { protocol: 'openai', requestUrl: '', modelName: 'x' }, probedAt: 'not-a-date' },
    })).resolves.toMatchObject({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } })

    const rawUrlProvenance = {
      source: 'probed',
      probedFor: {
        protocol: 'openai',
        requestUrl: 'https://relay.example/v1/chat/completions?api_key=secret-123456',
        modelName: 'legacy-model',
      },
      probedAt: '2026-12-19T12:00:00.000Z',
    }
    await expect(handler('llm:save-model')({}, {
      ...legacy,
      reasoningMappingProvenance: rawUrlProvenance,
    })).resolves.toMatchObject({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } })

    const validProvenance = {
      source: 'probed',
      probedFor: {
        protocol: 'openai',
        requestUrl: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        modelName: 'legacy-model',
      },
      probedAt: '2026-12-19T12:00:00.000Z',
    }
    await expect(handler('llm:save-model')({}, {
      ...legacy,
      reasoningMapping: undefined,
      reasoningMappingProvenance: validProvenance,
    })).resolves.toEqual({ success: true })
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Array<Record<string, unknown>>
    expect(saved[0].reasoningMappingProvenance).toBeUndefined()
  })

  it('guards malformed model in llm:probe-reasoning and supports llm:cancel-probe-reasoning', async () => {
    await expect(handler('llm:probe-reasoning')({ sender: { id: 7 } }, null))
      .resolves.toMatchObject({ status: 'error', attempts: [] })
    await expect(handler('llm:cancel-probe-reasoning')({ sender: { id: 7 } }))
      .resolves.toEqual({ success: true })

    const http = await import('node:http')
    const server = http.createServer(() => {})
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address() as { port: number }
    const sender = { id: 42, once: vi.fn(), removeListener: vi.fn() }
    try {
      const flight = handler('llm:probe-reasoning')({ sender }, {
        id: 'cancel-me',
        name: 'Cancel Me',
        provider: 'custom',
        protocol: 'openai',
        modelName: 'test-model',
        apiKey: '',
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        temperature: 0.7,
        maxTokens: 1024,
        purposes: ['generation'],
      })
      await new Promise(resolve => setTimeout(resolve, 50))
      await handler('llm:cancel-probe-reasoning')({ sender })
      await expect(flight).resolves.toMatchObject({ status: 'error', error: 'PROBE_CANCELLED' })
      expect(sender.once).toHaveBeenCalledWith('destroyed', expect.any(Function))
      expect(sender.removeListener).toHaveBeenCalledWith('destroyed', expect.any(Function))
    } finally {
      server.closeAllConnections?.()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
