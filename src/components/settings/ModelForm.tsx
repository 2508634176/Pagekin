import { useCallback, useState, useEffect, useEffectEvent, useId, useLayoutEffect, useRef } from 'react'
import { ExternalLink, Save, Settings2, Zap, Eye, EyeOff, ChevronDown, RotateCcw } from 'lucide-react'
import { caughtFailure } from '../../i18n/app-errors'
import type { MessageKey } from '../../i18n/messages/en-US'
import type { FailureCode } from '../../shared/failure'
import type { ModelProviderResourceId } from '../../shared/model-provider-resources'
import { useLLMStore } from '../../stores/llm-store'
import type { ConnectionTestResult, DiscoveredModel, ModelDiscoveryErrorCode, ModelProfile } from '../../shared/ipc-channels'
import { LOW_VRAM_EMBEDDING_OPTIONS, normalizeEmbeddingOptions } from '../../shared/embedding-options'
import type { ModelCapabilities, ProviderPreset } from '../../shared/provider-presets'
import { hasRequiredApiKey, isLocalModelEndpoint, isLocalProvider, parseHttpEndpoint, resolveModelProfileBudgetCapabilities } from '../../shared/provider-presets'
import { applyModelProfileSelection, clearContextWindowOverride, DEFAULT_GENERATION_OUTPUT_TOKENS, MODEL_VALUE_SOURCE_LABELS, modelCapabilitySource, resolveContextWindow, sameModelIdentity } from '../../shared/model-profile-draft'
import { modelProtocolTraits } from '../../shared/model-protocols'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Label } from '../ui/Label'
import { NativeSelect } from '../ui/NativeSelect'
import { cn } from '../../lib/utils'
import { useLocaleStore } from '../../stores/locale-store'
import { ModelReasoningOverrideSettings, ModelCapabilitySources, ProjectCreativeStrategySettings } from './ReasoningPolicySettings'
import { openModelProviderResource } from './model-provider-resource'
import { ModelNameField, type ModelNameStatus } from './ModelNameField'
import { ModelTestResult } from './ModelTestResult'
import { SETTINGS_FIELD } from './settings-field'
import { useSettingsLeave } from './unsaved-settings'
import { starWanted, usePromptLedger } from '../star-prompt/prompt-ledger'
import StarPromptStrip from '../star-prompt/StarPromptStrip'

const KEY_PAGES: Partial<Record<ModelProfile['provider'], ModelProviderResourceId>> = {
  deepseek: 'deepseek-keys',
  siliconflow: 'siliconflow-keys',
  bigmodel: 'bigmodel-keys',
  'bigmodel-anthropic': 'bigmodel-keys',
  openai: 'openai-keys',
  gemini: 'gemini-keys',
  xai: 'xai-keys',
  'opencode-go': 'opencode-go-keys',
}

type FixableField = 'baseUrl' | 'apiKey' | 'modelName'

type NextStep = FixableField | 'retry'

const NEXT_STEP_BY_NOTE: Partial<Record<string, NextStep>> = {
  'error.connectionTestModelNotFound': 'modelName',
  'error.connectionTestFreeModelOpenCodeOnly': 'modelName',
  'error.connectionTestEmptyReply': 'modelName',
  'error.connectionTestAddressNotFound': 'baseUrl',
  'error.connectionTestWebPage': 'baseUrl',
  'error.connectionTestNoBalance': 'retry',
  'error.connectionTestNotEnabled': 'retry',
  'error.connectionTestRateLimited': 'retry',
  'error.connectionTestTimeout': 'retry',
  'error.rerankTestTimeout': 'retry',
} satisfies Partial<Record<MessageKey, NextStep>>

function nextStep({ failure, request }: Extract<ConnectionTestResult, { success: false }>): NextStep {
  const known = NEXT_STEP_BY_NOTE[failure?.note?.key ?? '']
  if (known) return known
  if (failure?.code === 'CONNECTION_TIMED_OUT') return 'retry'
  const status = Number(request?.status ?? failure?.note?.params?.status)
  if ([402, 407, 429].includes(status) || status >= 500) return 'retry'
  if (request) return request.status === undefined ? 'baseUrl' : 'apiKey'
  return [401, 403].includes(status) ? 'apiKey' : 'baseUrl'
}

const AUTO_DISCOVERY_DELAY_MS = 500
const SUCCESS_SHOWN_MS = 3000

const DISCOVERY_NOTICES: Record<ModelDiscoveryErrorCode, MessageKey> = {
  auth: 'error.connectionTestKeyRejected',
  unsupported: 'error.modelListUnavailable',
  network: 'error.modelListUnreachable',
  proxy: 'error.proxyUnreachable',
  proxy_login: 'error.proxyLoginRequired',
  invalid_response: 'error.modelListUnavailable',
  no_models: 'error.modelListUnavailable',
  no_suitable_models: 'error.modelListNoSuitable',
}
const SAME_CAUSE_IN_TEST: Partial<Record<ModelDiscoveryErrorCode, readonly (MessageKey | FailureCode)[]>> = {
  auth: ['error.connectionTestKeyRejected'],
  network: [
    'CONNECTION_REFUSED', 'CONNECTION_HOST_NOT_FOUND', 'CONNECTION_TIMED_OUT', 'CONNECTION_INTERRUPTED', 'CONNECTION_CERTIFICATE_INVALID', 'CONNECTION_REDIRECTED',
    'error.connectionTestTimeout', 'error.connectionTestRateLimited', 'error.modelRequestHttp',
  ],
  proxy: ['PROXY_UNREACHABLE'],
  proxy_login: ['PROXY_LOGIN_REQUIRED'],
}

