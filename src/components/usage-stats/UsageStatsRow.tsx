import { useEffect, useState } from 'react'
import { failureText } from '../../i18n/app-errors'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { Button } from '../ui/Button'
import { Check } from '../ui/Check'
import UsageStatsContents from './UsageStatsContents'
import { PROGRAM_TITLE } from './report-labels'
import { useUsageStats } from './usage-stats-store'

export default function UsageStatsRow() {
  const text = useLocaleStore(s => s.text)
  const { view, load, choose, choice: { saving, failure } } = useUsageStats()
  const [showContents, setShowContents] = useState(false)

  useEffect(() => { void load() }, [load])

  if (view.state === 'unavailable') return null
  const title = text(...PROGRAM_TITLE)

  return (
    <div className="stage-set-row">
      <div>
        <p className="stage-set-row-title">{title}</p>
        <p className="stage-set-row-desc">{view.state === 'stopped'
          ? text('软件改进计划已经结束，书童不再记录或发送。', 'The program has ended. Pagekin no longer records or sends anything.', 'プログラムは終了しました。書童は記録も送信も行いません。')
          : text(
            '参与后，每周匿名发送一次功能使用情况，帮我们决定增强什么、去掉什么。不发送写作内容、书名、提示词、文件路径和 API Key。',
            'Once you join, Pagekin sends your feature usage anonymously once a week, to help us decide what to improve and what to remove. It does not send your writing, book titles, prompts, file paths or API keys.',
            '参加すると、機能の使用状況を週に1回、匿名で送信し、何を強化し何を減らすかの判断に役立てます。執筆内容、タイトル、プロンプト、ファイルのパス、APIキーは送信しません。',
          )}</p>
        {failure && <p className="stage-set-error" role="alert">{failureText(currentInterfaceLocale(), failure)}</p>}
      </div>
      <div className="stage-set-row-ctl">
        <Button variant="text" size="sm" aria-expanded={showContents} onClick={() => { void load(); setShowContents(shown => !shown) }}>{text('查看详细内容', 'View details', '詳しい内容を見る')}</Button>
        <Check kind="switch" checked={view.state === 'on'} disabled={saving || view.state === 'stopped'} onChange={enabled => void choose(enabled)}
          label={<span className="stage-visually-hidden">{title}</span>} />
      </div>
      {showContents && <div className="stage-set-row-extra"><UsageStatsContents view={view} /></div>}
    </div>
  )
}
