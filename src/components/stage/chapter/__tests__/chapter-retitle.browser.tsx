import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { globalEventBus } from '../../../../shared/event-bus'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import * as chapterWorkflow from '../../../../services/workflows/chapter-workflow'
import { shown } from '../../../../i18n/__tests__/shown-locale'
import { authorOwned, note } from '../../../../shared/failure'
import { authorError, catalogNote } from '../../../../i18n/app-errors'
import { copyLocale, translate } from '../../../../i18n/core'
import { timeoutNote } from '../../../../services/generation/prompt-budget-failure'
import type { GenerationTransportDiagnostics } from '../../../../shared/generation-contract'
import { RetitleChapterCommand, type RetitleChapterParams } from '../../../../services/workflows/commands/retitle-chapter.command'
import { CHAPTER_CARD_TAB_ID } from '../../../editor/chapter-card-draft-ledger'
import { toast } from '../../../ui/Toast'
import StageWorkspace from '../../StageWorkspace'
import { BLUEPRINT, ORIGINAL, SESSION, chapterProject, createChapterBackend, generationModel, reopenOf } from './chapter-fixture'

vi.mock('../../../../services/workflows/chapter-workflow', { spy: true })
vi.mock('../../../../services/workflows/commands/retitle-chapter.command', () => ({ RetitleChapterCommand: vi.fn() }))

const TITLES = ['末班车不停', '晚点十七分钟', '第三次展开信纸']
type Reply = (params: RetitleChapterParams) => Promise<string[]>

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const original = {
  editor: useEditorStore.getState(), project: useProjectStore.getState(), drafts: useDraftStore.getState(),
  stage: useStageStore.getState(), llm: useLLMStore.getState(), workflow: useWorkflowStore.getState(),
  layout: useLayoutStore.getState(),
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>

async function mount() {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'display:flex;flex-direction:column;height:900px;width:1028px'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageWorkspace library={false} focus={false} />))
}

async function openDraft(draftId: number) {
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const draft = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draftId)!
  await act(async () => { await openDraftTab(draft, `第 3 章 · ${BLUEPRINT.title}`, SESSION) })
}

const button = (name: string) => page.getByRole('button', { name, exact: true })
const click = (name: string) => act(async () => button(name).click())
async function chooseMore(name: string) {
  await click('更多操作')
  await act(async () => page.getByRole('menuitem', { name, exact: true }).click())
}
const renameElsewhere = (title: string) => act(async () => {
  backend.state.blueprint = { ...backend.state.blueprint!, title }
  globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: SESSION.projectPath, projectSession: SESSION })
})

function modelReplies(reply: Reply = async () => TITLES) {
  vi.mocked(RetitleChapterCommand).mockImplementation(function (params: RetitleChapterParams) {
    return { execute: () => reply(params) }
  } as never)
}
const asked = () => vi.mocked(RetitleChapterCommand).mock.calls.map(([params]) => params)
const dialog = () => page.getByRole('dialog', { name: '改章名' })
const option = (title: string) => dialog().getByRole('radio', { name: title })
const inDialog = (name: string) => dialog().getByRole('button', { name, exact: true })
const press = (name: string) => act(async () => inDialog(name).click())
const own = () => dialog().getByRole('textbox', { name: '自拟章名' })
const ownRadio = () => dialog().getByRole('radio', { name: '用自拟的' })
const write = (title: string) => act(async () => own().fill(title))
const enter = (init: KeyboardEventInit = {}) => act(async () => {
  own().element().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))
})
const titleInLibrary = () => backend.state.blueprint?.title
async function openRetitle(fields: Parameters<typeof backend.addDraft>[0] = { status: 'draft' }) {
  const draft = backend.addDraft(fields)
  await mount()
  await openDraft(draft.id)
  await chooseMore(RETITLE)
  return draft
}
async function moreItems() {
  await click('更多操作')
  return [...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())
}
const RETITLE = '改章名…'
const RECOVERY_PENDING = '有恢复候选没处理。用完后到「运行」放弃，再改章名。'
const timedOut = (causeCode: string) => authorError(shown('zh-CN'), { code: 'NETWORK_ERROR', note: timeoutNote({
  startedAt: 0, elapsedMs: 1, firstResponseMs: null, lastResponseMs: null, lastOutputMs: null, phase: 'request', endReason: 'failed', visibleEvents: 0, reasoningEvents: 0, causeCode,
} satisfies GenerationTransportDiagnostics)! })
const noReply = () => authorError(shown('zh-CN'), { note: note('模型没有回应。', 'No reply.', '応答がありません。') })

