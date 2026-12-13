import { describe, expect, it, vi } from 'vitest'

import { displayedErrorMessage, errorCodeOf, resultFailure } from '../../../i18n/app-errors'
import { copyLocale, translate } from '../../../i18n/core'
import type { ErrorDisplayLocale } from '../../../i18n/types'
import { shown } from '../../../i18n/__tests__/shown-locale'
import type { Literal } from '../../../shared/failure'
import type { GenerationAttemptReceipt, GenerationOutcome, GenerationSession } from '../../generation/generation-harness'
import type { WorkflowContext } from '../../../stores/workflow-store'
import { keepReceiptFailuresOnCancel } from '../commands/base-command'
import { workflowMainProcessError } from '../workflow-project-session'
import { unwrapKnowledgeValue } from '../../knowledge-service'
import { useLocaleStore } from '../../../stores/locale-store'

function expectedWorkflowError(interfaceLocale: ErrorDisplayLocale, error: unknown, zhCNSummary: string, enUSSummary: string, jaJPSummary: string): Error {
  const english = copyLocale(interfaceLocale) === 'en-US'
  const summary = interfaceLocale === 'ja-JP' ? jaJPSummary : english ? enUSSummary : zhCNSummary
  const code = errorCodeOf(error)
  const reason = displayedErrorMessage(interfaceLocale, error)
  const failure = new Error(`${summary}${interfaceLocale === 'ja-JP' ? '' : english ? ' ' : '：'}${reason}`)
  return code ? Object.assign(failure, { code }) : failure
}

const LOCALES = ['zh-CN', 'en-US', 'ja-JP'] as const
const MAIN_PROCESS_REASONS = [
  undefined, '', '  ', 'PROJECT_NOT_OPEN', 'LEGACY_VECTOR_MIGRATION_BLOCKED', 'ProjectSessionStaleError: PROJECT_SESSION_STALE',
  "Error invoking remote method 'kb:clear': Error: PROJECT_NOT_OPEN", 'WORKFLOW_UNREGISTERED_TEST_CODE',
  'PortableProjectArchiveError: PORTABLE_ARCHIVE_INVALID', 'Error: 项目数据库未打开', 'connect ECONNREFUSED 127.0.0.1:7890',
  '定稿事务未提交', 'Error: 定稿事务未提交', 'The finalization transaction was not committed.',
]

const checkWorkflowError = <Z extends string, E extends string, J extends string>(zh: Literal<Z>, en: Literal<E>, ja: Literal<J>, reasons: readonly (string | undefined)[]) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  for (const locale of LOCALES) {
    for (const reason of reasons) {
      const failure = resultFailure({ error: reason })
      const expected = expectedWorkflowError(shown(locale), failure ? reason : undefined, zh, en, ja)
      const migrated = workflowMainProcessError(shown(locale), failure, zh, en, ja)
      expect({ message: migrated.message, code: migrated.code }, `${locale} ${String(reason)}`)
        .toEqual({ message: expected.message, code: (expected as { code?: string }).code })
    }
  }
}

