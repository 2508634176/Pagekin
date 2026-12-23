import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReviewChapterCommand } from '../review-chapter.command'
import { ReviewRevisionRuntimeFixture } from './review-revision-runtime.fixture'
import { workflowRuntimeDependencies, useFakeModelStream, type FakeGenerateStream } from './workflow-generation-runtime.fixture'
import { useProjectStore } from '../../../../stores/project-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useWorkflowStore, type WorkflowContext, type WorkflowRun } from '../../../../stores/workflow-store'
import { runFailure } from '../../../../components/run/run-failure'
import { shown } from '../../../../i18n/__tests__/shown-locale'
import { failureText, knownAppErrorMessage } from '../../../../i18n/app-errors'
import { reviewTransportNote } from '../../../generation/prompt-budget-failure'
import type { GenerationAttemptReceipt } from '../../../generation/generation-harness'
import type { GenerationTransportDiagnostics } from '../../../../shared/generation-contract'

const projectPath = 'C:\\synthetic\\review-runtime'
const session = { projectId: 'review-runtime', projectPath, leaseId: 'review-epoch' }
const source = { id: 1, chapterNumber: 1, version: 1, status: 'draft' as const, content: '原稿正文。'.repeat(60) }
type Locale = 'zh-CN' | 'en-US'
type ReceiptCode = NonNullable<GenerationAttemptReceipt['failureCode']>

const CODES: ReceiptCode[] = ['GENERATION_PROVIDER_FAILED', 'NETWORK_ERROR', 'ROOT_BUDGET_EXHAUSTED', 'GENERATION_STORAGE_FAILED', 'GENERATION_CONTEXT_LENGTH_EXCEEDED']
const timing = { startedAt: 1, elapsedMs: 10, firstResponseMs: 5, lastResponseMs: 8, lastOutputMs: 8, visibleEvents: 1, reasoningEvents: 0 }
const failed = (phase: GenerationTransportDiagnostics['phase'], fields: Partial<GenerationTransportDiagnostics>): GenerationTransportDiagnostics =>
  ({ ...timing, phase, endReason: 'failed', ...fields })

const PROXY_UNREACHABLE = failed('request', { errorName: 'TypeError', errorCode: 'PROXY_UNREACHABLE', causeCode: 'ECONNREFUSED' })
const PROXY_TEXT = { 'zh-CN': '连不上代理，请打开代理软件，或到「设置 → 网络代理」关掉。', 'en-US': 'Cannot reach the proxy. Start your proxy app, or turn it off in Settings > Network proxy.' }

const TIMED_OUT_TEXT = { 'zh-CN': 'AI 模型没有回应，请检查网络或「设置 → 网络代理」。', 'en-US': 'The AI model did not respond. Check your network or Settings > Network proxy.' }
const INTERRUPTED_TEXT = { 'zh-CN': 'AI 模型中途断开，请检查网络或「设置 → 网络代理」。', 'en-US': 'The AI model disconnected midway. Check your network or Settings > Network proxy.' }
const FAILED_TEXT = { 'zh-CN': 'AI 模型出错了，请到「设置 → AI 模型」测试连接。', 'en-US': 'The AI model failed. Test its connection in Settings > AI models.' }

