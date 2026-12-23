import { BrowserWindow } from 'electron'
import {
  readJsonFile,
  tryReadJsonFile,
  writeJsonFile,
  MODELS_CONFIG_PATH,
  GLOBAL_CONFIG_PATH,
  DEFAULT_GLOBAL_CONFIG,
} from '../utils/config-utils'
import { normalizeModelProfiles, type StoredModelProfile } from '../utils/model-profiles'
import type { ConnectionTestRequest, GlobalConfig, LLMRequest, LLMResponse, LocalContextWindowRequest, ModelDiscoveryRequest, ModelProfile } from '../../src/shared/ipc-channels'
import { failureKey, IPC_HANDLER_FAILED, registeredErrorCode, wireNote } from '../../src/i18n/app-errors'
import type { MessageKey } from '../../src/i18n/messages/en-US'
import { authorOwned, failureCode, type FailureCode, type WireFailure, type WireNote } from '../../src/shared/failure'
import { isReasoningAutoProbeRecord, isReasoningMapping, isReasoningMappingProvenance, reasoningAdapterFitsProtocol, type ReasoningAutoProbeEvent } from '../../src/shared/reasoning-types'
import { isAutoReasoningProbeEligible, resolveAutoProbeFingerprint, sameReasoningFingerprint } from '../../src/shared/reasoning-auto-probe'
import { isLocalModelEndpoint, modelHost, resolveModelProfileReasoningSource } from '../../src/shared/provider-presets'
import { modelProtocolTraits } from '../../src/shared/model-protocols'
import { MODEL_ENDPOINT_INVALID } from '../../src/shared/model-url'
import { embeddingBaseUrlFor } from '../llm/openai-responses-provider'
import { connectionFailureCode } from '../../src/shared/connection-failure'
import { sameModelIdentity, withLearnedContextWindow } from '../../src/shared/model-profile-draft'
import { assignStageModel, availableGenerationModelId, isModelStage, parseStageModelIds, removeModelFromStages } from '../../src/shared/model-stage-routing'
import type { RerankFailure } from '../../src/shared/knowledge-ranking'
import { RerankError, requestOrder } from '../rerank'
import { LLMFactory } from '../llm/llm-factory'
import { createAutoReasoningProbeCoordinator } from '../llm/auto-reasoning-probe'
import { probeOpenAIReasoning } from '../llm/reasoning-probe'
import type { EmbeddingRefusal } from '../services/embedding-response-error'
import { connectionAdvice } from '../llm/connection-advice'
import { shownRequestUrl, withoutKeys } from '../llm/provider-http-failure'
import { resolveGenerationParameters } from '../llm/generation-parameter-policy'
import { ModelExecutionLeaseRegistry } from '../services/model-execution-lease'
import { ModelDiscoveryService } from '../services/model-discovery-service'
import { networkProxyInUse, proxyFailureCode } from '../network-proxy'
import { handle } from '../ipc/handle'

const CONNECTION_TEST_MAX_TOKENS = 1024
const LOCAL_CONNECTION_TEST_TIMEOUT_MS = 120_000
const CLOUD_CONNECTION_TEST_TIMEOUT_MS = 30_000

function connectionTestTimeoutMs(model: ModelProfile): number {
  return isLocalModelEndpoint(model) ? LOCAL_CONNECTION_TEST_TIMEOUT_MS : CLOUD_CONNECTION_TEST_TIMEOUT_MS
}

const RERANK_TEST_NOTES = {
  timeout: 'error.rerankTestTimeout',
  'request-failed': 'error.rerankTestRequestFailed',
  'http-error': 'error.rerankTestHttpError',
  'invalid-response': 'error.rerankTestInvalidResponse',
} as const satisfies Record<RerankFailure, MessageKey>

