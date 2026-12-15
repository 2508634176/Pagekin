import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { ModelProfile } from '../../../shared/ipc-channels'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import StageSettings from '../../stage/settings/StageSettings'

const originalLayoutState = useLayoutStore.getState()
const originalLLMState = useLLMStore.getState()
const originalLocaleState = useLocaleStore.getState()

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const configuredEmbedding: ModelProfile = {
  id: 'configured-embedding',
  name: 'Existing embedding',
  provider: 'siliconflow',
  protocol: 'openai',
  modelName: 'BAAI/bge-m3',
  apiKey: 'test-key',
  baseUrl: 'https://api.siliconflow.cn/v1',
  temperature: 0.7,
  maxTokens: 0,
  purposes: ['embedding'],
}

interface TestVelaApi {
  invoke: ReturnType<typeof vi.fn>
  on: () => () => void
  once: () => void
  send: () => void
  setZoomLevel: () => void
  setZoomFactor: () => void
  getZoomLevel: () => number
}

let root: Root | undefined
let container: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn>

async function renderEmbeddingSettings(models: ModelProfile[]) {
  useLayoutStore.setState({ settingsSection: 'embedding' })
  useLocaleStore.setState({ locale: 'zh-CN' })
  useLLMStore.setState({ models, loaded: true })

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  await act(async () => {
    root?.render(<StageSettings library={false} />)
  })
}

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  useLayoutStore.setState(originalLayoutState)
  useLLMStore.setState(originalLLMState)
  useLocaleStore.setState(originalLocaleState)
})

describe('embedding registration entry', () => {
  it.each([
    { name: 'with no configured embedding model', models: [] },
    { name: 'with one configured embedding model', models: [configuredEmbedding] },
  ])('shows the free registration entry $name', async ({ models }) => {
    invoke = vi.fn(async (channel: string) => channel === 'llm:list-models' ? useLLMStore.getState().models : { success: true })
    ;(window as unknown as { aiNovelAPI: TestVelaApi }).aiNovelAPI = {
      invoke,
      on: () => () => {},
      once: () => {},
      send: () => {},
      setZoomLevel: () => {},
      setZoomFactor: () => {},
      getZoomLevel: () => 0,
    }

    await renderEmbeddingSettings(models)

    await expect.element(page.getByRole('button', { name: /^去 SiliconFlow (免费)?注册$/ })).toBeVisible()
    const notice = [...container!.querySelectorAll('.pi-notice')].find(item => item.textContent?.includes(models.length > 0 ? '还没有选默认的检索模型' : '还没有配置检索模型'))!
    expect(notice.textContent).toContain('现在知识库只按字词查找')
    expect(notice.textContent!.includes('点下面的「设为默认」就能用')).toBe(models.length > 0)

    const standIn = { ...configuredEmbedding, id: 'stand-in', purposes: ['generation', 'embedding'] as typeof configuredEmbedding.purposes }
    await act(async () => useLLMStore.setState({ models: [...models, standIn], defaultModelId: standIn.id }))
    expect(container!.textContent).not.toContain('现在知识库只按字词查找')
    await act(async () => useLLMStore.setState({ models: [...models, { ...standIn, protocol: 'anthropic' }] }))
    expect(container!.textContent).toContain('现在知识库只按字词查找')
  })

  it('opens the fixed SiliconFlow registration resource through IPC', async () => {
    invoke = vi.fn(async (channel: string) => channel === 'llm:list-models' ? useLLMStore.getState().models : { success: true })
    ;(window as unknown as { aiNovelAPI: TestVelaApi }).aiNovelAPI = {
      invoke,
      on: () => () => {},
      once: () => {},
      send: () => {},
      setZoomLevel: () => {},
      setZoomFactor: () => {},
      getZoomLevel: () => 0,
    }

    await renderEmbeddingSettings([])
    await act(async () => {
      await page.getByRole('button', { name: /^去 SiliconFlow (免费)?注册$/ }).click()
    })

    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('model-provider-resource:open', 'siliconflow-invite')
    })
  })

  it('hides the recommendation after the user enters the add-embedding form', async () => {
    invoke = vi.fn(async (channel: string) => channel === 'llm:list-models' ? useLLMStore.getState().models : { success: true })
    ;(window as unknown as { aiNovelAPI: TestVelaApi }).aiNovelAPI = {
      invoke,
      on: () => () => {},
      once: () => {},
      send: () => {},
      setZoomLevel: () => {},
      setZoomFactor: () => {},
      getZoomLevel: () => 0,
    }

    await renderEmbeddingSettings([])
    await act(async () => {
      await page.getByRole('button', { name: '添加检索模型', exact: true }).click()
    })

    await expect.element(page.getByText('向量化高级参数', { exact: true })).toBeVisible()
    expect(document.body.textContent).not.toContain('免费的检索模型')
    expect(document.body.textContent).not.toMatch(/还没有(配置|选默认的)检索模型/u)
  })
})
