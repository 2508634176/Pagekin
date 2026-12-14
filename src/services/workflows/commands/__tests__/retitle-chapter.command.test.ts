import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { shown } from '../../../../i18n/__tests__/shown-locale'
import { failureText, knownAppErrorMessage } from '../../../../i18n/app-errors'
import { failureOf } from '../../../../shared/failure'
import type { GenerationTransportDiagnostics } from '../../../../shared/generation-contract'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import type { WritingLanguage } from '../../../../shared/writing-language'
import { useLLMStore } from '../../../../stores/llm-store'
import type { StepCallbacks, WorkflowContext } from '../../../../stores/workflow-store'
import { CHAPTER_RETITLE_SUPPLEMENT_EN, CHAPTER_RETITLE_SUPPLEMENT_ZH, authorChapterTitle, usableChapterTitles } from '../../../chapter-retitle-rules'
import { CHAPTER_TITLE_RULES_EN, CHAPTER_TITLE_RULES_ZH } from '../../../chapter-title-rules'
import { EDITABLE_PROMPT_KEYS } from '../../../prompt-templates'
import { isWorkflowCancellation } from '../../workflow-cancellation'
import { RetitleChapterCommand } from '../retitle-chapter.command'
import { useFakeModelStream, workflowRuntimeDependencies } from './workflow-generation-runtime.fixture'

const PATH = 'C:\\novels\\A'
const SESSION = { projectId: PATH, leaseId: 'lease-A', projectPath: PATH }
const BODY = '雨从傍晚开始就没有停过。\n\n最后一班列车晚点了十七分钟。\n\n他第三次展开信纸。'
const originalStream = useFakeModelStream.getState().generateStream
const originalModel = useLLMStore.getState().defaultModelId

const blueprint = (chapterNumber: number) => ({
  chapterNumber, title: `章名${chapterNumber}号`, role: `定位${chapterNumber}`, purpose: `目的${chapterNumber}`,
  keyEvents: `事件${chapterNumber}`, characters: [`人物${chapterNumber}`], suspenseHook: `钩子${chapterNumber}`,
  userGuidance: `指导${chapterNumber}`, notes: `要点${chapterNumber}`, notesUpdatedAt: '',
})

function run(writingLanguage: WritingLanguage = 'zh-CN', blueprints = [9, 8, 7, 6, 5, 4, 3, 2, 1].map(blueprint)) {
  vi.stubGlobal('window', { aiNovelAPI: { invoke: vi.fn(async (channel: string) => {
    if (channel === 'db:blueprint-get-all') return blueprints
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    if (channel === 'fs:check-exists') return false
    return { success: true }
  }) } })
  const context: WorkflowContext = {
    runId: 'retitle', projectPath: PATH, projectSession: SESSION,
    writingLanguage, uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), data: {}, cancelled: false,
  }
  const callbacks: StepCallbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }
  const selections: unknown[] = []
  const command = new RetitleChapterCommand({ chapterNumber: 5, draftId: 42, body: BODY, globalGuidance: '章名要用口语。' }, {
    createRuntime: (options, main) => {
      selections.push(main?.selection)
      return workflowRuntimeDependencies.createRuntime(options, main)
    },
  })
  return { context, selections, result: () => command.execute({ step: {}, context, callbacks }) }
}

function modelReturns(content: string, before?: () => void) {
  const requests: { prompt: string; options: unknown }[] = []
  useFakeModelStream.setState({ generateStream: vi.fn<typeof originalStream>(async (messages, stream, _model, options) => {
    requests.push({ prompt: messages.map(message => message.content).join('\n'), options })
    before?.()
    stream.onDone?.(content, undefined, 'stop')
    return 'request'
  }) })
  return requests
}

beforeEach(() => {
  useLLMStore.setState({ defaultModelId: 'model-1' })
  setActiveProjectSessionContext(SESSION)
})
afterEach(() => {
  vi.unstubAllGlobals()
  setActiveProjectSessionContext(null)
  useLLMStore.setState({ defaultModelId: originalModel })
  useFakeModelStream.setState({ generateStream: originalStream })
})

