import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { inspect } from 'node:util'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>() }))

vi.mock('electron', () => ({
  app: { getLocale: () => 'zh-CN' },
  ipcMain: { handle: vi.fn((channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) }) },
}))

vi.mock('../../utils/config-utils', () => ({
  MODELS_CONFIG_PATH: 'models.json',
  GLOBAL_CONFIG_PATH: 'config.json',
  DEFAULT_GLOBAL_CONFIG: {},
  readJsonFile: vi.fn((_path: string, fallback: unknown) => fallback),
  tryReadJsonFile: vi.fn(() => ({ status: 'missing' })),
  writeJsonFile: vi.fn(),
}))

import { registerLLMController } from '../llm-controller'

const logged: unknown[][] = []

beforeAll(() => { registerLLMController() })
beforeEach(() => {
  logged.length = 0
  for (const level of ['error', 'warn', 'log'] as const) vi.spyOn(console, level).mockImplementation((...args) => { logged.push(args) })
})
afterEach(() => { vi.restoreAllMocks() })

const PROTOCOLS = ['openai', 'openai-responses', 'anthropic', 'gemini']
const USES = [...PROTOCOLS.map(protocol => [protocol, 'generation']), ['openai', 'embedding'], ['gemini', 'embedding'], ['openai', 'rerank']]
const ADDRESSES = ['https://FAKE-TOKEN@model.invalid/v1?key=FAKE-QUERY', 'https://author:FAKE-TOKEN@model.invalid/v1', 'model.invalid/v1?key=FAKE-QUERY']

it.each(USES.flatMap(use => ADDRESSES.map(address => [...use, address])))('%s %s：Base URL 里的令牌不进日志和结果（%s）', async (protocol, purpose, baseUrl) => {
  const result = await mocks.handlers.get('llm:test-connection')!({}, { id: 'm', name: 'm', provider: 'custom', protocol, modelName: 'm', apiKey: 'key',
    baseUrl, temperature: 0.7, maxTokens: 256, purposes: [purpose] })
  expect(inspect([logged, result], { depth: 10 })).not.toMatch(/FAKE-(?:TOKEN|QUERY)/u)
})
