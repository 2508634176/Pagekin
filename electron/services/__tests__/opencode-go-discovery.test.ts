import { describe, expect, it, vi } from 'vitest'

import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { applyModelProfileSelection, resolveContextWindow } from '../../../src/shared/model-profile-draft'
import { resolveGenerationParameters } from '../../llm/generation-parameter-policy'
import { ModelDiscoveryService } from '../model-discovery-service'

const GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1'
const entry = (id: string, type: string, extra: object = {}) => ({ id, object: 'model', name: id.toUpperCase(), type, ...extra })
const LIST = { object: 'list', data: [
  entry('writer', 'chat', { limit: { context: 1_000_000, output: 131_072 }, capabilities: { temperature: true, reasoning: { supported: true } },
    api: { messages: { base_url: 'https://elsewhere.example/anthropic/v1' } }, recommended_api: 'messages' }),
  entry('fixed-sampler', 'chat', { limit: { context: 262_144, output: 65_536 }, capabilities: { temperature: false } }),
  entry('judge', 'decision', { limit: { context: 64_000 } }),
  entry('vector', 'embedding', { limit: { context: 8_192, output: 0 } }),
] }

const profile = (overrides: Partial<ModelProfile> = {}): ModelProfile => ({
  id: 'go', name: 'Go', provider: 'opencode-go', protocol: 'openai', baseUrl: GO_BASE_URL, modelName: '', apiKey: 'fixture-key',
  temperature: 0.7, maxTokens: 65_536, purposes: ['generation'], ...overrides,
})

async function discover(model = profile(), payload: object = LIST) {
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(payload))
  const result = await new ModelDiscoveryService({ fetchImpl }).discoverModels(model)
  if (!result.success) throw new Error(result.reason)
  return { models: result.models, urls: fetchImpl.mock.calls.map(([url]) => String(url)) }
}

describe('OpenCode Go 的模型列表', () => {
  it.each([GO_BASE_URL, 'https://opencode.ai/zen/go/v1'])('%s：写作只列能写文字的模型', async baseUrl => {
    const { models } = await discover(profile({ baseUrl }))
    expect(models.map(({ value }) => value)).toEqual(['writer', 'fixed-sampler'])
  })

  it('模型名前后带空白也照样按类型筛', async () => {
    const { models } = await discover(profile(), { data: [entry('writer', 'chat'), entry(' judge ', 'decision')] })
    expect(models.map(({ value }) => value)).toEqual(['writer'])
  })

  it('检索只列向量模型', async () => {
    const { models } = await discover(profile({ purposes: ['embedding'] }))
    expect(models.map(({ value }) => value)).toEqual(['vector'])
  })

  it('对方只回模型名时照样能选', async () => {
    const { models } = await discover(profile(), { data: [{ id: 'writer', object: 'model' }] })
    expect(models.map(({ value }) => value)).toEqual(['writer'])
  })

  it('别的服务商列表里的 type 不影响可选的模型', async () => {
    const { models } = await discover(profile({ provider: 'custom', baseUrl: 'https://relay.example/v1' }))
    expect(models.map(({ value }) => value)).toEqual(['writer', 'fixed-sampler', 'judge', 'vector'])
  })

  it('列表写了别处的地址，Key 也只发往作者填的地址', async () => {
    const { models, urls } = await discover()
    const selected = applyModelProfileSelection(profile(), { modelName: 'writer' }, models[0].capabilities)
    expect(urls).toEqual([`${GO_BASE_URL}/models`])
    expect(selected).toMatchObject({ baseUrl: GO_BASE_URL, protocol: 'openai' })
    expect(JSON.stringify(models)).not.toContain('elsewhere.example')
  })

  it('选中后填上窗口，来源记服务商', async () => {
    const { models } = await discover()
    const selected = applyModelProfileSelection(profile(), { modelName: 'writer' }, models[0].capabilities)
    expect(resolveContextWindow(selected)).toEqual({ tokens: 1_000_000, source: 'endpoint' })
    expect(selected.capabilities?.maxOutputTokens).toBe(131_072)
  })

  it('不收温度的模型不发温度，换成别的模型后恢复', async () => {
    const { models } = await discover()
    const fixed = applyModelProfileSelection(profile(), { modelName: 'fixed-sampler' }, models[1].capabilities)
    expect(resolveGenerationParameters(fixed, { maxTokens: 512 }).temperature).toBeUndefined()
    const writer = applyModelProfileSelection(fixed, { modelName: 'writer' }, models[0].capabilities)
    expect(resolveGenerationParameters(writer, { maxTokens: 512 }).temperature).toBe(0.7)
    const typed = applyModelProfileSelection(fixed, { modelName: 'typed-by-hand' })
    expect(resolveGenerationParameters(typed, { maxTokens: 512 }).temperature).toBe(0.7)
  })
})