beforeEach(async () => {
  await page.viewport(1280, 900)
  backend = createChapterBackend()
  backend.install()
  vi.mocked(RetitleChapterCommand).mockReset()
  vi.mocked(chapterWorkflow.createFinalizeWorkflow).mockClear()
  modelReplies()
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject() })
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useStageStore.setState({ work: { session: SESSION, architecture: {}, blueprints: [{ chapterNumber: 3, title: BLUEPRINT.title }] }, spineFacts: SESSION, chapterRequest: null, writeRequest: null, sheet: null })
  useLLMStore.setState({ models: [generationModel('glm')], defaultModelId: 'glm', loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: vi.fn(async () => 'chapter-run') as never, addLog: vi.fn() as never, getResourceConflict: (() => null) as never })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useEditorStore.setState(original.editor, true)
  useProjectStore.setState(original.project, true)
  useDraftStore.setState(original.drafts, true)
  useStageStore.setState(original.stage, true)
  useLayoutStore.setState(original.layout, true)
  useLLMStore.setState(original.llm, true)
  useWorkflowStore.setState(original.workflow, true)
})

describe('定稿用的章名', () => {
  it('正文页开着时蓝图改了章名，定稿定下来的是新章名', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await renameElsewhere('末班车不停')
    await chooseMore('定稿…')
    await act(async () => page.getByRole('dialog').getByRole('button', { name: '确认定稿', exact: true }).click())
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
    const [params] = vi.mocked(chapterWorkflow.createFinalizeWorkflow).mock.calls[0]
    expect({ chapter: params.chapterTitle, receipt: params.snapshot?.chapterTitle }).toEqual({ chapter: '末班车不停', receipt: '末班车不停' })
  })

  it.each([
    ['正文页开着时蓝图章名被清空', () => renameElsewhere('')],
    ['正文页开着时这一章的蓝图被删掉', async () => {
      await act(async () => {
        backend.state.blueprint = null
        globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: SESSION.projectPath, projectSession: SESSION })
      })
    }],
  ])('%s：章头和确认框写的就是定下来的章名，确认一次就定稿', async (_label, change) => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await change()
    await chooseMore('定稿…')
    const confirm = page.getByRole('dialog', { name: '定稿第 3 章？' })
    const head = document.querySelector('.stage-ch h1')!.textContent!
    const shownTitle = confirm.element().querySelector('.stage-ch-finaltitle > span')!.textContent!
    await act(async () => confirm.getByRole('button', { name: '确认定稿', exact: true }).click())
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
    const finalized = vi.mocked(chapterWorkflow.createFinalizeWorkflow).mock.calls[0][0].snapshot!.chapterTitle
    expect({ head, shownTitle }).toEqual(finalized
      ? { head: finalized, shownTitle: `章名：《${finalized}》` }
      : { head: '第 3 章', shownTitle: '还没有章名' })
  })

  it('打开正文时这一章就没有蓝图：确认框写还没有章名，定稿也不编一个', async () => {
    backend.state.blueprint = null
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await chooseMore('定稿…')
    const confirm = page.getByRole('dialog', { name: '定稿第 3 章？' })
    await expect.element(confirm.getByText('还没有章名')).toBeVisible()
    await act(async () => confirm.getByRole('button', { name: '确认定稿', exact: true }).click())
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
    const [params] = vi.mocked(chapterWorkflow.createFinalizeWorkflow).mock.calls[0]
    expect([params.chapterTitle, params.snapshot?.chapterTitle]).toEqual(['', ''])
  })
})

