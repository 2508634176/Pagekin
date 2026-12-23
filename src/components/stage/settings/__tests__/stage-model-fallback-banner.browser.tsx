import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { ConnectionTestResult, ModelProfile } from '../../../../shared/ipc-channels'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useWorkflowStore, type WorkflowRun } from '../../../../stores/workflow-store'
import StageSettings from '../StageSettings'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>
const win = window as unknown as { aiNovelAPI?: { invoke: Invoke; on: () => () => void } }

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [snapshot(useLayoutStore), snapshot(useLLMStore), snapshot(useLocaleStore), snapshot(useWorkflowStore)]

const MOCK_A: ModelProfile = {
  id: 'mock-a',
  name: 'Mock-A',
  provider: 'deepseek',
  protocol: 'openai',
  modelName: 'mock-a',
  apiKey: 'sk-a',
  baseUrl: 'https://api.deepseek.com',
  temperature: 0.7,
  maxTokens: 4096,
  purposes: ['generation'],
}
const MOCK_B: ModelProfile = { ...MOCK_A, id: 'mock-b', name: 'Mock-B', modelName: 'mock-b' }
const BGE: ModelProfile = { ...MOCK_A, id: 'bge', name: 'BGE', modelName: 'bge-m3', purposes: ['embedding'] }

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<Invoke>>
let storedModels: ModelProfile[]
let savedModels: ModelProfile[]

async function mount() {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'width: 1200px; height: 860px; display: flex;'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageSettings library={false} />))
}

const row = (stage: string) => host!.querySelector<HTMLElement>(`[data-stage="${stage}"]`)!
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find(candidate => (candidate.getAttribute('aria-label') ?? candidate.textContent?.trim()) === name)

async function click(name: string) {
  await act(async () => {
    const target = button(name)
    expect(target, name).toBeTruthy()
    target!.click()
  })
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function runningWorkflow(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 'run-1',
    projectPath: 'C:/book',
    projectSession: null,
    generationModelId: MOCK_A.id,
    writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN',
    type: 'batch_generate',
    title: '批量草稿待审 · 第 6 至 7 章',
    status: 'running',
    steps: [],
    currentStepIndex: 0,
    createdAt: '2026-12-23T00:00:00.000Z',
    ...overrides,
  }
}

beforeEach(() => {
  storedModels = [MOCK_A, MOCK_B, BGE]
  savedModels = []
  invoke = vi.fn<Invoke>(async (channel, ...args) => {
    if (channel === 'llm:list-models') return storedModels
    if (channel === 'llm:set-stage-model') {
      const { stage, modelId } = args[0] as { stage: string; modelId: string | null }
      const next = { ...useLLMStore.getState().stageModelIds }
      if (modelId) next[stage as keyof typeof next] = modelId
      else delete next[stage as keyof typeof next]
      return { success: true, stageModelIds: next }
    }
    if (channel === 'llm:save-model') {
      const model = args[0] as ModelProfile
      savedModels.push(model)
      storedModels = [...storedModels.filter(item => item.id !== model.id), model]
      return { success: true }
    }
    if (channel === 'llm:delete-model') return { success: true, defaultModelId: null, defaultEmbeddingModelId: 'bge', defaultRerankModelId: null, stageModelIds: {} }
    if (channel === 'config:get') return {}
    return undefined
  })
  win.aiNovelAPI = { invoke, on: () => () => undefined }
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useLLMStore.setState({
    loaded: true,
    models: storedModels,
    defaultModelId: MOCK_A.id,
    defaultEmbeddingModelId: BGE.id,
    stageModelIds: {},
    testConnection: vi.fn(async (): Promise<ConnectionTestResult> => ({ success: true })),
    discoverLocalContextWindow: async () => null,
    discoverModels: async () => ({ success: false, reason: 'network' }),
  })
  useWorkflowStore.setState({ activeRuns: [] })
  useLayoutStore.setState({ settingsOpen: true, settingsSection: 'stage-models', addModelRequested: false })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  delete win.aiNovelAPI
  for (const restore of restores) restore()
})

