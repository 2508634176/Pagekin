import { describe, expect, it, vi } from 'vitest'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { resolveAutoProbeFingerprint } from '../../../src/shared/reasoning-auto-probe'
import type {
  ReasoningAutoProbeEvent,
  ReasoningProbeResult,
  VerifiedReasoningMapping,
} from '../../../src/shared/reasoning-types'
import { createAutoReasoningProbeCoordinator } from '../auto-reasoning-probe'

const SECRET_KEY = 'sk-test-secret-value-1234567890'
const SECRET_URL = 'https://secret-endpoint.example.com/v1?api_key=query-secret-987654'

function modelProfile(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: 'm1',
    name: 'Custom Flash',
    provider: 'custom',
    protocol: 'openai',
    modelName: 'acme/flash-v1',
    apiKey: SECRET_KEY,
    baseUrl: SECRET_URL,
    temperature: 0.7,
    maxTokens: 4096,
    purposes: ['generation'],
    ...overrides,
  }
}

const LOW_MAPPING: VerifiedReasoningMapping = {
  adapter: 'openai-reasoning-effort',
  supportedEfforts: ['low'],
  providerValues: { low: 'low' },
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('createAutoReasoningProbeCoordinator', () => {
  it('writes probed mapping, emits running then probed, and ignores repeat schedule', async () => {
    let models = [modelProfile()]
    const events: ReasoningAutoProbeEvent[] = []
    const fp = resolveAutoProbeFingerprint(models[0])!
    const probe = vi.fn(async (): Promise<ReasoningProbeResult> => ({
      status: 'probed',
      attempts: [],
      mapping: LOW_MAPPING,
      provenance: { source: 'probed', probedFor: fp, probedAt: '2026-12-19T00:00:00.000Z' },
    }))
    const coordinator = createAutoReasoningProbeCoordinator({
      loadModelsForUpdate: () => structuredClone(models),
      saveModels: next => { models = structuredClone(next) },
      probe,
      emit: event => events.push(event),
      reportError: vi.fn(),
    })

    expect(coordinator.schedule('m1')).toEqual({ started: true })
    expect(coordinator.schedule('m1')).toEqual({ started: false })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(events).toEqual([
      { modelId: 'm1', phase: 'running', runId: 1 },
      { modelId: 'm1', phase: 'probed', runId: 1 },
    ])
    expect(models[0].reasoningMapping).toEqual(LOW_MAPPING)
    expect(models[0].reasoningAutoProbe).toBeUndefined()
    expect(JSON.stringify(events)).not.toContain(SECRET_KEY)
    expect(JSON.stringify(events)).not.toContain(SECRET_URL)
    expect(coordinator.schedule('m1')).toEqual({ started: false })
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('emits settled once for error, inconclusive, thrown probe, and failed save with sanitized logs', async () => {
    for (const mode of ['error', 'inconclusive', 'throw', 'save-throw'] as const) {
      let models = [modelProfile()]
      const events: ReasoningAutoProbeEvent[] = []
      const logs: string[] = []
      const coordinator = createAutoReasoningProbeCoordinator({
        loadModelsForUpdate: () => structuredClone(models),
        saveModels: next => {
          if (mode === 'save-throw') throw new Error(`disk fail ${SECRET_KEY} ${SECRET_URL}`)
          models = structuredClone(next)
        },
        probe: async () => {
          if (mode === 'throw') throw new Error(`boom ${SECRET_KEY} ${SECRET_URL}`)
          if (mode === 'save-throw') return { status: 'uncontrollable', attempts: [] }
          return { status: mode, attempts: [] }
        },
        emit: event => events.push(event),
        reportError: message => logs.push(message),
      })

      expect(coordinator.schedule('m1')).toEqual({ started: true })
      await vi.waitFor(() => expect(events).toHaveLength(2))
      expect(events.map(e => e.phase)).toEqual(['running', 'settled'])
      for (const line of logs) {
        expect(line).not.toContain(SECRET_KEY)
        expect(line).not.toContain(SECRET_URL)
        expect(line).not.toContain('query-secret-987654')
      }
    }
  })

  it('does not resurrect deleted model or double-emit after cancel', async () => {
    let models = [modelProfile()]
    const events: ReasoningAutoProbeEvent[] = []
    const gate = deferred<ReasoningProbeResult>()
    let receivedSignal: AbortSignal | undefined
    const coordinator = createAutoReasoningProbeCoordinator({
      loadModelsForUpdate: () => structuredClone(models),
      saveModels: next => { models = structuredClone(next) },
      probe: (_model, signal) => {
        receivedSignal = signal
        return gate.promise
      },
      emit: event => events.push(event),
      reportError: vi.fn(),
    })

    expect(coordinator.schedule('m1')).toEqual({ started: true })
    models = []
    coordinator.cancel('m1')
    expect(receivedSignal?.aborted).toBe(true)
    gate.resolve({ status: 'non-reasoning', attempts: [] })
    await Promise.resolve()
    await Promise.resolve()
    expect(models).toEqual([])
    expect(events).toEqual([
      { modelId: 'm1', phase: 'running', runId: 1 },
      { modelId: 'm1', phase: 'settled', runId: 1 },
    ])
  })

  it('prevents deleted model from resurrecting even when probe finishes before cancel', async () => {
    let models = [modelProfile()]
    const events: ReasoningAutoProbeEvent[] = []
    const gate = deferred<ReasoningProbeResult>()
    const coordinator = createAutoReasoningProbeCoordinator({
      loadModelsForUpdate: () => structuredClone(models),
      saveModels: next => { models = structuredClone(next) },
      probe: () => gate.promise,
      emit: event => events.push(event),
      reportError: vi.fn(),
    })

    expect(coordinator.schedule('m1')).toEqual({ started: true })
    models = []
    gate.resolve({ status: 'non-reasoning', attempts: [] })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(models).toEqual([])
    expect(events.map(e => e.phase)).toEqual(['running', 'settled'])
  })

  it('aborts probe on safety timeout and emits settled once', async () => {
    vi.useFakeTimers()
    try {
      const models = [modelProfile()]
      const events: ReasoningAutoProbeEvent[] = []
      const coordinator = createAutoReasoningProbeCoordinator({
        loadModelsForUpdate: () => structuredClone(models),
        saveModels: vi.fn(),
        probe: (_model, signal) => new Promise<ReasoningProbeResult>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')))
        }),
        emit: event => events.push(event),
        timeoutMs: 50,
        reportError: vi.fn(),
      })

      expect(coordinator.schedule('m1')).toEqual({ started: true })
      await vi.advanceTimersByTimeAsync(60)
      expect(events).toEqual([
        { modelId: 'm1', phase: 'running', runId: 1 },
        { modelId: 'm1', phase: 'settled', runId: 1 },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('emits settled and releases active on safety timeout even when probe ignores AbortSignal', async () => {
    vi.useFakeTimers()
    try {
      const models = [modelProfile()]
      const events: ReasoningAutoProbeEvent[] = []
      const probe = vi.fn(() => new Promise<ReasoningProbeResult>(() => {}))
      const coordinator = createAutoReasoningProbeCoordinator({
        loadModelsForUpdate: () => structuredClone(models),
        saveModels: vi.fn(),
        probe,
        emit: event => events.push(event),
        timeoutMs: 50,
        reportError: vi.fn(),
      })

      expect(coordinator.schedule('m1')).toEqual({ started: true })
      await vi.advanceTimersByTimeAsync(60)
      expect(events).toEqual([
        { modelId: 'm1', phase: 'running', runId: 1 },
        { modelId: 'm1', phase: 'settled', runId: 1 },
      ])
      expect(coordinator.schedule('m1')).toEqual({ started: true })
      expect(probe).toHaveBeenCalledTimes(2)
      coordinator.cancelAll()
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels all active probes on cancelAll', async () => {
    const models = [modelProfile({ id: 'm1' }), modelProfile({ id: 'm2' })]
    const events: ReasoningAutoProbeEvent[] = []
    const signals: AbortSignal[] = []
    const coordinator = createAutoReasoningProbeCoordinator({
      loadModelsForUpdate: () => structuredClone(models),
      saveModels: vi.fn(),
      probe: (_model, signal) => {
        signals.push(signal)
        return new Promise<ReasoningProbeResult>(() => {})
      },
      emit: event => events.push(event),
      reportError: vi.fn(),
    })

    expect(coordinator.schedule('m1')).toEqual({ started: true })
    expect(coordinator.schedule('m2')).toEqual({ started: true })
    coordinator.cancelAll()
    expect(signals.every(signal => signal.aborted)).toBe(true)
    expect(events.filter(event => event.phase === 'settled')).toHaveLength(2)
  })

  it('defers probed write while model is in generation, deduplicates schedule, and flushes via CAS when idle', async () => {
    let models = [modelProfile()]
    let inGeneration = true
    const events: ReasoningAutoProbeEvent[] = []
    const fp = resolveAutoProbeFingerprint(models[0])!
    const probe = vi.fn(async (): Promise<ReasoningProbeResult> => ({
      status: 'probed',
      attempts: [],
      mapping: LOW_MAPPING,
      provenance: { source: 'probed', probedFor: fp, probedAt: '2026-12-19T00:00:00.000Z' },
    }))
    const saveModels = vi.fn((next: ModelProfile[]) => { models = structuredClone(next) })
    const coordinator = createAutoReasoningProbeCoordinator({
      loadModelsForUpdate: () => structuredClone(models),
      saveModels,
      probe,
      emit: event => events.push(event),
      isModelInGeneration: modelId => modelId === 'm1' && inGeneration,
      reportError: vi.fn(),
    })

    expect(coordinator.schedule('m1')).toEqual({ started: true })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(events).toEqual([
      { modelId: 'm1', phase: 'running', runId: 1 },
      { modelId: 'm1', phase: 'settled', runId: 1 },
    ])
    expect(saveModels).not.toHaveBeenCalled()
    expect(models[0].reasoningMapping).toBeUndefined()
    expect(coordinator.schedule('m1')).toEqual({ started: false })
    expect(probe).toHaveBeenCalledTimes(1)

    coordinator.flushDeferred()
    expect(saveModels).not.toHaveBeenCalled()

    inGeneration = false
    coordinator.flushDeferred()
    expect(saveModels).toHaveBeenCalledTimes(1)
    expect(models[0].reasoningMapping).toEqual(LOW_MAPPING)
    expect(events[2]).toEqual({ modelId: 'm1', phase: 'probed', runId: 2 })

    coordinator.flushDeferred()
    expect(saveModels).toHaveBeenCalledTimes(1)
  })

  it('drops deferred probed result on cancel so flushDeferred does not write it', async () => {
    let models = [modelProfile()]
    let inGeneration = true
    const events: ReasoningAutoProbeEvent[] = []
    const fp = resolveAutoProbeFingerprint(models[0])!
    const saveModels = vi.fn((next: ModelProfile[]) => { models = structuredClone(next) })
    const coordinator = createAutoReasoningProbeCoordinator({
      loadModelsForUpdate: () => structuredClone(models),
      saveModels,
      probe: async () => ({
        status: 'probed',
        attempts: [],
        mapping: LOW_MAPPING,
        provenance: { source: 'probed', probedFor: fp, probedAt: '2026-12-19T00:00:00.000Z' },
      }),
      emit: event => events.push(event),
      isModelInGeneration: () => inGeneration,
      reportError: vi.fn(),
    })

    expect(coordinator.schedule('m1')).toEqual({ started: true })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    coordinator.cancel('m1')
    inGeneration = false
    coordinator.flushDeferred()
    expect(saveModels).not.toHaveBeenCalled()
    expect(models[0].reasoningMapping).toBeUndefined()
  })

  it('persists negative terminal status immediately even while model is in generation', async () => {
    let models = [modelProfile()]
    const events: ReasoningAutoProbeEvent[] = []
    const saveModels = vi.fn((next: ModelProfile[]) => { models = structuredClone(next) })
    const coordinator = createAutoReasoningProbeCoordinator({
      loadModelsForUpdate: () => structuredClone(models),
      saveModels,
      probe: async () => ({ status: 'uncontrollable', attempts: [] }),
      emit: event => events.push(event),
      isModelInGeneration: () => true,
      reportError: vi.fn(),
    })

    expect(coordinator.schedule('m1')).toEqual({ started: true })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(events).toEqual([
      { modelId: 'm1', phase: 'running', runId: 1 },
      { modelId: 'm1', phase: 'uncontrollable', runId: 1 },
    ])
    expect(saveModels).toHaveBeenCalledTimes(1)
    expect(models[0].reasoningAutoProbe?.status).toBe('uncontrollable')
  })
})
