import { describe, expect, it } from 'vitest'
import type { ModelProfile } from '../ipc-channels'
import { applyModelProfileSelection } from '../model-profile-draft'
import { normalizeModelProfiles } from '../../../electron/utils/model-profiles'
import {
  applyAutoProbeResultToStoredModel,
  isAutoProbeCoverageComplete,
  isAutoReasoningProbeEligible,
  isMatchingAutoProbeRecord,
  resolveAutoProbeFingerprint,
} from '../reasoning-auto-probe'
import {
  isReasoningAutoProbeRecord,
  type ReasoningAutoProbeRecord,
  type ReasoningMappingProvenance,
  type ReasoningProbeResult,
  type VerifiedReasoningMapping,
} from '../reasoning-types'

function customModel(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: 'm1',
    name: 'Custom Flash',
    provider: 'custom',
    protocol: 'openai',
    modelName: 'acme/flash-v1',
    apiKey: 'test-key-value-placeholder',
    baseUrl: 'https://example.com/v1',
    temperature: 0.7,
    maxTokens: 4096,
    purposes: ['generation'],
    ...overrides,
  }
}

const VALID_LOW_MAPPING: VerifiedReasoningMapping = {
  adapter: 'openai-reasoning-effort',
  supportedEfforts: ['low'],
  providerValues: { low: 'low' },
}

function probedProvenance(model: ModelProfile, probedAt = '2026-12-19T00:00:00.000Z'): ReasoningMappingProvenance {
  const probedFor = resolveAutoProbeFingerprint(model)!
  return {
    source: 'probed',
    probedFor,
    probedAt,
  }
}

function autoProbeRecord(
  model: ModelProfile,
  status: ReasoningAutoProbeRecord['status'] = 'uncontrollable',
  probedAt = '2026-12-19T00:00:00.000Z',
): ReasoningAutoProbeRecord {
  return {
    status,
    probedFor: resolveAutoProbeFingerprint(model)!,
    probedAt,
  }
}

describe('isReasoningAutoProbeRecord', () => {
  it('accepts valid terminal records with exact keys', () => {
    const model = customModel()
    for (const status of ['non-reasoning', 'uncontrollable', 'unobservable'] as const) {
      expect(isReasoningAutoProbeRecord(autoProbeRecord(model, status))).toBe(true)
    }
  })

  it('rejects probed status, extra keys, malformed timestamps, and invalid fingerprints', () => {
    const model = customModel()
    const valid = autoProbeRecord(model)
    expect(isReasoningAutoProbeRecord({ ...valid, status: 'probed' })).toBe(false)
    expect(isReasoningAutoProbeRecord({ ...valid, status: 'error' })).toBe(false)
    expect(isReasoningAutoProbeRecord({ ...valid, extra: true })).toBe(false)
    expect(isReasoningAutoProbeRecord({ ...valid, probedAt: 'not-a-date' })).toBe(false)
    expect(isReasoningAutoProbeRecord({ ...valid, probedFor: { ...valid.probedFor, requestUrl: 'https://example.com/v1' } })).toBe(false)
    expect(isReasoningAutoProbeRecord({ ...valid, probedFor: { ...valid.probedFor, extra: 'x' } })).toBe(false)
    expect(isReasoningAutoProbeRecord(null)).toBe(false)
  })
})

describe('isAutoReasoningProbeEligible', () => {
  it('accepts legacy unprobed OpenAI-compatible generation models and local keyless endpoints', () => {
    expect(isAutoReasoningProbeEligible(customModel())).toBe(true)
    expect(isAutoReasoningProbeEligible(customModel({
      provider: 'ollama',
      apiKey: '',
      baseUrl: 'http://127.0.0.1:11434/v1',
    }))).toBe(true)
    expect(isAutoReasoningProbeEligible(customModel({
      provider: 'lmstudio',
      apiKey: '',
      baseUrl: 'http://localhost:1234/v1',
    }))).toBe(true)
  })

  it('excludes non-generation, mixed-purpose, non-openai, novelai, keyless remote, and preset models', () => {
    expect(isAutoReasoningProbeEligible(customModel({ purposes: ['embedding'] }))).toBe(false)
    expect(isAutoReasoningProbeEligible(customModel({ purposes: ['rerank'] }))).toBe(false)
    expect(isAutoReasoningProbeEligible(customModel({ purposes: ['generation', 'embedding'] }))).toBe(false)
    expect(isAutoReasoningProbeEligible(customModel({ purposes: ['generation', 'rerank'] }))).toBe(false)
    expect(isAutoReasoningProbeEligible(customModel({ purposes: ['summary'] }))).toBe(false)
    expect(isAutoReasoningProbeEligible(customModel({ protocol: 'anthropic' }))).toBe(false)
    expect(isAutoReasoningProbeEligible(customModel({ provider: 'novelai' }))).toBe(false)
    expect(isAutoReasoningProbeEligible(customModel({ apiKey: '' }))).toBe(false)
    expect(isAutoReasoningProbeEligible(customModel({ baseUrl: 'not-a-url' }))).toBe(false)
    expect(isAutoReasoningProbeEligible(customModel({
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      modelName: 'deepseek-v4-flash',
    }))).toBe(false)
  })

  it('skips any existing mapping, malformed provenance, or matching terminal auto-probe record', () => {
    const base = customModel()
    expect(isAutoReasoningProbeEligible({ ...base, reasoningMapping: VALID_LOW_MAPPING })).toBe(false)
    expect(isAutoReasoningProbeEligible({
      ...base,
      reasoningMappingProvenance: { source: 'broken' } as unknown as ReasoningMappingProvenance,
    })).toBe(false)
    expect(isAutoReasoningProbeEligible({
      ...base,
      reasoningAutoProbe: autoProbeRecord(base, 'uncontrollable'),
    })).toBe(false)
  })

  it('allows probing again when auto-probe record is malformed or stale', () => {
    const base = customModel()
    const stale = autoProbeRecord(customModel({ modelName: 'acme/old-model' }), 'uncontrollable')
    expect(isMatchingAutoProbeRecord({ ...base, reasoningAutoProbe: stale })).toBe(false)
    expect(isAutoReasoningProbeEligible({ ...base, reasoningAutoProbe: stale })).toBe(true)
    expect(isAutoReasoningProbeEligible({
      ...base,
      reasoningAutoProbe: { bad: true } as unknown as ReasoningAutoProbeRecord,
    })).toBe(true)
  })
})