function failedBecause(test: 'running' | ConnectionTestResult | null): string | undefined {
  return test && test !== 'running' && !test.success ? test.failure?.note?.key ?? test.failure?.code : undefined
}

type ModelDiscoveryState =
  | { status: 'idle' }
  | { status: 'loading', previous: DiscoveredModel[] }
  | { status: 'loaded', models: DiscoveredModel[] }
  | { status: 'failed', errorCode: ModelDiscoveryErrorCode, fetchedAfter: 'running' | ConnectionTestResult | null }

const PROVIDER_OPTIONS: ReadonlyArray<{ provider: ModelProfile['provider'], label: readonly [string, string, string] }> = [
  { provider: 'openai', label: ['OpenAI', 'OpenAI', 'OpenAI'] },
  { provider: 'novelai', label: ['NovelAI', 'NovelAI', 'NovelAI'] },
  { provider: 'deepseek', label: ['DeepSeek', 'DeepSeek', 'DeepSeek'] },
  { provider: 'gemini', label: ['Google Gemini', 'Google Gemini', 'Google Gemini'] },
  { provider: 'xai', label: ['xAI(Grok)', 'xAI(Grok)', 'xAI(Grok)'] },
  { provider: 'siliconflow', label: ['SiliconFlow', 'SiliconFlow', 'SiliconFlow'] },
  { provider: 'opencode-go', label: ['OpenCode Go', 'OpenCode Go', 'OpenCode Go'] },
  { provider: 'ollama', label: ['Ollama（本地）', 'Ollama (local)', 'Ollama（ローカル）'] },
  { provider: 'lmstudio', label: ['LM Studio（本地）', 'LM Studio (local)', 'LM Studio（ローカル）'] },
  { provider: 'bigmodel', label: ['BigModel（智谱）', 'BigModel (Zhipu)', 'BigModel（智譜）'] },
  { provider: 'bigmodel-anthropic', label: ['BigModel（智谱 Anthropic）', 'BigModel (Zhipu Anthropic)', 'BigModel（智譜 Anthropic）'] },
  { provider: 'custom', label: ['自定义', 'Custom', 'カスタム'] },
]

type ModelUsage = 'generation' | 'embedding' | 'rerank'

const modelUsage = (model: ModelProfile): ModelUsage =>
  model.purposes.includes('rerank') ? 'rerank' : model.purposes.includes('embedding') ? 'embedding' : 'generation'

const readsLocalWindow = (model: ModelProfile) => modelProtocolTraits(model.protocol).family === 'openai' && isLocalModelEndpoint(model)

function windowLookupIdentity(model: ModelProfile): string | null {
  if (!model.modelName.trim() || modelUsage(model) !== 'generation') return null
  return JSON.stringify([model.id, model.provider, model.protocol, model.baseUrl, model.apiKey, model.modelName])
}

interface WindowLookup {
  identity: string | null
  modelName: string
  active: boolean
  fetchesList: boolean
  delayMs: number
}

type WindowRead = number | 'unavailable' | 'pending'

function windowLookupFor(model: ModelProfile, fetchesList: boolean, delayMs: number): WindowLookup {
  const identity = windowLookupIdentity(model)
  return { identity, modelName: model.modelName, active: identity !== null, fetchesList, delayMs }
}

function settleWindow(local: boolean, read: WindowRead, listed: number | null, listMissesModel: boolean): WindowRead {
  if (!local) return listed ?? (listMissesModel ? 'unavailable' : 'pending')
  return read === 'unavailable' ? listed ?? read : read
}

function shownModels(state: ModelDiscoveryState): DiscoveredModel[] {
  if (state.status === 'loaded') return state.models
  if (state.status === 'loading') return state.previous
  return []
}

