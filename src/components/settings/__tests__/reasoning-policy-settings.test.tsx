import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import ReasoningPolicySettings from '../ReasoningPolicySettings'
import { resolveReasoningRequestFingerprint } from '../../../shared/openai-compatible-endpoint'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import type { ModelProfile } from '../../../shared/ipc-channels'

const originalProjectState = useProjectStore.getState()
const originalLocaleState = useLocaleStore.getState()

const grok: ModelProfile = {
  id: 'grok-4.5',
  name: 'Grok 4.5',
  provider: 'xai',
  protocol: 'openai',
  modelName: 'grok-4.5',
  apiKey: 'test-key',
  baseUrl: 'https://api.x.ai/v1',
  temperature: 0.7,
  maxTokens: 8192,
  purposes: ['generation'],
  reasoningOverride: 'max',
}

const legacyDeepSeekV4: ModelProfile = {
  ...grok,
  id: 'deepseek-v4-flash',
  name: 'DeepSeek V4 Flash',
  provider: 'deepseek',
  modelName: 'deepseek-v4-flash',
  baseUrl: 'https://api.deepseek.com',
  reasoningOverride: 'auto',
  capabilities: {
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 384_000,
    reasoning: false,
    structuredOutput: true,
    usage: true,
  },
}

afterEach(() => {
  useProjectStore.setState(originalProjectState)
  useLocaleStore.setState(originalLocaleState)
})

