import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import type { Locale } from '../../../i18n/types'
import type { ModelProfile } from '../../../shared/ipc-channels'
import { resolveReasoningRequestFingerprint } from '../../../shared/openai-compatible-endpoint'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import StageSettings from '../../stage/settings/StageSettings'

const originalLayoutState = useLayoutStore.getState()
const originalLLMState = useLLMStore.getState()
const originalLocaleState = useLocaleStore.getState()
const originalProjectState = useProjectStore.getState()

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined

function model(): ModelProfile {
  return {
    id: 'advanced-grok',
    name: 'Advanced Grok',
    provider: 'xai',
    protocol: 'openai',
    modelName: 'grok-4.5',
    apiKey: 'browser-fixture-credential',
    baseUrl: 'https://api.x.ai/v1',
    temperature: 0.35,
    maxTokens: 6000,
    capabilities: {
      contextWindowTokens: 500_000,
      maxOutputTokens: 6000,
      reasoning: true,
      structuredOutput: true,
      usage: true,
    },
    reasoningOverride: 'max',
    purposes: ['generation'],
  }
}

async function renderSettings(locale: Locale = 'zh-CN') {
  const saveModel = vi.fn(async (profile: ModelProfile) => {
    useLLMStore.setState(state => ({
      models: state.models.map(candidate => candidate.id === profile.id ? profile : candidate),
    }))
    return true
  })
  useLocaleStore.setState({ locale })
  useLayoutStore.setState({ settingsSection: 'llm' })
  useLLMStore.setState({
    models: [model()],
    loaded: true,
    defaultModelId: model().id,
    saveModel,
    testConnection: async () => ({ success: true }),
  })
  ;(window as unknown as { aiNovelAPI: unknown }).aiNovelAPI = {
    invoke: async (channel: string) => channel === 'llm:list-models' ? useLLMStore.getState().models : undefined,
    on: () => () => {},
  }
  useProjectStore.setState({
    currentProject: {
      id: 'advanced-project',
      name: 'Advanced project',
      path: 'C:\\novels\\advanced-project',
      sessionLease: 'advanced-project-lease',
      novelConfig: { creativeStrategy: 'deep-planning' },
    } as never,
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<StageSettings library={false} />))
  return { saveModel }
}

async function clickEdit(label = '编辑') {
  await act(async () => page.getByRole('button', { name: new RegExp(`^${label} ?[「“]`) }).click())
}

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  useLayoutStore.setState(originalLayoutState)
  useLLMStore.setState(originalLLMState)
  useLocaleStore.setState(originalLocaleState)
  useProjectStore.setState(originalProjectState)
  delete (window as unknown as { aiNovelAPI?: unknown }).aiNovelAPI
  vi.restoreAllMocks()
})