const CONNECTION_TEST_FAILED = 'LLM_CONNECTION_TEST_FAILED'
const testFailure = (note: WireNote) => ({ success: false as const, failure: { code: CONNECTION_TEST_FAILED, note } satisfies WireFailure })
const registered = (error: unknown): FailureCode | undefined => failureCode(registeredErrorCode(error))

const CLOUD_UNREACHABLE = new Set(['CONNECTION_TIMED_OUT', 'CONNECTION_HOST_NOT_FOUND', 'CONNECTION_INTERRUPTED', 'CONNECTION_REFUSED'])

function proxySuggestion(model: ModelProfile, connectionFailure: string | undefined): { suggestProxy?: true } {
  return connectionFailure && CLOUD_UNREACHABLE.has(connectionFailure) && !networkProxyInUse() && modelHost(model.baseUrl) === null ? { suggestProxy: true } : {}
}

function settingsFailure(error: unknown) {
  const code = registered(error)
  if (!code) console.error('[AI Novel Writer] 模型设置没有写进去:', error)
  return { success: false as const, failure: { code: code ?? IPC_HANDLER_FAILED } satisfies WireFailure }
}

async function testRerankConnection(model: ModelProfile) {
  const { baseUrl, apiKey, modelName } = model
  try {
    await requestOrder('hello', ['hello', 'world'], { baseUrl, apiKey, modelName }, 2, connectionTestTimeoutMs(model))
    return { success: true as const }
  } catch (error) {
    if (!(error instanceof RerankError)) throw error
    if (error.reply) {
      const advice = connectionAdvice(error.reply)
      return testFailure(wireNote(advice === 'error.modelRequestHttp' ? RERANK_TEST_NOTES['http-error'] : advice, { status: error.reply.status }))
    }
    const connectionFailure = connectionFailureCode(error.cause)
    const code = proxyFailureCode(error.cause) ?? registered(connectionFailure)
    const failed = code ? { success: false as const, failure: { code } satisfies WireFailure } : testFailure(wireNote(RERANK_TEST_NOTES[error.reason]))
    return { ...failed, ...proxySuggestion(model, error.reason === 'timeout' ? 'CONNECTION_TIMED_OUT' : connectionFailure) }
  }
}

function loadModelConfigs(): ModelProfile[] {
  return normalizeModelProfiles(readJsonFile<StoredModelProfile[]>(MODELS_CONFIG_PATH, []))
}

function loadModelConfigsForUpdate(): ModelProfile[] {
  const result = tryReadJsonFile<StoredModelProfile[]>(MODELS_CONFIG_PATH)
  if (result.status === 'error') {
    throw new Error('LLM_MODEL_CONFIG_CORRUPT', { cause: result.error })
  }
  return result.status === 'ok' ? normalizeModelProfiles(result.value) : []
}

function loadGlobalConfigForUpdate(): GlobalConfig {
  const result = tryReadJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH)
  if (result.status === 'error') {
    throw new Error('LLM_GLOBAL_CONFIG_CORRUPT', { cause: result.error })
  }
  return result.status === 'ok' ? result.value : { ...DEFAULT_GLOBAL_CONFIG }
}

function saveModelConfigs(models: ModelProfile[]) {
  writeJsonFile(MODELS_CONFIG_PATH, models)
}

function getModelConfig(modelId: string): ModelProfile | null {
  const models = loadModelConfigsForUpdate()
  return models.find((m) => m.id === modelId) ?? null
}

function withStoredLearnedWindow(incoming: ModelProfile, stored: ModelProfile | undefined): ModelProfile {
  const learned = stored?.learnedContextWindow
  return { ...incoming, learnedContextWindow: learned && sameModelIdentity(learned, incoming) ? learned : undefined }
}

function hasValidIdentityStrings(model: ModelProfile): boolean {
  return typeof model.provider === 'string'
    && typeof model.protocol === 'string'
    && typeof model.baseUrl === 'string'
    && typeof model.modelName === 'string'
}

