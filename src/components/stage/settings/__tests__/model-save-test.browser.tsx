import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { catalogNote } from '../../../../i18n/app-errors'
import { copyLocale } from '../../../../i18n/core'
import type { MessageKey } from '../../../../i18n/messages/en-US'
import type { InterfaceLocale } from '../../../../i18n/types'
import type { ConnectionTestResult, ModelProfile } from '../../../../shared/ipc-channels'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { navigate } from '../../../../stores/navigation/navigation-intents'
import { leaveSettings, settleSettingsLeave } from '../../../settings/unsaved-settings'
import { resetPromptLedger } from '../../../star-prompt/__tests__/ledger-fixture'
import StageSettings from '../StageSettings'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const win = window as unknown as { aiNovelAPI?: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown>; on: () => () => void } }

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [snapshot(useLayoutStore), snapshot(useLLMStore), snapshot(useLocaleStore)]

const SAVED = { id: 'saved', name: '主力', provider: 'deepseek', protocol: 'openai', modelName: 'deepseek-v4-flash', apiKey: 'sk-saved',
  baseUrl: 'https://api.deepseek.com', temperature: 0.7, maxTokens: 4096, purposes: ['generation'] } as ModelProfile
const BGE = { ...SAVED, id: 'bge', name: 'BGE', provider: 'siliconflow', modelName: 'BAAI/bge-m3', baseUrl: 'https://api.siliconflow.cn/v1', purposes: ['embedding'] } as ModelProfile

const RERANK = { ...BGE, id: 'rerank', name: '重排', modelName: 'BAAI/bge-reranker-v2-m3', purposes: ['rerank'] } as ModelProfile

const failed = (key: MessageKey, status: number): ConnectionTestResult => ({
  success: false, failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote(key, { status }) },
  request: { url: 'https://api.deepseek.com/v1/chat/completions', status, body: '' },
})
const KEY_REJECTED = failed('error.connectionTestKeyRejected', 401)
const KEY_REJECTED_TEXT = 'API Key 不可用，请检查或换一个。'

let root: Root | undefined
let host: HTMLDivElement | undefined
let stored: ModelProfile[]
let testConnection: ReturnType<typeof vi.fn<(model: ModelProfile) => Promise<ConnectionTestResult>>>
let saves: ModelProfile[]
let discoverLocalContextWindow: () => Promise<number | null>

function interfaceLanguage(locale: InterfaceLocale) {
  useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
}

async function mount(models: ModelProfile[] = []) {
  stored = models
  useLLMStore.setState({ loaded: true, models, defaultModelId: models[0]?.id ?? null, testConnection, discoverLocalContextWindow: () => discoverLocalContextWindow(),
    discoverModels: async () => ({ success: false, reason: 'network' }) })
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'width: 1200px; height: 860px; display: flex;'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageSettings library={false} />))
}
async function unmount() {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
}

const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(candidate => (candidate.getAttribute('aria-label') ?? candidate.textContent?.trim()) === name)
const click = (name: string) => act(async () => {
  const target = button(name)
  expect(target, name).toBeTruthy()
  target!.click()
})
const formTitle = () => host!.querySelector('h3')?.textContent
const stars = () => host!.querySelectorAll('.star-strip')
const keyInput = () => host!.querySelector<HTMLInputElement>('input[type="password"]')!
const nameInput = () => host!.querySelector<HTMLInputElement>('input[placeholder="如：DeepSeek 主力 / GPT-4o 备用"]')!
const modelNameInput = () => host!.querySelector<HTMLInputElement>('input[role="combobox"]')!
const baseUrlInput = () => host!.querySelector<HTMLInputElement>('input[placeholder="https://api.openai.com"]')!
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function heldTest() {
  let finish: (result: ConnectionTestResult) => void = () => undefined
  testConnection.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  return (result: ConnectionTestResult) => act(async () => finish(result))
}

const editSaved = async () => {
  await mount([SAVED])
  await click('编辑「主力」')
}
const openRerank = async () => {
  useLayoutStore.setState({ settingsSection: 'embedding' })
  await mount([BGE, RERANK])
  await act(async () => host!.querySelector<HTMLButtonElement>('.stage-set-rerank-head')!.click())
  await click('编辑「重排」')
}