describe('改章名', () => {
  it('读本章已保存的正文出候选，默认保持现名；选一个才改名，章头、章节列表和标签都换成新名', async () => {
    const success = vi.spyOn(toast, 'success')
    const draft = await openRetitle()
    await expect.element(option(BLUEPRINT.title)).toBeChecked()
    await expect.element(inDialog('用这个章名')).toBeDisabled()
    expect(asked()).toEqual([{ chapterNumber: 3, draftId: draft.id, body: ORIGINAL, globalGuidance: '' }])
    expect(backend.writes('db:blueprint-set-title')).toEqual([])

    await act(async () => dialog().getByText('末班车不停').click())
    await press('用这个章名')
    await expect.element(dialog()).not.toBeInTheDocument()
    expect(backend.writes('db:blueprint-set-title')).toEqual([[{ chapterNumber: 3, expectedTitle: BLUEPRINT.title, title: '末班车不停' }, SESSION.projectPath, SESSION]])
    await expect.element(page.getByRole('heading', { name: '末班车不停' })).toBeVisible()
    expect(useEditorStore.getState().tabs.map(tab => tab.name)).toEqual(['第 3 章 · 末班车不停'])
    expect(success).toHaveBeenCalledWith('章名已改为《末班车不停》')
    expect(backend.writes('db:blueprint-upsert')).toEqual([])
  })

  it('正文有未保存的修改时先保存，再按改过的正文起名', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await act(async () => { const tab = useEditorStore.getState().tabs[0]; useEditorStore.getState().updateTabContent(tab.id, '改过的正文。') })
    await chooseMore(RETITLE)
    await expect.element(option(BLUEPRINT.title)).toBeVisible()
    expect(backend.state.drafts[0].content).toBe('改过的正文。')
    expect(asked()[0].body).toBe('改过的正文。')
  })

  it('蓝图里这一章有没保存的修改时只提示，不调模型', async () => {
    useEditorStore.setState({ draftLedgers: { [CHAPTER_CARD_TAB_ID]: JSON.stringify({ version: 1, projects: [{ projectKey: SESSION.projectPath, blueprints: [BLUEPRINT], dirtyChapterNumbers: [3] }] }) } })
    await openRetitle()
    await expect.element(dialog().getByText('蓝图有没保存的修改，先保存或放弃。')).toBeVisible()
    await expect.element(inDialog('去蓝图页')).toBeVisible()
    expect(asked()).toEqual([])
  })

  it('AI 还在拟时，自己写一个并回车就能改名', async () => {
    modelReplies(() => new Promise(() => {}))
    await openRetitle()
    await expect.element(dialog().getByText('正在按正文拟章名…')).toBeVisible()
    await expect.element(option(BLUEPRINT.title)).toBeChecked()
    await write('  长到“三十个字”也照样能用，因为这是作者自己写的章名呀？  ')
    await expect.element(ownRadio()).toBeChecked()
    await enter()
    await expect.element(dialog()).not.toBeInTheDocument()
    expect(titleInLibrary()).toBe('长到“三十个字”也照样能用，因为这是作者自己写的章名呀？')
  })

  it('输入法组词时的回车不提交', async () => {
    await openRetitle()
    await write('末班')
    await enter({ isComposing: true })
    expect(backend.writes('db:blueprint-set-title')).toEqual([])
    await expect.element(own()).toHaveValue('末班')
    await expect.element(own()).toHaveAttribute('placeholder', '也可以自己拟一个章名')
  })

  it('点进输入框就选中自拟；空的、和现名相同、放不进文件名时不能提交', async () => {
    await openRetitle()
    await act(async () => own().click())
    await expect.element(ownRadio()).toBeChecked()
    for (const title of ['   ', ` ${BLUEPRINT.title} `, '长'.repeat(61)]) {
      await write(title)
      await expect.element(inDialog('用这个章名')).toBeDisabled()
      await enter()
    }
    await expect.element(dialog().getByText('章名太长，请改短一点。')).toBeVisible()
    await act(async () => dialog().getByText(TITLES[0]).click())
    expect(dialog().getByText('章名太长，请改短一点。').elements()).toHaveLength(0)
    await expect.element(inDialog('用这个章名')).toBeEnabled()
    await write('长'.repeat(60))
    await expect.element(inDialog('用这个章名')).toBeEnabled()
    expect(backend.writes('db:blueprint-set-title')).toEqual([])
  })

  it('点自拟那一行的空白处就选中自拟，光标进输入框', async () => {
    await openRetitle()
    const row = own().element().parentElement!
    expect(getComputedStyle(row).cursor).toBe('pointer')
    await userEvent.click(row, { position: { x: 4, y: 4 } })
    await expect.element(ownRadio()).toBeChecked()
    expect(document.activeElement).toBe(own().element())
  })

  it('连按回车只改一次，存的时候按钮也点不了，不误报刚才改过', async () => {
    await openRetitle()
    const api = window.aiNovelAPI!
    const invoke = api.invoke as (...all: unknown[]) => Promise<unknown>
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    api.invoke = (async (channel: string, ...args: unknown[]) => {
      const reply = await invoke(channel, ...args)
      if (channel === 'db:blueprint-set-title') await held
      return reply
    }) as never
    await userEvent.fill(own(), '我自己的章名')
    await userEvent.keyboard('{Enter}{Enter}')
    await expect.element(inDialog('用这个章名')).toBeDisabled()
    await act(async () => release())
    await expect.element(dialog()).not.toBeInTheDocument()
    expect(backend.writes('db:blueprint-set-title')).toHaveLength(1)
    expect(titleInLibrary()).toBe('我自己的章名')
  })

  it('自拟那一行：单选钮和输入框不在同一个标签里，各有自己的名称', async () => {
    await openRetitle()
    expect([...document.querySelectorAll('.stage-ch-titles label')].filter(label => label.querySelectorAll('input').length > 1)).toEqual([])
    await expect.element(ownRadio()).toBeVisible()
    await expect.element(own()).toBeVisible()
  })

  it('自拟那一行：点单选钮或用方向键选中时光标留在单选钮上，Tab 才进输入框', async () => {
    await openRetitle()
    await userEvent.click(ownRadio())
    await expect.element(ownRadio()).toBeChecked()
    expect(document.activeElement).toBe(ownRadio().element())
    await userEvent.keyboard('{ArrowUp}')
    await expect.element(ownRadio()).not.toBeChecked()
    await userEvent.keyboard('{ArrowDown}')
    await expect.element(ownRadio()).toBeChecked()
    expect(document.activeElement).toBe(ownRadio().element())
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(own().element())
    await userEvent.keyboard('末班')
    await expect.element(own()).toHaveValue('末班')
  })

  it('候选晚到时，写的字、选中项和焦点都不变；点候选不改写的字', async () => {
    let answer!: (titles: string[]) => void
    modelReplies(() => new Promise(resolve => { answer = resolve }))
    await openRetitle()
    await act(async () => own().click())
    await write('我自己的章名')
    await act(async () => answer(TITLES))
    await expect.element(option('末班车不停')).toBeVisible()
    await expect.element(ownRadio()).toBeChecked()
    await expect.element(own()).toHaveValue('我自己的章名')
    expect(document.activeElement).toBe(own().element())
    expect([...document.querySelectorAll('.stage-ch-titles input')].map(input => (input as HTMLInputElement).type)).toEqual(['radio', 'radio', 'radio', 'radio', 'radio', 'text'])

    await act(async () => dialog().getByText('末班车不停').click())
    await expect.element(own()).toHaveValue('我自己的章名')
    await press('用这个章名')
    await vi.waitFor(() => expect(titleInLibrary()).toBe('末班车不停'))
  })

  it.each([
    ['说不清原因', () => new Error('socket hang up'), 'AI 没拟成，请重试。'],
    ['有说明', noReply, '模型没有回应。'],
    ['连不上', () => new Error('NETWORK_ERROR'), 'AI 模型连接失败，请检查网络或「设置 → 网络代理」。'],
  ])('AI 失败（%s）时只用一句话说明真正的原因，自己写的照样能用；重试不清掉写的字', async (_label, failure, message) => {
    modelReplies(async () => { throw failure() })
    await openRetitle()
    await expect.element(dialog().getByText(message, { exact: true })).toBeVisible()
    expect(dialog().getByRole('status').element().textContent).toBe(message)
    await write('我自己的章名')
    modelReplies()
    await press('重试')
    await expect.element(option('末班车不停')).toBeVisible()
    await expect.element(own()).toHaveValue('我自己的章名')
    await press('用这个章名')
    await vi.waitFor(() => expect(titleInLibrary()).toBe('我自己的章名'))
  })

  it.each([
    ['没配模型', null, '没有可用模型，请到「设置 → AI 模型」添加或设为默认。', true],
    ['API Key 被拒', 'GENERATION_PROVIDER_AUTH_FAILED', 'API Key 无效或没余额，请查「设置 → AI 模型」。', false],
    ['正文超出模型上限', 'GENERATION_CONTEXT_LENGTH_EXCEEDED', '正文超出模型上限，请到「设置 → AI 模型」换一个。', false],
    ['没设默认模型', 'no-default', '没有可用模型，请到「设置 → AI 模型」添加或设为默认。', false],
    ['要用的模型刚被删掉', 'MODEL_NOT_FOUND', '所选 AI 模型不能用了，请重新选择。', false],
  ])('%s：写明去哪里改，「去设置」关掉窗口并打开 AI 模型页，不给重试', async (_label, code, message, addModel) => {
    if (code === 'no-default') useLLMStore.setState({ defaultModelId: null })
    else if (code) modelReplies(async () => { throw new Error(code) })
    else useLLMStore.setState({ models: [], defaultModelId: null })
    await openRetitle()
    await expect.element(dialog().getByText(message, { exact: true })).toBeVisible()
    expect(dialog().getByRole('button', { name: '重试' }).query()).toBeNull()
    await press('去设置')
    expect(dialog().query()).toBeNull()
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: 'llm', addModelRequested: addModel })
  })

  it.each([
    ['连接失败', () => new Error('NETWORK_ERROR'), 'proxy'],
    ['连不上', () => authorError(shown('zh-CN'), { code: 'NETWORK_ERROR', note: catalogNote('error.generationUnreachable') }), 'proxy'],
    ['中途断开', () => authorError(shown('zh-CN'), { code: 'NETWORK_ERROR', note: catalogNote('error.generationConnectionInterrupted') }), 'proxy'],
    ['一直没回应', () => timedOut('UND_ERR_HEADERS_TIMEOUT'), 'proxy'],
    ['代理没开', () => authorError(shown('zh-CN'), { code: 'NETWORK_ERROR', note: catalogNote('error.proxyUnreachable') }), 'proxy'],
    ['代理要登录', () => authorError(shown('zh-CN'), { code: 'NETWORK_ERROR', note: catalogNote('error.proxyLoginRequired') }), 'proxy'],
    ['模型出错', () => new Error('GENERATION_PROVIDER_FAILED'), 'llm'],
    ['模型报 400', () => authorError(shown('zh-CN'), { code: 'GENERATION_PROVIDER_FAILED', note: catalogNote('error.generationProviderHttp', { status: 400 }) }), 'llm'],
    ['地址会跳转', () => authorError(shown('zh-CN'), { code: 'NETWORK_ERROR', note: catalogNote('error.connectionRedirected') }), 'llm'],
    ['地址填错', () => new Error('MODEL_ENDPOINT_INVALID'), 'llm'],
    ['最大输出填错', () => new Error('MODEL_OUTPUT_LIMIT_INVALID'), 'llm'],
    ['温度填错', () => new Error('GENERATION_KIMI_TEMPERATURE_INVALID'), 'llm'],
    ['提示词坏了', () => new Error('GENERATION_PROMPT_INVALID'), 'prompts'],
    ['坏了一个提示词文件', () => authorError(shown('zh-CN'), { code: 'GENERATION_PROMPT_INVALID', note: catalogNote('error.promptFileDamaged', { file: authorOwned('retitle_chapter.json') }) }), 'prompts'],
    ['坏了两个提示词文件', () => authorError(shown('zh-CN'), { code: 'PROMPT_FILE_UNREADABLE', note: catalogNote('error.promptFilesDamaged', { files: authorOwned('a.json, b.json') }) }), 'prompts'],
    ['坏了很多提示词文件', () => authorError(shown('zh-CN'), { code: 'PROMPT_FILE_UNREADABLE', note: catalogNote('error.promptFilesDamagedMore', { files: authorOwned('a.json, b.json, c.json'), count: 4 }) }), 'prompts'],
  ] as const)('%s：提示里写了设置，就有「去设置」打开对应的页，也能重试', async (_label, failure, section) => {
    modelReplies(async () => { throw failure() })
    await openRetitle()
    await expect.element(inDialog('重试')).toBeVisible()
    expect(dialog().getByRole('status').element().textContent).toContain('设置')
    await press('去设置')
    expect(dialog().query()).toBeNull()
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: section, addModelRequested: false })
  })

  it.each([
    ['服务商忙', () => authorError(shown('zh-CN'), { code: 'GENERATION_PROVIDER_FAILED', note: catalogNote('error.generationProviderBusy', { status: 500 }) })],
    ['中途停住', () => timedOut('UND_ERR_BODY_TIMEOUT')],
    ['说不清原因', () => new Error('socket hang up')],
  ])('%s：提示没写设置，只给重试', async (_label, failure) => {
    modelReplies(async () => { throw failure() })
    await openRetitle()
    await expect.element(inDialog('重试')).toBeVisible()
    expect(inDialog('去设置').query()).toBeNull()
  })

  it.each([
    ['GENERATION_MODEL_REQUIRED', 'error.generationModelMissing'],
    ['GENERATION_PROVIDER_AUTH_FAILED', 'error.generationProviderAuthFailed'],
    ['GENERATION_MODEL_MISSING', 'error.generationModelUnavailable'],
    ['MODEL_NOT_FOUND', 'error.generationModelUnavailable'],
  ] as const)('%s 在三种语言里都和别的生成入口说同一句', async (code, key) => {
    modelReplies(async () => { throw new Error(code) })
    await openRetitle()
    for (const locale of ['zh-CN', 'en-US', 'ja-JP'] as const) {
      await act(async () => useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) }))
      await expect.element(page.getByText(translate(locale, key), { exact: true })).toBeVisible()
    }
  })

  it('没有能用的候选时给重试', async () => {
    modelReplies(async () => [])
    await openRetitle()
    await expect.element(dialog().getByText('这次没拟出能用的章名。')).toBeVisible()
    await expect.element(inDialog('重试')).toBeVisible()
  })

  it.each([
    ['没配模型', '没有可用模型，请到「设置 → AI 模型」添加或设为默认。', () => useLLMStore.setState({ models: [], defaultModelId: null }), '正文。'],
    ['正文为空', '正文还是空的，先写正文。', () => {}, ' '],
  ])('%s时不调模型，自己写的照样能用', async (_label, message, prepare, content) => {
    prepare()
    await openRetitle({ status: 'draft', content })
    await expect.element(dialog().getByText(message)).toBeVisible()
    expect(dialog().getByRole('button', { name: '重试' }).query()).toBeNull()
    await write('我自己的章名')
    await press('用这个章名')
    await vi.waitFor(() => expect(titleInLibrary()).toBe('我自己的章名'))
    expect(asked()).toEqual([])
  })

  it.each([
    ['有候选', TITLES],
    ['没有候选', []],
  ])('%s时章名在别处改过：不替换，列表上方说明，写的字留着，可以再改一次', async (_label, titles) => {
    modelReplies(async () => titles)
    await openRetitle()
    await write('我自己的章名')
    await renameElsewhere('晚点十七分钟')
    await press('用这个章名')
    await expect.element(dialog().getByText('章名刚才改过了，没有替换。')).toBeVisible()
    expect(titleInLibrary()).toBe('晚点十七分钟')
    await expect.element(option('晚点十七分钟')).toBeVisible()
    expect([...document.querySelectorAll('.stage-ch-titleoption > span')].map(node => node.textContent)).toEqual(['晚点十七分钟', ...titles.filter(title => title !== '晚点十七分钟')])
    await expect.element(own()).toHaveValue('我自己的章名')
    await press('用这个章名')
    await vi.waitFor(() => expect(titleInLibrary()).toBe('我自己的章名'))
  })

  it('再来一组时，上一次没改成的说明收起', async () => {
    await openRetitle()
    await write('我自己的章名')
    await renameElsewhere('晚点十七分钟')
    await press('用这个章名')
    await expect.element(dialog().getByText('章名刚才改过了，没有替换。')).toBeVisible()
    await press('再来一组')
    await expect.poll(() => dialog().getByText('章名刚才改过了，没有替换。').query()).toBeNull()
    await expect.element(own()).toHaveValue('我自己的章名')
  })

  it.each([
    ['本章在没写完的批量里', '这一章还在批量写作里，写完再改。', () => backend.state.batchChapters.add(3)],
    ['对话框开着时才出现恢复稿', RECOVERY_PENDING, () => { backend.state.recoveryCandidates = [{ chapterNumber: 3 }] }],
  ])('%s：不改名，说明原因', async (_label, message, arrive) => {
    await openRetitle()
    arrive()
    await write('我自己的章名')
    await press('用这个章名')
    await expect.element(dialog().getByText(message)).toBeVisible()
    expect(titleInLibrary()).toBe(BLUEPRINT.title)
    await expect.element(own()).toHaveValue('我自己的章名')
  })

  it.each(['改名', '拟章名'])('对话框开着时这一章的蓝图没了，%s都说明蓝图不在，不说刚才改过', async action => {
    if (action === '拟章名') modelReplies(async () => { throw authorError(shown('zh-CN'), { note: note('这一章的蓝图已经不在了。', 'This chapter no longer has a blueprint.', 'この章のブループリントが見つかりません。') }) })
    await openRetitle()
    await write('我自己的章名')
    backend.state.blueprint = null
    if (action === '改名') await press('用这个章名')
    await expect.element(dialog().getByText('这一章的蓝图已经不在了。')).toBeVisible()
    expect(dialog().getByText('章名刚才改过了，没有替换。').query()).toBeNull()
    await expect.element(own()).toHaveValue('我自己的章名')
  })

  it('AI 还在拟时关闭，晚到的候选不再弹出', async () => {
    let answer!: (titles: string[]) => void
    modelReplies(() => new Promise(resolve => { answer = resolve }))
    await openRetitle()
    await press('关闭')
    await act(async () => answer(TITLES))
    expect(dialog().query()).toBeNull()
    expect(titleInLibrary()).toBe(BLUEPRINT.title)
  })

  it.each([
    ['已定稿', () => { backend.addDraft({ status: 'finalized' }) }],
    ['没有蓝图', () => { backend.addDraft({ status: 'draft' }); backend.state.blueprint = null }],
  ])('%s的章没有这一项', async (_label, seed) => {
    seed()
    await mount()
    await openDraft(backend.state.drafts[0].id)
    const items = await moreItems()
    expect(items).toContain('复制本章正文')
    expect(items).not.toContain(RETITLE)
  })

  const recoveryList = (reply: () => Promise<unknown>) => {
    const api = window.aiNovelAPI!
    const invoke = api.invoke
    api.invoke = ((channel: string, ...args: unknown[]) => channel === 'db:recovery-candidate-list' ? reply() : (invoke as (...all: unknown[]) => unknown)(channel, ...args)) as never
  }

  it('还没查完有没有恢复稿时，这一项置灰', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    recoveryList(() => new Promise(() => {}))
    await mount()
    await openDraft(draft.id)
    await click('更多操作')
    await expect.element(page.getByRole('menuitem', { name: RETITLE })).toBeDisabled()
  })

  it('查不到有没有恢复稿时入口不锁死；真有恢复稿，改名时照样拦下', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.state.recoveryCandidates = [{ chapterNumber: 3 }]
    recoveryList(() => Promise.reject(new Error('读不了')))
    await mount()
    await openDraft(draft.id)
    await chooseMore(RETITLE)
    await write('我自己的章名')
    await press('用这个章名')
    await expect.element(dialog().getByText(RECOVERY_PENDING)).toBeVisible()
    expect(titleInLibrary()).toBe(BLUEPRINT.title)
  })

  it('恢复稿放弃后马上能改章名', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.state.recoveryCandidates = [{ chapterNumber: 3 }]
    await mount()
    await openDraft(draft.id)
    await chooseMore(RETITLE)
    await expect.element(dialog().getByText(RECOVERY_PENDING)).toBeVisible()
    await press('关闭')
    backend.state.recoveryCandidates = []
    await act(async () => globalEventBus.emit('CHAPTER_RECOVERY_DISCARDED', { projectSession: SESSION }))
    await chooseMore(RETITLE)
    await expect.element(own()).toBeVisible()
  })

  it.each(['更多菜单', '定稿确认框'])('有恢复候选没处理，从%s改章名：说明原因和解开的办法，不拟章名，「去运行」打开运行侧页', async entry => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.state.recoveryCandidates = [{ chapterNumber: 3 }]
    await mount()
    await openDraft(draft.id)
    if (entry === '更多菜单') await chooseMore(RETITLE)
    else {
      await chooseMore('定稿…')
      await act(async () => page.getByRole('dialog', { name: '定稿第 3 章？' }).getByRole('button', { name: '改章名', exact: true }).click())
    }
    await expect.element(dialog().getByText(RECOVERY_PENDING)).toBeVisible()
    expect(asked()).toEqual([])
    await press('去运行')
    expect(page.getByRole('dialog').query()).toBeNull()
    expect(useStageStore.getState().sheet).toMatchObject({ kind: 'run', tab: 'active' })
  })
})