function hasInvalidIdentityFieldType(model: ModelProfile): boolean {
  return (model.provider !== undefined && typeof model.provider !== 'string')
    || (model.protocol !== undefined && typeof model.protocol !== 'string')
    || (model.baseUrl !== undefined && typeof model.baseUrl !== 'string')
    || (model.modelName !== undefined && typeof model.modelName !== 'string')
}

function isStoredSameIdentity(stored: ModelProfile, incoming: ModelProfile): boolean {
  return hasValidIdentityStrings(stored) && sameModelIdentity(stored, incoming)
}

function samePurposeSet(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const setA = new Set(a ?? [])
  const setB = new Set(b ?? [])
  if (setA.size !== setB.size) return false
  for (const item of setA) {
    if (!setB.has(item)) return false
  }
  return true
}

function stripAutoProbe(model: ModelProfile): ModelProfile {
  const { reasoningAutoProbe: removed, ...rest } = model
  void removed
  return rest
}

function stripProvenance(model: ModelProfile): ModelProfile {
  const { reasoningMappingProvenance: removed, ...rest } = model
  void removed
  return rest
}

function stripReasoningFields(model: ModelProfile): ModelProfile {
  const {
    reasoningAutoProbe: removedAutoProbe,
    reasoningMapping: removedMapping,
    reasoningMappingProvenance: removedProvenance,
    ...rest
  } = model
  void removedAutoProbe
  void removedMapping
  void removedProvenance
  return rest
}

function mergeReasoningForSave(
  incoming: ModelProfile,
  stored: ModelProfile | undefined,
  options?: { clearReasoningMapping?: boolean },
): { merged: ModelProfile; shouldCancelAutoProbe: boolean } {
  const base = stripAutoProbe(incoming)
  const clearReasoning = options?.clearReasoningMapping === true
  const writingNewMapping = base.reasoningMapping !== undefined

  if (clearReasoning) {
    return {
      merged: stripReasoningFields(base),
      shouldCancelAutoProbe: stored !== undefined,
    }
  }

  if (stored === undefined) {
    return {
      merged: writingNewMapping ? base : stripReasoningFields(base),
      shouldCancelAutoProbe: false,
    }
  }

  const sameIdentity = isStoredSameIdentity(stored, base)
  const incomingFp = resolveAutoProbeFingerprint(base)

  if (writingNewMapping) {
    const isStaleProbed = !sameIdentity
      && base.reasoningMappingProvenance?.source === 'probed'
      && (incomingFp === null || !sameReasoningFingerprint(base.reasoningMappingProvenance.probedFor, incomingFp))
    return {
      merged: isStaleProbed ? stripReasoningFields(base) : base,
      shouldCancelAutoProbe: true,
    }
  }

  const normalizedBase = base.reasoningMappingProvenance !== undefined
    ? stripProvenance(base)
    : base

  if (!sameIdentity) {
    return {
      merged: stripReasoningFields(normalizedBase),
      shouldCancelAutoProbe: true,
    }
  }

  const storedFp = resolveAutoProbeFingerprint(stored)
  const fingerprintChanged = storedFp !== incomingFp
    && (storedFp === null || incomingFp === null || !sameReasoningFingerprint(storedFp, incomingFp))
  const requestConfigChanged = fingerprintChanged
    || stored.apiKey !== base.apiKey
    || !samePurposeSet(stored.purposes, base.purposes)
  const storedMatchesProbed = stored.reasoningMapping !== undefined
    && stored.reasoningMappingProvenance?.source === 'probed'
    && resolveModelProfileReasoningSource(stored) === 'probed'
  const storedMatchesAutoProbe = !storedMatchesProbed
    && storedFp !== null
    && isReasoningAutoProbeRecord(stored.reasoningAutoProbe)
    && sameReasoningFingerprint(stored.reasoningAutoProbe.probedFor, storedFp)
  const merged: ModelProfile = {
    ...normalizedBase,
    ...(storedMatchesProbed
      ? {
          reasoningMapping: stored.reasoningMapping,
          reasoningMappingProvenance: stored.reasoningMappingProvenance,
        }
      : {}),
    ...(storedMatchesAutoProbe ? { reasoningAutoProbe: stored.reasoningAutoProbe } : {}),
  }
  return {
    merged,
    shouldCancelAutoProbe: requestConfigChanged || !isAutoReasoningProbeEligible(merged),
  }
}

