import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { resolveAutoProbeFingerprint } from '../../../src/shared/reasoning-auto-probe'
import type {
  ReasoningAutoProbeEvent,
  ReasoningAutoProbeRecord,
  ReasoningProbeResult,
  VerifiedReasoningMapping,
} from '../../../src/shared/reasoning-types'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  models: { current: [] as unknown[] },
  globalConfig: { current: {} as Record<string, unknown> },
  failModelsWrite: { current: false },
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: vi.fn(),
    getAllWindows: vi.fn(() => []),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      mocks.handlers.set(channel, handler)
    }),
  },
}))

vi.mock('../../utils/config-utils', () => ({
  MODELS_CONFIG_PATH: 'models.json',
  GLOBAL_CONFIG_PATH: 'config.json',
  DEFAULT_GLOBAL_CONFIG: {},
  readJsonFile: vi.fn((filePath: string, fallback: unknown) => {
    if (filePath === 'models.json') return structuredClone(mocks.models.current)
    if (filePath === 'config.json') return structuredClone(mocks.globalConfig.current)
    return fallback
  }),
  tryReadJsonFile: vi.fn((filePath: string) => ({
    status: 'ok',
    value: structuredClone(filePath === 'models.json' ? mocks.models.current : mocks.globalConfig.current),
  })),
  writeJsonFile: vi.fn((filePath: string, value: unknown) => {
    if (filePath === 'models.json') {
      if (mocks.failModelsWrite.current) throw new Error('DISK_WRITE_FAILED')
      mocks.models.current = structuredClone(value) as unknown[]
    }
    if (filePath === 'config.json') mocks.globalConfig.current = structuredClone(value) as Record<string, unknown>
  }),
}))

vi.mock('../../llm/llm-factory', () => ({ LLMFactory: { getProvider: vi.fn() } }))

import { registerLLMController } from '../llm-controller'

const LOW_MAPPING: VerifiedReasoningMapping = {
  adapter: 'openai-reasoning-effort',
  supportedEfforts: ['low'],
  providerValues: { low: 'low' },
}

function modelProfile(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: 'm1',
    name: 'Custom Flash',
    provider: 'custom',
    protocol: 'openai',
    modelName: 'acme/flash-v1',
    apiKey: 'sk-test-controller-key-123456',
    baseUrl: 'https://compatible.example/v1',
    temperature: 0.7,
    maxTokens: 4096,
    purposes: ['generation'],
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => { resolve = res })
  return { promise, resolve }
}

const stored = () => mocks.models.current[0] as ModelProfile
const call = (channel: string, ...args: unknown[]) => mocks.handlers.get(channel)!({}, ...args)

beforeEach(() => {
  mocks.handlers.clear()
  mocks.models.current = [modelProfile()]
  mocks.globalConfig.current = {}
  mocks.failModelsWrite.current = false
})

