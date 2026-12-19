import { create } from 'zustand'
import { ipc } from '../services/ipc-client'
import { requireIpcSuccess } from '../services/ipc-result'
import { alertError } from '../components/ui/AlertDialog'
import { authorError, caughtFailure, failureText, resultFailure, titledFallback } from '../i18n/app-errors'
import { note } from '../shared/failure'
import { currentInterfaceLocale, useLocaleStore } from './locale-store'
import type {
  ConnectionTestResult,
  LocalContextWindowRequest,
  ModelDiscoveryResult,
  ModelDiscoveryRequest,
  ModelProfile,
} from '../shared/ipc-channels'
import type {
  ReasoningAutoProbeEvent,
  ReasoningAutoProbePhase,
  ReasoningProbeResult,
} from '../shared/reasoning-types'
import { removeModelFromStages, type ModelStage, type StageModelIds } from '../shared/model-stage-routing'
import { useProjectStore } from './project-store'

export interface AutoProbeState {
  runId: number
  phase: ReasoningAutoProbePhase
}

interface LLMState {
  models: ModelProfile[]
  defaultModelId: string | null
  defaultEmbeddingModelId: string | null
  defaultRerankModelId: string | null
  stageModelIds: StageModelIds
  autoProbeStates: Record<string, AutoProbeState>
  loaded: boolean

  init: () => Promise<void>
  loadModels: () => Promise<void>
  saveModel: (model: ModelProfile, options?: { clearReasoningMapping?: boolean }) => Promise<boolean>
  deleteModel: (modelId: string) => Promise<boolean>
  setDefaultModel: (modelId: string) => Promise<boolean>
  setDefaultEmbeddingModel: (modelId: string) => Promise<boolean>
  setDefaultRerankModel: (modelId: string) => Promise<boolean>
  setStageModel: (stage: ModelStage, modelId: string | null) => Promise<boolean>
  testConnection: (model: ModelProfile) => Promise<ConnectionTestResult>
  probeReasoning: (model: ModelProfile) => Promise<ReasoningProbeResult>
  cancelProbeReasoning: () => Promise<void>
  startAutoReasoningProbe: (modelId: string) => Promise<void>
  discoverModels: (request: ModelDiscoveryRequest) => Promise<ModelDiscoveryResult>
  discoverLocalContextWindow: (request: LocalContextWindowRequest) => Promise<number | null>
}

const modelSettingsSaveFailed = note('模型设置没能保存，请再试一次。', 'The model settings were not saved. Try again.', 'モデル設定を保存できませんでした。もう一度お試しください。')

let initializationFlight: Promise<void> | null = null