function defaultEmitAutoProbe(event: ReasoningAutoProbeEvent): void {
  const windows = BrowserWindow.getAllWindows?.() ?? []
  for (const target of windows) {
    if (target.isDestroyed?.() || target.webContents?.isDestroyed?.()) continue
    target.webContents.send('llm:reasoning-auto-probe-updated', event)
  }
}

export interface LLMControllerOptions {
  emitAutoProbe?: (event: ReasoningAutoProbeEvent) => void
  probe?: typeof probeOpenAIReasoning
  isModelInGeneration?: (modelId: string) => boolean
  isModelInFlight?: (modelId: string) => boolean
}

function rememberContextWindow(snapshot: ModelProfile, windowTokens: number): void {
  try {
    const models = loadModelConfigsForUpdate()
    const idx = models.findIndex((m) => m.id === snapshot.id)
    if (idx < 0 || !sameModelIdentity(models[idx], snapshot)) return
    const next = withLearnedContextWindow(models[idx], windowTokens)
    if (next === models[idx]) return
    models[idx] = next
    saveModelConfigs(models)
  } catch (error) {
    console.error('[AI Novel Writer] Could not remember the learned context window.', error)
  }
}

function connectionTestFailure(failure: unknown) {
  const detail = failure as { code?: unknown; status?: unknown; refusal?: EmbeddingRefusal; suggestedBaseUrl?: unknown } | null
  if (detail?.code === 'EMBEDDING_REQUEST_FAILED') {
    const refused = detail.refusal && failureKey({ code: detail.refusal })
    return testFailure(wireNote(refused ?? 'error.connectionTestEmbeddingHttp', { status: Number(detail.status) }))
  }
  if (detail?.code === 'EMBEDDING_OLLAMA_NATIVE_URL' && typeof detail.suggestedBaseUrl === 'string') {
    return testFailure(wireNote('error.connectionTestOllamaNativeUrl', { baseUrl: authorOwned(detail.suggestedBaseUrl) }))
  }
  if (registered(failure) === MODEL_ENDPOINT_INVALID) return testFailure(wireNote('error.connectionTestAddressNotFound'))
  const code = registered(failure) ?? proxyFailureCode(failure) ?? registered(connectionFailureCode(failure))
  if (!code) console.error('[AI Novel Writer] 连接测试失败:', failure)
  return { success: false as const, failure: { code: code ?? CONNECTION_TEST_FAILED } satisfies WireFailure }
}

function requestShown(model: ModelProfile, reply?: LLMResponse['httpFailure']): { request?: ConnectionTestRequest } {
  if (model.purposes?.includes('rerank') || model.purposes?.includes('embedding')) return {}
  try {
    return { request: { url: shownRequestUrl(LLMFactory.getProvider(model).requestUrl(model), model), ...reply } }
  } catch {
    return {}
  }
}

function providerConnectionFailure(response: Extract<LLMResponse, { success: false }>) {
  if (response.error === 'LLM_REQUEST_FAILED' && response.httpFailure) {
    return testFailure(wireNote(connectionAdvice(response.httpFailure), { status: response.httpFailure.status }))
  }
  if (response.error === 'LLM_RESPONSE_EMPTY' && response.httpFailure) {
    return testFailure(wireNote('error.connectionTestEmptyReply', { status: response.httpFailure.status }))
  }
  if (response.error === 'LLM_RESPONSE_INCOMPLETE') {
    return testFailure(wireNote('error.modelResponseIncomplete', { finishReason: authorOwned(response.finishReason) }))
  }
  return connectionTestFailure(response.error)
}