describe('定稿确认框里的章名', () => {
  it('确认框开着时章名在别处改了：不定稿，换成新章名请作者再确认', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await chooseMore('定稿…')
    const confirm = page.getByRole('dialog', { name: '定稿第 3 章？' })
    await expect.element(confirm.getByText(`章名：《${BLUEPRINT.title}》`)).toBeVisible()
    backend.state.blueprint = { ...BLUEPRINT, title: '别处改的章名' }
    const finalize = () => act(async () => confirm.getByRole('button', { name: '确认定稿', exact: true }).click())
    await finalize()
    await expect.element(confirm.getByText('章名：《别处改的章名》')).toBeVisible()
    await expect.element(confirm.getByText('章名刚才改过了，请再确认一次。')).toBeVisible()
    expect(chapterWorkflow.createFinalizeWorkflow).not.toHaveBeenCalled()
    await finalize()
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
    expect(vi.mocked(chapterWorkflow.createFinalizeWorkflow).mock.calls[0][0].snapshot?.chapterTitle).toBe('别处改的章名')
  })

  it('确认框开着时章名在别处改了，页面也已经换成新名：照样提醒再确认', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await chooseMore('定稿…')
    const confirm = page.getByRole('dialog', { name: '定稿第 3 章？' })
    await renameElsewhere('别处改的章名')
    await vi.waitFor(() => expect(document.querySelector('.stage-ch h1')?.textContent).toBe('别处改的章名'))
    const finalize = () => act(async () => confirm.getByRole('button', { name: '确认定稿', exact: true }).click())
    await finalize()
    await expect.element(confirm.getByText('章名刚才改过了，请再确认一次。')).toBeVisible()
    await expect.element(confirm.getByText('章名：《别处改的章名》')).toBeVisible()
    expect(chapterWorkflow.createFinalizeWorkflow).not.toHaveBeenCalled()
    await finalize()
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
  })

  it('还没有章名时也写出来、也能改；不改就照旧按空章名定稿', async () => {
    backend.state.blueprint = { ...BLUEPRINT, title: '' }
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await chooseMore('定稿…')
    const confirm = page.getByRole('dialog', { name: '定稿第 3 章？' })
    await expect.element(confirm.getByText('还没有章名')).toBeVisible()
    await act(async () => confirm.getByRole('button', { name: '改章名', exact: true }).click())
    await expect.element(option('还没有章名')).toBeChecked()
    await press('关闭')
    await act(async () => confirm.getByRole('button', { name: '确认定稿', exact: true }).click())
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
    expect(vi.mocked(chapterWorkflow.createFinalizeWorkflow).mock.calls[0][0].snapshot?.chapterTitle).toBe('')
  })

  it('写出将定下来的章名，从这里改名后回到确认框，显示新章名；蓝图还没刷新也一样', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await chooseMore('定稿…')
    const confirm = page.getByRole('dialog', { name: '定稿第 3 章？' })
    await expect.element(confirm.getByText(`章名：《${BLUEPRINT.title}》`)).toBeVisible()
    await act(async () => confirm.getByRole('button', { name: '改章名', exact: true }).click())
    await act(async () => dialog().getByText('末班车不停').click())
    const refresh = vi.spyOn(globalEventBus, 'emit').mockImplementation(() => undefined as never)
    await press('用这个章名')
    await expect.element(confirm.getByText('章名：《末班车不停》')).toBeVisible()
    expect(refresh).toHaveBeenCalled()
    await act(async () => confirm.getByRole('button', { name: '确认定稿', exact: true }).click())
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
    expect(vi.mocked(chapterWorkflow.createFinalizeWorkflow).mock.calls[0][0].snapshot?.chapterTitle).toBe('末班车不停')
  })

  it.each([
    ['没改过：确认一次，定下来的就是框里写的', BLUEPRINT.title],
    ['期间在别处改过：框里换成新章名再确认一次', '末班车不停'],
  ])('章头没读到蓝图，%s', async (_case, latest) => {
    const draft = backend.addDraft({ status: 'draft' })
    const api = window.aiNovelAPI!
    const invoke = api.invoke as (...all: unknown[]) => unknown
    let unreadable = true
    api.invoke = ((channel: string, ...args: unknown[]) => unreadable && channel === 'db:blueprint-get' ? Promise.reject(new Error('读不了')) : invoke(channel, ...args)) as never
    await mount()
    await openDraft(draft.id)
    await chooseMore('定稿…')
    const confirm = page.getByRole('dialog', { name: '定稿第 3 章？' })
    const confirmOnce = () => act(async () => confirm.getByRole('button', { name: '确认定稿', exact: true }).click())
    await expect.element(confirm.getByText(`章名：《${BLUEPRINT.title}》`)).toBeVisible()
    unreadable = false
    backend.state.blueprint = { ...BLUEPRINT, title: latest }
    await confirmOnce()
    if (latest !== BLUEPRINT.title) {
      await expect.element(confirm.getByText(`章名：《${latest}》`)).toBeVisible()
      expect(chapterWorkflow.createFinalizeWorkflow).not.toHaveBeenCalled()
      await confirmOnce()
    }
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
    expect(vi.mocked(chapterWorkflow.createFinalizeWorkflow).mock.calls[0][0].snapshot?.chapterTitle).toBe(latest)
    expect(asked()).toEqual([])
  })

  it('放弃重开稿时，蓝图章名和原定稿不同就说清楚', async () => {
    const final = backend.addDraft({ status: 'finalized', chapterTitle: BLUEPRINT.title })
    const reopened = backend.addDraft({ status: 'draft', version: 2, ...reopenOf(final) })
    backend.state.blueprint = { ...BLUEPRINT, title: '末班车不停' }
    await mount()
    await openDraft(reopened.id)
    await chooseMore('放弃修改…')
    await expect.element(page.getByText(`章名保持《末班车不停》，已定稿的文件里仍是《${BLUEPRINT.title}》。`)).toBeVisible()
  })
})
