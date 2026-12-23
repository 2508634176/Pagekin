import type { ModelProfile } from './ipc-channels'
import { sameModelIdentity } from './model-profile-draft'

export interface ModelExecutionEndpointSubject {
  provider: ModelProfile['provider']
  protocol: ModelProfile['protocol']
  endpoint: string
}

export interface ModelExecutionRevisionInput extends ModelExecutionEndpointSubject {
  id: string
  modelName: string
  temperature: number
  maxTokens: number
  capabilities: ModelProfile['capabilities'] | null
  reasoningOverride: NonNullable<ModelProfile['reasoningOverride']>
  reasoningMapping?: ModelProfile['reasoningMapping']
  purposes: ModelProfile['purposes']
  embeddingOptions: ModelProfile['embeddingOptions'] | null
}

export function normalizeModelExecutionEndpoint(baseUrl: string): string | null {
  const trimmed = baseUrl.trim()
  try {
    const endpoint = new URL(trimmed)
    endpoint.hash = ''
    endpoint.search = ''
    endpoint.username = ''
    endpoint.password = ''
    endpoint.pathname = endpoint.pathname.replace(/\/+$/u, '') || '/'
    return endpoint.toString().replace(/\/$/u, '')
  } catch {
    return null
  }
}

export function modelExecutionEndpointSubject(
  model: Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl'>,
): ModelExecutionEndpointSubject | null {
  const endpoint = normalizeModelExecutionEndpoint(model.baseUrl)
  if (endpoint === null) return null
  return {
    provider: model.provider,
    protocol: model.protocol,
    endpoint,
  }
}

export function modelExecutionRevisionInput(model: ModelProfile): ModelExecutionRevisionInput | null {
  const subject = modelExecutionEndpointSubject(model)
  if (!subject) return null
  return {
    id: model.id,
    ...subject,
    modelName: model.modelName,
    temperature: model.temperature,
    maxTokens: model.maxTokens,
    capabilities: model.capabilities ?? null,
    reasoningOverride: model.reasoningOverride ?? 'auto',
    ...(model.reasoningMapping ? { reasoningMapping: model.reasoningMapping } : {}),
    purposes: model.purposes,
    embeddingOptions: model.embeddingOptions ?? null,
  }
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => deepEqual(item, right[index]))
  }
  if (typeof left === 'object' && typeof right === 'object') {
    const leftEntries = Object.entries(left as Record<string, unknown>).filter(([, value]) => value !== undefined)
    const rightEntries = Object.entries(right as Record<string, unknown>).filter(([, value]) => value !== undefined)
    if (leftEntries.length !== rightEntries.length) return false
    const rightMap = new Map(rightEntries)
    return leftEntries.every(([key, value]) => rightMap.has(key) && deepEqual(value, rightMap.get(key)))
  }
  return false
}

function effectiveReasoningMappingForSave(
  previous: ModelProfile,
  next: ModelProfile,
  options?: { clearReasoningMapping?: boolean },
): ModelProfile['reasoningMapping'] {
  if (options?.clearReasoningMapping === true) return undefined
  if (next.reasoningMapping !== undefined) return next.reasoningMapping
  return sameModelIdentity(previous, next) ? previous.reasoningMapping : undefined
}

export function modelExecutionParamsChanged(
  previous: ModelProfile | undefined,
  next: ModelProfile,
  options?: { clearReasoningMapping?: boolean },
): boolean {
  if (!previous) return false
  const effectiveNext: ModelProfile = {
    ...next,
    reasoningMapping: effectiveReasoningMappingForSave(previous, next, options),
  }
  const previousInput = modelExecutionRevisionInput(previous)
  const nextInput = modelExecutionRevisionInput(effectiveNext)
  if (previousInput === null && nextInput === null) {
    return previous.baseUrl.trim() !== next.baseUrl.trim()
      || previous.provider !== next.provider
      || previous.protocol !== next.protocol
      || previous.modelName !== next.modelName
      || previous.temperature !== next.temperature
      || previous.maxTokens !== next.maxTokens
      || !deepEqual(previous.capabilities ?? null, effectiveNext.capabilities ?? null)
      || (previous.reasoningOverride ?? 'auto') !== (effectiveNext.reasoningOverride ?? 'auto')
      || !deepEqual(previous.reasoningMapping ?? null, effectiveNext.reasoningMapping ?? null)
      || !deepEqual(previous.purposes, effectiveNext.purposes)
      || !deepEqual(previous.embeddingOptions ?? null, effectiveNext.embeddingOptions ?? null)
  }
  if (previousInput === null || nextInput === null) return true
  return !deepEqual(previousInput, nextInput)
}
