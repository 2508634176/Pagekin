import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelProfile } from '../../../../shared/ipc-channels'
import { resolveAutoProbeFingerprint } from '../../../../shared/reasoning-auto-probe'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useModelSection } from '../../../settings/use-model-section'
import ModelConnectedNotice from '../ModelConnectedNotice'
import ModelProfileList from '../ModelProfileList'
import ModelsSection from '../ModelsSection'

const win = window as unknown as {
  aiNovelAPI?: {
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
    on: (channel: string, listener: (...args: unknown[]) => void) => () => void
  }
}

let host: HTMLDivElement | null = null
let root: Root | null = null

function customModel(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: 'm1',
    name: 'Flash Custom',
    provider: 'custom',
    protocol: 'openai',
    modelName: 'acme/flash-v1',
    apiKey: 'sk-test-placeholder-123456',
    baseUrl: 'https://compatible.example/v1',
    temperature: 0.7,
    maxTokens: 4096,
    purposes: ['generation'],
    ...overrides,
  }
}

function probedModel(efforts: Array<'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'>): ModelProfile {
  const base = customModel()
  const providerValues = Object.fromEntries(efforts.map(e => [e, e === 'off' ? 'none' : e]))
  return {
    ...base,
    reasoningMapping: {
      adapter: 'openai-reasoning-effort',
      supportedEfforts: efforts,
      providerValues,
    },
    reasoningMappingProvenance: {
      source: 'probed',
      probedFor: resolveAutoProbeFingerprint(base)!,
      probedAt: '2026-12-19T00:00:00.000Z',
    },
  }
}

async function render(node: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(node) })
}

beforeEach(() => {
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: null })
  useLLMStore.setState({
    models: [customModel()],
    defaultModelId: 'm1',
    defaultEmbeddingModelId: null,
    defaultRerankModelId: null,
    stageModelIds: {},
    autoProbeStates: {},
    loaded: true,
  })
})

afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  host?.remove()
  root = null
  host = null
  delete win.aiNovelAPI
})

describe('auto reasoning probe UI', () => {
  it('keeps connected notice title intact and renders honest running, partial, and full subtitles', async () => {
    useLLMStore.setState({
      autoProbeStates: { m1: { runId: 1, phase: 'running' } },
    })
    await render(<ModelConnectedNotice model={customModel()} />)
    expect(host!.querySelector('.pi-notice-title')?.textContent).toBe('「Flash Custom」已连通')
    expect(host!.querySelector('[data-auto-probe-notice="running"]')?.textContent).toContain('会发送几次很短的测试请求')

    useLLMStore.setState({
      autoProbeStates: { m1: { runId: 1, phase: 'probed' } },
    })
    await act(async () => { root!.render(<ModelConnectedNotice model={probedModel(['low'])} />) })
    expect(host!.querySelector('.pi-notice-title')?.textContent).toBe('「Flash Custom」已连通')
    expect(host!.querySelector('[data-auto-probe-notice="probed-partial"]')?.textContent).toContain('部分环节仍按服务商默认')

    await act(async () => { root!.render(<ModelConnectedNotice model={probedModel(['off', 'low', 'medium', 'high', 'xhigh', 'max'])} />) })
    expect(host!.querySelector('[data-auto-probe-notice="probed-full"]')?.textContent).toContain('后续按各环节推荐档位运行')
  })

  it('shows running indicator on ModelProfileList only while running', async () => {
    useLLMStore.setState({
      autoProbeStates: { m1: { runId: 1, phase: 'running' } },
    })
    await render(
      <ModelProfileList
        models={[customModel()]}
        defaultId="m1"
        label="AI 模型"
        onEdit={() => {}}
        onSetDefault={() => {}}
        onDelete={() => {}}
      />,
    )
    expect(host!.querySelector('[data-auto-probe-running]')?.textContent).toContain('自动适配思考控制中')

    await act(async () => {
      useLLMStore.setState({ autoProbeStates: { m1: { runId: 1, phase: 'probed' } } })
    })
    expect(host!.querySelector('[data-auto-probe-running]')).toBeNull()
  })

  it('sends clearReasoningMapping and skips auto probe when saving after reset advanced settings', async () => {
    const calls: Array<{ channel: string; args: unknown[] }> = []
    let stored: ModelProfile[] = [probedModel(['low'])]
    win.aiNovelAPI = {
      invoke: async (channel, ...args) => {
        calls.push({ channel, args })
        if (channel === 'llm:list-models') return stored
        if (channel === 'llm:save-model') {
          stored = [args[0] as ModelProfile]
          return { success: true }
        }
        if (channel === 'llm:test-connection') return { success: true }
        if (channel === 'llm:auto-probe-reasoning') return { started: true }
        return undefined
      },
      on: () => () => undefined,
    }
    useLLMStore.setState({ models: stored })
    await render(<ModelsSection purposes={['generation']} header={action => <div>{action}</div>} />)

    const editBtn = [...host!.querySelectorAll('button')].find(btn => btn.textContent?.includes('编辑'))!
    await act(async () => { editBtn.click() })
    const advBtn = [...host!.querySelectorAll('button')].find(btn => btn.textContent?.includes('高级设置'))!
    await act(async () => { advBtn.click() })
    const resetBtn = [...host!.querySelectorAll('button')].find(btn => btn.textContent?.includes('恢复默认值'))!
    await act(async () => { resetBtn.click() })
    const saveBtn = [...host!.querySelectorAll('button')].find(btn => btn.textContent?.includes('保存配置'))!
    await act(async () => { saveBtn.click() })

    await vi.waitFor(() => expect(calls.some(call => call.channel === 'llm:save-model')).toBe(true))
    const saveCall = calls.find(call => call.channel === 'llm:save-model')!
    expect(saveCall.args[1]).toEqual({ clearReasoningMapping: true })
    expect(calls.some(call => call.channel === 'llm:auto-probe-reasoning')).toBe(false)
  })

  it('starts auto probe after save succeeds even when setting the first model as default fails', async () => {
    const previous = useLLMStore.getState()
    const startAutoReasoningProbe = vi.fn(async () => {})
    const saveModel = vi.fn(async (model: ModelProfile) => {
      useLLMStore.setState({ models: [model] })
      return true
    })
    const setDefaultModel = vi.fn(async () => false)
    useLLMStore.setState({
      models: [],
      defaultModelId: null,
      saveModel,
      setDefaultModel,
      startAutoReasoningProbe,
    })
    let saveRef: ((model: ModelProfile, connected: boolean) => Promise<void>) | undefined
    const Harness = () => {
      const section = useModelSection(['generation'])
      saveRef = section.save
      return null
    }
    try {
      await render(<Harness />)
      await act(async () => { await saveRef!(customModel(), true) })
      expect(saveModel).toHaveBeenCalledTimes(1)
      expect(setDefaultModel).toHaveBeenCalledWith('m1')
      expect(startAutoReasoningProbe).toHaveBeenCalledWith('m1')
    } finally {
      useLLMStore.setState({
        saveModel: previous.saveModel,
        setDefaultModel: previous.setDefaultModel,
        startAutoReasoningProbe: previous.startAutoReasoningProbe,
      })
    }
  })
})