export function ModelForm({
  model, onChange: applyChange, confirmSave, onSave, onCancel, saving, presets,
}: {
  model: ModelProfile
  onChange: (m: ModelProfile) => void
  confirmSave: (model: ModelProfile, options?: { clearReasoningMapping?: boolean }) => Promise<boolean>
  onSave: (model: ModelProfile, connected: boolean, options?: { clearReasoningMapping?: boolean }) => void
  onCancel: () => void
  saving: boolean
  purposeOptions: ModelProfile['purposes']
  presets: ProviderPreset[]
}) {
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const [showKey, setShowKey] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const saveHintId = useId()

  const [test, setTest] = useState<'running' | ConnectionTestResult | null>(null)
  const [saveStep, setSaveStep] = useState<'testing' | 'blocked' | null>(null)
  const testRun = useRef(0)
  const testFlight = useRef<Promise<ConnectionTestResult | null> | null>(null)
  const testPassed = useRef(false)
  const reasoningCleared = useRef(false)
  const baseUrlInput = useRef<HTMLInputElement>(null)
  const apiKeyInput = useRef<HTMLInputElement>(null)
  const modelNameInput = useRef<HTMLInputElement>(null)
  const successTimer = useRef<number | undefined>(undefined)
  const wantsStar = usePromptLedger(starWanted)
  const testConnection = useLLMStore(s => s.testConnection)
  const discoverModels = useLLMStore(s => s.discoverModels)
  const discoverLocalContextWindow = useLLMStore(s => s.discoverLocalContextWindow)
  const [discovery, setDiscovery] = useState<ModelDiscoveryState>({ status: 'idle' })
  const [lastListedModels, setLastListedModels] = useState<DiscoveredModel[]>([])
  const discoveryRevision = useRef(0)
  const recordListedModels = useCallback((revision: number, models: DiscoveredModel[]) => {
    if (discoveryRevision.current === revision) setLastListedModels(models)
  }, [])
  const currentDiscoveryConfig = useRef({
    id: model.id,
    provider: model.provider,
    protocol: model.protocol,
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
  })

  useLayoutEffect(() => {
    currentDiscoveryConfig.current = {
      id: model.id,
      provider: model.provider,
      protocol: model.protocol,
      baseUrl: model.baseUrl,
      apiKey: model.apiKey,
    }
  }, [model.apiKey, model.baseUrl, model.id, model.protocol, model.provider])

  const latestModel = useRef<ModelProfile | null>(model)
  useLayoutEffect(() => {
    latestModel.current = model
    return () => { latestModel.current = null }
  })

  const autoDiscoveryTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => {
    discoveryRevision.current += 1
    testRun.current += 1
    window.clearTimeout(autoDiscoveryTimer.current)
    window.clearTimeout(successTimer.current)
  }, [])

  const clearTest = () => {
    testRun.current += 1
    testFlight.current = null
    testPassed.current = false
    window.clearTimeout(successTimer.current)
    setTest(null)
    setSaveStep(null)
  }

  const onChange = (next: ModelProfile) => {
    if (!sameModelIdentity(model, next) || next.reasoningMapping !== undefined) {
      reasoningCleared.current = false
    }
    clearTest()
    applyChange(next)
  }

  const canDiscover = (config: Pick<ModelProfile, 'provider' | 'baseUrl' | 'apiKey'>) =>
    parseHttpEndpoint(config.baseUrl) !== null && hasRequiredApiKey(config)

  const invalidateDiscovery = () => {
    discoveryRevision.current += 1
    setDiscovery({ status: 'idle' })
    setLastListedModels([])
    window.clearTimeout(autoDiscoveryTimer.current)
    autoDiscoveryTimer.current = window.setTimeout(() => {
      if (canDiscover(currentDiscoveryConfig.current)) void handleDiscoverModels()
    }, AUTO_DISCOVERY_DELAY_MS)
  }

  const usage = modelUsage(model)
  const isGeneration = usage === 'generation'
  const embeddingOptions = normalizeEmbeddingOptions(model.embeddingOptions)
  const presetMap = new Map(presets.map((p) => [p.provider, p]))
  const preset = presetMap.get(model.provider)
  const providerNames = PROVIDER_OPTIONS.find(({ provider }) => provider === model.provider)?.label
  const providerLabel = providerNames && text(...providerNames)
  const keyPage = KEY_PAGES[model.provider]
  const providerOptions = PROVIDER_OPTIONS.filter(({ provider }) => usage === 'rerank'
    ? provider === 'custom' || Boolean(presetMap.get(provider)?.rerankModels?.length)
    : usage === 'generation' || provider !== 'bigmodel-anthropic')

  const setRetrievalModelName = (modelName: string) => {
    if (modelName === model.modelName) return
    const capabilities = preset?.embeddingModelCapabilities?.[modelName]
    onChange(capabilities
      ? { ...model, modelName, maxTokens: capabilities.maxOutputTokens, capabilities: { ...capabilities }, capabilitySources: undefined }
      : { ...model, modelName, capabilities: undefined, capabilitySources: undefined })
  }

  const up = <K extends keyof ModelProfile>(key: K, val: ModelProfile[K]) => {
    if (key === 'provider' || key === 'protocol' || key === 'baseUrl' || key === 'apiKey') {
      invalidateDiscovery()
    }
    if (!isGeneration && key === 'modelName') {
      setRetrievalModelName(val as string)
      return
    }
    onChange(isGeneration && ['modelName', 'baseUrl', 'protocol', 'provider'].includes(key)
      ? applyModelProfileSelection(model, { [key]: val }) : { ...model, [key]: val })
  }

  const currentCapabilities: ModelCapabilities = {
    contextWindowTokens: model.capabilities?.contextWindowTokens ?? null,
    maxOutputTokens: model.capabilities?.maxOutputTokens ?? model.maxTokens,
    reasoning: model.capabilities?.reasoning ?? false,
    structuredOutput: model.capabilities?.structuredOutput ?? false,
    usage: model.capabilities?.usage ?? false,
    ...(model.capabilities?.temperature === undefined ? {} : { temperature: model.capabilities.temperature }),
  }
  const providerOutputLimit = resolveModelProfileBudgetCapabilities(model)?.maxOutputTokens
  const outputLimits = [model.maxTokens, currentCapabilities.maxOutputTokens, providerOutputLimit]
    .filter((value): value is number => Number.isSafeInteger(value) && Number(value) > 0)
  const effectiveOutputLimit = outputLimits.length ? Math.min(...outputLimits) : null

  const updateCapabilities = (next: Partial<ModelCapabilities>) => {
    const capabilities = { ...currentCapabilities, ...next }
    const capabilitySources: NonNullable<ModelProfile['capabilitySources']> = {}
    for (const key of Object.keys(currentCapabilities) as Array<keyof ModelCapabilities>) {
      capabilitySources[key] = key in next ? 'manual' : modelCapabilitySource(model, key)
    }
    onChange({ ...model, capabilities, capabilitySources })
  }

  const resetAdvancedSettings = () => {
    const defaultMaxOutputTokens = Math.min(providerOutputLimit ?? DEFAULT_GENERATION_OUTPUT_TOKENS, DEFAULT_GENERATION_OUTPUT_TOKENS)
    const capabilitySources: NonNullable<ModelProfile['capabilitySources']> = {}
    for (const key of Object.keys(currentCapabilities) as Array<keyof ModelCapabilities>) {
      capabilitySources[key] = modelCapabilitySource(model, key)
    }
    reasoningCleared.current = true
    onChange({
      ...model,
      temperature: 0.7,
      maxTokens: defaultMaxOutputTokens,
      capabilities: { ...currentCapabilities, maxOutputTokens: providerOutputLimit ?? DEFAULT_GENERATION_OUTPUT_TOKENS },
      capabilitySources: { ...capabilitySources, maxOutputTokens: providerOutputLimit === undefined ? 'unknown' : 'preset' },
      reasoningOverride: 'auto',
      reasoningMapping: undefined,
      reasoningMappingProvenance: undefined,
      reasoningAutoProbe: undefined,
    })
  }

  const handleProviderChange = (provider: ModelProfile['provider']) => {
    const p = presetMap.get(provider)
    invalidateDiscovery()
    const selection = {
      provider,
      protocol: (p?.protocol ?? 'openai') as ModelProfile['protocol'],
      baseUrl: p?.baseUrl ?? '',
      apiKey: '',
      modelName: usage === 'rerank' ? p?.rerankModels?.[0] ?? '' : '',
    }
    onChange(isGeneration ? applyModelProfileSelection(model, selection) : { ...model, ...selection, capabilities: undefined, capabilitySources: undefined })
  }

  const readContextWindow = useEffectEvent(async (target: ModelProfile, fetchesList: boolean): Promise<WindowRead | DiscoveredModel[]> => {
    const local = readsLocalWindow(target)
    const running = local ? await discoverLocalContextWindow(target).catch(() => null) : null
    if (running !== null) return running
    const unread = local ? 'unavailable' : 'pending'
    if (!fetchesList || discovery.status === 'loading' || discovery.status === 'loaded' || !canDiscover(target)) return unread
    const { provider, protocol, baseUrl, apiKey, purposes } = target
    const result = await discoverModels({ provider, protocol, baseUrl, apiKey, purposes })
    return result.success ? result.models : unread
  })

  const withSettledWindow = (current: ModelProfile, tokens: WindowRead): ModelProfile => {
    if (tokens === 'pending') return current
    if (tokens !== 'unavailable') return { ...applyModelProfileSelection(current, {}, { contextWindowTokens: tokens }), maxTokens: current.maxTokens }
    return modelCapabilitySource(current, 'contextWindowTokens') === 'endpoint' ? clearContextWindowOverride(current) : current
  }

  const applyListedCapabilities = useEffectEvent((tokens: WindowRead, temperature: boolean | undefined) => {
    const current = latestModel.current
    if (!current) return
    const settled = withSettledWindow(current, tokens)
    const next = temperature === undefined ? settled
      : { ...applyModelProfileSelection(settled, {}, { temperature }), maxTokens: current.maxTokens }
    if (next.capabilities?.temperature === current.capabilities?.temperature
      && next.capabilities?.contextWindowTokens === current.capabilities?.contextWindowTokens
      && modelCapabilitySource(next, 'contextWindowTokens') === modelCapabilitySource(current, 'contextWindowTokens')) return
    applyChange(next)
  })

  const windowIdentity = windowLookupIdentity(model)
  const [windowLookup, setWindowLookup] = useState<WindowLookup>({ ...windowLookupFor(model, false, AUTO_DISCOVERY_DELAY_MS), active: false })
  const [windowRead, setWindowRead] = useState<{ lookup: WindowLookup, tokens: WindowRead } | null>(null)
  if (windowLookup.identity !== windowIdentity) setWindowLookup(windowLookupFor(model, windowLookup.modelName !== model.modelName, AUTO_DISCOVERY_DELAY_MS))
  const requestWindowLookup = (target: ModelProfile) => setWindowLookup(windowLookupFor(target, true, 0))

  useEffect(() => {
    const target = latestModel.current
    if (!windowLookup.active || !target) return
    let superseded = false
    const timer = window.setTimeout(() => {
      const revision = discoveryRevision.current
      void readContextWindow(target, windowLookup.fetchesList).catch((): WindowRead => 'pending').then(read => {
        if (superseded) return
        if (Array.isArray(read)) recordListedModels(revision, read)
        setWindowRead({ lookup: windowLookup, tokens: Array.isArray(read) ? 'unavailable' : read })
      })
    }, windowLookup.delayMs)
    return () => {
      superseded = true
      window.clearTimeout(timer)
    }
  }, [windowLookup, recordListedModels])

  const listedModel = lastListedModels.find(candidate => candidate.value === model.modelName)
  const listedWindow = listedModel?.capabilities?.contextWindowTokens ?? null
  const settledWindow = windowLookup.active
    ? settleWindow(readsLocalWindow(model), windowRead?.lookup === windowLookup ? windowRead.tokens : 'pending', listedWindow, lastListedModels.length > 0 && !listedModel)
    : 'pending'
  const listedTemperature = isGeneration ? listedModel?.capabilities?.temperature : undefined
  useEffect(() => { applyListedCapabilities(settledWindow, listedTemperature) }, [windowLookup, settledWindow, listedTemperature])

  const handleModelSelect = ({ value, capabilities }: DiscoveredModel) => {
    if (!isGeneration) {
      setRetrievalModelName(value)
      return
    }
    const selected = applyModelProfileSelection(model, { modelName: value }, capabilities)
    onChange(selected)
    if (readsLocalWindow(selected)) requestWindowLookup(selected)
  }

  const handleContextWindowInput = (raw: string) => {
    const parsed = Number(raw)
    const tokens = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
    if (tokens !== null || !isGeneration) {
      updateCapabilities({ contextWindowTokens: tokens })
      return
    }
    const declared = readsLocalWindow(model) ? undefined : listedWindow ?? undefined
    onChange(clearContextWindowOverride(model, declared))
    if (declared === undefined) requestWindowLookup(model)
  }

  const runTest = () => {
    clearTest()
    const run = testRun.current
    setTest('running')
    const flight = testConnection(model)
      .catch((error: unknown): ConnectionTestResult => ({ success: false, failure: caughtFailure(error) }))
      .then(result => {
        if (testRun.current !== run) return null
        testFlight.current = null
        testPassed.current = result.success
        setTest(result)
        if (result.success && !result.thinkingOnly) successTimer.current = window.setTimeout(() => setTest(null), SUCCESS_SHOWN_MS)
        return result
      })
    testFlight.current = flight
    return flight
  }

  const saveDraft = (draft: ModelProfile | null, connected: boolean) => {
    if (!draft) return
    onSave(
      draft,
      connected,
      reasoningCleared.current && draft.reasoningMapping === undefined
        ? { clearReasoningMapping: true }
        : undefined,
    )
  }

  const handleSave = async () => {
    const clearOptions = reasoningCleared.current && model.reasoningMapping === undefined
      ? { clearReasoningMapping: true }
      : undefined
    if (!await confirmSave(model, clearOptions)) return
    if (!testPassed.current) {
      const flight = testFlight.current ?? runTest()
      setSaveStep('testing')
      const result = await flight
      if (!result) return
      if (!result.success) {
        setSaveStep('blocked')
        return
      }
    }
    setSaveStep(null)
    if (!useSettingsLeave.getState().pending) {
      saveDraft(latestModel.current, true)
    }
  }

  const handleDiscoverModels = async () => {
    window.clearTimeout(autoDiscoveryTimer.current)
    const requestRevision = discoveryRevision.current + 1
    discoveryRevision.current = requestRevision
    const requestConfig = { ...currentDiscoveryConfig.current }
    const isCurrentRequest = () => {
      const current = currentDiscoveryConfig.current
      return discoveryRevision.current === requestRevision
        && current.id === requestConfig.id
        && current.provider === requestConfig.provider
        && current.protocol === requestConfig.protocol
        && current.baseUrl === requestConfig.baseUrl
        && current.apiKey === requestConfig.apiKey
    }
    setDiscovery(current => ({ status: 'loading', previous: shownModels(current) }))
    try {
      const result = await discoverModels({
        provider: requestConfig.provider,
        protocol: requestConfig.protocol,
        baseUrl: requestConfig.baseUrl,
        apiKey: requestConfig.apiKey,
        purposes: model.purposes,
      })
      if (!isCurrentRequest()) return
      if (result.success) recordListedModels(requestRevision, result.models)
      setDiscovery(result.success
        ? { status: 'loaded', models: result.models }
        : { status: 'failed', errorCode: result.reason, fetchedAfter: test })
    } catch {
      if (isCurrentRequest()) setDiscovery({ status: 'failed', errorCode: 'network', fetchedAfter: test })
    }
  }

  const handleModelListOpen = () => {
    if (discovery.status === 'idle' && canDiscover(model)) void handleDiscoverModels()
  }

  const modelNameStatus = (): ModelNameStatus | null => {
    if (discovery.status === 'loading') return { tone: 'muted', text: text('正在获取模型列表…', 'Fetching the model list…', 'モデル一覧を取得中…') }
    if (discovery.status === 'failed') {
      const tested = failedBecause(test)
      const shownByTest = discovery.fetchedAfter !== test && SAME_CAUSE_IN_TEST[discovery.errorCode]?.some(cause => cause === tested)
      return { tone: 'error', text: t(DISCOVERY_NOTICES[discovery.errorCode]), shownByTest }
    }
    if (discovery.status === 'loaded') {
      return { tone: 'muted', text: text(`已获取 ${discovery.models.length} 个模型。`, `Fetched ${discovery.models.length} models.`, `${discovery.models.length}件のモデルを取得しました。`) }
    }
    if (canDiscover(model)) return null
    return isLocalModelEndpoint(model)
      ? { tone: 'muted', text: text('填写 Base URL 后获取模型列表。', 'Enter the Base URL to fetch the model list.', 'Base URL を入力するとモデル一覧を取得できます。') }
      : { tone: 'muted', text: text('填写 Base URL 和 API Key 后获取模型列表。', 'Enter the Base URL and API key to fetch the model list.', 'Base URL と API Key を入力するとモデル一覧を取得できます。') }
  }

  const failedAction = (failed: Extract<ConnectionTestResult, { success: false }>) => {
    const step = nextStep(failed)
    if (step === 'retry') return <Button variant="secondary" size="sm" disabled={saving} onClick={() => void handleSave()}>{text('再试一次', 'Try again', 'もう一度試す')}</Button>
    const field = { baseUrl: baseUrlInput, apiKey: apiKeyInput, modelName: modelNameInput }[step]
    return <Button variant="secondary" size="sm" onClick={() => field.current?.focus()}>{text('改一下再试', 'Edit and try again', '修正して再試行')}</Button>
  }

  const contextWindow = isGeneration ? resolveContextWindow(model) : null
  const keyMissing = !hasRequiredApiKey(model)
  let saveLabel = text('保存配置', 'Save configuration', '設定を保存')
  if (saving) saveLabel = text('保存中...', 'Saving...', '保存中…')
  else if (saveStep === 'testing') saveLabel = text('先测连接，通过后保存…', 'Testing, then saving…', '接続をテスト中。成功後に保存…')

  const missingForSave = [
    !model.baseUrl.trim() && 'Base URL',
    keyMissing && 'API Key',
    !model.modelName.trim() && text('模型名称', 'model name', 'モデル名'),
  ].filter((field): field is string => Boolean(field))

  return (
    <div
      className="rounded-[var(--radius-panel)] p-5 space-y-4"
      style={{ border: '1.5px solid var(--accent)', backgroundColor: 'var(--paper)' }}
    >
      <h3 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
        {model.name ? text(`编辑：${model.name}`, `Edit: ${model.name}`, `編集：${model.name}`) : text('新建模型配置', 'New model configuration', 'モデル設定を新規作成')}
      </h3>

      <div>
        <Label>{text('显示名称', 'Display name', '表示名')}</Label>
        <Input className={SETTINGS_FIELD}
          value={model.name}
          onChange={(e) => up('name', e.target.value)}
          placeholder={text('如：DeepSeek 主力 / GPT-4o 备用', 'e.g. DeepSeek primary / GPT-4o backup', '例：DeepSeek メイン / GPT-4o 予備')}
        />
      </div>

      <div className={usage === 'rerank' ? undefined : 'grid grid-cols-2 gap-3'}>
        <div>
          <Label>{text('服务商', 'Provider', 'プロバイダー')}</Label>
          <NativeSelect className={SETTINGS_FIELD}
            value={model.provider}
            onChange={(e) => handleProviderChange(e.target.value as ModelProfile['provider'])}
          >
            {providerOptions.map(({ provider, label }) => <option key={provider} value={provider}>{text(...label)}</option>)}
          </NativeSelect>
        </div>
        {usage !== 'rerank' && (
          <div>
            <Label>{text('调用协议', 'Protocol', '通信プロトコル')}</Label>
            <NativeSelect className={SETTINGS_FIELD}
              value={model.protocol}
              onChange={(e) => up('protocol', e.target.value as ModelProfile['protocol'])}
            >
              <option value="openai">OpenAI</option>
              {isGeneration && <option value="openai-responses">OpenAI Responses</option>}
              <option value="gemini">Gemini</option>
              {isGeneration && <option value="anthropic">Anthropic</option>}
            </NativeSelect>
          </div>
        )}
      </div>

      <div>
        <Label>{text('Base URL', 'Base URL', 'Base URL')}</Label>
        <Input className={SETTINGS_FIELD}
          ref={baseUrlInput}
          value={model.baseUrl}
          onChange={(e) => up('baseUrl', e.target.value)}
          placeholder="https://api.openai.com"
        />
        {providerLabel && model.provider !== 'custom' && (
          <p className="text-xs mt-1" style={{ color: 'var(--ink-3)' }}>
            {isLocalProvider(model.provider) ? text(
              '默认是本机地址。模型在另一台电脑上，就换成那台的地址。',
              'This defaults to your own computer. If the model runs on another computer, use its address.',
              '初期値はこのパソコンのアドレスです。モデルが別のパソコンにある場合は、そのアドレスに変えてください。',
            ) : text(`已自动填入 ${providerLabel} 官方地址，如使用中转地址可手动修改`, `The official ${providerLabel} URL was filled automatically. Edit it when using a gateway.`, `${providerLabel} の公式アドレスを自動入力しました。中継先を使う場合は変更できます。`)}
          </p>
        )}
      </div>

      <div>
        <Label>{text('API Key', 'API Key', 'API Key')}</Label>
        <div className="relative">
          <Input
            ref={apiKeyInput}
            type={showKey ? 'text' : 'password'}
            value={model.apiKey}
            onChange={(e) => up('apiKey', e.target.value)}
            placeholder={isLocalModelEndpoint(model) ? text('本地部署可留空', 'Optional for local deployment', 'ローカル環境では省略可') : 'sk-...'}
            className={cn("pr-9", SETTINGS_FIELD)}
          />
          <button
            type="button"
            onClick={() => setShowKey(!showKey)}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
          >
            {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        </div>
        {keyPage && (
          <button type="button" onClick={() => void openModelProviderResource(keyPage, text)} className="mt-1 inline-flex items-center gap-1 text-xs text-[var(--accent)] hover:underline">
            {text(`去 ${providerLabel} 获取 API Key`, `Get an API key from ${providerLabel}`, `${providerLabel} で API Key を取得`)}
            <ExternalLink size={12} aria-hidden="true" />
          </button>
        )}
      </div>

      <ModelNameField
        inputRef={modelNameInput}
        value={model.modelName}
        placeholder={text('从列表选择，或直接输入模型名称', 'Pick from the list or type a model name', '一覧から選択するか、モデル名を入力')}
        candidates={shownModels(discovery)}
        refreshing={discovery.status === 'loading'}
        status={modelNameStatus()}
        onInput={(value) => up('modelName', value)}
        onSelect={handleModelSelect}
        onOpen={handleModelListOpen}
        onRefresh={() => { if (canDiscover(model)) void handleDiscoverModels() }}
      />

      {usage === 'embedding' && model.provider === 'siliconflow' && model.modelName === 'BAAI/bge-m3' && (
        <div className="rounded-lg p-3 space-y-2" style={{ border: '1px solid var(--rule)', backgroundColor: 'var(--sunken)' }}>
          <p className="text-xs" style={{ color: 'var(--ink-2)' }}>
            {text('BAAI/bge-m3 目前在 SiliconFlow 免费，实名认证后可用，有固定速率限制。', 'BAAI/bge-m3 is currently free on SiliconFlow. Verification is required; fixed rate limits still apply.', 'SiliconFlow の BAAI/bge-m3 は現在無料です。本人確認後に利用でき、固定のレート制限があります。')}
          </p>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            <button type="button" onClick={() => void openModelProviderResource('siliconflow-invite', text)} className="text-[var(--accent)] hover:underline">
              {text('邀请注册链接', 'Invitation registration link', '招待リンクから登録')}
            </button>
            <button type="button" onClick={() => void openModelProviderResource('siliconflow-console', text)} className="text-[var(--accent)] hover:underline">
              {text('官方控制台', 'Official console', '公式コンソール')}
            </button>
            <button type="button" onClick={() => void openModelProviderResource('siliconflow-docs', text)} className="text-[var(--accent)] hover:underline">
              {text('官方文档', 'Official documentation', '公式ドキュメント')}
            </button>
          </div>
        </div>
      )}

      {usage !== 'rerank' && (
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <Label>{text('上下文窗口', 'Context Window', 'コンテキストウィンドウ')}</Label>
            {contextWindow && (
              <span className="text-xs text-[var(--ink-3)]" data-context-window-source={contextWindow.source}>
                {text(...MODEL_VALUE_SOURCE_LABELS[contextWindow.source])}
              </span>
            )}
          </div>
          <Input className={SETTINGS_FIELD}
            aria-label={text('上下文窗口', 'Context Window', 'コンテキストウィンドウ')}
            type="number"
            min={0}
            value={contextWindow?.source === 'learned' ? contextWindow.tokens : model.capabilities?.contextWindowTokens ?? ''}
            placeholder={contextWindow ? String(contextWindow.tokens) : text('可选', 'Optional', '任意')}
            onChange={(e) => handleContextWindowInput(e.target.value)}
          />
        </div>
      )}

      {isGeneration && (
        <ProjectCreativeStrategySettings />
      )}
      {isGeneration && <ModelCapabilitySources model={model} />}

      {isGeneration && (
        <div className="rounded-lg border border-[var(--rule)]" data-model-advanced-settings>
          <button
            type="button"
            aria-label={text('高级设置', 'Advanced settings', '詳細設定')}
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen(open => !open)}
            className="flex w-full items-center gap-2 p-3 text-left"
          >
            <Settings2 size={14} style={{ color: 'var(--accent)' }} />
            <span className="flex-1">
              <span className="block text-xs font-medium text-[var(--ink)]">
                {text('高级设置', 'Advanced settings', '詳細設定')}
              </span>
              <span className="mt-0.5 block text-[0.7rem] text-[var(--ink-3)]">
                {text('仅作用于当前模型；未调整时使用产品与服务商默认行为。', 'Applies only to this model. Unchanged values use product and provider defaults.', 'このモデルにのみ適用します。変更しない項目にはアプリとプロバイダーのデフォルト設定を使います。')}
              </span>
            </span>
            <ChevronDown size={14} className={cn(advancedOpen && 'rotate-180')} />
          </button>

          {advancedOpen && (
            <div className="space-y-4 border-t border-[var(--rule)] p-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[0.7rem] text-[var(--ink-3)]">
                  {text('这些值随当前模型保存，连接测试和生成会读取已保存配置。', 'These values are saved with this model and used by connection tests and generation.', 'ここでの設定はモデルごとに保存され、接続テストと生成に使われます。')}
                </p>
                <Button type="button" size="sm" variant="secondary" onClick={resetAdvancedSettings}>
                  <RotateCcw size={12} />
                  {text('恢复默认值', 'Restore defaults', 'デフォルト値に戻す')}
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>{text('温度', 'Temperature', '温度')}</Label>
                  <Input className={SETTINGS_FIELD}
                    aria-label={text('温度', 'Temperature', '温度')}
                    type="number" min={0} max={2} step={0.1}
                    value={model.temperature}
                    onChange={(e) => up('temperature', (e.target.value === '' ? '' : parseFloat(e.target.value)) as number)}
                    onBlur={() => {
                      const value = Number(model.temperature)
                      if (Number.isNaN(value)) up('temperature', 0.7)
                    }}
                  />
                  <p className="mt-1 text-[0.7rem] text-[var(--ink-3)]">
                    {text('模型级采样偏好；固定温度模型不会收到此参数。', 'Model-level sampling preference. Fixed-temperature models do not receive this parameter.', 'このモデルのサンプリングに使います。温度が固定のモデルには送信しません。')}
                  </p>
                </div>
                <div>
                  <Label>{text('最大输出 Tokens', 'Max output tokens', '最大出力 token 数')}</Label>
                  <Input className={SETTINGS_FIELD}
                    aria-label={text('最大输出 Tokens', 'Max output tokens', '最大出力 token 数')}
                    type="number"
                    min={0}
                    value={model.maxTokens}
                    onChange={(e) => up('maxTokens', e.target.value === '' ? 0 : parseInt(e.target.value) || 0)}
                  />
                  <p className="mt-1 text-[0.7rem] text-[var(--ink-3)]">
                    {text('作者设置的单次输出限制；实际请求仍受模型容量与任务预算约束。', 'Your per-response limit; model capacity and task budgets still apply.', '1回の応答の出力上限です。実際の出力はモデルの容量とタスクの予算にも制限されます。')}
                  </p>
                </div>
                <div>
                  <Label>{text('模型输出容量', 'Model output capacity', 'モデルの出力容量')}</Label>
                  <Input className={SETTINGS_FIELD} aria-label={text('模型输出容量', 'Model output capacity', 'モデルの出力容量')} type="number" min={1}
                    value={currentCapabilities.maxOutputTokens}
                    onChange={event => updateCapabilities({ maxOutputTokens: Number(event.target.value) })} />
                </div>
              </div>
              <p className="text-xs text-[var(--ink-2)]" data-effective-output-limit={effectiveOutputLimit}>
                {effectiveOutputLimit === null
                  ? text('请填写最大输出 Tokens，否则不能生成。',
                    'Fill in Max output tokens. Generation needs it.',
                    '「最大出力 token 数」を入力しないと生成できません。')
                  : text(`当前有效输出额度为 ${effectiveOutputLimit.toLocaleString()}，取你的设置、模型输出容量和已知服务商上限中最小的。新开始的生成每次请求最多发这么多；旧版本开始的运行可能按 32,768 封顶。`,
                    `Effective output allowance: ${effectiveOutputLimit.toLocaleString()}. It is the lowest of your setting, the model output capacity, and a known provider limit. New generations send at most this much per request; runs started by an older version may be capped at 32,768.`,
                    `現在の出力上限は${effectiveOutputLimit.toLocaleString()}で、設定値、モデルの出力容量、既知のプロバイダー上限の最小値です。新しい生成ではリクエストごとにこの上限を使い、旧バージョンで開始した生成では上限が32,768の場合があります。`)}
              </p>
              <ModelReasoningOverrideSettings
                model={model}
                onModelChange={onChange}
                onClearReasoningMapping={() => { reasoningCleared.current = true }}
              />
            </div>
          )}
        </div>
      )}

      {usage === 'embedding' && (
        <div className="space-y-3 rounded-lg p-3" style={{ border: '1px solid var(--rule)', backgroundColor: 'var(--sunken)' }}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <Label className="mb-0">{text('向量化高级参数', 'Embedding advanced settings', 'ベクトル化の詳細設定')}</Label>
              <p className="text-xs mt-1" style={{ color: 'var(--ink-3)' }}>
                {text('按当前向量模型保存。降低批量数可减少本地显存占用；不会影响生成模型。', 'Saved with this embedding model. Lower batches reduce local VRAM use and do not affect generation models.', 'このベクトルモデルに保存します。バッチサイズを下げると、生成モデルに影響を与えずにローカルのGPUメモリ使用量を減らせます。')}
              </p>
            </div>
            <Button type="button" size="sm" variant="secondary" onClick={() => up('embeddingOptions', LOW_VRAM_EMBEDDING_OPTIONS)}>
              {text('应用低显存推荐', 'Use low-VRAM preset', '低GPUメモリ向けの推奨値を適用')}
            </Button>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label>{text('分块字符数', 'Chunk characters', 'チャンクの文字数')}</Label>
              <Input className={SETTINGS_FIELD} type="number" min={100} max={4000} value={embeddingOptions.chunkSize}
                onChange={(e) => up('embeddingOptions', normalizeEmbeddingOptions({ ...embeddingOptions, chunkSize: Number(e.target.value) }))} />
            </div>
            <div>
              <Label>{text('重叠字符数', 'Overlap characters', '重複する文字数')}</Label>
              <Input className={SETTINGS_FIELD} type="number" min={0} max={embeddingOptions.chunkSize - 1} value={embeddingOptions.chunkOverlap}
                onChange={(e) => up('embeddingOptions', normalizeEmbeddingOptions({ ...embeddingOptions, chunkOverlap: Number(e.target.value) }))} />
            </div>
            <div>
              <Label>{text('请求批量', 'Request batch', 'リクエストのバッチサイズ')}</Label>
              <Input className={SETTINGS_FIELD} type="number" min={1} max={50} value={embeddingOptions.batchSize}
                onChange={(e) => up('embeddingOptions', normalizeEmbeddingOptions({ ...embeddingOptions, batchSize: Number(e.target.value) }))} />
            </div>
          </div>
        </div>
      )}

      {missingForSave.length > 0 && (
        <p id={saveHintId} className="text-xs" style={{ color: 'var(--ink-3)' }}>
          {text(`保存前还需填写：${missingForSave.join('、')}。`, `Fill in before saving: ${missingForSave.join(', ')}.`, `保存するには${missingForSave.join('、')}を入力してください。`)}
        </p>
      )}
      <div className="flex items-center gap-2 pt-1">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void runTest()}
          disabled={test === 'running' || missingForSave.length > 0}
        >
          <Zap size={13} />
          {test === 'running' ? text('测试中...', 'Testing...', 'テスト中…') : text('测试连接', 'Test connection', '接続をテスト')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          className="flex-1"
          onClick={() => void handleSave()}
          disabled={saving || saveStep === 'testing' || missingForSave.length > 0}
          aria-describedby={missingForSave.length > 0 ? saveHintId : undefined}
        >
          <Save size={13} />
          {saveLabel}
        </Button>
        <Button variant="text" size="sm" onClick={onCancel}>{text('取消', 'Cancel', 'キャンセル')}</Button>
      </div>
      {test && test !== 'running' && (
        <ModelTestResult
          result={test}
          actions={saveStep === 'blocked' && !test.success && (
            <>
              {failedAction(test)}
              <Button variant="text" size="sm" disabled={saving} onClick={() => saveDraft(latestModel.current, false)}>{text('仍然保存', 'Save anyway', 'このまま保存')}</Button>
            </>
          )}
        />
      )}
      {wantsStar && usage !== 'rerank' && <StarPromptStrip />}
    </div>
  )
}