export const useLLMStore = create<LLMState>()((set, get) => ({
  models: [],
  defaultModelId: null,
  defaultEmbeddingModelId: null,
  defaultRerankModelId: null,
  stageModelIds: {},
  autoProbeStates: {},
  loaded: false,

  init: () => {
    if (get().loaded) return Promise.resolve()
    if (initializationFlight) return initializationFlight

    const flight = (async () => {
      if (!ipc.isElectron) {
        set({ loaded: true })
        return
      }
      const [models, defaultModelId, defaultEmbeddingModelId, defaultRerankModelId, stageModelIds] = await Promise.all([
        ipc.invoke('llm:list-models'),
        ipc.invoke('llm:get-default-model'),
        ipc.invoke('llm:get-default-embedding-model'),
        ipc.invoke('llm:get-default-rerank-model'),
        ipc.invoke('llm:get-stage-models'),
      ])
      set({
        models,
        defaultModelId,
        defaultEmbeddingModelId,
        defaultRerankModelId,
        stageModelIds,
        loaded: true,
      })
    })().finally(() => {
      if (initializationFlight === flight) initializationFlight = null
    })
    initializationFlight = flight
    return flight
  },

  loadModels: async () => {
    if (!ipc.isElectron) return
    const models = await ipc.invoke('llm:list-models')
    const validIds = new Set(models.map(model => model.id))
    set(state => ({
      models,
      autoProbeStates: Object.fromEntries(
        Object.entries(state.autoProbeStates).filter(([id]) => validIds.has(id)),
      ),
    }))
  },

  saveModel: async (model, options) => {
    const result = options?.clearReasoningMapping === true
      ? await ipc.invoke('llm:save-model', model, { clearReasoningMapping: true })
      : await ipc.invoke('llm:save-model', model)
    if (result.success) {
      await get().loadModels()
      if (options?.clearReasoningMapping === true) {
        set(state => {
          if (!Object.hasOwn(state.autoProbeStates, model.id)) return state
          const next = { ...state.autoProbeStates }
          delete next[model.id]
          return { autoProbeStates: next }
        })
      }
    } else {
      const { text } = useLocaleStore.getState()
      alertError(failureText(currentInterfaceLocale(), titledFallback(note('保存模型失败', 'Could not save the model.', 'モデルを保存できませんでした。'), resultFailure(result))), {
        title: text('模型设置保存失败', 'Model settings could not be saved', 'モデル設定を保存できませんでした'),
      })
    }
    return result.success
  },

  deleteModel: async (modelId) => {
    const result = await ipc.invoke('llm:delete-model', modelId)
    if (!result.success) {
      const { text } = useLocaleStore.getState()
      alertError(failureText(currentInterfaceLocale(), titledFallback(note('删除模型失败', 'Could not delete the model.', 'モデルを削除できませんでした。'), resultFailure(result))), {
        title: text('模型删除失败', 'Could not delete the model', 'モデルを削除できませんでした'),
      })
      return false
    }
    await get().loadModels()
    set(state => ({
      defaultModelId: result.defaultModelId ?? null,
      defaultEmbeddingModelId: result.defaultEmbeddingModelId ?? null,
      defaultRerankModelId: result.defaultRerankModelId ?? null,
      stageModelIds: removeModelFromStages(state.stageModelIds, modelId).next,
    }))
    return true
  },

  setDefaultModel: async (modelId) => {
    try {
      requireIpcSuccess(await ipc.invoke('llm:set-default-model', modelId), ['保存默认模型', 'save the default model', '既定モデルの保存'])
      set({ defaultModelId: modelId })
      return true
    } catch (error) {
      const { text } = useLocaleStore.getState()
      alertError(failureText(currentInterfaceLocale(), caughtFailure(error), { fallback: modelSettingsSaveFailed }), {
        title: text('模型设置保存失败', 'Model settings could not be saved', 'モデル設定を保存できませんでした'),
      })
      return false
    }
  },

  setDefaultEmbeddingModel: async (modelId) => {
    try {
      requireIpcSuccess(
        await ipc.invoke('llm:set-default-embedding-model', modelId),
        ['保存默认向量模型', 'save the default embedding model', '既定の埋め込みモデルの保存'],
      )
      set({ defaultEmbeddingModelId: modelId })
      return true
    } catch (error) {
      const { text } = useLocaleStore.getState()
      alertError(failureText(currentInterfaceLocale(), caughtFailure(error), { fallback: modelSettingsSaveFailed }), {
        title: text('模型设置保存失败', 'Model settings could not be saved', 'モデル設定を保存できませんでした'),
      })
      return false
    }
  },

  setDefaultRerankModel: async (modelId) => {
    try {
      requireIpcSuccess(await ipc.invoke('llm:set-default-rerank-model', modelId), ['保存默认重排模型', 'save the default rerank model', '既定のリランクモデルの保存'])
      set({ defaultRerankModelId: modelId })
      return true
    } catch (error) {
      const { text } = useLocaleStore.getState()
      alertError(failureText(currentInterfaceLocale(), caughtFailure(error), { fallback: modelSettingsSaveFailed }), {
        title: text('模型设置保存失败', 'Model settings could not be saved', 'モデル設定を保存できませんでした'),
      })
      return false
    }
  },

  setStageModel: async (stage, modelId) => {
    try {
      const result = await ipc.invoke('llm:set-stage-model', { stage, modelId })
      if (!result.success) throw authorError(currentInterfaceLocale(), result.failure)
      set({ stageModelIds: result.stageModelIds })
      return true
    } catch (error) {
      const { text } = useLocaleStore.getState()
      alertError(failureText(currentInterfaceLocale(), caughtFailure(error), { fallback: note('分工设置没能保存，请再试一次。', 'The stage setting was not saved. Try again.', '工程別モデルの設定を保存できませんでした。もう一度お試しください。') }), {
        title: text('分工设置没有保存', 'The stage setting was not saved', '工程別モデルの設定を保存できませんでした'),
      })
      return false
    }
  },

  testConnection: async (model) => {
    return ipc.invoke(
      'llm:test-connection',
      model,
      useProjectStore.getState().currentProject?.novelConfig.creativeStrategy ?? 'auto',
    )
  },

  probeReasoning: async (model) => ipc.invoke('llm:probe-reasoning', model),
  cancelProbeReasoning: async () => { await ipc.invoke('llm:cancel-probe-reasoning') },
  startAutoReasoningProbe: async (modelId) => {
    if (!ipc.isElectron) return
    try {
      await ipc.invoke('llm:auto-probe-reasoning', modelId)
    } catch {
      return
    }
  },

  discoverModels: async (request) => ipc.invoke('llm:discover-models', request),
  discoverLocalContextWindow: async (request) => ipc.invoke('llm:discover-local-context-window', request),
}))

function applyAutoReasoningProbeEvent(event: ReasoningAutoProbeEvent): void {
  const current = useLLMStore.getState().autoProbeStates[event.modelId]
  if (current && event.runId < current.runId) return
  if (current && event.runId === current.runId && current.phase !== 'running' && event.phase === 'running') return
  if (event.phase === 'settled') {
    useLLMStore.setState(state => {
      if (!Object.hasOwn(state.autoProbeStates, event.modelId)) return state
      const next = { ...state.autoProbeStates }
      delete next[event.modelId]
      return { autoProbeStates: next }
    })
    return
  }
  useLLMStore.setState(state => ({
    autoProbeStates: {
      ...state.autoProbeStates,
      [event.modelId]: { runId: event.runId, phase: event.phase },
    },
  }))
  if (event.phase !== 'running') {
    void useLLMStore.getState().loadModels().catch(() => {})
  }
}

export function followAutoReasoningProbe(): () => void {
  return ipc.on('llm:reasoning-auto-probe-updated', applyAutoReasoningProbeEvent)
}
