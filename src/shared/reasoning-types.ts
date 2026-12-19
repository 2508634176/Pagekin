import { modelProtocolTraits } from './model-protocols'

export const CREATIVE_STRATEGIES = [
  'auto',
  'fluent-drafting',
  'consistency-first',
  'deep-planning',
] as const

export type CreativeStrategy = typeof CREATIVE_STRATEGIES[number]

export const REASONING_STAGES = ['drafting', 'planning', 'review', 'general', 'extraction'] as const
export type GenerationReasoningStage = typeof REASONING_STAGES[number]

export const REASONING_EFFORTS = ['off', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningEffort = typeof REASONING_EFFORTS[number]
export type EffectiveReasoningEffort = ReasoningEffort
export type ReasoningOverride = 'auto' | ReasoningEffort

export type ReasoningResolutionStatus = 'mapped' | 'capped' | 'forced' | 'unsupported'

export const GEMINI_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high'] as const
export type GeminiThinkingLevel = typeof GEMINI_THINKING_LEVELS[number]

export function isGeminiThinkingLevel(value: unknown): value is GeminiThinkingLevel {
  return GEMINI_THINKING_LEVELS.includes(value as GeminiThinkingLevel)
}

export function reasoningAdapterFitsProtocol(protocol: unknown, adapter: ProviderReasoningDirective['adapter']): boolean {
  return modelProtocolTraits(protocol).reasoningAdapters.includes(adapter)
}

export type ProviderReasoningDirective =
  | {
      adapter: 'siliconflow-v4-thinking'
      reasoningEffort: 'off' | 'high' | 'max'
    }
  | {
      adapter: 'openai-reasoning-effort'
      reasoningEffort: string
    }
  | {
      adapter: 'gemini-thinking-budget'
      thinkingBudget: number
    }
  | {
      adapter: 'gemini-thinking-level'
      thinkingLevel: GeminiThinkingLevel
    }
  | {
      adapter: 'openai-thinking-budget'
      thinkingBudget: number
    }
  | {
      adapter: 'deepseek-v4-thinking'
      thinking: 'disabled'
    }
  | {
      adapter: 'deepseek-v4-thinking'
      thinking: 'enabled'
      reasoningEffort?: 'low' | 'high' | 'max'
    }

export interface VerifiedReasoningMapping {
  adapter: ProviderReasoningDirective['adapter']
  supportedEfforts: readonly EffectiveReasoningEffort[]
  providerValues: Readonly<Partial<Record<EffectiveReasoningEffort, string | number>>>
  requestAliases?: Readonly<Partial<Record<ReasoningEffort, EffectiveReasoningEffort>>>
}

export function isReasoningMapping(value: unknown): value is VerifiedReasoningMapping {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const mapping = value as VerifiedReasoningMapping
  if (!['openai-reasoning-effort', 'openai-thinking-budget', 'deepseek-v4-thinking', 'siliconflow-v4-thinking', 'gemini-thinking-budget', 'gemini-thinking-level'].includes(mapping.adapter)
    || !Array.isArray(mapping.supportedEfforts) || !mapping.supportedEfforts.length
    || mapping.supportedEfforts.length > REASONING_EFFORTS.length
    || new Set(mapping.supportedEfforts).size !== mapping.supportedEfforts.length
    || !mapping.providerValues || typeof mapping.providerValues !== 'object' || Array.isArray(mapping.providerValues)) return false
  if (Object.keys(mapping).some(key => !['adapter', 'supportedEfforts', 'providerValues', 'requestAliases'].includes(key))) return false
  if (Object.keys(mapping.providerValues).some(key => !mapping.supportedEfforts.includes(key as ReasoningEffort))) return false
  for (const effort of mapping.supportedEfforts as readonly ReasoningEffort[]) {
    if (!REASONING_EFFORTS.includes(effort)) return false
    const wire = mapping.providerValues[effort]
    if (mapping.adapter === 'openai-reasoning-effort') {
      if (typeof wire !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(wire)) return false
      if (effort === 'off' && !['off', 'none', 'disabled'].includes(wire)) return false
    } else if (mapping.adapter === 'gemini-thinking-budget' || mapping.adapter === 'openai-thinking-budget') {
      if (typeof wire !== 'number' || !Number.isSafeInteger(wire) || wire < 0 || effort === 'off' && wire !== 0) return false
      if (mapping.adapter === 'openai-thinking-budget' && effort !== 'off' && wire === 0) return false
    } else if (mapping.adapter === 'gemini-thinking-level') {
      if (!isGeminiThinkingLevel(wire) || (effort === 'off') !== (wire === 'minimal')) return false
    } else if (mapping.adapter === 'deepseek-v4-thinking') {
      if (typeof wire !== 'string' || (effort === 'off' ? wire !== 'disabled' : !['enabled', 'low', 'high', 'max'].includes(wire))) return false
    } else if (!['high', 'max'].includes(effort) || wire !== effort) return false
  }
  if (mapping.requestAliases !== undefined) {
    if (!mapping.requestAliases || typeof mapping.requestAliases !== 'object' || Array.isArray(mapping.requestAliases)) return false
    for (const [request, effective] of Object.entries(mapping.requestAliases)) {
      if (!REASONING_EFFORTS.includes(request as ReasoningEffort)
        || !mapping.supportedEfforts.includes(effective)
        || request === 'off' && effective !== 'off') return false
    }
  }
  return true
}

export interface ReasoningMappingFingerprint {
  protocol: string
  requestUrl: string
  modelName: string
}

export type ReasoningMappingProvenance =
  | { source: 'manual' }
  | { source: 'probed'; probedFor: ReasoningMappingFingerprint; probedAt: string }

export type ReasoningMappingSource = 'manual' | 'preset' | 'probed' | 'none'

export type ReasoningProbeOutcome = 'passed' | 'silent-ignore' | 'rejected' | 'error' | 'invalid-output'

export type ReasoningProbeStatus =
  | 'probed'
  | 'non-reasoning'
  | 'inconclusive'
  | 'unobservable'
  | 'uncontrollable'
  | 'unsupported-protocol'
  | 'error'

export interface ReasoningProbeBaseline {
  reasoningTokens: number | null
  reasoningChars: number
  visibleChars: number
  firstVisibleMs: number | null
  elapsedMs: number
  abortedEarly: boolean
}

export interface ReasoningProbeAttempt {
  axis: 'off' | 'low'
  adapter: VerifiedReasoningMapping['adapter']
  effort: 'off' | 'low'
  wireSummary: string
  httpStatus: number | null
  elapsedMs: number
  reasoningTokens: number | null
  reasoningChars: number
  visibleChars: number
  outcome: ReasoningProbeOutcome
  selected?: boolean
}

export interface ReasoningProbeResult {
  status: ReasoningProbeStatus
  baseline?: ReasoningProbeBaseline
  attempts: ReasoningProbeAttempt[]
  mapping?: VerifiedReasoningMapping
  provenance?: ReasoningMappingProvenance
  error?: string
}

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u
const SHA256_FINGERPRINT = /^sha256:[0-9a-f]{64}$/u

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE_TIME.test(value) && !Number.isNaN(Date.parse(value))
}

