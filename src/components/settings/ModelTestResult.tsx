import type { ReactNode } from 'react'
import { failureText, resultFailure } from '../../i18n/app-errors'
import type { FailureCode } from '../../shared/failure'
import type { ConnectionTestRequest, ConnectionTestResult } from '../../shared/ipc-channels'
import { useLayoutStore } from '../../stores/layout-store'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { Button } from '../ui/Button'
import { leaveSettings } from './unsaved-settings'

const PROXY_FAILURES: ReadonlySet<string | undefined> = new Set<FailureCode>(['PROXY_UNREACHABLE', 'PROXY_LOGIN_REQUIRED'])

const openProxySettings = () => leaveSettings(() => useLayoutStore.setState({ settingsSection: 'proxy' }))

const revealActions = (actions: HTMLDivElement | null) => actions?.scrollIntoView({ block: 'nearest' })

const BOX = 'text-xs p-2 rounded [overflow-wrap:anywhere]'

export function ModelTestResult({ result, actions }: { result: ConnectionTestResult; actions?: ReactNode }) {
  const text = useLocaleStore(s => s.text)
  if (result.success) {
    return (
      <div data-connection-test="passed" className={`${BOX} bg-green-500/10 text-[var(--ok)] border border-green-500/20`}>
        {result.thinkingOnly
          ? text('已连通。这是思考模型，测试回复被思考占满，写作时不受影响。', 'Connected. This is a reasoning model, and its thinking used up the test reply. Writing is not affected.', '接続できました。これは思考モデルで、テストの応答が思考で埋まりました。執筆には影響しません。')
          : text('连接成功', 'Connection succeeded', '接続に成功しました。')}
      </div>
    )
  }
  const toProxy = result.suggestProxy || PROXY_FAILURES.has(result.failure?.code)
  const reason = failureText(currentInterfaceLocale(), resultFailure(result))
  return (
    <div data-connection-test="failed" className={`${BOX} bg-red-500/10 text-[var(--danger)] border border-red-500/20`}>
      <p role="alert">{reason}</p>
      {result.suggestProxy && (
        <p className="mt-1 text-[var(--ink-2)]">
          {text('用代理软件上网的话，请到「设置 → 网络代理」填写地址。', 'If you use a proxy app, enter its address in Settings > Network proxy.', 'プロキシアプリを使っている場合は、「設定 → ネットワークプロキシ」にアドレスを入力してください。')}
        </p>
      )}
      {result.request && <RequestDetails request={result.request} />}
      {(actions || toProxy) && (
        <div ref={actions ? revealActions : undefined} className="mt-2 flex flex-wrap gap-2">
          {actions}
          {toProxy && <Button variant="secondary" size="sm" onClick={openProxySettings}>{text('设置代理', 'Set up proxy', 'プロキシを設定')}</Button>}
        </div>
      )}
    </div>
  )
}

function RequestDetails({ request: { url, status, body } }: { request: ConnectionTestRequest }) {
  const text = useLocaleStore(s => s.text)
  return (
    <details className="mt-1.5 text-[var(--ink-2)]">
      <summary className="cursor-pointer">
        {status === undefined
          ? text('查看请求地址', 'Show request URL', 'リクエスト先を表示')
          : text('查看请求地址和服务返回', 'Show request URL and response', 'リクエスト先とサービスの応答を表示')}
      </summary>
      <dl className="mt-1.5 space-y-1.5">
        <div>
          <dt>{text('实际请求地址', 'Request URL', '実際のリクエスト先')}</dt>
          <dd className="font-mono text-[var(--ink)]">{url}</dd>
        </div>
        {status !== undefined && (
          <div>
            <dt>{text(`服务返回（HTTP ${status}）`, `Response (HTTP ${status})`, `サービスの応答（HTTP ${status}）`)}</dt>
            <dd tabIndex={0} className={`max-h-32 overflow-auto whitespace-pre-wrap text-[var(--ink)] ${body ? 'font-mono' : ''}`}>
              {body || text('没有内容', 'Empty', '内容なし')}
            </dd>
          </div>
        )}
      </dl>
    </details>
  )
}