const BY_DIAGNOSTICS: Array<[string, GenerationTransportDiagnostics, Record<Locale, string>]> = [
  ['读响应流超时', failed('stream', { causeCode: 'UND_ERR_BODY_TIMEOUT' }), { 'zh-CN': 'AI 模型中途停住了，请检查网络后重试。', 'en-US': 'The AI model stalled midway. Check your network, then try again.' }],
  ['等响应头超时', failed('response', { causeCode: 'UND_ERR_HEADERS_TIMEOUT' }), TIMED_OUT_TEXT],
  ['连接超时', failed('request', { causeCode: 'UND_ERR_CONNECT_TIMEOUT' }), TIMED_OUT_TEXT],
  ['ETIMEDOUT', failed('request', { errorCode: 'ETIMEDOUT' }), TIMED_OUT_TEXT],
  ['流未完整', failed('stream', { errorCode: 'STREAM_INCOMPLETE' }), INTERRUPTED_TEXT],
  ['流无效', failed('stream', { errorCode: 'STREAM_INVALID' }), FAILED_TEXT],
  ['响应体缺失', failed('response', { errorCode: 'RESPONSE_BODY_MISSING' }), FAILED_TEXT],
  ['套接字断开', failed('stream', { causeCode: 'UND_ERR_SOCKET' }), INTERRUPTED_TEXT],
  ['ECONNRESET', failed('stream', { errorCode: 'ECONNRESET' }), INTERRUPTED_TEXT],
  ['流提前关闭', failed('stream', { causeCode: 'ERR_STREAM_PREMATURE_CLOSE' }), INTERRUPTED_TEXT],
  ['代理不可达', PROXY_UNREACHABLE, PROXY_TEXT],
  ['代理要求登录', failed('request', { errorName: 'TypeError', errorCode: 'PROXY_LOGIN_REQUIRED' }), { 'zh-CN': '代理要求登录，请到「设置 → 网络代理」换成不用登录的。', 'en-US': 'The proxy needs a login. Switch to one without a login in Settings > Network proxy.' }],
  ['HTTP 502', failed('response', { httpStatus: 502 }), { 'zh-CN': 'AI 模型报错（HTTP 502），请过几分钟重试。', 'en-US': 'The AI model returned an error (HTTP 502). Try again in a few minutes.' }],
  ['HTTP 429', failed('response', { httpStatus: 429 }), { 'zh-CN': 'AI 模型报错（HTTP 429），请过几分钟重试。', 'en-US': 'The AI model returned an error (HTTP 429). Try again in a few minutes.' }],
  ['HTTP 400', failed('response', { httpStatus: 400 }), { 'zh-CN': '模型报错 HTTP 400，到「设置 → AI 模型」测试连接。', 'en-US': 'The AI model returned an error (HTTP 400). Test the connection in Settings > AI models.' }],
  ['失败但无码', failed('stream', {}), FAILED_TEXT],
]

const GENERIC = { 'zh-CN': 'AI 未正常完成生成，结果未被保存。', 'en-US': 'AI generation did not complete normally, so the result was not saved.' }
const NOT_FAILED: Array<[string, GenerationTransportDiagnostics | undefined, Record<Locale, string>]> = [
  ['流已结束', { ...timing, phase: 'stream', endReason: 'completed' }, { 'zh-CN': 'AI 模型中途断开，请检查网络或「设置 → 网络代理」。', 'en-US': 'The AI model disconnected midway. Check your network or Settings > Network proxy.' }],
  ['请求阶段未结束', { ...timing, phase: 'request' }, { 'zh-CN': '连不上 AI 模型，请检查网络或「设置 → 网络代理」。', 'en-US': 'Cannot reach the AI model. Check your network or Settings > Network proxy.' }],
  ['没有诊断', undefined, { 'zh-CN': 'AI 模型连接失败，请检查网络或「设置 → 网络代理」。', 'en-US': 'The connection to the AI model failed. Check your network or Settings > Network proxy.' }],
]

const CASES = CODES.flatMap(code => (['zh-CN', 'en-US'] as const).flatMap(locale => [
  ...BY_DIAGNOSTICS.map(([name, diagnostics, text]) => [code, name, locale, diagnostics, text[locale]] as const),
  ...NOT_FAILED.map(([name, diagnostics, network]) => [code, name, locale, diagnostics, code === 'NETWORK_ERROR' ? network[locale] : GENERIC[locale]] as const),
]))

beforeEach(() => {
  useProjectStore.setState({ currentProject: { id: session.projectId, path: projectPath, name: 'Synthetic', sessionLease: session.leaseId,
    novelConfig: { wordsPerChapter: 300, globalGuidance: '冻结项目指导', writingLanguage: 'zh-CN' } } as never })
  useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
  useLLMStore.setState({ defaultModelId: 'model-a' })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); useProjectStore.setState({ currentProject: null }) })

