import type { UsageReport } from '../../shared/usage-report'
import type { UsageStatsView } from '../../shared/usage-stats'
import { useLocaleStore } from '../../stores/locale-store'
import { useOpenLink } from '../star-prompt/use-open-link'
import { CONNECTION_FAILURE_LABELS, ENVELOPE_LABELS, FIELD_LABELS, NEWCOMER_STEP_LABELS, REPORT_TITLES } from './report-labels'

type Labels = Readonly<Record<string, readonly [string, string, string]>>
type AvailableView = Exclude<UsageStatsView, { state: 'unavailable' }>

function ReportRows({ values, labels }: { values: Readonly<Record<string, unknown>>; labels: Labels }) {
  const text = useLocaleStore(s => s.text)
  return Object.entries(values).map(([name, value]) => (
    <div key={name} className="usage-stats-field">
      <dt>{text(...labels[name]!)}</dt>
      <dd><code>{`${JSON.stringify(name)}: ${JSON.stringify(value)}`}</code></dd>
    </div>
  ))
}

function Report({ report: { fields, ...envelope } }: { report: UsageReport }) {
  const text = useLocaleStore(s => s.text)
  return (
    <section className="usage-stats-report">
      <h3>{text(...REPORT_TITLES[envelope.kind])}</h3>
      <dl>
        <ReportRows values={envelope} labels={ENVELOPE_LABELS} />
        <ReportRows values={fields} labels={FIELD_LABELS} />
      </dl>
    </section>
  )
}

const NEWCOMER_REPORTS = [
  { title: REPORT_TITLES.newcomer_step, field: FIELD_LABELS.step, options: NEWCOMER_STEP_LABELS },
  { title: REPORT_TITLES.first_connection_failure, field: FIELD_LABELS.failure, options: CONNECTION_FAILURE_LABELS },
]

function NewcomerReports() {
  const text = useLocaleStore(s => s.text)
  return (
    <>
      <p className="usage-stats-heading">{text('新用户另发的内容（附随机号、书童版本和系统）', 'Also sent for new users, with a random number, the Pagekin version and the system', '新規ユーザーの場合に追加で送る内容（乱数、書童のバージョン、OSを含む）')}</p>
      {NEWCOMER_REPORTS.map(({ title, field, options }) => (
        <section key={title[0]} className="usage-stats-report usage-stats-newcomer">
          <h3>{text(...title)}</h3>
          <p>{text(...field)}{text('：', ': ', '：')}{Object.values(options).map(option => text(...option)).join(text('、', ', ', '、'))}</p>
        </section>
      ))}
    </>
  )
}

function SourceLink() {
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const { failed, open } = useOpenLink('official-homepage:open', () => undefined)
  const link = <button type="button" className="usage-stats-link" onClick={open}>GitHub</button>
  return (
    <>
      <p>{text('源码公开在 ', 'The source code is public on ', 'ソースコードは')}{link}{text('，可以自己核对。', ', so you can check this yourself.', 'で公開しています。ご自身で確認できます。')}</p>
      {failed && <p className="stage-set-error" role="alert">{t('error.officialHomepageOpenFailed')}</p>}
    </>
  )
}

export default function UsageStatsContents({ view }: { view: AvailableView }) {
  const text = useLocaleStore(s => s.text)
  const time = (value: string) => new Date(value).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <div className="usage-stats-contents">
      {view.state !== 'stopped' && <p>{text(
        '除了功能用没用过，还有书童版本、系统、章数区间等少量概况。新用户另发首次配置和写作的进度、首次连接失败的类别、首次测通生成模型，各最多一次。每一项都列在下面。',
        'Besides whether each feature was used, a few general facts are sent, such as the Pagekin version, your system and a chapter-count range. For new users, progress through setup and first writing, the kind of first connection failure and the first successful generation model test are also sent, each at most once. Every item is listed below.',
        '各機能を使ったかどうかのほか、書童のバージョン、OS、章数の範囲などの概要を少し送ります。新規ユーザーの場合は、最初の設定と執筆の進み具合、最初の接続失敗の種類、生成モデルの接続テストに初めて成功したことも、それぞれ最大1回送ります。すべての項目を下に示します。',
      )}</p>}
      <p>{text(
        '不带设备编号。书童的接收程序不读取也不保存 IP。接收服务 Cloudflare 在境外，会自己保留约 30 天含 IP 的连接记录。',
        'No device ID is sent. Pagekin’s receiver does not read or store IP addresses. The receiving service, Cloudflare, is outside mainland China and keeps its own connection records, including IP addresses, for about 30 days.',
        '端末の番号は送りません。書童の受信プログラムはIPアドレスを読み取らず、保存もしません。受信に使うCloudflareは中国本土の外にあり、IPアドレスを含む接続記録を独自に約30日間保持します。',
      )}</p>
      {view.state !== 'stopped' && <p>{text(
        '退出后立刻删除本机记录。',
        'When you leave, the records on this computer are deleted right away.',
        '参加をやめると、このパソコンの記録はすぐに削除されます。',
      )}</p>}
      <SourceLink />
      {view.lastSentAt && <p>{text(`上次发送：${time(view.lastSentAt)}`, `Last sent: ${time(view.lastSentAt)}`, `前回の送信：${time(view.lastSentAt)}`)}</p>}
      {view.upcoming.length > 0 && (
        <>
          <p className="usage-stats-heading">{view.state === 'on'
            ? text('下一次要发的原文（这一周还没过完）', 'Exactly what will be sent next (this week is not over yet)', '次に送る内容（今週はまだ途中です）')
            : text('发送内容示例（参与后按实际使用情况填写）', 'Example of what is sent (filled in from your actual use after you join)', '送信内容の例（参加後は実際の使用状況が入ります）')}</p>
          {view.upcoming.map(report => <Report key={report.id} report={report} />)}
        </>
      )}
      {view.state !== 'stopped' && <NewcomerReports />}
      {view.sentNewcomerReports.length > 0 && (
        <>
          <p className="usage-stats-heading">{text('已经发过的新用户进度', 'New user progress already sent', '送信済みの新規ユーザーの進み具合')}</p>
          {view.sentNewcomerReports.map(({ fields, sentAt }) => (
            <section key={JSON.stringify(fields)} className="usage-stats-report">
              <h3>{time(sentAt)}</h3>
              <dl><ReportRows values={fields} labels={FIELD_LABELS} /></dl>
            </section>
          ))}
        </>
      )}
    </div>
  )
}
