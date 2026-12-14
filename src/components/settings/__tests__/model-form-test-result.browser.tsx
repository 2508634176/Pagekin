import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import '../../../index.css'
import { catalogNote } from '../../../i18n/app-errors'
import { copyLocale } from '../../../i18n/core'
import type { InterfaceLocale, Locale } from '../../../i18n/types'
import { failureCode, type Failure } from '../../../shared/failure'
import type { ConnectionTestResult, ModelDiscoveryErrorCode, ModelProfile } from '../../../shared/ipc-channels'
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

async function renderForm(locale: InterfaceLocale, testConnection: () => Promise<ConnectionTestResult>) {
  useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
  useLLMStore.setState({ testConnection: vi.fn(testConnection) })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(
    <ModelForm
      model={model}
      onChange={vi.fn()}
      confirmSave={async () => true}
      onSave={vi.fn()}
      onCancel={vi.fn()}
      saving={false}
      purposeOptions={['generation']}
      presets={BUILTIN_PRESETS}
    />,
  ))
}

async function renderTest(locale: Locale, testConnection: () => Promise<ConnectionTestResult>) {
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
    ['zh-CN', '请到「设置 → AI 模型」重填最大输出 Tokens。'],
    ['en-US', 'Max output tokens is wrong. Re-enter it in Settings > AI models.'],
  ] as const)('explains a registered failure code in %s instead of showing the bare code', async (locale, expected) => {
    await renderFailedTest(locale, { code: 'MODEL_OUTPUT_LIMIT_INVALID' })

    await expect.element(page.getByText(expected, { exact: true })).toBeVisible()
    expect(container?.textContent).not.toContain('MODEL_OUTPUT_LIMIT_INVALID')
  })

  it.each([
    ['zh-CN', '服务商报错，请检查各栏，填对了就过几分钟再试。'],
    ['en-US', 'The provider returned an error. Check each field. If they are right, try again in a few minutes.'],
  ] as const)('writes the main-process note in %s without Chinese leaking into English', async (locale, expected) => {
    await renderFailedTest(locale, { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.modelRequestHttp', { status: 401 }) })

    await expect.element(page.getByText(expected, { exact: true })).toBeVisible()
    if (locale === 'en-US') expect(container?.textContent).not.toMatch(/\p{Script=Han}/u)
  })
})

describe('连不上时去填代理（#1250 F7）', () => {
  it.each([
    ['en-US', 'Test connection', 'If you use a proxy app, enter its address in Settings > Network proxy.', 'Set up proxy'],
    ['ja-JP', '接続をテスト', 'プロキシアプリを使っている場合は、「設定 → ネットワークプロキシ」にアドレスを入力してください。', 'プロキシを設定'],
  ] as const)('%s 界面的提示和按钮', async (locale, test, hint, action) => {
    await renderForm(locale, async () => ({ success: false, failure: { code: 'CONNECTION_TIMED_OUT' }, suggestProxy: true }))
    await act(async () => page.getByRole('button', { name: test }).click())
    await expect.element(page.getByText(hint, { exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: action, exact: true })).toBeVisible()
  })
})