export function isReasoningMappingFingerprint(value: unknown): value is ReasoningMappingFingerprint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const fpRecord = value as Record<string, unknown>
  const fpKeys = Object.keys(fpRecord)
  if (fpKeys.length !== 3 || fpKeys.some(key => !['protocol', 'requestUrl', 'modelName'].includes(key))) {
    return false
  }
  return isNonEmptyString(fpRecord.protocol)
    && typeof fpRecord.requestUrl === 'string' && SHA256_FINGERPRINT.test(fpRecord.requestUrl)
    && isNonEmptyString(fpRecord.modelName)
}

export function isReasoningMappingProvenance(value: unknown): value is ReasoningMappingProvenance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (record.source === 'manual') {
    return keys.length === 1
  }
  if (record.source !== 'probed') return false
  if (keys.length !== 3 || keys.some(key => !['source', 'probedFor', 'probedAt'].includes(key))) return false
  return isIsoDateTime(record.probedAt) && isReasoningMappingFingerprint(record.probedFor)
}

export const REASONING_AUTO_PROBE_TERMINAL_STATUSES = [
  'non-reasoning',
  'uncontrollable',
  'unobservable',
] as const

export type ReasoningAutoProbeTerminalStatus = typeof REASONING_AUTO_PROBE_TERMINAL_STATUSES[number]

export interface ReasoningAutoProbeRecord {
  status: ReasoningAutoProbeTerminalStatus
  probedFor: ReasoningMappingFingerprint
  probedAt: string
}

export function isReasoningAutoProbeRecord(value: unknown): value is ReasoningAutoProbeRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 3 || keys.some(key => !['status', 'probedFor', 'probedAt'].includes(key))) return false
  return typeof record.status === 'string'
    && (REASONING_AUTO_PROBE_TERMINAL_STATUSES as readonly string[]).includes(record.status)
    && isIsoDateTime(record.probedAt)
    && isReasoningMappingFingerprint(record.probedFor)
}

export type ReasoningAutoProbePhase =
  | 'running'
  | 'probed'
  | ReasoningAutoProbeTerminalStatus
  | 'settled'

export interface ReasoningAutoProbeEvent {
  modelId: string
  phase: ReasoningAutoProbePhase
  runId: number
}

export interface ReasoningPolicyResolution {
  requested: ReasoningEffort
  effective: EffectiveReasoningEffort | null
  status: ReasoningResolutionStatus
  source: 'project-strategy' | 'model-override'
  providerDirective?: ProviderReasoningDirective
}