beforeEach(() => {
  resetPromptLedger()
  saves = []
  testConnection = vi.fn(async (): Promise<ConnectionTestResult> => ({ success: true }))
  discoverLocalContextWindow = async () => null
  win.aiNovelAPI = {
    invoke: async (channel, ...args) => {
      if (channel === 'llm:list-models') return stored
      if (channel === 'llm:save-model') {
        const model = args[0] as ModelProfile
        saves.push(model)
        stored = [...stored.filter(({ id }) => id !== model.id), model]
        return { success: true }
      }
      if (channel === 'config:get') return {}
      return channel.startsWith('llm:set-default') ? { success: true } : undefined
    },
    on: () => () => undefined,
  }
  interfaceLanguage('zh-CN')
  useLayoutStore.setState({ settingsOpen: true, settingsSection: 'llm', addModelRequested: false })
})

afterEach(async () => {
  vi.useRealTimers()
  await act(async () => settleSettingsLeave(false))
  await unmount()
  delete win.aiNovelAPI
  for (const restore of restores) restore()
})

describe('第一次加模型（#1250 F2）', () => {
  it('中文界面从「添加模型」进来：DeepSeek 已填好，只差 Key；保存时测一次，通过就关表单，列表上方有「已连通」和一条 Star 条', async () => {
    navigate({ kind: 'settings', section: 'llm', addModel: true })
    await mount()
    expect(formTitle()).toBe('新建模型配置')
    expect(baseUrlInput().value).toBe('https://api.deepseek.com')
    expect(modelNameInput().value).toBe('deepseek-v4-flash')
    expect(host!.textContent).toContain('保存前还需填写：API Key。')

    await type(keyInput(), 'sk-first')
    await click('保存配置')

    expect(testConnection).toHaveBeenCalledTimes(1)
    expect(testConnection).toHaveBeenCalledWith(expect.objectContaining({ provider: 'deepseek', baseUrl: 'https://api.deepseek.com', modelName: 'deepseek-v4-flash', apiKey: 'sk-first' }))
    expect(saves).toEqual([expect.objectContaining({ provider: 'deepseek', modelName: 'deepseek-v4-flash', apiKey: 'sk-first' })])
    await expect.poll(formTitle).toBeUndefined()
    expect(host!.querySelector('.pi-notice-title')?.textContent).toBe('「deepseek-v4-flash」已连通')
    expect(stars()).toHaveLength(1)
    const list = host!.querySelector('.stage-set-models')!
    expect(stars()[0].compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it.each([['en-US', 'New model configuration'], ['ja-JP', 'モデル設定を新規作成']] as const)('%s 的新表单仍是 OpenAI，模型名留空', async (locale, title) => {
    interfaceLanguage(locale)
    navigate({ kind: 'settings', section: 'llm', addModel: true })
    await mount()
    expect(formTitle()).toBe(title)
    expect(baseUrlInput().value).toBe('https://api.openai.com')
    expect(modelNameInput().value).toBe('')
  })

  it('「添加模型」只打开一次表单：取消后、重新进设置页后都是列表', async () => {
    navigate({ kind: 'settings', section: 'llm', addModel: true })
    await mount([SAVED])
    await click('取消')
    expect(formTitle()).toBeUndefined()
    await unmount()
    await mount([SAVED])
    expect(formTitle()).toBeUndefined()
  })
})

describe('保存前先测连接（#1250 F2）', () => {
  it('测试失败：表单和原因留着，没有保存；「改一下再试」把光标放进 Key；「仍然保存」不再测，存完有 Star 条、没有「已连通」', async () => {
    testConnection.mockResolvedValue(KEY_REJECTED)
    await editSaved()
    await click('保存配置')
    expect(host!.textContent).toContain(KEY_REJECTED_TEXT)
    expect(formTitle()).toBe('编辑：主力')
    expect(saves).toEqual([])
    expect(button('保存配置')!.disabled).toBe(false)
    expect(stars()).toHaveLength(1)

    await click('改一下再试')
    expect(document.activeElement).toBe(keyInput())
    expect(host!.textContent).toContain(KEY_REJECTED_TEXT)

    await click('仍然保存')
    await expect.poll(formTitle).toBeUndefined()
    expect(testConnection).toHaveBeenCalledTimes(1)
    expect(saves).toEqual([expect.objectContaining({ id: 'saved' })])
    expect(host!.textContent).not.toContain('已连通')
    expect(stars()).toHaveLength(1)
  })

  it.each([
    ['模型名不对', failed('error.connectionTestModelNotFound', 404), modelNameInput],
    ['服务商用 503 说没有这个模型', failed('error.connectionTestModelNotFound', 503), modelNameInput],
    ['免费模型只能在 OpenCode 里用 429', failed('error.connectionTestFreeModelOpenCodeOnly', 429), modelNameInput],
    ['地址不对', failed('error.connectionTestAddressNotFound', 404), baseUrlInput],
    ['没连上', { success: false } as ConnectionTestResult, baseUrlInput],
  ])('%s时，「改一下再试」把光标放进对应的输入框', async (_name, result, field) => {
    testConnection.mockResolvedValue(result)
    await editSaved()
    await click('保存配置')
    await click('改一下再试')
    expect(document.activeElement).toBe(field())
  })

  it.each([
    ['余额不足 402', failed('error.connectionTestNoBalance', 402)],
    ['余额不足 403', failed('error.connectionTestNoBalance', 403)],
    ['控制台没放行 400', failed('error.connectionTestNotEnabled', 400)],
    ['代理要登录 407', failed('error.modelRequestHttp', 407)],
    ['请求太频繁 429', failed('error.connectionTestRateLimited', 429)],
    ['服务商出错 500', failed('error.modelRequestHttp', 500)],
    ['测试超时', { success: false, failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.connectionTestTimeout') } } as ConnectionTestResult],
    ['重排测试超时', { success: false, failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.rerankTestTimeout') } } as ConnectionTestResult],
    ['连接超时', { success: false, failure: { code: 'CONNECTION_TIMED_OUT' } } as ConnectionTestResult],
    ['服务商出错 503', failed('error.modelRequestHttp', 503)],
  ])('%s：表单填得没错，不叫人改 Key，给「再试一次」，通过就保存', async (_name, result) => {
    testConnection.mockResolvedValueOnce(result)
    await editSaved()
    await click('保存配置')
    expect(button('改一下再试')).toBeUndefined()
    expect(button('仍然保存')).toBeTruthy()

    await click('再试一次')
    await expect.poll(formTitle).toBeUndefined()
    expect(document.activeElement).toBe(document.body)
    expect(testConnection).toHaveBeenCalledTimes(2)
    expect(saves).toHaveLength(1)
  })

  it('请求参数被拒 400 时，「改一下再试」仍把光标放进 Key', async () => {
    testConnection.mockResolvedValue(failed('error.modelRequestHttp', 400))
    await editSaved()
    await click('保存配置')
    await click('改一下再试')
    expect(document.activeElement).toBe(keyInput())
  })

  it('保存按钮贴着窗口下沿时，失败原因和两个按钮自己滚进来', async () => {
    testConnection.mockResolvedValue(KEY_REJECTED)
    await editSaved()
    button('保存配置')!.scrollIntoView({ block: 'end' })
    await click('保存配置')
    const scroller = host!.getBoundingClientRect()
    expect(button('仍然保存')!.getBoundingClientRect().bottom).toBeLessThanOrEqual(scroller.bottom)
    expect(button('改一下再试')!.getBoundingClientRect().bottom).toBeLessThanOrEqual(scroller.bottom)
  })

  it('手动测试失败不出现这两个按钮', async () => {
    testConnection.mockResolvedValue(KEY_REJECTED)
    await editSaved()
    await click('测试连接')
    expect(host!.textContent).toContain(KEY_REJECTED_TEXT)
    expect(button('仍然保存')).toBeUndefined()
  })

  it('手动测通过之后点保存不再测，成功提示收起了也一样；改了字段就要重测', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await editSaved()
    await click('测试连接')
    await act(async () => vi.advanceTimersByTime(3_000))
    expect(host!.textContent).not.toContain('连接成功')
    await click('保存配置')
    expect(testConnection).toHaveBeenCalledTimes(1)
    expect(saves).toHaveLength(1)

    await click('编辑「主力」')
    await click('测试连接')
    await type(nameInput(), '改名')
    await click('保存配置')
    expect(testConnection).toHaveBeenCalledTimes(3)
    expect(saves).toHaveLength(2)
  })

  it('手动测试还没回来就点保存：等这一次的结果，不另发请求', async () => {
    const finish = heldTest()
    await editSaved()
    await click('测试连接')
    await click('保存配置')
    expect(saves).toEqual([])
    await finish({ success: true })
    expect(testConnection).toHaveBeenCalledTimes(1)
    expect(saves).toHaveLength(1)
  })

  it('连点保存、连点仍然保存：各只测一次、存一次', async () => {
    const finish = heldTest()
    await editSaved()
    await act(async () => { button('保存配置')!.click(); button('保存配置')!.click() })
    const waiting = button('先测连接，通过后保存…')!
    expect(waiting.disabled).toBe(true)
    await finish(KEY_REJECTED)
    expect(testConnection).toHaveBeenCalledTimes(1)
    await act(async () => { const save = button('仍然保存')!; save.click(); save.click() })
    await expect.poll(formTitle).toBeUndefined()
    expect(saves).toHaveLength(1)
  })

  it('测试中改了地址：旧结果作废，不保存，也不自动把 Key 发往新地址；再点保存才测新地址、存新值', async () => {
    const finish = heldTest()
    await editSaved()
    await click('保存配置')
    await type(baseUrlInput(), 'https://gateway.example/v1')
    await finish({ success: true })
    expect(saves).toEqual([])
    expect(formTitle()).toBe('编辑：主力')
    expect(testConnection.mock.calls.map(([model]) => model.baseUrl)).toEqual(['https://api.deepseek.com'])

    await click('保存配置')
    expect(testConnection.mock.calls.map(([model]) => model.baseUrl)).toEqual(['https://api.deepseek.com', 'https://gateway.example/v1'])
    expect(saves).toEqual([expect.objectContaining({ baseUrl: 'https://gateway.example/v1' })])
  })

  it('测试中后台读到上下文窗口：存下去的是读到之后的配置', async () => {
    let settle: (tokens: number) => void = () => undefined
    discoverLocalContextWindow = () => new Promise(resolve => { settle = resolve })
    await mount([{ ...SAVED, provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', modelName: 'a' }])
    await click('编辑「主力」')
    const read = vi.spyOn(useLLMStore.getState(), 'discoverLocalContextWindow')
    useLLMStore.setState({ discoverLocalContextWindow: read })
    await type(modelNameInput(), 'local-model')
    await expect.poll(() => read.mock.calls.length).toBe(1)
    const finish = heldTest()
    await click('保存配置')
    await act(async () => settle(65_536))
    await finish({ success: true })
    expect(saves).toEqual([expect.objectContaining({ modelName: 'local-model', capabilities: expect.objectContaining({ contextWindowTokens: 65_536 }) })])
  })

  it.each([
    ['取消编辑', () => click('取消')],
    ['离开设置', unmount],
  ])('测试中%s：不保存，也不再弹出结果', async (_name, close) => {
    const finish = heldTest()
    await editSaved()
    await click('保存配置')
    await close()
    await finish({ success: true })
    expect(saves).toEqual([])
    if (root) expect(host!.textContent).not.toMatch(/已连通|连接成功/u)
  })

  it('测试中要离开设置、正问「放弃未保存的修改？」：测通过也先不存；继续编辑后点保存直接存', async () => {
    const finish = heldTest()
    await editSaved()
    await type(nameInput(), '改名')
    await click('保存配置')
    await act(async () => leaveSettings(() => undefined))
    await finish({ success: true })
    expect(saves).toEqual([])
    await click('继续编辑')
    await click('保存配置')
    expect(testConnection).toHaveBeenCalledTimes(1)
    expect(saves).toEqual([expect.objectContaining({ name: '改名' })])
  })

  it('测试请求本身出错时也算失败：不停在测试中，说明是通用的；保存时出错能「仍然保存」', async () => {
    testConnection.mockRejectedValue(new Error('llm:test-connection 不可用'))
    await editSaved()
    await click('测试连接')
    expect(host!.textContent).toContain('出了意外问题，暂时说不清原因。请再试一次。')
    expect(button('测试连接')!.disabled).toBe(false)
    await click('保存配置')
    expect(host!.textContent).toContain('出了意外问题，暂时说不清原因。请再试一次。')
    expect(host!.textContent).not.toContain('llm:test-connection 不可用')
    expect(saves).toEqual([])
    await click('仍然保存')
    await expect.poll(() => saves.length).toBe(1)
  })

  it('思考模型测通也算「已连通」；关过 Star 条的不再出现', async () => {
    testConnection.mockResolvedValue({ success: true, thinkingOnly: true })
    await editSaved()
    await click('关闭')
    await click('保存配置')
    await expect.poll(formTitle).toBeUndefined()
    expect(host!.textContent).toContain('「主力」已连通')
    expect(stars()).toHaveLength(0)
  })

  it('检索模型页保存后也只有一条 Star 条；再打开重排表单还是一条', async () => {
    useLayoutStore.setState({ settingsSection: 'embedding' })
    await mount([BGE])
    await click('编辑「BGE」')
    expect(stars()).toHaveLength(1)
    await click('保存配置')
    await expect.poll(() => button('保存配置')).toBeUndefined()
    expect(host!.textContent).toContain('「BGE」已连通')
    expect(stars()).toHaveLength(1)
    await act(async () => host!.querySelector<HTMLButtonElement>('.stage-set-rerank-head')!.click())
    await click('添加重排模型')
    expect(stars()).toHaveLength(1)
  })

  it('重排模型测通后也写「已连通」，不加 Star 条；「仍然保存」不写', async () => {
    await openRerank()
    await click('保存配置')
    await expect.poll(() => button('保存配置')).toBeUndefined()
    expect(host!.querySelector('[data-rerank-section]')!.textContent).toContain('「重排」已连通')
    expect(stars()).toHaveLength(0)

    testConnection.mockResolvedValue(failed('error.rerankTestHttpError', 401))
    await click('编辑「重排」')
    await click('保存配置')
    await click('仍然保存')
    await expect.poll(() => button('保存配置')).toBeUndefined()
    expect(host!.textContent).not.toContain('已连通')
  })

  it.each([402, 429, 500])('检索模型 %d 时给「再试一次」，不把光标放进任何输入框', async status => {
    testConnection.mockResolvedValue({ success: false, failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.connectionTestEmbeddingHttp', { status }) } })
    useLayoutStore.setState({ settingsSection: 'embedding' })
    await mount([BGE])
    await click('编辑「BGE」')
    await click('保存配置')
    expect(button('改一下再试')).toBeUndefined()
    await click('再试一次')
    expect(testConnection).toHaveBeenCalledTimes(2)
    expect(host!.contains(document.activeElement)).toBe(false)
  })

  it.each([
    ['重排模型 401', 'error.connectionTestKeyRejected', 401, keyInput],
    ['重排模型 404', 'error.connectionTestAddressNotFound', 404, baseUrlInput],
    ['重排模型 400', 'error.rerankTestHttpError', 400, baseUrlInput],
    ['检索模型 401', 'error.connectionTestEmbeddingHttp', 401, keyInput],
    ['检索模型 403', 'error.connectionTestEmbeddingHttp', 403, keyInput],
    ['检索模型 404', 'error.connectionTestEmbeddingHttp', 404, baseUrlInput],
  ] as const)('%s时，「改一下再试」把光标放进对应的输入框', async (_name, key, status, field) => {
    testConnection.mockResolvedValue({ success: false, failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote(key, { status }) } })
    if (_name.startsWith('重排')) await openRerank()
    else {
      useLayoutStore.setState({ settingsSection: 'embedding' })
      await mount([BGE])
      await click('编辑「BGE」')
    }
    await click('保存配置')
    await click('改一下再试')
    expect(document.activeElement).toBe(field())
  })
})

describe('连不上时去填代理（#1250 F7）', () => {
  const HINT = '用代理软件上网的话，请到「设置 → 网络代理」填写地址。'
  const CANT_CONNECT: ConnectionTestResult = { success: false, failure: { code: 'CONNECTION_TIMED_OUT' }, suggestProxy: true }
  const section = () => useLayoutStore.getState().settingsSection
  async function failIn(openForm: () => Promise<void>, result: ConnectionTestResult) {
    testConnection.mockResolvedValue(result)
    await openForm()
    await click('测试连接')
  }
  const openEmbedding = async () => {
    useLayoutStore.setState({ settingsSection: 'embedding' })
    await mount([BGE])
    await click('编辑「BGE」')
  }

  it.each([['AI 模型', editSaved], ['检索模型', openEmbedding], ['重排模型', openRerank]] as const)('%s：有提示，按「设置代理」打开网络代理页', async (_name, openForm) => {
    await failIn(openForm, CANT_CONNECT)
    expect(host!.textContent).toContain(HINT)
    await click('设置代理')
    expect(section()).toBe('proxy')
  })

  it('没有建议代理时，提示和按钮都没有', async () => {
    await failIn(editSaved, KEY_REJECTED)
    expect(host!.textContent).not.toContain(HINT)
    expect(button('设置代理')).toBeUndefined()
  })

  it.each(['PROXY_UNREACHABLE', 'PROXY_LOGIN_REQUIRED'] as const)('%s：说明里已指到网络代理，只给按钮', async code => {
    await failIn(editSaved, { success: false, failure: { code } })
    expect(host!.textContent).not.toContain(HINT)
    await click('设置代理')
    expect(section()).toBe('proxy')
  })

  it('表单改过没保存：先问要不要放弃；继续编辑就留在原处，内容都在', async () => {
    await failIn(editSaved, CANT_CONNECT)
    await type(keyInput(), 'sk-typed')
    await click('测试连接')
    await click('设置代理')
    expect(document.body.textContent).toContain('放弃未保存的修改？')
    expect(section()).toBe('llm')
    await click('继续编辑')
    expect(section()).toBe('llm')
    expect(keyInput().value).toBe('sk-typed')
  })
})