describe('连接测试结果留在屏幕上（#1250 F1）', () => {
  const FAILED: ConnectionTestResult = {
    success: false,
    failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.connectionTestNoBalance', { status: 402 }) },
    request: { url: 'https://api.deepseek.com/v1/chat/completions', status: 402, body: '{"error":{"message":"Insufficient Balance"}}' },
  }
  const FAILED_TEXT = '余额或额度不足，请充值或换一个 API Key。'
  const shown = (text: string) => container!.textContent!.includes(text)
  const button = (name: string) => page.elementLocator(container!).getByRole('button', { name, exact: true })
  const advance = (ms: number) => act(async () => vi.advanceTimersByTime(ms))

  function EditableForm() {
    const [edited, setEdited] = useState(model)
    return <ModelForm model={edited} onChange={setEdited} confirmSave={async () => true} onSave={vi.fn()} onCancel={vi.fn()} saving={false} purposeOptions={['generation']} presets={BUILTIN_PRESETS} />
  }

  async function renderEditable(testConnection: () => Promise<ConnectionTestResult>, discoverLocalContextWindow: () => Promise<number | null> = async () => null) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    useLocaleStore.setState({ locale: 'zh-CN' })
    useLLMStore.setState({ testConnection, discoverLocalContextWindow, discoverModels: async () => ({ success: false, reason: 'network' }) })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root?.render(<EditableForm />))
  }
  const clickTest = () => act(async () => button('测试连接').click())
  const rename = () => act(async () => page.elementLocator(container!).getByPlaceholder('如：DeepSeek 主力 / GPT-4o 备用').fill('改过的名字'))

  it('失败一直留着，改了字段才清掉', async () => {
    await renderEditable(async () => FAILED)
    await clickTest()
    await advance(60_000)
    expect(shown(FAILED_TEXT)).toBe(true)
    await rename()
    expect(shown(FAILED_TEXT)).toBe(false)
  })

  it('再测一次时清掉上次的失败；上次成功的定时器不会清掉新的失败', async () => {
    const results = [FAILED, { success: true } as const, FAILED]
    await renderEditable(async () => results.shift()!)
    await clickTest()
    await clickTest()
    expect(shown(FAILED_TEXT)).toBe(false)
    expect(shown('连接成功')).toBe(true)
    await advance(2_000)
    await clickTest()
    await advance(2_000)
    expect(shown(FAILED_TEXT)).toBe(true)
  })

  it('测试途中改了字段，回来的旧结果不显示，按钮马上能再点', async () => {
    let finish: (result: ConnectionTestResult) => void = () => undefined
    await renderEditable(() => new Promise(resolve => { finish = resolve }))
    await clickTest()
    expect(shown('测试中')).toBe(true)
    await rename()
    expect(shown('测试中')).toBe(false)
    await act(async () => finish(FAILED))
    expect(shown(FAILED_TEXT)).toBe(false)
  })

  it('后台读到上下文窗口、自动填表时，失败还在', async () => {
    let settle: (tokens: number) => void = () => undefined
    await renderEditable(async () => FAILED, () => new Promise(resolve => { settle = resolve }))
    await act(async () => page.elementLocator(container!).getByRole('combobox').nth(2).fill('local-model'))
    await advance(1_000)
    await clickTest()
    await act(async () => settle(65_536))
    const contextWindow = page.elementLocator(container!).getByRole('spinbutton', { name: '上下文窗口' }).element() as HTMLInputElement
    expect(contextWindow.value).toBe('65536')
    expect(shown(FAILED_TEXT)).toBe(true)
  })

  it('请求地址和服务返回默认收起，展开后能看到', async () => {
    await renderForm('zh-CN', async () => FAILED)
    await clickTest()
    const url = page.getByText('https://api.deepseek.com/v1/chat/completions', { exact: true })
    await expect.element(url).not.toBeVisible()
    await act(async () => page.getByText('查看请求地址和服务返回').click())
    await expect.element(url).toBeVisible()
    await expect.element(page.getByText('服务返回（HTTP 402）')).toBeVisible()
    await expect.element(page.getByText('{"error":{"message":"Insufficient Balance"}}')).toBeVisible()
  })

  it.each([
    ['zh-CN', '测试连接', '已连通。这是思考模型，测试回复被思考占满，写作时不受影响。'],
    ['en-US', 'Test connection', 'Connected. This is a reasoning model, and its thinking used up the test reply. Writing is not affected.'],
    ['ja-JP', '接続をテスト', '接続できました。これは思考モデルで、テストの応答が思考で埋まりました。執筆には影響しません。'],
  ] as const)('%s：思考占满回复算连通，说明留着，Star 条照常在', async (locale, name, expected) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await renderForm(locale, async () => ({ success: true, thinkingOnly: true }))
    await act(async () => button(name).click())
    await advance(60_000)
    expect(shown(expected)).toBe(true)
    expect(container!.querySelectorAll('.star-strip')).toHaveLength(1)
  })
})