describe('三条已证伪路径的产生点（#844）', () => {
  it('workflowMainProcessError 保留错误码，按界面语言显示说明', () => {
    checkWorkflowError('定稿事务未提交', 'The finalization transaction was not committed.', '定稿を確定できませんでした。', MAIN_PROCESS_REASONS)
  })

  it('知识库操作失败的 toast 按界面语言显示概述和原因', () => {
    const results: Array<{ error?: string; errorCode?: string }> = [
      { error: 'EMBEDDING_SPACE_REGISTRY_INVALID' },
      { errorCode: 'LEGACY_VECTOR_MIGRATION_BLOCKED', error: '旧版知识库数据需要先修复后才能继续。请修正项目中的 vectors.json，然后重试。' },
      { error: 'EMBEDDING_SPACE_VERIFY_FAILED' },
      { error: '知识库写入失败：磁盘已满' },
      {},
    ]
    const reasons = results.map(result => result.errorCode ?? result.error)
    for (const [zh, en, ja] of [
      ['重建检索失败', 'Could not rebuild search.', '検索を再構築できませんでした。'],
      ['保存失败', 'Save failed.', '保存できませんでした。'],
      ['更新检索失败', 'Could not update search.', '検索を更新できませんでした。'],
      ['清空知识库失败', 'Could not clear the knowledge base.', 'ナレッジベースを消去できませんでした。'],
    ] as const) checkWorkflowError(zh, en, ja, reasons)
  })

  it('作者取消后带收据失败码的结果仍抛出带原码的失败', async () => {
    const codes = ['GENERATION_PROVIDER_FAILED', 'NETWORK_ERROR', 'ROOT_BUDGET_EXHAUSTED', 'GENERATION_STORAGE_FAILED', 'GENERATION_CONTEXT_LENGTH_EXCEEDED'] as const
    const contexts = [
      { uiLocale: 'zh-CN', interfaceLocale: 'zh-CN', fallback: 'AI 未正常完成生成，结果未被保存。' },
      { uiLocale: 'en-US', interfaceLocale: 'en-US', fallback: 'AI generation did not complete normally, so the result was not saved.' },
      { uiLocale: 'en-US', interfaceLocale: 'ja-JP', fallback: 'AI の生成が正常に完了しなかったため、結果を保存しませんでした。' },
    ] as const
    for (const { uiLocale, interfaceLocale, fallback } of contexts) {
      for (const failureCode of codes) {
        const outcome = { status: 'incomplete', content: '写到一半', finishReason: 'error', receipt: { failureCode } as GenerationAttemptReceipt } as GenerationOutcome
        const session: GenerationSession = { complete: async () => outcome }
        const context = { cancelled: true, uiLocale, interfaceLocale: shown(interfaceLocale) } as WorkflowContext
        const thrown = await keepReceiptFailuresOnCancel(session, context).complete({} as never).then(() => new Error('did not throw'), (error: unknown) => error as Error) as Error & { code?: unknown }
        const expected = failureCode === 'NETWORK_ERROR' ? translate(shown(interfaceLocale), 'error.generationNetworkFailed') : fallback
        expect({ message: thrown.message, code: thrown.code }, `${interfaceLocale} ${failureCode}`).toEqual({ message: expected, code: failureCode })
      }
    }
  })

  it('作者取消后带收据失败码的失败，按码显示的文案与 master 逐字相同', async () => {
    const MASTER = {
      'zh-CN': {
        GENERATION_PROVIDER_FAILED: 'AI 模型出错了，请到「设置 → AI 模型」测试连接。',
        NETWORK_ERROR: 'AI 模型连接失败，请检查网络或「设置 → 网络代理」。',
        ROOT_BUDGET_EXHAUSTED: '这项生成已停止、暂停或用完了额度，不能再向模型发请求。需要时请重新生成。',
        GENERATION_STORAGE_FAILED: '生成内容写入本地存储失败。请检查磁盘空间和作品文件夹的写入权限后重试。',
        GENERATION_CONTEXT_LENGTH_EXCEEDED: '内容太长，到「设置 → AI 模型」换模型或调低最大输出。',
      },
      'en-US': {
        GENERATION_PROVIDER_FAILED: 'The AI model failed. Test its connection in Settings > AI models.',
        NETWORK_ERROR: 'The connection to the AI model failed. Check your network or Settings > Network proxy.',
        ROOT_BUDGET_EXHAUSTED: 'This generation was stopped, paused, or used up its allowance, so it cannot send more requests to the model. Generate again if you need to.',
        GENERATION_STORAGE_FAILED: 'The generated text could not be written to local storage. Check free disk space and write access to the book folder, then try again.',
        GENERATION_CONTEXT_LENGTH_EXCEEDED: 'The text is too long. In Settings > AI models, switch models or lower the maximum output.',
      },
    } as const
    const diagnostics = [undefined, { startedAt: 1, elapsedMs: 1, firstResponseMs: 1, lastResponseMs: 1, lastOutputMs: 1, visibleEvents: 1, reasoningEvents: 0, phase: 'stream', endReason: 'failed' }] as const
    const diagnosticsShownByCode = (code: string) => code === 'NETWORK_ERROR' ? [undefined] : diagnostics
    for (const locale of ['zh-CN', 'en-US'] as const) {
      for (const [failureCode, expected] of Object.entries(MASTER[locale])) {
        for (const diagnostic of diagnosticsShownByCode(failureCode)) {
          const receipt = { failureCode, ...(diagnostic ? { diagnostics: diagnostic } : {}) } as GenerationAttemptReceipt
          const session: GenerationSession = { complete: async () => ({ status: 'incomplete', content: '', finishReason: 'error', receipt }) as GenerationOutcome }
          const context = { cancelled: true, uiLocale: locale, interfaceLocale: shown(locale) } as WorkflowContext
          const thrown = await keepReceiptFailuresOnCancel(session, context).complete({} as never).then(() => new Error('did not throw'), (error: unknown) => error as Error)
          expect(displayedErrorMessage(shown(locale), thrown), `${locale} ${failureCode} ${diagnostic ? 'stream' : 'none'}`).toBe(expected)
        }
      }
    }
  })
})

it('知识库服务失败只带码，旧 error 字段的句子不再进说明', () => {
  useLocaleStore.setState({ interfaceLocale: 'en-US', locale: 'en-US' })
  for (const error of [undefined, '', '请先打开项目。']) {
    const thrown = (() => { try { return unwrapKnowledgeValue({ success: false, errorCode: 'PROJECT_NOT_OPEN', error }) } catch (caught) { return caught as Error & { code?: unknown } } })() as Error & { code?: unknown }
    expect({ message: thrown.message, code: thrown.code }, String(error)).toEqual({ message: translate(shown('en-US'), 'error.projectNotOpen'), code: 'PROJECT_NOT_OPEN' })
  }
})
