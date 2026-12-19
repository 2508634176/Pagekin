import type { ModelProfile } from '../../src/shared/ipc-channels'
import {
  applyAutoProbeResultToStoredModel,
  isAutoReasoningProbeEligible,
  isTerminalAutoProbeStatus,
  resolveAutoProbeFingerprint,
  sameReasoningFingerprint,
} from '../../src/shared/reasoning-auto-probe'
import type {
  ReasoningAutoProbeEvent,
  ReasoningAutoProbePhase,
  ReasoningMappingFingerprint,
  ReasoningProbeResult,
} from '../../src/shared/reasoning-types'
import { withoutKeys } from './provider-http-failure'
import { REASONING_PROBE_TOTAL_DEADLINE_MS } from './reasoning-probe'

const DEFAULT_SAFETY_TIMEOUT_MS = REASONING_PROBE_TOTAL_DEADLINE_MS + 10_000

export interface AutoReasoningProbeCoordinatorOptions {
  loadModelsForUpdate: () => ModelProfile[]
  saveModels: (models: ModelProfile[]) => void
  probe: (model: ModelProfile, signal: AbortSignal) => Promise<ReasoningProbeResult>
  emit: (event: ReasoningAutoProbeEvent) => void
  isModelInGeneration?: (modelId: string) => boolean
  now?: () => string
  timeoutMs?: number
  reportError?: (message: string) => void
}

export interface AutoReasoningProbeCoordinator {
  schedule: (modelId: string) => { started: boolean }
  cancel: (modelId: string) => void
  cancelAll: () => void
  flushDeferred: () => void
}

interface ActiveRun {
  controller: AbortController
  fingerprint: ReasoningMappingFingerprint
  runId: number
  finished: boolean
}

function sanitizeErrorSummary(error: unknown, model?: ModelProfile): string {
  const name = error instanceof Error && error.name ? error.name : 'Error'
  const rawCode = (error as { code?: unknown } | null)?.code
  const summary = typeof rawCode === 'string' && /^[A-Z0-9_]+$/u.test(rawCode) ? `${name}:${rawCode}` : name
  return model ? withoutKeys(summary, model) : summary
}

export function createAutoReasoningProbeCoordinator(
  options: AutoReasoningProbeCoordinatorOptions,
): AutoReasoningProbeCoordinator {
  const {
    loadModelsForUpdate,
    saveModels,
    probe,
    emit,
    isModelInGeneration = () => false,
    now,
    timeoutMs = DEFAULT_SAFETY_TIMEOUT_MS,
    reportError = message => console.error(message),
  } = options
  const active = new Map<string, ActiveRun>()
  const deferred = new Map<string, { fingerprint: ReasoningMappingFingerprint; result: ReasoningProbeResult }>()
  let nextRunId = 1

  const emitSafely = (event: ReasoningAutoProbeEvent) => {
    try {
      emit(event)
    } catch {
      return
    }
  }

  const logError = (error: unknown, model?: ModelProfile) => {
    try {
      reportError(`[AI Novel Writer] 自动思考控制探测未完成: ${sanitizeErrorSummary(error, model)}`)
    } catch {
      return
    }
  }

  const finish = (modelId: string, run: ActiveRun, phase: ReasoningAutoProbePhase) => {
    if (run.finished) return
    run.finished = true
    if (active.get(modelId)?.runId === run.runId) {
      active.delete(modelId)
      emitSafely({ modelId, phase, runId: run.runId })
    }
  }

  const persistProbeResult = (
    modelId: string,
    fingerprint: ReasoningMappingFingerprint,
    result: ReasoningProbeResult,
  ): boolean => {
    const models = loadModelsForUpdate()
    const idx = models.findIndex(model => model.id === modelId)
    if (idx < 0) return false
    const updated = applyAutoProbeResultToStoredModel(models[idx], fingerprint, result, now)
    if (!updated) return false
    models[idx] = updated
    saveModels(models)
    return true
  }

  const cancel = (modelId: string) => {
    deferred.delete(modelId)
    const existing = active.get(modelId)
    if (!existing) return
    existing.controller.abort()
    finish(modelId, existing, 'settled')
  }

  const cancelAll = () => {
    deferred.clear()
    for (const modelId of [...active.keys()]) {
      cancel(modelId)
    }
  }

  const flushDeferred = () => {
    for (const [modelId, entry] of [...deferred.entries()]) {
      if (isModelInGeneration(modelId)) continue
      deferred.delete(modelId)
      try {
        if (persistProbeResult(modelId, entry.fingerprint, entry.result)) {
          emitSafely({ modelId, phase: 'probed', runId: nextRunId++ })
        }
      } catch (error) {
        logError(error)
      }
    }
  }

  const schedule = (modelId: string): { started: boolean } => {
    if (typeof modelId !== 'string' || modelId.trim().length === 0) return { started: false }
    let stored: ModelProfile | undefined
    try {
      stored = loadModelsForUpdate().find(model => model.id === modelId)
    } catch (error) {
      logError(error)
      return { started: false }
    }
    if (!stored || !isAutoReasoningProbeEligible(stored)) {
      cancel(modelId)
      return { started: false }
    }
    const fingerprint = resolveAutoProbeFingerprint(stored)
    if (!fingerprint) {
      cancel(modelId)
      return { started: false }
    }
    const deferredEntry = deferred.get(modelId)
    if (deferredEntry) {
      if (sameReasoningFingerprint(deferredEntry.fingerprint, fingerprint)) return { started: false }
      deferred.delete(modelId)
    }
    const existing = active.get(modelId)
    if (existing) {
      if (sameReasoningFingerprint(existing.fingerprint, fingerprint)) return { started: false }
      cancel(modelId)
    }

    let snapshot: ModelProfile
    try {
      snapshot = structuredClone(stored)
    } catch (error) {
      logError(error, stored)
      return { started: false }
    }

    const runId = nextRunId++
    const controller = new AbortController()
    const run: ActiveRun = { controller, fingerprint, runId, finished: false }
    active.set(modelId, run)
    emitSafely({ modelId, phase: 'running', runId })
    if (run.finished) return { started: false }

    const timer = setTimeout(() => {
      controller.abort()
      finish(modelId, run, 'settled')
    }, timeoutMs)
    timer.unref?.()

    void (async () => {
      let phase: ReasoningAutoProbePhase = 'settled'
      try {
        const result = await probe(snapshot, controller.signal)
        if (run.finished || controller.signal.aborted || active.get(modelId)?.runId !== runId) return
        if (result.status === 'probed' && isModelInGeneration(modelId)) {
          deferred.set(modelId, { fingerprint, result })
          phase = 'settled'
          return
        }
        if (!persistProbeResult(modelId, fingerprint, result)) return
        if (result.status === 'probed' || isTerminalAutoProbeStatus(result.status)) {
          phase = result.status
        }
      } catch (error) {
        if (!run.finished) logError(error, snapshot)
      } finally {
        clearTimeout(timer)
        finish(modelId, run, phase)
      }
    })()

    return { started: true }
  }

  return { schedule, cancel, cancelAll, flushDeferred }
}
