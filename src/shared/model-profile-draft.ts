import { DEFAULT_EMBEDDING_OPTIONS } from './embedding-options'
import type { InterfaceLocale } from '../i18n/types'
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from './generation-owner-contract'
import type { ModelProfile } from './ipc-channels'
import { createProviderCatalog, defaultsToLocalWindow, resolveModelProfileBudgetCapabilities, resolveModelProfileCapabilities, resolveModelProfileReasoningMapping } from './provider-presets'

export const DEFAULT_GENERATION_OUTPUT_TOKENS = 65_536

export function modelCapabilitySource(model: ModelProfile, key: keyof NonNullable<ModelProfile['capabilities']>) {
  const source = model.capabilitySources?.[key]
  if (source) return source
  const value = model.capabilities?.[key]
  return typeof value === 'boolean' || typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? 'manual' : 'unknown'
}

export type ContextWindowSource = 'manual' | 'learned' | 'endpoint' | 'preset' | 'default'
export interface ResolvedContextWindow { tokens: number, source: ContextWindowSource }

export const MODEL_VALUE_SOURCE_LABELS: Record<ContextWindowSource, readonly [string, string, string]> = {
  manual: ['你填的', 'Set by you', '手入力'],
  learned: ['实测', 'Measured', '実測'],
  endpoint: ['来自服务商', 'From provider', 'プロバイダー提供'],
  preset: ['内置资料', 'Built-in data', '組み込み資料'],
  default: ['默认值', 'Default', 'デフォルト値'],
}