describe('llm-controller auto reasoning probe', () => {
  it('validates modelId and ignores renderer-supplied reasoningAutoProbe on save', async () => {
    const events: ReasoningAutoProbeEvent[] = []
    registerLLMController({ emitAutoProbe: e => events.push(e) })

    expect(await call('llm:auto-probe-reasoning', '')).toEqual({ started: false })
    expect(await call('llm:auto-probe-reasoning', '   ')).toEqual({ started: false })
    expect(await call('llm:auto-probe-reasoning', 123)).toEqual({ started: false })

    const forged = {
      ...modelProfile(),
      reasoningAutoProbe: {
        status: 'uncontrollable',
        probedFor: resolveAutoProbeFingerprint(modelProfile())!,
        probedAt: '2026-12-19T00:00:00.000Z',
      } satisfies ReasoningAutoProbeRecord,
    }
    expect(await call('llm:save-model', forged)).toEqual({ success: true })
    expect(stored().reasoningAutoProbe).toBeUndefined()
  })

  it('preserves probed mapping when saving an old draft with only display name and temperature changed', async () => {
    const base = modelProfile()
    const fp = resolveAutoProbeFingerprint(base)!
    const events: ReasoningAutoProbeEvent[] = []
    const probe = vi.fn(async (): Promise<ReasoningProbeResult> => ({
      status: 'probed',
      attempts: [],
      mapping: LOW_MAPPING,
      provenance: { source: 'probed', probedFor: fp, probedAt: '2026-12-19T00:00:00.000Z' },
    }))
    registerLLMController({ emitAutoProbe: e => events.push(e), probe })

    expect(await call('llm:auto-probe-reasoning', 'm1')).toEqual({ started: true })
    await vi.waitFor(() => expect(stored().reasoningMapping).toEqual(LOW_MAPPING))

    expect(await call('llm:save-model', modelProfile({ name: 'Renamed', temperature: 0.4 }))).toEqual({ success: true })
    expect(stored().name).toBe('Renamed')
    expect(stored().temperature).toBe(0.4)
    expect(stored().reasoningMapping).toEqual(LOW_MAPPING)
    expect(stored().reasoningMappingProvenance).toMatchObject({ source: 'probed', probedFor: fp })
  })

  it('does not cancel in-flight auto probe when saving display name only, and merges cleanly', async () => {
    const base = modelProfile()
    const fp = resolveAutoProbeFingerprint(base)!
    const gate = deferred<ReasoningProbeResult>()
    const events: ReasoningAutoProbeEvent[] = []
    let aborted = false
    registerLLMController({
      emitAutoProbe: e => events.push(e),
      probe: (_model, signal) => {
        signal?.addEventListener('abort', () => { aborted = true })
        return gate.promise
      },
    })

    expect(await call('llm:auto-probe-reasoning', 'm1')).toEqual({ started: true })
    expect(await call('llm:save-model', modelProfile({ name: 'New Name' }))).toEqual({ success: true })
    expect(aborted).toBe(false)

    gate.resolve({
      status: 'probed',
      attempts: [],
      mapping: LOW_MAPPING,
      provenance: { source: 'probed', probedFor: fp, probedAt: '2026-12-19T00:00:00.000Z' },
    })
    await vi.waitFor(() => expect(events.some(e => e.phase === 'probed')).toBe(true))
    expect(stored().name).toBe('New Name')
    expect(stored().reasoningMapping).toEqual(LOW_MAPPING)
  })

  it('clears mapping, provenance, and autoProbe record on explicit clearReasoningMapping option', async () => {
    const base = modelProfile()
    const fp = resolveAutoProbeFingerprint(base)!
    mocks.models.current = [{
      ...base,
      reasoningMapping: LOW_MAPPING,
      reasoningMappingProvenance: { source: 'probed', probedFor: fp, probedAt: '2026-12-19T00:00:00.000Z' },
      reasoningAutoProbe: { status: 'uncontrollable', probedFor: fp, probedAt: '2026-12-19T00:00:00.000Z' },
    }]
    registerLLMController({ emitAutoProbe: vi.fn() })

    expect(await call('llm:save-model', modelProfile(), { clearReasoningMapping: true })).toEqual({ success: true })
    expect(stored().reasoningMapping).toBeUndefined()
    expect(stored().reasoningMappingProvenance).toBeUndefined()
    expect(stored().reasoningAutoProbe).toBeUndefined()
  })

  it('cancels in-flight auto probe on delete-model and manual probe-reasoning', async () => {
    const gate = deferred<ReasoningProbeResult>()
    const events: ReasoningAutoProbeEvent[] = []
    let aborted = false
    const probe = vi.fn(async (_model: ModelProfile, signal?: AbortSignal) => {
      if (probe.mock.calls.length === 1) {
        signal?.addEventListener('abort', () => { aborted = true })
        return gate.promise
      }
      return { status: 'non-reasoning' as const, attempts: [] }
    })
    registerLLMController({
      emitAutoProbe: e => events.push(e),
      probe,
    })

    expect(await call('llm:auto-probe-reasoning', 'm1')).toEqual({ started: true })
    expect(await call('llm:probe-reasoning', modelProfile())).toEqual({ status: 'non-reasoning', attempts: [] })
    expect(probe).toHaveBeenCalledTimes(2)
    expect(aborted).toBe(true)
    expect(events.map(e => e.phase)).toEqual(['running', 'settled'])

    aborted = false
    const gate2 = deferred<ReasoningProbeResult>()
    const events2: ReasoningAutoProbeEvent[] = []
    mocks.handlers.clear()
    registerLLMController({
      emitAutoProbe: e => events2.push(e),
      probe: (_model, signal) => {
        signal?.addEventListener('abort', () => { aborted = true })
        return gate2.promise
      },
    })
    expect(await call('llm:auto-probe-reasoning', 'm1')).toEqual({ started: true })
    await call('llm:delete-model', 'm1')
    expect(aborted).toBe(true)
    expect(mocks.models.current).toEqual([])
    gate2.resolve({ status: 'non-reasoning', attempts: [] })
    await Promise.resolve()
    expect(mocks.models.current).toEqual([])
    expect(events2.map(e => e.phase)).toEqual(['running', 'settled'])
  })

  it('does not cancel in-flight auto probe when save-model or delete-model fails to write disk', async () => {
    const gate = deferred<ReasoningProbeResult>()
    const events: ReasoningAutoProbeEvent[] = []
    let aborted = false
    registerLLMController({
      emitAutoProbe: e => events.push(e),
      probe: (_model, signal) => {
        signal?.addEventListener('abort', () => { aborted = true })
        return gate.promise
      },
    })

    expect(await call('llm:auto-probe-reasoning', 'm1')).toEqual({ started: true })
    mocks.failModelsWrite.current = true
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await call('llm:save-model', modelProfile(), { clearReasoningMapping: true })).toMatchObject({ success: false })
      expect(aborted).toBe(false)
      expect(await call('llm:delete-model', 'm1')).toMatchObject({ success: false })
      expect(aborted).toBe(false)
    } finally {
      errorSpy.mockRestore()
    }
    expect(events.map(e => e.phase)).toEqual(['running'])
  })

  it('cancels in-flight auto probe when apiKey or purposes change', async () => {
    for (const patch of [{ apiKey: 'sk-replaced-key-999999' }, { purposes: ['generation', 'embedding'] }] as Partial<ModelProfile>[]) {
      mocks.handlers.clear()
      mocks.models.current = [modelProfile()]
      const gate = deferred<ReasoningProbeResult>()
      const events: ReasoningAutoProbeEvent[] = []
      let aborted = false
      registerLLMController({
        emitAutoProbe: e => events.push(e),
        probe: (_model, signal) => {
          signal?.addEventListener('abort', () => { aborted = true })
          return gate.promise
        },
      })

      expect(await call('llm:auto-probe-reasoning', 'm1')).toEqual({ started: true })
      expect(await call('llm:save-model', modelProfile(patch))).toEqual({ success: true })
      expect(aborted).toBe(true)
      expect(events.map(e => e.phase)).toEqual(['running', 'settled'])
    }
  })

  it('rejects non-string incoming identity fields instead of silently saving corrupted profile', async () => {
    registerLLMController({ emitAutoProbe: vi.fn() })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const result = await call('llm:save-model', { ...modelProfile(), baseUrl: 123 })
      expect(result).toMatchObject({ success: false })
    } finally {
      errorSpy.mockRestore()
    }
    expect(stored().baseUrl).toBe('https://compatible.example/v1')
  })

  it('strips stale probed mapping on identity change while allowing explicit manual mapping', async () => {
    const base = modelProfile()
    const oldFp = resolveAutoProbeFingerprint(base)!
    registerLLMController({ emitAutoProbe: vi.fn() })

    expect(await call('llm:save-model', modelProfile({
      modelName: 'acme/flash-v2',
      reasoningMapping: LOW_MAPPING,
      reasoningMappingProvenance: { source: 'probed', probedFor: oldFp, probedAt: '2026-12-19T00:00:00.000Z' },
    }))).toEqual({ success: true })
    expect(stored().modelName).toBe('acme/flash-v2')
    expect(stored().reasoningMapping).toBeUndefined()
    expect(stored().reasoningMappingProvenance).toBeUndefined()

    expect(await call('llm:save-model', modelProfile({
      modelName: 'acme/flash-v3',
      reasoningMapping: LOW_MAPPING,
      reasoningMappingProvenance: { source: 'manual' },
    }))).toEqual({ success: true })
    expect(stored().modelName).toBe('acme/flash-v3')
    expect(stored().reasoningMapping).toEqual(LOW_MAPPING)
    expect(stored().reasoningMappingProvenance).toEqual({ source: 'manual' })
  })

  it('silently strips malformed reasoningAutoProbe on load and save without throwing', async () => {
    mocks.models.current = [{ ...modelProfile(), reasoningAutoProbe: { status: 'probed', bad: 1 } }]
    registerLLMController({ emitAutoProbe: vi.fn() })

    const listed = await call('llm:list-models') as ModelProfile[]
    expect(listed[0].reasoningAutoProbe).toBeUndefined()
    expect(await call('llm:save-model', modelProfile({ name: 'Clean' }))).toEqual({ success: true })
    expect(stored().name).toBe('Clean')
    expect(stored().reasoningAutoProbe).toBeUndefined()
  })

  it('forwards isModelInGeneration and exposes flushDeferredAutoProbes', async () => {
    const base = modelProfile()
    const fp = resolveAutoProbeFingerprint(base)!
    const events: ReasoningAutoProbeEvent[] = []
    let inGeneration = true
    const controller = registerLLMController({
      emitAutoProbe: e => events.push(e),
      isModelInGeneration: modelId => modelId === 'm1' && inGeneration,
      probe: async () => ({
        status: 'probed',
        attempts: [],
        mapping: LOW_MAPPING,
        provenance: { source: 'probed', probedFor: fp, probedAt: '2026-12-19T00:00:00.000Z' },
      }),
    })

    expect(await call('llm:auto-probe-reasoning', 'm1')).toEqual({ started: true })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(events.map(e => e.phase)).toEqual(['running', 'settled'])
    expect(stored().reasoningMapping).toBeUndefined()

    controller.flushDeferredAutoProbes()
    expect(stored().reasoningMapping).toBeUndefined()

    inGeneration = false
    controller.flushDeferredAutoProbes()
    expect(stored().reasoningMapping).toEqual(LOW_MAPPING)
    expect(events.at(-1)?.phase).toBe('probed')
  })
})
