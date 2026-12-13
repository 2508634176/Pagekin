import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import { catalogNote } from '../../../i18n/app-errors'
import type { Locale } from '../../../i18n/types'
import type { Failure } from '../../../shared/failure'
import type { ModelProfile } from '../../../shared/ipc-channels'
import { BUILTIN_PRESETS } from '../../../shared/provider-presets'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { resetPromptLedger } from '../../star-prompt/__tests__/ledger-fixture'
import { ModelForm } from '../ModelForm'

const originalLLMState = useLLMStore.getState()
const originalLocaleState = useLocaleStore.getState()

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const win = window as unknown as { aiNovelAPI?: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown>; on: () => () => void } }

let root: Root | undefined
let container: HTMLDivElement | undefined

const model: ModelProfile = {
  id: 'form-model',
  name: 'Form model',
  provider: 'openai',
  protocol: 'openai',
  modelName: 'gpt-test',
  apiKey: 'browser-fixture-credential',
  baseUrl: 'http://127.0.0.1:9/v1',
  temperature: 0.7,
  maxTokens: 4000,
  purposes: ['generation'],
}

const renderFailedTest = (locale: Locale, failure: Failure) => renderTest(locale, async () => ({ success: false, failure }))

async function renderForm(locale: Locale, testConnection: () => Promise<{ success: boolean; failure?: Failure }>) {
  useLocaleStore.setState({ locale })
  useLLMStore.setState({ testConnection: vi.fn(testConnection) })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(
    <ModelForm
      model={model}
      onChange={vi.fn()}
      onSave={vi.fn()}
      onCancel={vi.fn()}
      saving={false}
      purposeOptions={['generation']}
      presets={BUILTIN_PRESETS}
    />,
  ))
}

async function renderTest(locale: Locale, testConnection: () => Promise<{ success: boolean; failure?: Failure }>) {
  await renderForm(locale, testConnection)
  await act(async () => page.getByRole('button', { name: locale === 'en-US' ? 'Test connection' : '测试连接' }).click())
}

beforeEach(resetPromptLedger)

afterEach(async () => {
  vi.useRealTimers()
  delete win.aiNovelAPI
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  useLLMStore.setState(originalLLMState, true)
  useLocaleStore.setState(originalLocaleState, true)
})

describe('model connection test result (#484)', () => {
  it.each([
    ['zh-CN', '连接失败：模型的最大输出 Tokens 无效。请在设置里为这个模型填一个正整数后重试。'],
    ['en-US', 'Connection failed: The model’s max output tokens setting is invalid. Enter a positive whole number for this model in Settings, then try again.'],
  ] as const)('explains a registered failure code in %s instead of showing the bare code', async (locale, expected) => {
    await renderFailedTest(locale, { code: 'MODEL_OUTPUT_LIMIT_INVALID' })

    await expect.element(page.getByText(expected, { exact: true })).toBeVisible()
    expect(container?.textContent).not.toContain('MODEL_OUTPUT_LIMIT_INVALID')
  })

  it.each([
    ['zh-CN', '连接失败：模型请求失败（HTTP 401）。请检查 Base URL、API Key 与模型名。'],
    ['en-US', 'Connection failed: Model request failed (HTTP 401). Check the Base URL, API key, and model name.'],
  ] as const)('writes the main-process note in %s without Chinese leaking into English', async (locale, expected) => {
    await renderFailedTest(locale, { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.modelRequestHttp', { status: 401 }) })

    await expect.element(page.getByText(expected, { exact: true })).toBeVisible()
    if (locale === 'en-US') expect(container?.textContent).not.toMatch(/\p{Script=Han}/u)
  })
})

describe('模型表单里的 Star 条（#1220、#1248）', () => {
  const PROMPT = '如果书童帮到了你，请在 GitHub 点个 Star，这对我们意义重大'
  const strip = () => container!.querySelector<HTMLElement>('.star-strip')
  const click = (name: string) => act(async () => page.elementLocator(container!).getByRole('button', { name, exact: true }).click())
  const mockInvoke = (success: boolean) => {
    const invoke = vi.fn(async () => ({ success }))
    win.aiNovelAPI = { invoke, on: () => () => undefined }
    return invoke
  }

  it('没测试、测试中、失败、成功时都有一条，排在表单最后；结果夹在按钮和它之间，按钮不动', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let finish: (result: { success: boolean; failure?: Failure }) => void = () => undefined
    await renderForm('zh-CN', () => new Promise(resolve => { finish = resolve }))
    const buttonTops = () => ['测试', '保存配置'].map(name => page.getByRole('button', { name }).element().getBoundingClientRect().top)
    const tops = buttonTops()
    const expectStrip = (result: RegExp | null) => {
      expect(container!.querySelectorAll('.star-strip')).toHaveLength(1)
      expect(strip()!.querySelector('.star-strip-text')?.textContent).toBe(PROMPT)
      expect(strip()!.nextElementSibling).toBeNull()
      const above = strip()!.previousElementSibling!.textContent
      if (result) expect(above).toMatch(result)
      else expect(above).toContain('保存配置')
      expect(buttonTops()).toEqual(tops)
    }
    expectStrip(null)
    for (const [result, shown] of [
      [{ success: false, failure: { code: 'MODEL_OUTPUT_LIMIT_INVALID' } }, /^连接失败：/u],
      [{ success: true }, /^连接成功$/u],
    ] as const) {
      await click('测试连接')
      expectStrip(null)
      await act(async () => finish(result))
      expectStrip(shown)
      await act(async () => vi.advanceTimersByTime(3000))
      expectStrip(null)
    }
  })

  it.each(['关闭', '去点 Star'])('还没测试就点「%s」，之后测试失败、成功都不再出现', async name => {
    const invoke = mockInvoke(true)
    const testConnection = vi.fn<() => Promise<{ success: boolean; failure?: Failure }>>()
      .mockResolvedValueOnce({ success: false, failure: { code: 'MODEL_OUTPUT_LIMIT_INVALID' } })
      .mockResolvedValueOnce({ success: true })
    await renderForm('zh-CN', testConnection)
    await click(name)
    expect(strip()).toBeNull()
    expect(invoke.mock.calls).toEqual(name === '关闭' ? [] : [['official-homepage:open']])
    for (const shown of ['连接失败', '连接成功']) {
      await click('测试连接')
      expect(container!.textContent).toContain(shown)
      expect(strip()).toBeNull()
    }
  })

  it('GitHub 打不开时说明原因，Star 条留着，再点能成', async () => {
    mockInvoke(false)
    await renderForm('zh-CN', async () => ({ success: true }))
    await click('去点 Star')
    expect(strip()?.querySelector('[role="alert"]')?.textContent).toBe('无法打开书童的 GitHub 页面，请稍后重试。')
    expect(localStorage.getItem('pagekin:starPrompt:clicked')).toBeNull()
    mockInvoke(true)
    await click('去点 Star')
    expect(strip()).toBeNull()
    expect(localStorage.getItem('pagekin:starPrompt:clicked')).toBe('1')
  })
})