describe('reasoning policy settings', () => {
  it('shows both persistence scopes and the requested-to-effective result', () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    useProjectStore.setState({
      currentProject: {
        id: 'project-a',
        name: 'Novel A',
        path: 'C:/projects/A',
        sessionLease: 'lease-a',
        novelConfig: {
          creativeStrategy: 'deep-planning',
          genre: 'fantasy', subGenre: '', targetAudience: 'all', totalChapters: 100,
          wordsPerChapter: 3000, plotStructure: 'three_act', narrativePOV: 'third_limited',
          coreOutline: '', worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '',
        },
        characterStates: '',
        createdAt: '2026-08-16T00:00:00.000Z',
        updatedAt: '2026-08-16T00:00:00.000Z',
      },
    })

    const markup = renderToStaticMarkup(
      <ReasoningPolicySettings model={grok} onModelChange={() => {}} />,
    )

    expect(markup).toContain('创作策略（当前项目）')
    expect(markup).toContain('流畅起草')
    expect(markup).toContain('一致性优先')
    expect(markup).toContain('深度规划')
    expect(markup).toContain('模型推理覆盖')
    expect(markup).toContain('最高 → 高')
    expect(markup).toContain('已限制')
    expect(markup).toContain('关闭')
    expect(markup).toContain('低')
    expect(markup).toContain('中')
    expect(markup).toContain('高')
    expect(markup).toContain('最高')
  })

  it('localizes every reasoning override effort in English', () => {
    useLocaleStore.setState({ locale: 'en-US' })

    const markup = renderToStaticMarkup(
      <ReasoningPolicySettings model={grok} onModelChange={() => {}} />,
    )

    expect(markup).toContain('>Off<')
    expect(markup).toContain('>Low<')
    expect(markup).toContain('>Medium<')
    expect(markup).toContain('>High<')
    expect(markup).toContain('>Max<')
    expect(markup).toContain('Max → High')
  })

  it('shows verified DeepSeek V4 requested-to-effective mappings instead of unsupported', () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    useProjectStore.setState({
      currentProject: {
        id: 'project-deepseek',
        name: 'DeepSeek Novel',
        path: 'C:/projects/deepseek',
        sessionLease: 'lease-deepseek',
        novelConfig: {
          creativeStrategy: 'auto',
          genre: 'fantasy', subGenre: '', targetAudience: 'all', totalChapters: 100,
          wordsPerChapter: 3000, plotStructure: 'three_act', narrativePOV: 'third_limited',
          coreOutline: '', worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '',
        },
        characterStates: '',
        createdAt: '2026-08-16T00:00:00.000Z',
        updatedAt: '2026-08-16T00:00:00.000Z',
      },
    })

    const markup = renderToStaticMarkup(
      <ReasoningPolicySettings model={legacyDeepSeekV4} onModelChange={() => {}} />,
    )

    expect(markup).toContain('低 → 低')
    expect(markup).toContain('已映射')
    expect(markup).not.toContain('不支持 / 不发送参数')
  })

  it('previews the reasoning field each protocol actually sends', () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    const responses: ModelProfile = {
      ...grok,
      id: 'responses',
      provider: 'custom',
      protocol: 'openai-responses',
      modelName: 'gpt-5.5',
      baseUrl: 'https://relay.example/v1',
      reasoningMapping: {
        adapter: 'openai-reasoning-effort',
        supportedEfforts: ['low', 'medium', 'high'],
        providerValues: { low: 'low', medium: 'medium', high: 'high' },
      },
    }
    const wire = (model: ModelProfile) => [...renderToStaticMarkup(
      <ReasoningPolicySettings model={model} onModelChange={() => {}} />,
    ).matchAll(/data-reasoning-wire="[^"]*">([^<]*)</gu)].map(match => match[1])

    expect(wire(responses)).toEqual(['reasoning.effort=high', 'reasoning.effort=high', 'reasoning.effort=high', 'reasoning.effort=high'])
    expect(wire({ ...responses, protocol: 'openai' })).toEqual(['reasoning_effort=high', 'reasoning_effort=high', 'reasoning_effort=high', 'reasoning_effort=high'])
  })

  it('shows post-finalization extraction row with accurate status and enable_thinking=false for SiliconFlow DeepSeek-V4.1-Flash', () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    const siliconV41: ModelProfile = {
      ...grok,
      id: 'silicon-v41',
      name: 'DeepSeek V4.1 Flash',
      provider: 'siliconflow',
      protocol: 'openai',
      modelName: 'deepseek-ai/DeepSeek-V4.1-Flash',
      baseUrl: 'https://api.siliconflow.cn/v1',
      reasoningOverride: 'auto',
    }
    const markup = renderToStaticMarkup(
      <ReasoningPolicySettings model={siliconV41} onModelChange={() => {}} />,
    )
    expect(markup).toContain('定稿提取')
    expect(markup).toContain('enable_thinking=false')
    expect(markup).not.toContain('enable_thinking=true; reasoning_effort=off')
    expect(markup).not.toContain('enable_thinking=true; reasoning.effort=off')
    const wires = [...markup.matchAll(/data-reasoning-wire="[^"]*">([^<]*)</gu)].map(match => match[1])
    expect(wires).toEqual(['enable_thinking=false'])
  })

  it('shows automatic extraction forced to low instead of review high when off is unsupported', () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    const openaiAuto: ModelProfile = {
      ...grok,
      id: 'responses-auto',
      provider: 'custom',
      protocol: 'openai-responses',
      modelName: 'gpt-5.5',
      baseUrl: 'https://relay.example/v1',
      reasoningOverride: 'auto',
      reasoningMapping: {
        adapter: 'openai-reasoning-effort',
        supportedEfforts: ['low', 'medium', 'high'],
        providerValues: { low: 'low', medium: 'medium', high: 'high' },
      },
    }
    const markup = renderToStaticMarkup(
      <ReasoningPolicySettings model={openaiAuto} onModelChange={() => {}} />,
    )
    const statuses = [...markup.matchAll(/data-reasoning-status="([^"]*)"/gu)].map(match => match[1])
    const wires = [...markup.matchAll(/data-reasoning-wire="[^"]*">([^<]*)</gu)].map(match => match[1])
    expect(statuses).toEqual(['mapped', 'mapped', 'mapped', 'forced'])
    expect(wires).toEqual(['reasoning.effort=low', 'reasoning.effort=medium', 'reasoning.effort=high', 'reasoning.effort=low'])
  })

  it('hides the Gemini 3 off-sends-lowest notice when a manual gemini-thinking-level mapping only supports high', () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    const highOnlyGemini: ModelProfile = {
      ...grok,
      id: 'gemini-high-only',
      provider: 'custom',
      protocol: 'gemini',
      modelName: 'gemini-custom',
      baseUrl: 'https://gemini-proxy.example/v1',
      reasoningOverride: 'off',
      reasoningMapping: {
        adapter: 'gemini-thinking-level',
        supportedEfforts: ['high'],
        providerValues: { high: 'high' },
      },
    }
    const highOnlyMarkup = renderToStaticMarkup(
      <ReasoningPolicySettings model={highOnlyGemini} onModelChange={() => {}} />,
    )
    expect(highOnlyMarkup).not.toContain('Gemini 3 无法完全关闭思考')

    const withLowMarkup = renderToStaticMarkup(
      <ReasoningPolicySettings
        model={{
          ...highOnlyGemini,
          reasoningMapping: {
            adapter: 'gemini-thinking-level',
            supportedEfforts: ['low', 'high'],
            providerValues: { low: 'low', high: 'high' },
          },
        }}
        onModelChange={() => {}}
      />,
    )
    expect(withLowMarkup).toContain('Gemini 3 无法完全关闭思考')
  })

  it('shows source labels for manual, preset, probed, and none, and shows probe button only for openai protocol', () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    const probedMarkup = renderToStaticMarkup(
      <ReasoningPolicySettings
        model={{
          ...grok,
          provider: 'custom',
          protocol: 'openai',
          baseUrl: 'https://relay.example.test/v1',
          modelName: 'custom-thinker',
          reasoningOverride: 'auto',
          reasoningMapping: {
            adapter: 'openai-reasoning-effort',
            supportedEfforts: ['low'],
            providerValues: { low: 'low' },
          },
          reasoningMappingProvenance: {
            source: 'probed',
            probedFor: {
              protocol: 'openai',
              requestUrl: resolveReasoningRequestFingerprint({
                protocol: 'openai',
                baseUrl: 'https://relay.example.test/v1',
                provider: 'custom',
              })!,
              modelName: 'custom-thinker',
            },
            probedAt: '2026-12-19T12:00:00.000Z',
          },
        }}
        onModelChange={() => {}}
      />,
    )
    expect(probedMarkup).toContain('data-reasoning-mapping-source="probed"')
    expect(probedMarkup).toContain('实测匹配')
    expect(probedMarkup).toContain('探测思考控制')

    const presetMarkup = renderToStaticMarkup(
      <ReasoningPolicySettings model={grok} onModelChange={() => {}} />,
    )
    expect(presetMarkup).toContain('data-reasoning-mapping-source="preset"')
    expect(presetMarkup).toContain('资料匹配')
    expect(presetMarkup).toContain('已有内置资料匹配')

    const manualMarkup = renderToStaticMarkup(
      <ReasoningPolicySettings
        model={{
          ...grok,
          reasoningMapping: {
            adapter: 'openai-reasoning-effort',
            supportedEfforts: ['low'],
            providerValues: { low: 'low' },
          },
          reasoningMappingProvenance: { source: 'manual' },
        }}
        onModelChange={() => {}}
      />,
    )
    expect(manualMarkup).toContain('data-reasoning-mapping-source="manual"')
    expect(manualMarkup).toContain('手动设置')

    const geminiMarkup = renderToStaticMarkup(
      <ReasoningPolicySettings
        model={{
          ...grok,
          provider: 'custom',
          protocol: 'gemini',
          baseUrl: 'https://gemini.example.test',
          modelName: 'unknown-gemini',
        }}
        onModelChange={() => {}}
      />,
    )
    expect(geminiMarkup).toContain('data-reasoning-mapping-source="none"')
    expect(geminiMarkup).toContain('未识别 / 服务默认')
    expect(geminiMarkup).not.toContain('探测思考控制')

    const novelAiMarkup = renderToStaticMarkup(
      <ReasoningPolicySettings
        model={{
          ...grok,
          provider: 'novelai',
          protocol: 'openai',
          baseUrl: 'https://text.novelai.net/oa',
          modelName: 'novelai-model',
        }}
        onModelChange={() => {}}
      />,
    )
    expect(novelAiMarkup).not.toContain('探测思考控制')
  })

  it('shows a restrained note when a probed mapping leaves planning or review at provider default', () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    const probedPartial: ModelProfile = {
      ...grok,
      provider: 'custom',
      protocol: 'openai',
      baseUrl: 'https://custom.example.test/v1',
      modelName: 'flash-low-only',
      reasoningOverride: 'auto',
      reasoningMapping: {
        adapter: 'openai-reasoning-effort',
        supportedEfforts: ['low'],
        providerValues: { low: 'low' },
      },
      reasoningMappingProvenance: {
        source: 'probed',
        probedFor: {
          protocol: 'openai',
          requestUrl: resolveReasoningRequestFingerprint({
            protocol: 'openai',
            baseUrl: 'https://custom.example.test/v1',
            provider: 'custom',
          })!,
          modelName: 'flash-low-only',
        },
        probedAt: '2026-12-19T00:00:00.000Z',
      },
    }
    const markup = renderToStaticMarkup(
      <ReasoningPolicySettings model={probedPartial} onModelChange={() => {}} />,
    )
    expect(markup).toContain('data-reasoning-mapping-source="probed"')
    expect(markup).toContain('实测匹配')
    expect(markup).toContain('data-reasoning-probed-partial')
    expect(markup).toContain('部分高档位仍使用服务商默认')
  })
})
