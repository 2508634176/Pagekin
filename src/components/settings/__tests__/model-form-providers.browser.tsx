import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import { copyLocale } from '../../../i18n/core'
import type { InterfaceLocale } from '../../../i18n/types'
import type { ModelProfile } from '../../../shared/ipc-channels'
import { MODEL_PROVIDER_RESOURCE_URLS, type ModelProviderResourceId } from '../../../shared/model-provider-resources'
import { BUILTIN_PRESETS } from '../../../shared/provider-presets'
import { useLocaleStore } from '../../../stores/locale-store'
import { ModelForm } from '../ModelForm'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const win = window as unknown as { aiNovelAPI?: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown>; on: () => () => void } }
const originalLocaleState = useLocaleStore.getState()
let root: Root | undefined
let container: HTMLDivElement | undefined

const ALL_PROVIDERS = ['openai', 'novelai', 'deepseek', 'gemini', 'xai', 'siliconflow', 'opencode-go', 'ollama', 'lmstudio', 'bigmodel', 'bigmodel-anthropic', 'custom']

async function renderForm(purposes: ModelProfile['purposes'], provider: ModelProfile['provider'] = 'openai', locale: InterfaceLocale = 'zh-CN') {
  useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
  const onChange = vi.fn()
  const model: ModelProfile = {
    id: 'form-model', name: 'Form model', provider, protocol: 'openai', modelName: 'm',
    apiKey: '', baseUrl: 'http://127.0.0.1:9/v1', temperature: 0.7, maxTokens: 4000, purposes,
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(
    <ModelForm model={model} onChange={onChange} confirmSave={async () => true} onSave={vi.fn()} onCancel={vi.fn()} saving={false} purposeOptions={purposes} presets={BUILTIN_PRESETS} />,
  ))
  const providerSelect = container.querySelector('select')!
  return { onChange, providerSelect, values: [...providerSelect.options].map(option => option.value) }
}

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  useLocaleStore.setState(originalLocaleState, true)
  delete win.aiNovelAPI
})

it('生成模型表单列出全部服务商，作者能选到 xAI', async () => {
  const { onChange, providerSelect, values } = await renderForm(['generation'])
  expect(values).toEqual(ALL_PROVIDERS)

  await act(async () => { await page.elementLocator(providerSelect).selectOptions('xai') })
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'xai' }))
})

it('选 OpenCode Go 后地址和协议都填好', async () => {
  const { onChange, providerSelect } = await renderForm(['generation'])
  await act(async () => { await page.elementLocator(providerSelect).selectOptions('opencode-go') })
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
    provider: 'opencode-go', protocol: 'openai', baseUrl: 'https://opencode.ai/inference/go/openai/v1', modelName: '', apiKey: '',
  }))
})

it('向量模型表单除智谱 Anthropic 协议外列出全部服务商', async () => {
  const { values } = await renderForm(['embedding'])
  expect(values).toEqual(ALL_PROVIDERS.filter(provider => provider !== 'bigmodel-anthropic'))
})

it.each([
  ['deepseek', 'DeepSeek', 'https://platform.deepseek.com/api_keys'],
  ['siliconflow', 'SiliconFlow', 'https://cloud.siliconflow.cn/account/ak'],
  ['bigmodel', 'BigModel（智谱）', 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys'],
  ['bigmodel-anthropic', 'BigModel（智谱 Anthropic）', 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys'],
  ['openai', 'OpenAI', 'https://platform.openai.com/api-keys'],
  ['gemini', 'Google Gemini', 'https://aistudio.google.com/apikey'],
  ['xai', 'xAI(Grok)', 'https://console.x.ai/team/default/api-keys'],
  ['opencode-go', 'OpenCode Go', 'https://opencode.ai/console'],
] as const)('%s：API Key 下面的链接打开它的 Key 页面', async (provider, name, url) => {
  const invoke = vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(async () => ({ success: true }))
  win.aiNovelAPI = { invoke, on: () => () => undefined }
  await renderForm(['generation'], provider)
  await act(async () => { await page.getByRole('button', { name: `去 ${name} 获取 API Key`, exact: true }).click() })
  expect(invoke.mock.calls.map(([channel, id]) => [channel, MODEL_PROVIDER_RESOURCE_URLS[id as ModelProviderResourceId]]))
    .toEqual([['model-provider-resource:open', url]])
})

it.each(['novelai', 'ollama', 'lmstudio', 'custom'] as const)('%s 没有 Key 页面链接', async provider => {
  await renderForm(['generation'], provider)
  expect(container!.textContent).not.toContain('获取 API Key')
})

it.each([
  ['zh-CN', '已自动填入 BigModel（智谱） 官方地址'],
  ['en-US', 'The official BigModel (Zhipu) URL was filled automatically.'],
  ['ja-JP', 'BigModel（智譜） の公式アドレスを自動入力しました。'],
] as const)('%s：Base URL 提示写服务商的名字，不写内部 id', async (locale, expected) => {
  await renderForm(['generation'], 'bigmodel', locale)
  expect(container!.textContent).toContain(expected)
  expect(container!.textContent).not.toContain('bigmodel 官方')
})

it.each([
  ['zh-CN', '默认是本机地址。模型在另一台电脑上，就换成那台的地址。', '官方地址'],
  ['en-US', 'This defaults to your own computer. If the model runs on another computer, use its address.', 'official'],
  ['ja-JP', '初期値はこのパソコンのアドレスです。モデルが別のパソコンにある場合は、そのアドレスに変えてください。', '公式アドレス'],
] as const)('%s：LM Studio 的 Base URL 提示说明换到另一台电脑怎么填', async (locale, expected, cloudWording) => {
  await renderForm(['generation'], 'lmstudio', locale)
  expect(container!.textContent).toContain(expected)
  expect(container!.textContent).not.toContain(cloudWording)
})

it('存的服务商不在列表里时，表单照常打开，不写官方地址提示', async () => {
  await renderForm(['generation'], 'retired-provider' as ModelProfile['provider'])
  expect(container!.querySelector('h3')?.textContent).toBe('编辑：Form model')
  expect(container!.textContent).not.toContain('官方地址')
})