async function reviewFailureReason(code: ReceiptCode, diagnostics: GenerationTransportDiagnostics | undefined, locale: Locale, cancelled = false) {
  const fixture = new ReviewRevisionRuntimeFixture(async channel => {
    if (channel === 'db:draft-get-full') return source
    if (channel === 'db:draft-get-meta') return { ...source, source: 'write' }
    if (channel === 'db:continuity-list-before') return []
    if (channel === 'generation:read-context') return {}
    throw new Error(`unexpected IPC: ${channel}`)
  })
  fixture.receiptFailure = { failureCode: code, ...(diagnostics ? { diagnostics } : {}) }
  const context: WorkflowContext = { runId: 'consumer-action', projectPath, projectSession: session,
    writingLanguage: 'zh-CN', uiLocale: locale, interfaceLocale: shown(locale), writingSkills: {}, data: {}, cancelled: false }
  useFakeModelStream.setState({ generateStream: vi.fn<FakeGenerateStream>(async (_messages, callbacks) => {
    context.cancelled = cancelled
    callbacks.onDone?.('', undefined, 'error')
    return 'synthetic-request'
  }) })
  vi.stubGlobal('window', { aiNovelAPI: { on: vi.fn(() => () => {}), once: vi.fn(), invoke: vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    if (channel === 'fs:check-exists') return false
    if (channel === 'skills:list-user') return []
    return fixture.invoke(channel, ...args)
  }) } })
  useLocaleStore.setState({ interfaceLocale: locale, locale })
  const selected = { draftPath: 'ai-novel://draft/1', draftContent: source.content, chapterNumber: 1,
    sourceDraft: { id: 1, chapterNumber: 1, version: 1, status: 'draft' as const, contentRevision: 1 } }
  fixture.selected = selected
  const command = new ReviewChapterCommand({ ...selected, reviewFocus: '作者指定的审稿重点' }, fixture.wrap(workflowRuntimeDependencies))
  const callbacks = { log: vi.fn(), appendText: vi.fn(), replaceText: vi.fn(), setProgress: vi.fn() }
  const thrown = await command.execute({ step: {}, context, callbacks } as never).then(() => new Error('审稿意外成功'), (error: unknown) => error)
  const runId = await useWorkflowStore.getState().startWorkflow({
    type: 'chapter_creation', title: '第 1 章', projectPath, projectSession: session,
    steps: [{ name: { key: 'chapter.review' }, executor: async () => { throw thrown } }],
  })
  const run = useWorkflowStore.getState().history.find(item => item.id === runId)!
  const reviewed: WorkflowRun = { ...run, uiLocale: locale, steps: run.steps.map(step => ({ ...step, generationActivity: { operation: 'review-chapter', diagnostics } })) }
  return runFailure(reviewed, shown(locale)).presentation.reason
}

describe('审稿运行因模型连接失败时的失败提示', () => {
  it.each(CASES)('%s，%s，%s', async (code, _name, locale, diagnostics, expected) => {
    expect(await reviewFailureReason(code, diagnostics, locale)).toBe(expected)
  })

  it.each(CODES)('作者取消后收据带 %s 时：有诊断按诊断说明，没有诊断按码说明', async code => {
    for (const [diagnostics, expected] of [[BY_DIAGNOSTICS[0][1], BY_DIAGNOSTICS[0][2]['zh-CN']], [undefined, knownAppErrorMessage(shown('zh-CN'), code)]] as const) {
      expect(await reviewFailureReason(code, diagnostics, 'zh-CN', true)).toBe(expected)
    }
  })
})

it('审稿连不上代理时，日文界面也给代理说明，不露码', () => {
  const shownText = failureText(shown('ja-JP'), { note: reviewTransportNote(PROXY_UNREACHABLE)! })
  expect(shownText).toBe(knownAppErrorMessage(shown('ja-JP'), 'PROXY_UNREACHABLE'))
  expect(shownText).not.toMatch(/PROXY_UNREACHABLE|ECONNREFUSED|fetch failed/u)
})