describe('advanced model settings', () => {
  it('edits, persists, reopens, and restores model-scoped defaults without changing project strategy', async () => {
    const { saveModel } = await renderSettings()
    await clickEdit()

    expect(document.querySelector('[aria-label="温度"]')).toBeNull()
    expect(document.querySelector('[aria-label="最大输出 Tokens"]')).toBeNull()
    await act(async () => page.getByRole('button', { name: '高级设置', exact: true }).click())

    const temperature = page.getByLabelText('温度')
    const maxOutputTokens = page.getByLabelText('最大输出 Tokens')
    await expect.element(temperature).toHaveValue(0.35)
    await expect.element(maxOutputTokens).toHaveValue(6000)
    expect(document.querySelector('[data-reasoning-status="capped"]')?.textContent).toContain('最高 → 高')

    await act(async () => {
      await temperature.fill('0.9')
      await maxOutputTokens.fill('7000')
      await page.getByLabelText('模型推理覆盖').selectOptions('low')
      await page.getByRole('button', { name: '保存配置', exact: true }).click()
    })
    await vi.waitFor(() => expect(saveModel).toHaveBeenCalledTimes(1))
    expect(useProjectStore.getState().currentProject?.novelConfig.creativeStrategy).toBe('deep-planning')

    await clickEdit()
    await act(async () => page.getByRole('button', { name: '高级设置', exact: true }).click())
    await expect.element(page.getByLabelText('温度')).toHaveValue(0.9)
    await expect.element(page.getByLabelText('最大输出 Tokens')).toHaveValue(7000)
    expect(container?.querySelector('[data-effective-output-limit="6000"]')).not.toBeNull()
    await expect.element(page.getByLabelText('模型推理覆盖')).toHaveValue('low')

    await act(async () => page.getByRole('button', { name: '恢复默认值', exact: true }).click())
    await expect.element(page.getByLabelText('温度')).toHaveValue(0.7)
    await expect.element(page.getByLabelText('最大输出 Tokens')).toHaveValue(8192)
    await expect.element(page.getByLabelText('模型输出容量')).toHaveValue(8192)
    expect(container?.querySelector('[data-effective-output-limit="8192"]')).not.toBeNull()
    await expect.element(page.getByLabelText('模型推理覆盖')).toHaveValue('auto')
    await act(async () => page.getByRole('button', { name: '保存配置', exact: true }).click())

    await clickEdit()
    await act(async () => page.getByRole('button', { name: '高级设置', exact: true }).click())
    await expect.element(page.getByLabelText('温度')).toHaveValue(0.7)
    await expect.element(page.getByLabelText('最大输出 Tokens')).toHaveValue(8192)
    await expect.element(page.getByLabelText('模型推理覆盖')).toHaveValue('auto')
  })

  it('exposes the advanced entry and effective reasoning state in English', async () => {
    await renderSettings('en-US')
    await clickEdit('Edit')
    await expect.element(page.getByRole('button', { name: 'Advanced settings', exact: true })).toBeVisible()
    expect(document.querySelector('[aria-label="Temperature"]')).toBeNull()
    await act(async () => page.getByRole('button', { name: 'Advanced settings', exact: true }).click())
    await expect.element(page.getByLabelText('Temperature')).toBeVisible()
    await expect.element(page.getByLabelText('Max output tokens')).toBeVisible()
    await expect.element(page.getByLabelText('Model reasoning override')).toBeVisible()
    await expect.element(page.getByLabelText('Effective reasoning effort')).toBeVisible()
    await expect.element(page.getByText(/Effective output allowance: 6,000\. /)).toBeVisible()
    await expect.element(page.getByText(/runs started by an older version may be capped at 32,768/)).toBeVisible()
  })

  it('resets an unlisted model to the common 65536 allowance without changing it before the explicit reset', async () => {
    await renderSettings()
    await act(async () => useLLMStore.setState({ models: [{ ...model(), modelName: 'unlisted-model', provider: 'custom', baseUrl: 'https://example.invalid/v1' }] }))
    await clickEdit()
    await act(async () => page.getByRole('button', { name: '高级设置', exact: true }).click())
    await expect.element(page.getByLabelText('最大输出 Tokens')).toHaveValue(6000)
    await act(async () => page.getByRole('button', { name: '恢复默认值', exact: true }).click())
    await expect.element(page.getByLabelText('最大输出 Tokens')).toHaveValue(65536)
    await expect.element(page.getByLabelText('模型输出容量')).toHaveValue(65536)
    expect(container?.querySelector('[data-effective-output-limit="65536"]')).not.toBeNull()
  })

  it('does not ask the author to adjust when the configured output consumes the context window', async () => {
    const { saveModel } = await renderSettings('en-US')
    await clickEdit('Edit')
    await act(async () => {
      await page.getByLabelText('Context Window').fill('8192')
      await page.getByRole('button', { name: 'Advanced settings', exact: true }).click()
      await page.getByLabelText('Max output tokens').fill('8192')
      await page.getByLabelText('Model output capacity').fill('8192')
    })

    expect(container?.querySelector('[data-effective-output-limit="8192"]')).not.toBeNull()
    expect(container?.textContent).not.toContain('leave no safe room')
    expect(container?.querySelector('[role="status"]')).toBeNull()

    await act(async () => page.getByRole('button', { name: 'Save configuration', exact: true }).click())
    await vi.waitFor(() => expect(saveModel).toHaveBeenCalledTimes(1))
  })

  it('标着「实测」时窗口框显示学到的数，不显示拉取的数', async () => {
    await renderSettings()
    const { provider, protocol, baseUrl, modelName } = model()
    await act(async () => useLLMStore.setState({ models: [{ ...model(),
      capabilities: { ...model().capabilities!, contextWindowTokens: 1_048_576 }, capabilitySources: { contextWindowTokens: 'endpoint' },
      learnedContextWindow: { tokens: 32_768, provider, protocol, baseUrl, modelName } }] }))
    await clickEdit()
    await expect.element(page.getByLabelText('上下文窗口')).toHaveValue(32768)
    expect(container?.querySelector('[data-context-window-source="learned"]')).not.toBeNull()
  })
})