export function registerLLMController(options?: LLMControllerOptions) {
  const modelExecutionLeases = new ModelExecutionLeaseRegistry({ loadModel: getModelConfig })
  const modelDiscovery = new ModelDiscoveryService()
  const activeProbes = new Map<number, AbortController>()
  const probe = options?.probe ?? probeOpenAIReasoning
  const autoProbe = createAutoReasoningProbeCoordinator({
    loadModelsForUpdate: loadModelConfigsForUpdate,
    saveModels: saveModelConfigs,
    probe,
    emit: options?.emitAutoProbe ?? defaultEmitAutoProbe,
    isModelInGeneration: options?.isModelInGeneration,
  })

  handle('llm:list-models', async () => loadModelConfigs())

  handle('llm:discover-local-context-window', async (_event, request: LocalContextWindowRequest) => {
    try {
      return await modelDiscovery.discoverLocalContextWindow(request)
    } catch {
      return null
    }
  })

  handle('llm:discover-models', async (_event, request: ModelDiscoveryRequest) => {
    try {
      return await modelDiscovery.discoverModels(request)
    } catch {
      return { success: false, reason: 'invalid_response' as const }
    }
  })

  handle('llm:save-model', async (_event, model: ModelProfile, saveOptions?: { clearReasoningMapping?: boolean }) => {
    try {
      if (!model || typeof model !== 'object' || hasInvalidIdentityFieldType(model)) {
        throw new TypeError('Invalid model identity fields')
      }
      if (model.reasoningMapping !== undefined && (!isReasoningMapping(model.reasoningMapping)
        || !reasoningAdapterFitsProtocol(model.protocol, model.reasoningMapping.adapter))) {
        throw new Error('INVALID_REASONING_MAPPING')
      }
      if (model.reasoningMappingProvenance !== undefined
        && !isReasoningMappingProvenance(model.reasoningMappingProvenance)) {
        throw new Error('INVALID_REASONING_MAPPING')
      }
      const models = loadModelConfigsForUpdate()
      const idx = models.findIndex((m) => m.id === model.id)
      const stored = idx >= 0 ? models[idx] : undefined
      const { merged, shouldCancelAutoProbe } = mergeReasoningForSave(model, stored, saveOptions)
      const next = withStoredLearnedWindow(merged, stored)
      if (idx >= 0) models[idx] = next
      else models.push(next)
      saveModelConfigs(models)
      if (shouldCancelAutoProbe) autoProbe.cancel(merged.id)
      return { success: true }
    } catch (error) {
      return settingsFailure(error)
    }
  })

  handle('llm:delete-model', async (_event, modelId: string) => {
    let originalConfig: GlobalConfig | undefined
    let configChanged = false
    try {
      if (options?.isModelInFlight?.(modelId)) {
        throw new Error('LLM_MODEL_IN_ACTIVE_GENERATION')
      }
      const modelsRead = tryReadJsonFile<StoredModelProfile[]>(MODELS_CONFIG_PATH)
      if (modelsRead.status === 'error') throw new Error('LLM_MODEL_CONFIG_CORRUPT', { cause: modelsRead.error })
      const originalModels = modelsRead.status === 'ok' ? normalizeModelProfiles(modelsRead.value) : []
      const configRead = tryReadJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH)
      if (configRead.status === 'error') throw new Error('LLM_GLOBAL_CONFIG_CORRUPT', { cause: configRead.error })
      originalConfig = configRead.status === 'ok'
        ? configRead.value
        : { ...DEFAULT_GLOBAL_CONFIG }

      const nextConfig = { ...originalConfig }
      if (nextConfig.defaultModelId === modelId) {
        nextConfig.defaultModelId = null
        configChanged = true
      }
      if (nextConfig.defaultEmbeddingModelId === modelId) {
        nextConfig.defaultEmbeddingModelId = null
        configChanged = true
      }
      if (nextConfig.defaultRerankModelId === modelId) {
        nextConfig.defaultRerankModelId = null
        configChanged = true
      }
      const stages = removeModelFromStages(parseStageModelIds(nextConfig.stageModelIds), modelId)
      if (stages.changed) {
        nextConfig.stageModelIds = stages.next
        configChanged = true
      }

      if (configChanged) writeJsonFile(GLOBAL_CONFIG_PATH, nextConfig)
      try {
        saveModelConfigs(originalModels.filter(model => model.id !== modelId))
      } catch (error) {
        if (configChanged) {
          try {
            writeJsonFile(GLOBAL_CONFIG_PATH, originalConfig)
          } catch (rollbackError) {
            console.error('[AI Novel Writer] Model deletion failed and the default model settings were not restored.', { error, rollbackError })
            throw new Error('LLM_DEFAULT_MODEL_ROLLBACK_FAILED', { cause: rollbackError })
          }
        }
        throw error
      }
      autoProbe.cancel(modelId)
      return {
        success: true,
        defaultModelId: nextConfig.defaultModelId,
        defaultEmbeddingModelId: nextConfig.defaultEmbeddingModelId ?? null,
        defaultRerankModelId: nextConfig.defaultRerankModelId ?? null,
        stageModelIds: parseStageModelIds(nextConfig.stageModelIds),
      }
    } catch (error) {
      return settingsFailure(error)
    }
  })

  handle('llm:get-stage-models', async () => {
    const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
    return parseStageModelIds(config.stageModelIds)
  })

  handle('llm:set-stage-model', async (_event, request: unknown) => {
    try {
      const { stage, modelId } = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>
      if (!isModelStage(stage) || (modelId !== null && typeof modelId !== 'string')) throw new Error('LLM_STAGE_MODEL_REQUEST_INVALID')
      const assignedId = modelId === null ? null : availableGenerationModelId(loadModelConfigsForUpdate(), modelId)
      if (modelId !== null && !assignedId) throw new Error('LLM_STAGE_MODEL_UNAVAILABLE')
      const config = loadGlobalConfigForUpdate()
      config.stageModelIds = assignStageModel(parseStageModelIds(config.stageModelIds), stage, assignedId)
      writeJsonFile(GLOBAL_CONFIG_PATH, config)
      return { success: true as const, stageModelIds: config.stageModelIds }
    } catch (error) {
      return settingsFailure(error)
    }
  })

  handle('llm:set-default-model', async (_event, modelId: string | null) => {
    try {
      const config = loadGlobalConfigForUpdate()
      config.defaultModelId = modelId
      writeJsonFile(GLOBAL_CONFIG_PATH, config)
      return { success: true }
    } catch (error) {
      return settingsFailure(error)
    }
  })

  handle('llm:get-default-model', async () => {
    const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
    return config.defaultModelId ?? null
  })

  handle('llm:set-default-embedding-model', async (_event, modelId: string | null) => {
    try {
      const config = loadGlobalConfigForUpdate()
      config.defaultEmbeddingModelId = modelId
      writeJsonFile(GLOBAL_CONFIG_PATH, config)
      return { success: true }
    } catch (error) {
      return settingsFailure(error)
    }
  })

  handle('llm:get-default-embedding-model', async () => {
    const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
    return config.defaultEmbeddingModelId ?? null
  })

  handle('llm:set-default-rerank-model', async (_event, modelId: string | null) => {
    try {
      const config = loadGlobalConfigForUpdate()
      config.defaultRerankModelId = modelId
      writeJsonFile(GLOBAL_CONFIG_PATH, config)
      return { success: true }
    } catch (error) {
      return settingsFailure(error)
    }
  })

  handle('llm:get-default-rerank-model', async () => {
    const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
    return config.defaultRerankModelId ?? null
  })

  handle('llm:test-connection', async (
    _event,
    model: ModelProfile,
    creativeStrategy: LLMRequest['creativeStrategy'] = 'auto',
  ) => {
    const timeoutMs = connectionTestTimeoutMs(model)
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), timeoutMs)
    const timedOut = () => ({ ...testFailure(wireNote('error.connectionTestTimeout', { seconds: timeoutMs / 1000 })), ...requestShown(model), ...proxySuggestion(model, 'CONNECTION_TIMED_OUT') })
    try {
      if (model.purposes?.includes('rerank')) return await testRerankConnection(model)

      const messages = [{ role: 'user', content: 'Say "hello" and nothing else.' }]
      const provider = LLMFactory.getProvider(model)

      if (model.purposes?.includes('embedding')) {
        const embeddingProtocol = modelProtocolTraits(model.protocol).embedding
        if (embeddingProtocol === null) return testFailure(wireNote('error.connectionTestEmbeddingUnsupported'))
        const { generateEmbeddings } = await import('../embedding')
        await generateEmbeddings(['hello'], embeddingProtocol, { ...model, baseUrl: embeddingBaseUrlFor(model.protocol, model.baseUrl) }, undefined, undefined, deadline.signal)
      } else {
        const res = await provider.generate(
          model,
          messages,
          {
            ...resolveGenerationParameters(model, {
              maxTokens: CONNECTION_TEST_MAX_TOKENS,
              reasoningStage: 'general',
              creativeStrategy,
            }),
            signal: deadline.signal,
          },
        )
        if (deadline.signal.aborted) return timedOut()
        if (!res.success) {
          return res.finishReason === 'length' && res.thinking
            ? { success: true as const, thinkingOnly: true }
            : { ...providerConnectionFailure(res), ...requestShown(model, res.httpFailure) }
        }
      }
      return { success: true as const }
    } catch (error) {
      return deadline.signal.aborted ? timedOut() : { ...connectionTestFailure(error), ...requestShown(model), ...proxySuggestion(model, connectionFailureCode(error)) }
    } finally {
      clearTimeout(timer)
    }
  })

  handle('llm:probe-reasoning', async (event, model: ModelProfile) => {
    if (typeof model?.id === 'string' && model.id.trim().length > 0) {
      autoProbe.cancel(model.id)
    }
    const sender = (event as { sender?: { id?: number; once?: (name: string, fn: () => void) => void; removeListener?: (name: string, fn: () => void) => void } } | undefined)?.sender
    const senderId = typeof sender?.id === 'number' ? sender.id : undefined
    const controller = new AbortController()
    const onDestroyed = () => controller.abort()
    if (senderId !== undefined) {
      activeProbes.get(senderId)?.abort()
      activeProbes.set(senderId, controller)
      sender?.once?.('destroyed', onDestroyed)
    }
    try {
      return await probe(model, controller.signal)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        status: 'error' as const,
        attempts: [],
        error: withoutKeys(message, model).replace(/\s+/gu, ' ').trim().slice(0, 240),
      }
    } finally {
      if (senderId !== undefined) {
        sender?.removeListener?.('destroyed', onDestroyed)
        if (activeProbes.get(senderId) === controller) activeProbes.delete(senderId)
      }
    }
  })

  handle('llm:cancel-probe-reasoning', async (event) => {
    const senderId = (event as { sender?: { id?: number } } | undefined)?.sender?.id
    if (typeof senderId === 'number') {
      activeProbes.get(senderId)?.abort()
      activeProbes.delete(senderId)
    }
    return { success: true }
  })

  handle('llm:auto-probe-reasoning', async (_event, modelId: string) => {
    if (typeof modelId !== 'string' || modelId.trim().length === 0) return { started: false }
    return autoProbe.schedule(modelId)
  })

  return {
    modelExecutionLeases,
    loadModel: getModelConfig,
    rememberContextWindow,
    cancelAllAutoProbes: autoProbe.cancelAll,
    flushDeferredAutoProbes: () => autoProbe.flushDeferred(),
  }
}