describe('同一个原因在表单里只报一次（#1271）', () => {
  const KEY_REJECTED = 'API Key 不可用，请检查或换一个。'
  const LIST_UNAVAILABLE = '取不到模型列表，请直接填写模型名称。'
  const rejected = async (): Promise<ConnectionTestResult> => ({ success: false, failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.connectionTestKeyRejected', { status: 401 }) } })
  const occurrences = (text: string) => [...container!.querySelectorAll('p, span')].filter(element => element.childElementCount === 0 && element.textContent === text && element.checkVisibility({ visibilityProperty: true })).length
  const click = (name: string) => act(async () => page.elementLocator(container!).getByRole('button', { name, exact: true }).click())

  it('列表和测试都因 Key 失败：测试出结果后，模型名称下的那句收起', async () => {
    useLLMStore.setState({ discoverModels: async () => ({ success: false, reason: 'auth' }) })
    await renderForm('zh-CN', rejected)
    await click('获取模型列表')
    expect(occurrences(KEY_REJECTED)).toBe(1)
    const top = () => page.getByRole('button', { name: '测试连接', exact: true }).element().getBoundingClientRect().top - container!.getBoundingClientRect().top
    const before = top()
    await click('测试连接')
    expect(occurrences(KEY_REJECTED)).toBe(1)
    expect(container!.querySelector('[data-connection-test="failed"]')?.textContent).toContain(KEY_REJECTED)
    expect(top()).toBe(before)
  })

  it('取不到列表是另一个原因时，测试失败后照样留着', async () => {
    useLLMStore.setState({ discoverModels: async () => ({ success: false, reason: 'unsupported' }) })
    await renderForm('zh-CN', rejected)
    await click('获取模型列表')
    await click('测试连接')
    expect(occurrences(LIST_UNAVAILABLE)).toBe(1)
    expect(occurrences(KEY_REJECTED)).toBe(1)
  })

  it('列表说 Key 不可用、测试说没有这个模型：原因不同，两句都显示', async () => {
    useLLMStore.setState({ discoverModels: async () => ({ success: false, reason: 'auth' }) })
    await renderForm('zh-CN', async () => ({ success: false, failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.connectionTestModelNotFound', { status: 404 }) } }))
    await click('获取模型列表')
    await click('测试连接')
    expect(occurrences(KEY_REJECTED)).toBe(1)
    expect(occurrences('没有这个模型，请换一个模型名称。')).toBe(1)
  })

  it('那句收起后，模型名称输入框照样带着它的说明；测试失败的原因会读出来', async () => {
    useLLMStore.setState({ discoverModels: async () => ({ success: false, reason: 'auth' }) })
    await renderForm('zh-CN', rejected)
    await click('获取模型列表')
    await click('测试连接')
    await expect.element(page.getByRole('combobox', { name: 'model（模型名称）' })).toHaveAccessibleDescription(KEY_REJECTED)
    await expect.element(page.getByRole('alert')).toHaveTextContent(KEY_REJECTED)
  })

  it.each<[string, ModelDiscoveryErrorCode, Failure]>([
    ...['CONNECTION_REFUSED', 'CONNECTION_HOST_NOT_FOUND', 'CONNECTION_TIMED_OUT', 'CONNECTION_INTERRUPTED', 'CONNECTION_CERTIFICATE_INVALID']
      .map((code): [string, ModelDiscoveryErrorCode, Failure] => [code, 'network', { code: failureCode(code)! }]),
    ['测试超时', 'network', { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.connectionTestTimeout', { seconds: 30 }) }],
    ['请求太频繁', 'network', { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.connectionTestRateLimited', { status: 429 }) }],
    ['服务商出错', 'network', { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.modelRequestHttp', { status: 503 }) }],
    ['代理没开', 'proxy', { code: 'PROXY_UNREACHABLE' }],
    ['代理要求登录', 'proxy_login', { code: 'PROXY_LOGIN_REQUIRED' }],
  ])('%s：列表和测试是同一个原因，只显示测试那一处', async (_name, reason, failure) => {
    useLLMStore.setState({ discoverModels: async () => ({ success: false, reason }) })
    await renderForm('zh-CN', async () => ({ success: false, failure }))
    await click('获取模型列表')
    const sameSentence: Partial<Record<ModelDiscoveryErrorCode, string>> = {
      proxy: '连不上代理，请打开代理软件，或到「设置 → 网络代理」关掉。', proxy_login: '代理要求登录，请到「设置 → 网络代理」换成不用登录的。',
    }
    const listed = sameSentence[reason] ?? '取不到模型列表，请检查网络，或直接填写模型名称。'
    expect(occurrences(listed)).toBe(1)
    await click('测试连接')
    expect(occurrences(listed)).toBe(sameSentence[reason] ? 1 : 0)
    expect(container!.querySelectorAll('[data-connection-test="failed"]')).toHaveLength(1)
  })

  it('测试失败后再取一次列表，新的失败照样显示', async () => {
    useLLMStore.setState({ discoverModels: async () => ({ success: false, reason: 'auth' }) })
    await renderForm('zh-CN', rejected)
    await click('测试连接')
    await click('获取模型列表')
    expect(occurrences(KEY_REJECTED)).toBe(2)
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
    let finish: (result: ConnectionTestResult) => void = () => undefined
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
      [{ success: false, failure: { code: 'MODEL_OUTPUT_LIMIT_INVALID' } }, /重填最大输出 Tokens。$/u],
      [{ success: true }, /^连接成功$/u],
    ] as const) {
      await click('测试连接')
      expectStrip(null)
      await act(async () => finish(result))
      expectStrip(shown)
      await act(async () => vi.advanceTimersByTime(3000))
      expectStrip(result.success ? null : shown)
    }
  })

  it.each(['关闭', '去点 Star'])('还没测试就点「%s」，之后测试失败、成功都不再出现', async name => {
    const invoke = mockInvoke(true)
    const testConnection = vi.fn<() => Promise<ConnectionTestResult>>()
      .mockResolvedValueOnce({ success: false, failure: { code: 'MODEL_OUTPUT_LIMIT_INVALID' } })
      .mockResolvedValueOnce({ success: true })
    await renderForm('zh-CN', testConnection)
    await click(name)
    expect(strip()).toBeNull()
    expect(invoke.mock.calls).toEqual(name === '关闭' ? [] : [['official-homepage:open']])
    for (const shown of ['重填最大输出 Tokens', '连接成功']) {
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