it('ignores zero output limits and preserves unknown capability provenance on reset', async () => {
  const { saveModel } = await renderSettings()
  await act(async () => useLLMStore.setState({ models: [{ ...model(), provider: 'custom', modelName: 'unlisted', baseUrl: 'https://example.invalid/v1', capabilities: undefined }] }))
  await clickEdit()
  await act(async () => page.getByRole('button', { name: '高级设置', exact: true }).click())
  await act(async () => page.getByLabelText('最大输出 Tokens').fill('0'))
  expect(container?.querySelector('[data-effective-output-limit="0"]')).toBeNull()
  await expect.element(page.getByText(/请填写最大输出 Tokens/)).toBeVisible()
  expect(container?.textContent).not.toContain('有效输出额度为 未设置')
  await act(async () => page.getByRole('button', { name: '恢复默认值', exact: true }).click())
  await act(async () => page.getByRole('button', { name: '保存配置', exact: true }).click())
  expect(saveModel.mock.calls.at(-1)?.[0].capabilitySources).toMatchObject({ reasoning: 'unknown', structuredOutput: 'unknown', usage: 'unknown' })
})

it('probes reasoning control, displays receipt, applies probed mapping explicitly, and saves provenance', async () => {
  const { saveModel } = await renderSettings()
  const unlisted: ModelProfile = {
    ...model(),
    provider: 'custom',
    protocol: 'openai',
    baseUrl: 'https://relay.example.test/v1',
    modelName: 'custom-thinker',
    reasoningOverride: 'auto',
    reasoningMapping: undefined,
    reasoningMappingProvenance: undefined,
  }
  const probeReasoning = vi.fn(async () => ({
    status: 'probed' as const,
    baseline: {
      reasoningTokens: 800,
      reasoningChars: 1200,
      visibleChars: 0,
      firstVisibleMs: null,
      elapsedMs: 1200,
      abortedEarly: true,
    },
    attempts: [
      {
        axis: 'off' as const,
        adapter: 'openai-reasoning-effort' as const,
        effort: 'off' as const,
        wireSummary: 'reasoning_effort=none',
        httpStatus: 200,
        elapsedMs: 500,
        reasoningTokens: 0,
        reasoningChars: 0,
        visibleChars: 30,
        outcome: 'passed' as const,
      },
      {
        axis: 'low' as const,
        adapter: 'openai-reasoning-effort' as const,
        effort: 'low' as const,
        wireSummary: 'reasoning_effort=low',
        httpStatus: 200,
        elapsedMs: 800,
        reasoningTokens: 80,
        reasoningChars: 120,
        visibleChars: 30,
        outcome: 'passed' as const,
      },
    ],
    mapping: {
      adapter: 'openai-reasoning-effort' as const,
      supportedEfforts: ['off', 'low'] as const,
      providerValues: { off: 'none', low: 'low' },
    },
    provenance: {
      source: 'probed' as const,
      probedFor: {
        protocol: 'openai',
        requestUrl: resolveReasoningRequestFingerprint(unlisted)!,
        modelName: 'custom-thinker',
      },
      probedAt: '2026-12-19T12:00:00.000Z',
    },
  }))
  await act(async () => useLLMStore.setState({ models: [unlisted], probeReasoning }))
  await clickEdit()
  await act(async () => page.getByRole('button', { name: '高级设置', exact: true }).click())
  expect(container?.querySelector('[data-reasoning-mapping-source="none"]')).not.toBeNull()

  await act(async () => page.getByRole('button', { name: '探测思考控制', exact: true }).click())
  await vi.waitFor(() => expect(probeReasoning).toHaveBeenCalledTimes(1))
  await expect.element(page.getByText('已探测到可控参数')).toBeVisible()
  expect(container?.querySelector('[data-reasoning-mapping-source="none"]')).not.toBeNull()

  await act(async () => page.getByRole('button', { name: '应用实测映射', exact: true }).click())
  expect(container?.querySelector('[data-reasoning-mapping-source="probed"]')).not.toBeNull()
  expect(container?.textContent).toContain('实测匹配')

  await act(async () => page.getByText('高级参数映射', { exact: true }).click())
  await act(async () => page.getByRole('button', { name: '应用映射', exact: true }).click())
  expect(container?.querySelector('[data-reasoning-mapping-source="probed"]')).not.toBeNull()

  await act(async () => page.getByRole('button', { name: '保存配置', exact: true }).click())
  await vi.waitFor(() => expect(saveModel).toHaveBeenCalledTimes(1))
  expect(saveModel.mock.calls[0]?.[0].reasoningMappingProvenance?.source).toBe('probed')
})