const LOCAL_DEFAULT_CONTEXT_WINDOW_TOKENS = 4_096

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    parsed.pathname = parsed.pathname.replace(/\/+$/u, '') || '/'
    return parsed.href
  } catch {
    const suffixIndex = trimmed.search(/[?#]/u)
    const path = suffixIndex === -1 ? trimmed : trimmed.slice(0, suffixIndex)
    const suffix = suffixIndex === -1 ? '' : trimmed.slice(suffixIndex)
    const normalizedPath = path.replace(/\/+$/u, '')
    return `${normalizedPath || (path.startsWith('/') ? '/' : '')}${suffix}`
  }
}

export function sameModelIdentity(a: Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'modelName'>, b: Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'modelName'>): boolean {
  return a.provider === b.provider
    && a.protocol === b.protocol
    && a.modelName.trim() === b.modelName.trim()
    && normalizeBaseUrl(a.baseUrl) === normalizeBaseUrl(b.baseUrl)
}

export function resolveContextWindow(model: ModelProfile): ResolvedContextWindow {
  const value = model.capabilities?.contextWindowTokens
  const stored = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
  const preset = resolveModelProfileBudgetCapabilities(model)?.contextWindowTokens ?? null
  const recorded = model.capabilitySources?.contextWindowTokens
  const storedSource = recorded === 'endpoint' || recorded === 'preset' ? recorded : !recorded && stored === preset ? 'preset' as const : 'manual' as const
  if (stored !== null && storedSource === 'manual') return { tokens: stored, source: 'manual' }
  const learned = model.learnedContextWindow
  if (learned && sameModelIdentity(learned, model)) return { tokens: learned.tokens, source: 'learned' }
  if (stored !== null) return { tokens: stored, source: storedSource }
  if (preset !== null) return { tokens: preset, source: 'preset' }
  return { tokens: defaultsToLocalWindow(model) ? LOCAL_DEFAULT_CONTEXT_WINDOW_TOKENS : DEFAULT_CONTEXT_WINDOW_TOKENS, source: 'default' }
}

export function contextWindowOutputCap(window: ResolvedContextWindow): number {
  return window.source === 'default' ? Infinity : Math.ceil(window.tokens / 2)
}

export function withLearnedContextWindow(model: ModelProfile, tokens: number): ModelProfile {
  const current = resolveContextWindow(model)
  if (current.source === 'manual' || current.source !== 'default' && tokens >= current.tokens) return model
  const { provider, protocol, baseUrl, modelName } = model
  return { ...model, learnedContextWindow: { tokens, provider, protocol, baseUrl, modelName } }
}

export function clearContextWindowOverride(model: ModelProfile, discoveredTokens?: number): ModelProfile {
  const capabilitySources: NonNullable<ModelProfile['capabilitySources']> = {}
  for (const key of ['maxOutputTokens', 'reasoning', 'structuredOutput', 'usage', 'temperature'] as const) capabilitySources[key] = modelCapabilitySource(model, key)
  capabilitySources.contextWindowTokens = 'unknown'
  const cleared = applyModelProfileSelection({ ...model, capabilitySources }, {},
    discoveredTokens === undefined ? {} : { contextWindowTokens: discoveredTokens })
  return { ...cleared, maxTokens: model.maxTokens }
}

export function applyModelProfileSelection(model: ModelProfile,
  selection: Partial<Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'modelName'>>,
  declared?: Partial<NonNullable<ModelProfile['capabilities']>>): ModelProfile {
  const next = { ...model, ...selection }
  const sameIdentity = sameModelIdentity(next, model)
  if (!declared && sameIdentity) return next
  const capacity = resolveModelProfileBudgetCapabilities(next)
  const features = resolveModelProfileCapabilities(next)
  const previousCap = model.capabilities?.maxOutputTokens
  const maxTokens = typeof previousCap === 'number' && Number.isSafeInteger(previousCap) && previousCap > 0
    ? Math.min(model.maxTokens, previousCap) : model.maxTokens
  const preset = { ...features, ...(capacity ? { contextWindowTokens: capacity.contextWindowTokens,
    maxOutputTokens: capacity.maxOutputTokens } : {}),
    ...(!features && resolveModelProfileReasoningMapping({ ...next, reasoningMapping: undefined, reasoningMappingProvenance: undefined }) ? { reasoning: true } : {}) }
  let capabilities = { contextWindowTokens: null, maxOutputTokens: maxTokens,
    reasoning: false, structuredOutput: false, usage: false } as NonNullable<ModelProfile['capabilities']>
  const capabilitySources: NonNullable<ModelProfile['capabilitySources']> = {}
  for (const key of ['contextWindowTokens', 'maxOutputTokens', 'reasoning', 'structuredOutput', 'usage', 'temperature'] as const) {
    const oldSource = modelCapabilitySource(model, key)
    const retainManual = sameIdentity && oldSource === 'manual' && (model.capabilities?.[key] ?? null) !== null
    const retainEndpoint = sameIdentity && oldSource === 'endpoint' && declared?.[key] === undefined
    const value = retainManual || retainEndpoint ? model.capabilities?.[key] : declared?.[key] ?? preset[key]
    capabilitySources[key] = retainManual ? 'manual' : retainEndpoint || declared?.[key] !== undefined ? 'endpoint'
      : preset[key] !== undefined ? 'preset' : 'unknown'
    if (value !== undefined) capabilities = { ...capabilities, [key]: value }
  }
  if (capabilities.temperature === undefined) delete capabilitySources.temperature
  return { ...next, maxTokens, capabilitySources,
    reasoningOverride: sameIdentity ? model.reasoningOverride : 'auto',
    ...(!sameIdentity && (model.reasoningMapping || model.reasoningMappingProvenance || model.reasoningAutoProbe)
      ? { reasoningMapping: undefined, reasoningMappingProvenance: undefined, reasoningAutoProbe: undefined }
      : {}),
    capabilities: Object.values(capabilitySources).some(source => source !== 'unknown') ? capabilities : undefined }
}

export interface CreateModelProfileDraftOptions {
  id: string
  purposes: ModelProfile['purposes']
  locale: InterfaceLocale
}

const FIRST_GENERATION_MODEL: Record<InterfaceLocale, Pick<ModelProfile, 'provider' | 'modelName'>> = {
  'zh-CN': { provider: 'deepseek', modelName: 'deepseek-v4-flash' },
  'en-US': { provider: 'openai', modelName: '' },
  'ja-JP': { provider: 'openai', modelName: '' },
}

export function createModelProfileDraft({
  id,
  purposes,
  locale,
}: CreateModelProfileDraftOptions): ModelProfile {
  const isEmbedding = purposes.includes('embedding')
  const isRerank = purposes.includes('rerank')
  const first = FIRST_GENERATION_MODEL[locale]
  const provider = isEmbedding || isRerank ? 'siliconflow' : first.provider
  const preset = createProviderCatalog().find((candidate) => candidate.provider === provider)
  if (!preset) throw new Error(`Missing built-in provider preset: ${provider}`)

  const modelName = isEmbedding ? (preset.embeddingModels[0] ?? '') : isRerank ? (preset.rerankModels?.[0] ?? '') : ''
  const capabilities = isEmbedding ? preset.embeddingModelCapabilities?.[modelName] : undefined

  const draft: ModelProfile = {
    id,
    name: isEmbedding || isRerank ? `${preset.displayName ?? preset.provider} ${modelName}` : '',
    provider,
    protocol: preset.protocol as ModelProfile['protocol'],
    modelName,
    apiKey: '',
    baseUrl: preset.baseUrl,
    temperature: 0.7,
    maxTokens: isEmbedding || isRerank ? capabilities?.maxOutputTokens ?? 4096 : DEFAULT_GENERATION_OUTPUT_TOKENS,
    capabilities: capabilities ? { ...capabilities } : undefined,
    purposes: [...purposes],
    ...(isEmbedding ? { embeddingOptions: { ...DEFAULT_EMBEDDING_OPTIONS } } : {}),
  }
  return isEmbedding || isRerank || !first.modelName ? draft : applyModelProfileSelection(draft, { modelName: first.modelName })
}
