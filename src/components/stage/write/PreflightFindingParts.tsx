import { Fragment } from 'react'
import type { ExemptionScope, PreflightFinding, PreflightStateCheckDetail } from '../../../services/consistency-preflight'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { basisLine } from '../blueprint/basis-line'

export function PreflightFindingSource({ finding, className }: { finding: PreflightFinding; className?: string }) {
  const text = useLocaleStore(s => s.text)
  const place = finding.authorSetting ? text('你的设定', 'Your notes', '作者の設定')
    : finding.sourceChapter > 0
      ? text(`第 ${finding.sourceChapter} 章`, `Chapter ${finding.sourceChapter}`, `第${finding.sourceChapter}章`)
      : text('升级前的设定', 'Pre-upgrade notes', 'アップグレード前の設定')
  return <span className={className}>{text(`依据：${place} · ${finding.evidence}`, `Basis: ${place} · ${finding.evidence}`, `根拠：${place} · ${finding.evidence}`)}</span>
}

export function StateCheckFindingDetail({ detail }: { detail: PreflightStateCheckDetail }) {
  const text = useLocaleStore(s => s.text)
  return (
    <div className="stage-state-check-detail">
      <p className="stage-state-check-issue">{detail.issue}</p>
      <details className="stage-state-check-details">
        <summary>
          {detail.basis.length > 0
            ? text('查看依据与原文', 'View basis & quote', '根拠と原文を見る')
            : text('展开全文', 'Show full text', '全文を表示')}
        </summary>
        {detail.basis.length > 0 && (
          <div className="stage-state-check-basis">
            {detail.basis.map(item => (
              <Fragment key={item.node.eventId}>
                <p>{text('依据：', 'Basis: ', '根拠：')}{basisLine(item.node, text)}</p>
                {item.quote && (
                  <p className="stage-state-check-quote">
                    {text(`原文：「${item.quote}」`, `Quote: “${item.quote}”`, `原文：「${item.quote}」`)}
                  </p>
                )}
              </Fragment>
            ))}
          </div>
        )}
      </details>
    </div>
  )
}

export function PreflightExemptButtons({ busy, onExempt }: { busy: boolean; onExempt: (scope: ExemptionScope) => void }) {
  const text = useLocaleStore(s => s.text)
  return (
    <>
      <Button variant="secondary" size="sm" disabled={busy} onClick={() => onExempt('chapter')}>{text('这是有意安排', 'This is intentional', '意図した設定です')}</Button>
      <Button variant="text" size="sm" disabled={busy} onClick={() => onExempt('book')}>{text('全书都不再提示', 'Never remind me in this book', '作品全体で今後表示しない')}</Button>
    </>
  )
}