it('discards stale probe receipt when model identity changes during probing', async () => {
  await renderSettings()
  const unlisted: ModelProfile = {
    ...model(),
    provider: 'custom',
    protocol: 'openai',
    baseUrl: 'https://relay.example.test/v1',
    modelName: 'model-before',
    reasoningOverride: 'auto',
    reasoningMapping: undefined,
    reasoningMappingProvenance: undefined,
  }
  let resolveProbe!: (value: unknown) => void
  const probeReasoning = vi.fn(() => new Promise(resolve => { resolveProbe = resolve }))
  const cancelProbeReasoning = vi.fn(async () => {})
  await act(async () => useLLMStore.setState({ models: [unlisted], probeReasoning: probeReasoning as never, cancelProbeReasoning }))
  await clickEdit()
  await act(async () => page.getByRole('button', { name: '高级设置', exact: true }).click())
  await act(async () => page.getByRole('button', { name: '探测思考控制', exact: true }).click())
  await vi.waitFor(() => expect(probeReasoning).toHaveBeenCalledTimes(1))

  await act(async () => page.getByPlaceholder('https://api.openai.com').fill('https://other.example.test/v1'))
  expect(cancelProbeReasoning).toHaveBeenCalledTimes(1)
  await act(async () => {
    resolveProbe({
      status: 'probed',
      attempts: [],
      mapping: { adapter: 'openai-reasoning-effort', supportedEfforts: ['low'], providerValues: { low: 'low' } },
      provenance: {
        source: 'probed',
        probedFor: {
          protocol: 'openai',
          requestUrl: resolveReasoningRequestFingerprint(unlisted)!,
          modelName: 'model-before',
        },
        probedAt: '2026-12-19T12:00:00.000Z',
      },
    })
  })
  expect(container?.querySelector('[data-reasoning-probe-receipt]')).toBeNull()
  expect(container?.querySelector('[data-reasoning-mapping-source="none"]')).not.toBeNull()
})

it('hides apply button for probed results on a built-in preset model', async () => {
  await renderSettings()
  const probeReasoning = vi.fn(async () => ({
    status: 'probed' as const,
    attempts: [],
    mapping: { adapter: 'openai-reasoning-effort' as const, supportedEfforts: ['low'] as const, providerValues: { low: 'low' } },
    provenance: {
      source: 'probed' as const,
      probedFor: {
        protocol: 'openai',
        requestUrl: resolveReasoningRequestFingerprint(model())!,
        modelName: model().modelName,
      },
      probedAt: '2026-12-19T12:00:00.000Z',
    },
  }))
  await act(async () => useLLMStore.setState({ probeReasoning }))
  await clickEdit()
  await act(async () => page.getByRole('button', { name: '高级设置', exact: true }).click())
  await act(async () => page.getByRole('button', { name: '探测思考控制', exact: true }).click())
  await vi.waitFor(() => expect(probeReasoning).toHaveBeenCalledTimes(1))
  await expect.element(page.getByText('已探测到可控参数')).toBeVisible()
  expect(container?.textContent).not.toContain('应用实测映射')
  expect(container?.textContent).toContain('忽略')
})

it('hides apply button for probed results when a manual mapping overrides an underlying preset', async () => {
  await renderSettings()
  const overridden: ModelProfile = {
    ...model(),
    reasoningMapping: {
      adapter: 'openai-reasoning-effort',
      supportedEfforts: ['low'],
      providerValues: { low: 'low' },
    },
    reasoningMappingProvenance: { source: 'manual' },
  }
  const probeReasoning = vi.fn(async () => ({
    status: 'probed' as const,
    attempts: [],
    mapping: { adapter: 'openai-reasoning-effort' as const, supportedEfforts: ['low'] as const, providerValues: { low: 'low' } },
    provenance: {
      source: 'probed' as const,
      probedFor: {
        protocol: 'openai',
        requestUrl: resolveReasoningRequestFingerprint(overridden)!,
        modelName: overridden.modelName,
      },
      probedAt: '2026-12-19T12:00:00.000Z',
    },
  }))
  await act(async () => useLLMStore.setState({ models: [overridden], probeReasoning }))
  await clickEdit()
  await act(async () => page.getByRole('button', { name: '高级设置', exact: true }).click())
  expect(container?.querySelector('[data-reasoning-mapping-source="manual"]')).not.toBeNull()
  await act(async () => page.getByRole('button', { name: '探测思考控制', exact: true }).click())
  await vi.waitFor(() => expect(probeReasoning).toHaveBeenCalledTimes(1))
  await expect.element(page.getByText('已探测到可控参数')).toBeVisible()
  expect(container?.textContent).not.toContain('应用实测映射')
  expect(container?.textContent).toContain('忽略')
})
