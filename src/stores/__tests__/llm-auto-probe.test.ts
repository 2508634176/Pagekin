import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelProfile } from '../../shared/ipc-channels'
import type { ReasoningAutoProbeEvent } from '../../shared/reasoning-types'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listener: null as ((event: ReasoningAutoProbeEvent) => void) | null,
  unsubscribe: vi.fn(),
}))

vi.mock('../../services/ipc-client', () => ({
  ipc: {
    get isElectron() { return true },
    invoke: mocks.invoke,
    on: vi.fn((_channel: string, handler: (event: ReasoningAutoProbeEvent) => void) => {
      mocks.listener = handler
      return mocks.unsubscribe
    }),
  },
}))

import { followAutoReasoningProbe, useLLMStore } from '../llm-store'

function customModel(id: string): ModelProfile {
  return {
    id,
    name: `Model ${id}`,
    provider: 'custom',
    protocol: 'openai',
    modelName: 'acme/flash',
    apiKey: 'sk-test-placeholder-12345',
    baseUrl: 'https://example.com/v1',
    temperature: 0.7,
    maxTokens: 4096,
    purposes: ['generation'],
  }
}

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.unsubscribe.mockReset()
  mocks.listener = null
  useLLMStore.setState({
    models: [customModel('m1'), customModel('m2')],
    defaultModelId: 'm1',
    defaultEmbeddingModelId: null,
    defaultRerankModelId: null,
    stageModelIds: {},
    autoProbeStates: {},
    loaded: true,
  })
})

describe('useLLMStore auto reasoning probe', () => {
  it('follows auto probe events, drops stale runId, clears settled without reload, and reloads on terminal', async () => {
    mocks.invoke.mockResolvedValue([customModel('m1'), customModel('m2')])
    const stop = followAutoReasoningProbe()
    expect(mocks.listener).toBeTypeOf('function')

    mocks.listener!({ modelId: 'm1', phase: 'running', runId: 2 })
    expect(useLLMStore.getState().autoProbeStates.m1).toEqual({ runId: 2, phase: 'running' })

    mocks.listener!({ modelId: 'm1', phase: 'probed', runId: 1 })
    expect(useLLMStore.getState().autoProbeStates.m1).toEqual({ runId: 2, phase: 'running' })
    expect(mocks.invoke).not.toHaveBeenCalled()

    mocks.listener!({ modelId: 'm1', phase: 'settled', runId: 2 })
    expect(useLLMStore.getState().autoProbeStates.m1).toBeUndefined()
    expect(mocks.invoke).not.toHaveBeenCalled()

    mocks.listener!({ modelId: 'm1', phase: 'running', runId: 3 })
    mocks.listener!({ modelId: 'm1', phase: 'probed', runId: 3 })
    expect(useLLMStore.getState().autoProbeStates.m1).toEqual({ runId: 3, phase: 'probed' })
    expect(mocks.invoke).toHaveBeenCalledWith('llm:list-models')

    stop()
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('prunes removed model states during loadModels and deleteModel', async () => {
    useLLMStore.setState({
      autoProbeStates: {
        m1: { runId: 1, phase: 'probed' },
        m2: { runId: 2, phase: 'running' },
      },
    })
    mocks.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'llm:delete-model') return { success: true, defaultModelId: 'm1' }
      if (channel === 'llm:list-models') return [customModel('m1')]
      return undefined
    })

    expect(await useLLMStore.getState().deleteModel('m2')).toBe(true)
    expect(useLLMStore.getState().autoProbeStates).toEqual({
      m1: { runId: 1, phase: 'probed' },
    })
  })

  it('forwards clearReasoningMapping only when requested and clears stale probed state', async () => {
    useLLMStore.setState({
      autoProbeStates: {
        m1: { runId: 1, phase: 'probed' },
      },
    })
    mocks.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'llm:save-model') return { success: true }
      if (channel === 'llm:list-models') return [customModel('m1')]
      return undefined
    })
    const model = customModel('m1')
    expect(await useLLMStore.getState().saveModel(model)).toBe(true)
    expect(mocks.invoke).toHaveBeenCalledWith('llm:save-model', model)
    expect(useLLMStore.getState().autoProbeStates.m1).toEqual({ runId: 1, phase: 'probed' })

    expect(await useLLMStore.getState().saveModel(model, { clearReasoningMapping: true })).toBe(true)
    expect(mocks.invoke).toHaveBeenCalledWith('llm:save-model', model, { clearReasoningMapping: true })
    expect(useLLMStore.getState().autoProbeStates.m1).toBeUndefined()
  })

  it('swallows loadModels rejection triggered by a terminal auto-probe event', async () => {
    mocks.invoke.mockRejectedValueOnce(new Error('list failed'))
    const stop = followAutoReasoningProbe()
    mocks.listener!({ modelId: 'm1', phase: 'probed', runId: 1 })
    await Promise.resolve()
    await Promise.resolve()
    expect(useLLMStore.getState().autoProbeStates.m1).toEqual({ runId: 1, phase: 'probed' })
    stop()
  })

  it('does not optimistically enter running and swallows startAutoReasoningProbe errors', async () => {
    mocks.invoke.mockRejectedValueOnce(new Error('ipc failed'))
    await expect(useLLMStore.getState().startAutoReasoningProbe('m1')).resolves.toBeUndefined()
    expect(useLLMStore.getState().autoProbeStates).toEqual({})
  })
})