describe('applyAutoProbeResultToStoredModel', () => {
  it('writes probed mapping and clears reasoningAutoProbe when fingerprint still matches', () => {
    const model = customModel({
      reasoningAutoProbe: autoProbeRecord(customModel({ modelName: 'acme/old-model' })),
    })
    const fp = resolveAutoProbeFingerprint(model)!
    const provenance = probedProvenance(model)
    const result: ReasoningProbeResult = {
      status: 'probed',
      attempts: [],
      mapping: VALID_LOW_MAPPING,
      provenance,
    }
    const updated = applyAutoProbeResultToStoredModel(model, fp, result)
    expect(updated).not.toBeNull()
    expect(updated?.reasoningMapping).toEqual(VALID_LOW_MAPPING)
    expect(updated?.reasoningMappingProvenance).toEqual(provenance)
    expect(updated?.reasoningAutoProbe).toBeUndefined()
  })

  it('writes terminal status record with injected clock and leaves mapping empty', () => {
    const model = customModel()
    const fp = resolveAutoProbeFingerprint(model)!
    const updated = applyAutoProbeResultToStoredModel(
      model,
      fp,
      { status: 'unobservable', attempts: [] },
      () => '2026-12-19T12:00:00.000Z',
    )
    expect(updated?.reasoningMapping).toBeUndefined()
    expect(updated?.reasoningAutoProbe).toEqual({
      status: 'unobservable',
      probedFor: fp,
      probedAt: '2026-12-19T12:00:00.000Z',
    })
  })

  it('returns null for non-terminal statuses, changed fingerprint, or ineligible stored model', () => {
    const model = customModel()
    const fp = resolveAutoProbeFingerprint(model)!
    expect(applyAutoProbeResultToStoredModel(model, fp, { status: 'error', attempts: [] })).toBeNull()
    expect(applyAutoProbeResultToStoredModel(model, fp, { status: 'inconclusive', attempts: [] })).toBeNull()
    expect(applyAutoProbeResultToStoredModel(model, fp, { status: 'unsupported-protocol', attempts: [] })).toBeNull()
    expect(applyAutoProbeResultToStoredModel(
      customModel({ modelName: 'acme/other' }),
      fp,
      { status: 'non-reasoning', attempts: [] },
    )).toBeNull()
    expect(applyAutoProbeResultToStoredModel(
      customModel({ reasoningMapping: VALID_LOW_MAPPING }),
      fp,
      { status: 'non-reasoning', attempts: [] },
    )).toBeNull()
    expect(applyAutoProbeResultToStoredModel(model, fp, {
      status: 'probed',
      attempts: [],
      mapping: VALID_LOW_MAPPING,
      provenance: probedProvenance(customModel({ modelName: 'acme/other' })),
    })).toBeNull()
  })
})

describe('applyModelProfileSelection identity change', () => {
  it('clears reasoningAutoProbe when model identity changes even without a mapping', () => {
    const base = customModel()
    const withRecord: ModelProfile = {
      ...base,
      reasoningAutoProbe: autoProbeRecord(base, 'non-reasoning'),
    }
    const changed = applyModelProfileSelection(withRecord, { modelName: 'acme/flash-v2' })
    expect(changed.reasoningAutoProbe).toBeUndefined()
  })
})

describe('isAutoProbeCoverageComplete and normalizeModelProfiles', () => {
  it('checks all four default-strategy stages when computing coverage completeness', () => {
    const lowOnly = customModel({
      reasoningMapping: VALID_LOW_MAPPING,
      reasoningMappingProvenance: probedProvenance(customModel()),
    })
    expect(isAutoProbeCoverageComplete(lowOnly)).toBe(false)

    const fullEfforts = ['off', 'low', 'medium', 'high', 'xhigh', 'max'] as const
    const full = customModel({
      reasoningMapping: {
        adapter: 'openai-reasoning-effort',
        supportedEfforts: [...fullEfforts],
        providerValues: Object.fromEntries(fullEfforts.map(effort => [effort, effort === 'off' ? 'none' : effort])),
      },
      reasoningMappingProvenance: probedProvenance(customModel()),
    })
    expect(isAutoProbeCoverageComplete(full)).toBe(true)
  })

  it('strips expired reasoningAutoProbe records in normalizeModelProfiles while keeping matching ones', () => {
    const current = customModel()
    const stale = autoProbeRecord(customModel({ modelName: 'acme/old-model' }), 'uncontrollable')
    const matching = autoProbeRecord(current, 'non-reasoning')
    const normalized = normalizeModelProfiles([
      { ...current, reasoningAutoProbe: stale },
      { ...current, id: 'm2', reasoningAutoProbe: matching },
    ])
    expect(normalized[0].reasoningAutoProbe).toBeUndefined()
    expect(normalized[1].reasoningAutoProbe).toEqual(matching)
  })
})
