import type { ModelProfile } from './ipc-channels'
import { isGenerationModel } from './model-stage-routing'
import { resolveReasoningRequestFingerprint } from './openai-compatible-endpoint'
import {
  hasRequiredApiKey,
  resolveModelProfileReasoningMapping,
} from './provider-presets'
import {
  isReasoningAutoProbeRecord,
  isReasoningMapping,
  isReasoningMappingProvenance,
  reasoningAdapterFitsProtocol,
  type ReasoningAutoProbeTerminalStatus,
  type ReasoningMappingFingerprint,
  type ReasoningProbeResult,
} from './reasoning-types'

function sameFingerprint(a: ReasoningMappingFingerprint, b: ReasoningMappingFingerprint): boolean {
  return a.protocol === b.protocol
    && a.requestUrl === b.requestUrl
    && a.modelName === b.modelName
}

function isTerminalAutoProbeStatus(status: ReasoningProbeResult['status']): status is ReasoningAutoProbeTerminalStatus {
  return status === 'non-reasoning' || status === 'uncontrollable' || status === 'unobservable'
}

export function resolveAutoProbeFingerprint(model: ModelProfile): ReasoningMappingFingerprint | null {
  if (typeof model.protocol !== 'string' || model.protocol.trim().length === 0) return null
  if (typeof model.modelName !== 'string' || model.modelName.trim().length === 0) return null
  const requestUrl = resolveReasoningRequestFingerprint(model)
  if (requestUrl === null) return null
  return {
    protocol: model.protocol,
    requestUrl,
    modelName: model.modelName.trim(),
  }
}

export function isMatchingAutoProbeRecord(profile: ModelProfile): boolean {
  if (!isReasoningAutoProbeRecord(profile.reasoningAutoProbe)) return false
  const fingerprint = resolveAutoProbeFingerprint(profile)
  if (fingerprint === null) return false
  return sameFingerprint(profile.reasoningAutoProbe.probedFor, fingerprint)
}

export function isAutoReasoningProbeEligible(model: ModelProfile): boolean {
  if (!isGenerationModel(model)) return false
  if (model.purposes.includes('embedding') || model.purposes.includes('rerank')) return false
  if (model.protocol !== 'openai' || model.provider === 'novelai') return false
  if (!hasRequiredApiKey(model)) return false
  if (resolveAutoProbeFingerprint(model) === null) return false
  if (model.reasoningMapping !== undefined || model.reasoningMappingProvenance !== undefined) return false
  const presetMapping = resolveModelProfileReasoningMapping({
    ...model,
    reasoningMapping: undefined,
    reasoningMappingProvenance: undefined,
  })
  if (presetMapping !== undefined) return false
  if (isMatchingAutoProbeRecord(model)) return false
  return true
}

export function applyAutoProbeResultToStoredModel(
  stored: ModelProfile,
  expectedFingerprint: ReasoningMappingFingerprint,
  result: ReasoningProbeResult,
  now: () => string = () => new Date().toISOString(),
): ModelProfile | null {
  if (!isAutoReasoningProbeEligible(stored)) return null
  const currentFingerprint = resolveAutoProbeFingerprint(stored)
  if (currentFingerprint === null || !sameFingerprint(currentFingerprint, expectedFingerprint)) return null

  if (result.status === 'probed') {
    if (
      result.mapping === undefined
      || !isReasoningMapping(result.mapping)
      || !reasoningAdapterFitsProtocol(stored.protocol, result.mapping.adapter)
      || result.provenance === undefined
      || !isReasoningMappingProvenance(result.provenance)
      || result.provenance.source !== 'probed'
      || !sameFingerprint(result.provenance.probedFor, expectedFingerprint)
    ) {
      return null
    }
    return {
      ...stored,
      reasoningMapping: result.mapping,
      reasoningMappingProvenance: result.provenance,
      reasoningAutoProbe: undefined,
    }
  }

  if (isTerminalAutoProbeStatus(result.status)) {
    return {
      ...stored,
      reasoningAutoProbe: {
        status: result.status,
        probedFor: {
          protocol: expectedFingerprint.protocol,
          requestUrl: expectedFingerprint.requestUrl,
          modelName: expectedFingerprint.modelName,
        },
        probedAt: now(),
      },
    }
  }

  return null
}