describe('RetitleChapterCommand', () => {
  it.each([
    ['zh-CN', CHAPTER_TITLE_RULES_ZH, CHAPTER_RETITLE_SUPPLEMENT_ZH],
    ['en-US', CHAPTER_TITLE_RULES_EN, CHAPTER_RETITLE_SUPPLEMENT_EN],
  ] as const)('%s 请求带标题规则、补充、现名、前后各三章章名、作者要求和正文全文，不带蓝图计划', async (language, rules, supplement) => {
    const requests = modelReturns('{"titles":["末班车不停"]}')
    const { result, selections } = run(language)
    await expect(result()).resolves.toEqual(['末班车不停'])

    const [{ prompt, options }] = requests
    for (const part of [rules, supplement, BODY, '章名要用口语。', '指导5', ...[2, 3, 4, 5, 6, 7, 8].map(number => `章名${number}号`)]) expect(prompt).toContain(part)
    expect(prompt.indexOf('章名2号')).toBeLessThan(prompt.indexOf('章名8号'))
    expect(prompt).not.toMatch(/章名[19]号|(?:定位|目的|事件|人物|钩子|要点)\d|指导[^5\D]/u)
    expect(options).toMatchObject({ purpose: 'retitle-chapter', responseFormat: { type: 'json_object' } })
    expect(selections).toEqual([expect.objectContaining({ operation: 'retitle-chapter', promptKeys: ['retitle_chapter'], skillStages: [], selectedDraftIds: [42] })])
  })

  it('返回的候选都不能用时给出空列表', async () => {
    modelReturns('{"titles":["","第5章 雨夜","章名5号"]}')
    await expect(run().result()).resolves.toEqual([])
  })

  it('返回的不是能读的 JSON 时，当作没拟出能用的章名，不把原文带给作者', async () => {
    modelReturns('好的，这是三个章名：末班车不停')
    await expect(run().result()).resolves.toEqual([])
  })

  const diagnostics = (fields: Partial<GenerationTransportDiagnostics>): GenerationTransportDiagnostics => ({
    startedAt: 0, elapsedMs: 1, firstResponseMs: null, lastResponseMs: null, lastOutputMs: null, phase: 'request', endReason: 'failed', visibleEvents: 0, reasoningEvents: 0, ...fields,
  })
  it.each([
    ['连不上', 'error', { failureCode: 'NETWORK_ERROR' }, 'AI 模型连接失败，请检查网络或「设置 → 网络代理」。'],
    ['断网', 'error', { failureCode: 'NETWORK_ERROR', diagnostics: diagnostics({ causeCode: 'ENOTFOUND' }) }, '连不上 AI 模型，请检查网络或「设置 → 网络代理」。'],
    ['代理没开', 'error', { failureCode: 'NETWORK_ERROR', diagnostics: diagnostics({ errorCode: 'PROXY_UNREACHABLE', causeCode: 'ETIMEDOUT' }) }, '连不上代理，请打开代理软件，或到「设置 → 网络代理」关掉。'],
    ['地址会跳转', 'error', { failureCode: 'NETWORK_ERROR', diagnostics: diagnostics({ errorCode: 'CONNECTION_REDIRECTED' }) }, 'Base URL 会跳转到别处，请到「设置」照服务商文档改。'],
    ['服务商忙', 'error', { failureCode: 'GENERATION_PROVIDER_FAILED', diagnostics: diagnostics({ phase: 'response', httpStatus: 429 }) }, 'AI 模型报错（HTTP 429），请过几分钟重试。'],
    ['服务商失败', 'error', { failureCode: 'GENERATION_PROVIDER_FAILED' }, 'AI 模型出错了，请到「设置 → AI 模型」测试连接。'],
    ['中途停住', 'error', { failureCode: 'NETWORK_ERROR', diagnostics: diagnostics({ phase: 'stream', causeCode: 'UND_ERR_BODY_TIMEOUT' }) }, 'AI 模型中途停住了，请检查网络后重试。'],
    ['一直没回应', 'error', { failureCode: 'NETWORK_ERROR', diagnostics: diagnostics({ causeCode: 'UND_ERR_HEADERS_TIMEOUT' }) }, 'AI 模型没有回应，请检查网络或「设置 → 网络代理」。'],
    ['连接超时', 'error', { failureCode: 'NETWORK_ERROR', diagnostics: diagnostics({ causeCode: 'UND_ERR_CONNECT_TIMEOUT' }) }, 'AI 模型没有回应，请检查网络或「设置 → 网络代理」。'],
    ['断网又写不了盘', 'error', { failureCode: 'GENERATION_STORAGE_FAILED', diagnostics: diagnostics({ causeCode: 'ECONNRESET' }) }, knownAppErrorMessage(shown('zh-CN'), 'GENERATION_STORAGE_FAILED')],
    ['输出写到上限', 'length', {}, 'AI 输出超出长度上限，请重试或换个模型。'],
  ])('%s时，把真正的原因交给界面', async (_label, finishReason, receipt, message) => {
    const call = vi.spyOn(RetitleChapterCommand.prototype as unknown as { callLLMResult: () => Promise<unknown> }, 'callLLMResult')
      .mockResolvedValue({ content: '', finishReason, receipt })
    onTestFinished(() => call.mockRestore())
    const error = await run().result().catch(error => error)
    expect(failureText(shown('zh-CN'), failureOf(error))).toBe(message)
  })

  it('取消后不返回候选', async () => {
    const started = run()
    modelReturns('{"titles":["末班车不停"]}', () => { started.context.cancelled = true })
    await expect(started.result()).rejects.toSatisfy(isWorkflowCancellation)
  })

  it('不进可编辑的提示词清单', () => {
    expect(EDITABLE_PROMPT_KEYS).not.toContain('retitle_chapter')
  })
})

