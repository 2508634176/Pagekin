import { createHash, randomUUID } from 'node:crypto'

import type {
  ModelExecutionCapabilityEvidenceSource,
  ModelExecutionLeaseReceipt,
  ModelProfile,
} from '../../src/shared/ipc-channels'
import {
  modelExecutionEndpointSubject,
  modelExecutionRevisionInput,
} from '../../src/shared/model-execution-revision'
import { contextWindowOutputCap, resolveContextWindow, type ContextWindowSource } from '../../src/shared/model-profile-draft'
import { resolveModelProfileCapabilities, resolveModelProfileStructuredOutput } from '../../src/shared/provider-presets'

const DEFAULT_MODEL_EXECUTION_LEASE_TTL_MS = 4 * 60 * 60 * 1_000

interface ModelExecutionLeaseRecord {
  receipt: ModelExecutionLeaseReceipt
  snapshot: ModelProfile
}

export interface ModelExecutionLeaseRegistryOptions {
  loadModel: (modelId: string) => ModelProfile | null
  createLeaseId?: () => string
  now?: () => number
  ttlMs?: number
}

export type ModelExecutionLeaseErrorCode =
  | 'MODEL_NOT_FOUND'
  | 'MODEL_ENDPOINT_INVALID'
  | 'MODEL_OUTPUT_LIMIT_INVALID'
  | 'MODEL_EXECUTION_LEASE_INVALID'
  | 'MODEL_EXECUTION_LEASE_EXPIRED'

export class ModelExecutionLeaseError extends Error {
  constructor(readonly code: ModelExecutionLeaseErrorCode) {
    super(code)
    this.name = 'ModelExecutionLeaseError'
  }
}

function cloneModelProfile(model: ModelProfile): ModelProfile {
  return structuredClone(model)
}

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function endpointSubject(model: ModelProfile) {
  const subject = modelExecutionEndpointSubject(model)
  if (!subject) throw new ModelExecutionLeaseError('MODEL_ENDPOINT_INVALID')
  return subject
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null
}

const WINDOW_EVIDENCE_SOURCE: Record<ContextWindowSource, ModelExecutionCapabilityEvidenceSource> = {
  manual: 'user-operational-cap',
  learned: 'user-operational-cap',
  endpoint: 'user-operational-cap',
  preset: 'verified-provider-preset',
  default: 'unknown',
}

export function resolveModelExecutionCapabilityEvidence(
  model: ModelProfile,
): ModelExecutionLeaseReceipt['capabilityEvidence'] {
  const subjectFingerprint = sha256({
    ...endpointSubject(model),
    modelName: model.modelName,
  })
  const verified = resolveModelProfileCapabilities(model)
  const explicitOutputCap = positiveInteger(model.capabilities?.maxOutputTokens)
  const legacyOutputCap = positiveInteger(model.maxTokens)
  const operationalOutputCap = explicitOutputCap && legacyOutputCap
    ? Math.min(explicitOutputCap, legacyOutputCap) : explicitOutputCap ?? legacyOutputCap
  const verifiedOutputLimit = positiveInteger(verified?.maxOutputTokens)
  const unconstrainedOutputTokens = verifiedOutputLimit && operationalOutputCap
    ? Math.min(verifiedOutputLimit, operationalOutputCap)
    : verifiedOutputLimit ?? operationalOutputCap
  const window = resolveContextWindow(model)
  const contextWindowTokens = window.source === 'default' ? null : window.tokens
  const maxOutputTokens = unconstrainedOutputTokens && Math.min(unconstrainedOutputTokens, contextWindowOutputCap(window))
  if (!maxOutputTokens) {
    throw new ModelExecutionLeaseError('MODEL_OUTPUT_LIMIT_INVALID')
  }

  const maxOutputSource = verifiedOutputLimit === maxOutputTokens
    ? 'verified-provider-preset' as const
    : explicitOutputCap
      ? 'user-operational-cap' as const
      : 'legacy-profile' as const
  return {
    source: {
      contextWindowTokens: WINDOW_EVIDENCE_SOURCE[window.source],
      maxOutputTokens: maxOutputSource,
      featureFlags: verified ? 'verified-provider-preset' : 'unknown',
    },
    subjectFingerprint,
    contextWindowTokens: contextWindowTokens ?? null,
    maxOutputTokens,
    reasoning: verified?.reasoning ?? null,
    structuredOutput: verified?.structuredOutput ?? resolveModelProfileStructuredOutput(model) ?? null,
    usage: verified?.usage ?? null,
  }
}

function modelRevision(model: ModelProfile): string {
  const input = modelExecutionRevisionInput(model)
  if (!input) throw new ModelExecutionLeaseError('MODEL_ENDPOINT_INVALID')
  return sha256(input)
}

export interface CreateModelExecutionLeaseReceiptOptions {
  leaseId: string
  createdAt: number
  expiresAt: number
}

export function createModelExecutionLeaseReceipt(
  model: ModelProfile,
  options: CreateModelExecutionLeaseReceiptOptions,
): ModelExecutionLeaseReceipt {
  return {
    leaseId: options.leaseId,
    modelId: model.id,
    provider: model.provider,
    protocol: model.protocol,
    modelName: model.modelName,
    modelRevision: modelRevision(model),
    endpointFingerprint: sha256(endpointSubject(model)),
    capabilityEvidence: resolveModelExecutionCapabilityEvidence(model),
    createdAt: options.createdAt,
    expiresAt: options.expiresAt,
  }
}

export class ModelExecutionLeaseRegistry {
  private readonly records = new Map<string, ModelExecutionLeaseRecord>()
  private readonly loadModel: (modelId: string) => ModelProfile | null
  private readonly createLeaseId: () => string
  private readonly now: () => number
  private readonly ttlMs: number

  constructor(options: ModelExecutionLeaseRegistryOptions) {
    this.loadModel = options.loadModel
    this.createLeaseId = options.createLeaseId ?? randomUUID
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? DEFAULT_MODEL_EXECUTION_LEASE_TTL_MS
  }

  begin(modelId: string): ModelExecutionLeaseReceipt {
    const model = this.loadModel(modelId)
    if (!model) throw new ModelExecutionLeaseError('MODEL_NOT_FOUND')

    const createdAt = this.now()
    const receipt = createModelExecutionLeaseReceipt(model, {
      leaseId: this.createLeaseId(),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
    })
    this.records.set(receipt.leaseId, {
      receipt,
      snapshot: cloneModelProfile(model),
    })
    return { ...receipt }
  }

  resolve(leaseId: string): ModelProfile {
    const record = this.records.get(leaseId)
    if (!record) throw new ModelExecutionLeaseError('MODEL_EXECUTION_LEASE_INVALID')
    if (this.now() >= record.receipt.expiresAt) {
      this.records.delete(leaseId)
      throw new ModelExecutionLeaseError('MODEL_EXECUTION_LEASE_EXPIRED')
    }
    return cloneModelProfile(record.snapshot)
  }

  close(leaseId: string): boolean {
    return this.records.delete(leaseId)
  }
}