describe('分工模型页缺默认警告横幅 (#1427)', () => {
  it('默认模型缺失且存在跟随默认阶段时常驻警告横幅，点「前往配置默认模型」跳到 AI 模型页', async () => {
    useLLMStore.setState({ models: [MOCK_B, BGE], defaultModelId: null, stageModelIds: {} })
    await mount()

    const banner = host!.querySelector('.pi-notice[data-tone="warn"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('还没有可用的默认模型')
    await click('前往配置默认模型')
    expect(useLayoutStore.getState().settingsSection).toBe('llm')
  })

  it('失效指派在无默认模型时点击「改回跟随默认」，警告横幅立即重算并持续保留', async () => {
    useLLMStore.setState({ models: [MOCK_B, BGE], defaultModelId: null, stageModelIds: { review: BGE.id } })
    await mount()

    expect(host!.querySelector('.pi-notice[data-tone="warn"]')).not.toBeNull()
    expect(row('review').textContent).toContain('所选模型和默认模型都不能用了')

    await act(async () => row('review').querySelector<HTMLButtonElement>('.stage-set-stale button')!.click())
    await act(async () => { await Promise.resolve() })

    expect(useLLMStore.getState().stageModelIds).toEqual({})
    expect(host!.querySelector('.pi-notice[data-tone="warn"]')).not.toBeNull()
    expect(host!.querySelector('.pi-notice[data-tone="warn"]')?.textContent).toContain('还没有可用的默认模型')
  })

  it('全部阶段都已单独指定可用生成模型时，缺默认警告横幅自动隐藏', async () => {
    useLLMStore.setState({
      models: [MOCK_B, BGE],
      defaultModelId: null,
      stageModelIds: {
        planning: MOCK_B.id,
        drafting: MOCK_B.id,
        review: MOCK_B.id,
        refinement: MOCK_B.id,
        finalization: MOCK_B.id,
      },
    })
    await mount()

    expect(host!.querySelector('.pi-notice[data-tone="warn"]')).toBeNull()
  })
})

describe('编辑与删除在途模型的无误报确认与拦截 (#1425, #1426)', () => {
  it('生成中只改显示名和 API Key（且后台 autoProbe 已写回推理映射）时不弹中断确认直接保存', async () => {
    const autoProbed: ModelProfile = {
      ...MOCK_A,
      reasoningMapping: {
        adapter: 'openai-reasoning-effort',
        supportedEfforts: ['high'],
        providerValues: { high: 'high' },
      },
      reasoningMappingProvenance: {
        source: 'probed',
        probedAt: '2026-12-23T00:00:00.000Z',
        probedFor: { protocol: 'openai', requestUrl: 'https://api.deepseek.com/v1/chat/completions', modelName: 'mock-a' },
      },
    }
    storedModels = [MOCK_A, MOCK_B, BGE]
    useLLMStore.setState({ models: storedModels, defaultModelId: MOCK_A.id })
    useWorkflowStore.setState({ activeRuns: [runningWorkflow()] })
    useLayoutStore.setState({ settingsSection: 'llm' })
    await mount()

    await click('编辑「Mock-A」')
    useLLMStore.setState({ models: [autoProbed, MOCK_B, BGE] })
    const nameInput = host!.querySelector<HTMLInputElement>('input[placeholder="如：DeepSeek 主力 / GPT-4o 备用"]')!
    const keyInput = host!.querySelector<HTMLInputElement>('input[type="password"]')!
    await type(nameInput, 'Mock-A 改名')
    await type(keyInput, 'sk-rotated')
    await click('保存配置')

    expect(document.body.textContent).not.toContain('这个模型正在生成')
    expect(savedModels).toHaveLength(1)
    expect(savedModels[0]?.name).toBe('Mock-A 改名')
  })

  it('生成中修改 modelName 时弹出准确的中断确认说明（下一次模型调用停止，已落盘章节与候选保留）', async () => {
    useWorkflowStore.setState({ activeRuns: [runningWorkflow()] })
    useLayoutStore.setState({ settingsSection: 'llm' })
    await mount()

    await click('编辑「Mock-A」')
    const modelNameInput = host!.querySelector<HTMLInputElement>('input[role="combobox"]')!
    await type(modelNameInput, 'mock-b')
    await click('保存配置')

    expect(document.body.textContent).toContain('这个模型正在生成')
    expect(document.body.textContent).toContain('下一次模型调用时因配置变更停止')
    expect(document.body.textContent).toContain('已落盘章节与候选会保留')
    expect(document.body.textContent).not.toContain('下一章停下')
    await click('等生成结束再保存')
    expect(savedModels).toHaveLength(0)
  })

  it('多阶段运行（generationModelIds）或行内 AI 正在使用模型时，前端同步拦截删除且不发 llm:delete-model', async () => {
    useWorkflowStore.setState({
      activeRuns: [runningWorkflow({ generationModelId: MOCK_A.id, generationModelIds: [MOCK_A.id, MOCK_B.id] })],
    })
    useLayoutStore.setState({ settingsSection: 'llm' })
    await mount()

    await click('「Mock-B」更多操作')
    const deleteItem = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(el => el.textContent?.trim() === '删除模型…')
    expect(deleteItem).toBeTruthy()
    await act(async () => deleteItem!.click())

    expect(document.body.textContent).toContain('这个模型正在生成')
    expect(invoke.mock.calls.some(([channel]) => channel === 'llm:delete-model')).toBe(false)
    await click('确定')
  })
})