describe('usableChapterTitles', () => {
  it.each([
    ['空', '  '],
    ['含换行', '末班车\n不停'],
    ['中文章号前缀', '第十二章 末班车'],
    ['英文章号前缀', 'Chapter 12: The Last Train'],
    ['整体被引号包住', '“末班车不停”'],
    ['整体被书名号包住', '《末班车不停》'],
    ['和现名相同', '雨夜车站'],
    ['不是文字', 12],
    ['放不进文件名', '长'.repeat(61)],
  ])('丢掉%s的候选', (_label, candidate) => {
    expect(usableChapterTitles([candidate, '信纸上的站名'], '雨夜车站', 3)).toEqual(['信纸上的站名'])
  })

  it('去掉首尾空白和重复，最多留三个', () => {
    expect(usableChapterTitles([' 末班车不停 ', '末班车不停', '晚点十七分钟', '她说“别回头”', '多出来的一个'], '雨夜车站', 3)).toEqual(['末班车不停', '晚点十七分钟', '她说“别回头”'])
  })

  it.each([undefined, null, '末班车不停', {}])('返回的不是列表（%j）时没有候选', value => {
    expect(usableChapterTitles(value, '雨夜车站', 3)).toEqual([])
  })
})

describe('authorChapterTitle', () => {
  it.each(['', '  ', '　', '第3章', '第三章', '第一百二十章', ' 第 3 章 ', '第3章：', '第3章 ——', '## 第3章', 'Chapter 3', 'chapter 3:', 'CHAPTER III', '# Chapter 3', '.', '。', '、', '第3章。', 'Chapter 3.', '9', '009', '第9章 9'])('%j 没有章名', title => {
    expect(authorChapterTitle({ number: 9, title })).toBe('')
  })

  it.each([
    ['匿名信', '匿名信'], ['第三章的秘密', '第三章的秘密'], ['第3章茶馆', '第3章茶馆'], ['Chapter 3rd', 'Chapter 3rd'], ["Chapter 3's end", "Chapter 3's end"],
    ['第3章 茶馆', '茶馆'], ['第三章：茶馆', '茶馆'], ['第3章_茶馆', '茶馆'], ['## 第3章 茶馆', '茶馆'], ['Chapter 3 - The Teahouse', 'The Teahouse'], ['Chapter 3. The Teahouse', 'The Teahouse'],
    [' 茶馆 ', '茶馆'], ['……雨停了', '……雨停了'], ['第3章 ...then rain', '...then rain'], ['1984', '1984'], ['# 雨城', '# 雨城'],
    ['. The Teahouse', 'The Teahouse'], ['、茶馆', '茶馆'], ['...then rain', '...then rain'], ['.The Teahouse', 'The Teahouse'], ['.38', '.38'], ['.茶馆', '茶馆'], ['_茶馆', '茶馆'],
  ])('%j 的章名是 %j', (title, expected) => {
    expect(authorChapterTitle({ number: 9, title })).toBe(expected)
  })
})
