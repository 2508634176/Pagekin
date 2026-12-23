import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { createModelExecutionLeaseReceipt } from '../../../electron/services/model-execution-lease'
import type { ModelProfile } from '../ipc-channels'
import { withLearnedContextWindow } from '../model-profile-draft'
import {
  modelExecutionEndpointSubject,
  modelExecutionParamsChanged,
  modelExecutionRevisionInput,
} from '../model-execution-revision'

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const BASE: ModelProfile = {
  id: 'm-1',
  name: 'DeepSeek',
  provider: 'deepseek',
  protocol: 'openai',
  modelName: 'deepseek-v4-flash',
  apiKey: 'sk-a',
  baseUrl: 'https://api.deepseek.com/v1/',
  temperature: 0.7,
  maxTokens: 8192,
  capabilities: {
    contextWindowTokens: 128000,
    maxOutputTokens: 8192,
    reasoning: true,
    structuredOutput: true,
    usage: true,
  },
  purposes: ['generation'],
}

const WITH_MAPPING: ModelProfile = {
  ...BASE,
  reasoningOverride: 'high',
  reasoningMapping: {
    adapter: 'openai-reasoning-effort',
    supportedEfforts: ['low', 'high'],
    providerValues: { low: 'low', high: 'high' },
  },
}

const MINIMAL: ModelProfile = {
  id: 'm-2',
  name: 'Custom',
  provider: 'custom',
  protocol: 'anthropic',
  modelName: 'claude-x',
  apiKey: 'sk-b',
  baseUrl: 'https://proxy.example.com/api/?k=1#frag',
  temperature: 0.5,
  maxTokens: 4096,
  purposes: ['generation'],
}

const EMBED: ModelProfile = {
  id: 'm-3',
  name: 'BGE',
  provider: 'siliconflow',
  protocol: 'openai',
  modelName: 'BAAI/bge-m3',
  apiKey: 'sk-c',
  baseUrl: 'https://api.siliconflow.cn/v1',
  temperature: 0,
  maxTokens: 1024,
  purposes: ['embedding'],
  embeddingOptions: { chunkSize: 800, chunkOverlap: 100, batchSize: 16 },
}

const GOLDEN_REVISIONS = [
  ['base', BASE, '0c0b91733e0281c861b2cae9349676ac6b18f7fb3f2e816ab02c8b3e2f35bbd8', 'a20fa5419acbea81eab68c55ceab027e65c4d92a6206cfe534ce2b3a61381fcb'],
  ['withMapping', WITH_MAPPING, '83f39782c2015661629a82e058424a733b9413a8866405e6818795f3585a72da', 'a20fa5419acbea81eab68c55ceab027e65c4d92a6206cfe534ce2b3a61381fcb'],
  ['minimal', MINIMAL, '362ba805082478e1ba6ab8f6d90e7cefc47f35188d88749f38c5c3e4e749f452', 'e8a18965eb5bd769c6d3a766a35ba709fa6bbebcbc16214aca6355a11a31f09e'],
  ['embed', EMBED, 'a27dca2787d0edac8b958befb57dcf577a057c081871d2a36ae80e7927d3267f', '5343f25134fe274eaf2511525aa42d49cd0ac0a28de8613d9c390ccbda9aeeb7'],
] as const

describe('模型执行修订黄金 SHA-256 契约 (#1426)', () => {
  it.each(GOLDEN_REVISIONS)('%s 投影与既有租约算法产生逐字节一致的黄金 SHA-256', (_label, profile, expectedRevision, expectedEndpoint) => {
    const receipt = createModelExecutionLeaseReceipt(profile, { leaseId: 'golden', createdAt: 0, expiresAt: 1 })
    expect(receipt.modelRevision).toBe(expectedRevision)
    expect(receipt.endpointFingerprint).toBe(expectedEndpoint)

    const input = modelExecutionRevisionInput(profile)
    const subject = modelExecutionEndpointSubject(profile)
    expect(input).not.toBeNull()
    expect(subject).not.toBeNull()
    expect(sha256(input)).toBe(expectedRevision)
    expect(sha256(subject)).toBe(expectedEndpoint)
  })

  it('只改显示名、API Key、等价地址或后台 autoProbe/learnedContextWindow 写回时，判定执行参数未变', () => {
    expect(modelExecutionParamsChanged(BASE, { ...BASE, name: '新显示名' })).toBe(false)
    expect(modelExecutionParamsChanged(BASE, { ...BASE, apiKey: 'sk-rotated' })).toBe(false)
    expect(modelExecutionParamsChanged(BASE, { ...BASE, baseUrl: '  https://api.deepseek.com/v1///?x=1#h  ' })).toBe(false)

    const autoProbedStored: ModelProfile = withLearnedContextWindow({
      ...BASE,
      reasoningMapping: WITH_MAPPING.reasoningMapping,
      reasoningMappingProvenance: {
        source: 'probed',
        probedAt: '2026-12-23T00:00:00.000Z',
        probedFor: { protocol: 'openai', requestUrl: 'https://api.deepseek.com/v1/chat/completions', modelName: 'deepseek-v4-flash' },
      },
    }, 64000)

    expect(modelExecutionParamsChanged(autoProbedStored, { ...BASE, name: '只改名', apiKey: 'sk-next' })).toBe(false)
  })

  it('修改真实执行或能力参数，或显式清除已探测推理映射时，判定执行参数已变', () => {
    expect(modelExecutionParamsChanged(BASE, { ...BASE, modelName: 'deepseek-v4-pro' })).toBe(true)
    expect(modelExecutionParamsChanged(BASE, { ...BASE, baseUrl: 'https://gateway.example.com/v1' })).toBe(true)
    expect(modelExecutionParamsChanged(BASE, { ...BASE, provider: 'custom' })).toBe(true)
    expect(modelExecutionParamsChanged(BASE, { ...BASE, protocol: 'openai-responses' })).toBe(true)
    expect(modelExecutionParamsChanged(BASE, { ...BASE, temperature: 0.2 })).toBe(true)
    expect(modelExecutionParamsChanged(BASE, { ...BASE, maxTokens: 4096 })).toBe(true)
    expect(modelExecutionParamsChanged(BASE, { ...BASE, capabilities: { ...BASE.capabilities!, contextWindowTokens: 64000 } })).toBe(true)
    expect(modelExecutionParamsChanged(BASE, { ...BASE, reasoningOverride: 'off' })).toBe(true)
    expect(modelExecutionParamsChanged(WITH_MAPPING, { ...BASE }, { clearReasoningMapping: true })).toBe(true)
  })
})
