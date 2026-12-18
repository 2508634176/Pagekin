import { Fragment } from 'react'
import { RotateCcw, ShieldAlert } from 'lucide-react'
import type { ConsistencyPreflightResult, ExemptionScope, PreflightFinding } from '../../../services/consistency-preflight'
import type { ConsistencyExemption } from '../../../shared/consistency-preflight'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { basisLine } from '../blueprint/basis-line'
import { PreflightExemptButtons, PreflightFindingSource } from './PreflightFindingParts'

interface WritePreflightProps {
  preflight: ConsistencyPreflightResult
  busy: boolean
  onIgnoreOnce: () => void
  onRerun: () => void
  onExempt: (finding: PreflightFinding, scope: ExemptionScope) => void
  onRevoke: (exemption: ConsistencyExemption) => void
}

export default function WritePreflight({ preflight, busy, onIgnoreOnce, onRerun, onExempt, onRevoke }: WritePreflightProps) {
  const text = useLocaleStore(s => s.text)
  const { findings } = preflight
  const saved = preflight.exemptions.filter(exemption => !exemption.revoked)

  return (
    <section className="stage-preflight" aria-label={text('一致性预检', 'Consistency preflight', '一貫性の事前チェック')}>
      {findings.length > 0 && (
        <p className="stage-preflight-head">
          <ShieldAlert size={14} aria-hidden />
          {text(`一致性预检 · ${findings.length} 条线索提醒`, `Consistency preflight · ${findings.length} continuity ${findings.length === 1 ? 'finding' : 'findings'}`, `一貫性の事前チェック · 確認事項${findings.length}件`)}
        </p>
      )}
      {findings.length > 0 && (
        <p className="stage-preflight-note">{text('这些是证据提示，不会阻止创作，也不会自动改写内容。', 'These are evidence prompts. They never block writing or edit content automatically.', '根拠を示す注意点です。執筆を中断したり、内容を自動で書き換えたりすることはありません。')}</p>
      )}
      {findings.length > 0 && preflight.statesUnread && (
        <p className="stage-preflight-note">{text('人物状态没读到，这次没查完。', 'Character states could not be read, so this check is incomplete.', '人物の状態を読み込めず、確認は完了していません。')}</p>
      )}
      {findings.map(finding => {
        const stateCheck = finding.stateCheck
        return (
          <div key={`${finding.stableFactKey}:${finding.chapterNumber}`} className={stateCheck ? 'stage-preflight-item stage-preflight-state-item' : 'stage-preflight-item'}>
            <p className={stateCheck ? 'stage-preflight-state-title' : undefined}>{text(finding.issue.zhCN, finding.issue.enUS, finding.issue.jaJP ?? finding.issue.enUS)}</p>
            {stateCheck ? (
              <>
                <p className="stage-preflight-state-issue">{stateCheck.issue}</p>
                {stateCheck.basis.length > 0 && (
                  <details className="stage-preflight-details">
                    <summary>{text('查看依据与原文', 'View basis & quote', '根拠と原文を見る')}</summary>
                    <div className="stage-preflight-basis">
                      {stateCheck.basis.map(item => (
                        <Fragment key={item.node.eventId}>
                          <p className="stage-preflight-source">{text('依据：', 'Basis: ', '根拠：')}{basisLine(item.node, text)}</p>
                          {item.quote && <p className="stage-preflight-quote">{text(`原文：「${item.quote}」`, `Quote: “${item.quote}”`, `原文：「${item.quote}」`)}</p>}
                        </Fragment>
                      ))}
                    </div>
                  </details>
                )}
              </>
            ) : (
              <>
                <p><PreflightFindingSource finding={finding} className="stage-preflight-source" /></p>
                <p>{text(finding.suggestion.zhCN, finding.suggestion.enUS, finding.suggestion.jaJP ?? finding.suggestion.enUS)}</p>
              </>
            )}
            <div className="stage-preflight-save">
              <PreflightExemptButtons busy={busy} onExempt={scope => onExempt(finding, scope)} />
            </div>
          </div>
        )
      })}
      {findings.length > 0 && (
        <div className="stage-preflight-actions">
          <Button variant="text" size="sm" disabled={busy} onClick={onIgnoreOnce}>{text('仅本次忽略', 'Ignore this time', '今回のみ無視')}</Button>
          <Button variant="text" size="sm" disabled={busy} onClick={onRerun}>{text('改蓝图后重检', 'Recheck after editing', 'ブループリントを編集して再チェック')}</Button>
        </div>
      )}
      {saved.length > 0 && (
        <details className="stage-preflight-saved">
          <summary>{text(`已保存安排（${saved.length}）`, `Saved arrangements (${saved.length})`, `保存済みの設定（${saved.length}件）`)}</summary>
          {saved.map(exemption => (
            <div key={`${exemption.stableFactKey}:${exemption.chapterNumber}`} className="stage-preflight-exemption">
              <span>
                {exemption.chapterNumber === null ? text('全书', 'Whole book', '作品全体') : text(`第 ${exemption.chapterNumber} 章`, `Chapter ${exemption.chapterNumber}`, `第${exemption.chapterNumber}章`)}
                {' · '}{exemption.reason}
              </span>
              <Button variant="text" size="sm" disabled={busy} onClick={() => onRevoke(exemption)}>
                <RotateCcw size={13} aria-hidden />{text('撤销', 'Revoke', '取り消す')}
              </Button>
            </div>
          ))}
        </details>
      )}
    </section>
  )
}
