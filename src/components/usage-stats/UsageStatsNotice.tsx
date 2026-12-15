import { useState } from 'react'
import { failureText } from '../../i18n/app-errors'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { InkDialog } from '../stage/InkDialog'
import { Button } from '../ui/Button'
import UsageStatsContents from './UsageStatsContents'
import { PROGRAM_TITLE } from './report-labels'
import { useUsageStats } from './usage-stats-store'

export default function UsageStatsNotice() {
  const text = useLocaleStore(s => s.text)
  const { view, asking, answerLater, choose, choice: { saving, failure } } = useUsageStats()
  const [showContents, setShowContents] = useState(false)

  if (!asking || view.state === 'unavailable') return null

  return (
    <InkDialog
      open
      onOpenChange={open => { if (!open && !saving) answerLater() }}
      keepOnOutsideClick
      title={text(...PROGRAM_TITLE)}
      footer={(
        <div className="usage-stats-choices">
          <Button variant="secondary" disabled={saving} onClick={() => void choose(false)}>{text('不参与', 'Don’t join', '参加しない')}</Button>
          <Button variant="secondary" disabled={saving} onClick={() => void choose(true)}>{text('参与', 'Join', '参加する')}</Button>
        </div>
      )}
    >
      <p className="pi-dialog-text">{text(
        '书童想知道哪些功能常用、哪些很少有人用，好增强常用的，去掉臃肿的。参与后，每周匿名发送一次功能使用情况。',
        'Pagekin would like to know which features are used often and which are rarely used, to improve the popular ones and remove the bloat. If you join, it sends your feature usage anonymously once a week.',
        '書童は、よく使われる機能とあまり使われない機能を知り、よく使われるものを強化し、余分なものを減らしたいと考えています。参加すると、機能の使用状況を週に1回、匿名で送信します。',
      )}</p>
      <p className="pi-dialog-text">{text(
        '不发送写作内容、书名、提示词、文件路径和 API Key。随时可以在设置里退出。',
        'It does not send your writing, book titles, prompts, file paths or API keys. You can leave in Settings at any time.',
        '執筆内容、タイトル、プロンプト、ファイルのパス、APIキーは送信しません。設定からいつでも参加をやめられます。',
      )}</p>
      <div>
        <Button variant="text" size="sm" className="usage-stats-reveal" aria-expanded={showContents} onClick={() => setShowContents(shown => !shown)}>
          {text('查看详细内容', 'View details', '詳しい内容を見る')}
        </Button>
      </div>
      {showContents && <UsageStatsContents view={view} />}
      {failure && <p className="stage-dialog-error" role="alert">{failureText(currentInterfaceLocale(), failure)}</p>}
    </InkDialog>
  )
}
