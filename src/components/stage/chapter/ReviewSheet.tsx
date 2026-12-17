import { useState } from 'react'
import { CircleCheck, CircleHelp, Info, LocateFixed, Plus, RotateCcw, TriangleAlert } from 'lucide-react'
import type { useReviewChecklist, EditableReviewItem } from '../../editor/review-checklist'
import { includedCount, itemFinding, normalizeSeverity, severityCopy, shownFindingStatus } from '../../editor/review-checklist'
import { pluralEn } from '../../../shared/plural-en'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { Check } from '../../ui/Check'
import { Notice } from '../../ui/Notice'
import { Sheet } from '../../ui/Sheet'
import { StatGrid } from '../../ui/StatGrid'
import { toast } from '../../ui/Toast'
import type { ProseLocator } from '../../editor/CodeMirrorEditor'
import { splitQuote, type QuoteLine } from '../../editor/quote-lines'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { followUpRetryable, followUpStateCopy, useFollowUpFailureReason, useFollowUpState } from './use-follow-up-state'

type Checklist = ReturnType<typeof useReviewChecklist>
export type LocateQuote = ProseLocator['locate']

function FindingStatus({ item, checklist }: { item: EditableReviewItem; checklist: Checklist }) {
  const text = useLocaleStore(s => s.text)
  const shown = shownFindingStatus(item, itemFinding(item, checklist.cycle))
  const status = shown === 'author-waived' || checklist.cycle?.recheckDisposition === 'completed' ? shown : undefined
  const label = status === 'resolved' ? text('复验：已解决', 'Recheck: resolved', '再検証：解決済み')
    : status === 'unresolved' ? text('复验：未解决', 'Recheck: unresolved', '再検証：未解決')
      : status === 'unknown' ? text('复验：待核实', 'Recheck: unknown', '再検証：要確認')
        : status === 'author-waived' ? text('作者选择不修改', 'Author chose not to revise', '作者が修正しないと選択')
          : status === 'unverified' ? text('复验：未验证', 'Recheck: unverified', '再検証：未検証')
            : null
  return label ? <span className="stage-ch-issue-status" data-status={status}>{label}</span> : null
}

function VerdictBadge({ verdict }: { verdict: EditableReviewItem['verdict'] }) {
  const text = useLocaleStore(s => s.text)
  if (verdict === 'fixed') return <span className="stage-ch-verdict" data-verdict="fixed"><CircleCheck size={12} aria-hidden />{text('已改好', 'Fixed', '直った')}</span>
  if (verdict === 'open') return <span className="stage-ch-verdict" data-verdict="open"><TriangleAlert size={12} aria-hidden />{text('没改好', 'Not fixed', '直っていない')}</span>
  if (verdict === 'unsure') return <span className="stage-ch-verdict" data-verdict="unsure"><CircleHelp size={12} aria-hidden />{text('说不准', 'Unclear', '判断できない')}</span>
  return null
}

const judged = (item: EditableReviewItem) => item.follows !== undefined && item.verdict !== undefined && item.verdict !== 'skipped'

const quotesPreviousChapter = (item: EditableReviewItem) => item.severity === 'pass' && item.sourceChapter !== undefined && !item.stableFactKey

function IssueQuote({ quote, fromElsewhere, onLocate, label }: { quote: string; fromElsewhere: boolean; onLocate: LocateQuote | undefined; label?: string }) {
  const text = useLocaleStore(s => s.text)
  const { passage, lines } = splitQuote(quote)
  const jump = onLocate && ((line: QuoteLine) => {
    if (onLocate(passage, line)) return
    toast.info(fromElsewhere
      ? text('本章正文里没有这句，可能出自前文或设定。', 'This sentence is not in this chapter. It may come from an earlier chapter or your settings.', 'この章の本文にこの文はありません。前の章か設定から引用された可能性があります。')
      : text('正文里没找到这句，可能已经改过。', 'This sentence is not in the text. It may have been edited.', '本文にこの文が見つかりません。すでに変更された可能性があります。'))
  })
  return (
    <q className="stage-ch-issue-quote">
      {label && <span className="stage-ch-issue-quote-label">{label}</span>}
      {jump
        ? lines.map(line => (
          <button key={line.start} type="button" className="pi-focusable stage-ch-issue-jump" title={text('跳到正文这一句', 'Go to this sentence', '本文のこの文へ移動')} onClick={() => jump(line)}>
            <span>{line.text.trim()}</span><LocateFixed size={12} aria-hidden />
          </button>
        ))
        : quote}
    </q>
  )
}

function IssueCard({ item, checklist, onLocateQuote, onEdit }: {
  item: EditableReviewItem
  checklist: Checklist
  onLocateQuote: LocateQuote | undefined
  onEdit: (patch: Partial<EditableReviewItem>) => void
}) {
  const text = useLocaleStore(s => s.text)
  const [editing, setEditing] = useState(item.origin === 'author')
  const copy = severityCopy(item.severity, text)
  const isPass = item.severity === 'pass'
  const readOnly = isPass || checklist.cycle?.restoredHistory === true
  const showFields = editing && !readOnly
  const finding = itemFinding(item, checklist.cycle)
  const canWaive = item.origin === 'ai' && Boolean(item.findingId ?? finding?.findingId) && finding?.status !== 'resolved'
  const markable = judged(item) && (item.verdict === 'fixed' || item.verdict === 'unsure') && !checklist.cycle?.restoredHistory
  const markOpen = <Button variant="text" size="sm" onClick={() => checklist.markOpen(item.id)}>{text('标为没改好', 'Mark as not fixed', '直っていないにする')}</Button>
  const tag = quotesPreviousChapter(item) || item.verdict === 'fixed' ? item.category : `${copy.label} · ${item.category}`
  const body = (
    <span className="stage-ch-issue-body">
      <span className="stage-ch-issue-tag" data-severity={quotesPreviousChapter(item) ? undefined : item.severity}>{tag}</span>
      {!showFields && <span className="stage-ch-issue-text">{item.description || text('（未填写）', '(empty)', '（未記入）')}</span>}
      {item.sourceChapter && <span className="stage-ch-issue-meta">{text(`来源：第${item.sourceChapter}章`, `Source: Chapter ${item.sourceChapter}`, `出典：第${item.sourceChapter}章`)}</span>}
      {judged(item) ? <VerdictBadge verdict={item.verdict} /> : !checklist.followUp && <FindingStatus item={item} checklist={checklist} />}
    </span>
  )
  return (
    <div className="stage-ch-issue" data-on={!readOnly && item.decision === 'apply'} data-severity={item.severity}>
      {isPass || readOnly && !checklist.confirmed
        ? <div className="stage-ch-issue-pass">{body}</div>
        : <Check checked={item.decision === 'apply'} disabled={readOnly} onChange={checked => onEdit({ decision: checked ? 'apply' : 'ignore' })} label={body} />}
      {!showFields && item.quote && <IssueQuote quote={item.quote} fromElsewhere={Boolean(item.stableFactKey) || quotesPreviousChapter(item)} onLocate={onLocateQuote}
        label={item.verdict === 'fixed' ? text('改后', 'Now reads', '修正後') : undefined} />}
      {!showFields && item.verdict === 'unsure' && <p className="stage-ch-issue-meta stage-ch-issue-aside">{text('没找到能证明改好的句子，请自己看一眼。', 'No sentence shows this is fixed. Please check it yourself.', '直ったと示す文が見つかりません。ご自身で確認してください。')}</p>}
      {!showFields && item.verdict === 'fixed' && !item.quote && <p className="stage-ch-issue-meta stage-ch-issue-aside">{text('相关内容已删去。', 'The passage was removed.', '該当する箇所は削除されました。')}</p>}
      {readOnly && markable && <div className="stage-ch-issue-actions"><span className="stage-ch-issue-hint" />{markOpen}</div>}
      {showFields && (
        <div className="stage-ch-issue-fields">
          <div className="stage-ch-issue-row">
            <input className="pi-input" aria-label={text('问题分类', 'Issue category', '問題の分類')} value={item.category} onChange={event => onEdit({ category: event.target.value })} />
            <select
              className="pi-input"
              aria-label={text('严重程度', 'Severity', '深刻度')}
              value={item.severity}
              onChange={event => {
                const severity = normalizeSeverity(event.target.value)
                onEdit({ severity, ...(severity === 'unknown' ? { decision: 'ignore' } : {}) })
              }}
            >
              <option value="error">{text('严重问题', 'Critical issue', '重大な問題')}</option>
              <option value="warning">{text('改进建议', 'Improvement', '改善案')}</option>
              <option value="unknown">{text('待核实', 'Needs verification', '要確認')}</option>
            </select>
          </div>
          <textarea
            className="pi-input stage-ch-textarea"
            aria-label={text('审稿问题', 'Review issue', 'レビューの指摘')}
            aria-invalid={item.origin === 'author' && !item.description.trim() || undefined}
            rows={3}
            value={item.description}
            placeholder={item.origin === 'author' ? text('写下要在这次修稿里解决的问题', 'Describe what this revision should fix', '今回の改稿で解決したい問題を記入してください。') : undefined}
            onChange={event => onEdit({ description: event.target.value })}
          />
          <input
            className="pi-input"
            aria-label={text('相关原文（可选）', 'Related text (optional)', '関連する原文（任意）')}
            placeholder={text('相关原文（可选）', 'Related text (optional)', '関連する原文（任意）')}
            value={item.quote ?? ''}
            onChange={event => onEdit({ quote: event.target.value })}
          />
        </div>
      )}
      {!readOnly && (
        <div className="stage-ch-issue-actions">
          <span className="stage-ch-issue-hint">{item.verdict === 'unsure' ? null : copy.actionLabel}</span>
          {markable && markOpen}
          {item.origin === 'ai' && (
            <Button variant="text" size="sm" onClick={() => setEditing(value => !value)}>{editing ? text('收起', 'Done', '折りたたむ') : text('编辑', 'Edit', '編集')}</Button>
          )}
          {canWaive && (
            <Button variant="text" size="sm" onClick={() => onEdit({ decision: item.decision === 'waive' ? 'ignore' : 'waive' })}>
              {item.decision === 'waive' ? text('重新选择', 'Choose again', '選び直す') : text('不修改此项', 'Do not revise this item', 'この項目は修正しない')}
            </Button>
          )}
          {item.origin === 'author' && (
            <Button variant="text" size="sm" onClick={() => checklist.removeItem(item.id)}>{text('移除', 'Remove', '削除')}</Button>
          )}
        </div>
      )}
    </div>
  )
}

export default function ReviewSheet({ checklist, subtitle, reportText, onLocateQuote, onClose }: {
  checklist: Checklist
  subtitle: string
  reportText: string
  onLocateQuote: LocateQuote | undefined
  onClose: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const { items, cycle, followUp } = checklist
  const followUpState = useFollowUpState(cycle)
  const failureReason = useFollowUpFailureReason(cycle, useLocaleStore(activeInterfaceLocale))
  const readOnly = cycle?.restoredHistory === true
  const actionable = items.filter(item => item.severity !== 'pass')
  const verdictOrder = { open: 0, unsure: 1, fixed: 2, skipped: 3 } as const
  const asked = followUp ? items.filter(judged).sort((a, b) => verdictOrder[a.verdict!] - verdictOrder[b.verdict!]) : []
  const fixed = asked.filter(item => item.verdict === 'fixed')
  const fresh = followUp ? items.filter(item => item.change !== undefined && !item.follows) : []
  const skipped = followUp ? items.filter(item => item.verdict === 'skipped') : []
  const rest = items.filter(item => !asked.includes(item) && !fresh.includes(item) && !skipped.includes(item))
  const restActionable = rest.filter(item => item.severity !== 'pass')
  const fromPreviousChapter = rest.filter(quotesPreviousChapter)
  const passedItems = rest.filter(item => item.severity === 'pass' && !quotesPreviousChapter(item))
  const count = (severity: EditableReviewItem['severity']) => items.filter(item => item.severity === severity).length
  const tally = (verdict: EditableReviewItem['verdict']) => asked.filter(item => item.verdict === verdict).length
  const edit = (item: EditableReviewItem, patch: Partial<EditableReviewItem>) => {
    checklist.updateItem(item.id, patch)
    checklist.setEditingChecklist(true)
  }
  const card = (item: EditableReviewItem) => <IssueCard key={item.id} item={item} checklist={checklist} onLocateQuote={onLocateQuote} onEdit={patch => edit(item, patch)} />

  return (
    <Sheet
      open
      title={followUp ? text('复查结果', 'Follow-up review', '再確認の結果') : text('审稿报告', 'Review report', 'レビューレポート')}
      subtitle={subtitle}
      closeLabel={text('关闭审稿报告', 'Close review report', 'レビューレポートを閉じる')}
      onClose={onClose}
      footer={readOnly ? undefined : (
        <div className="stage-ch-sheet-foot">
          <span>{text('勾选的意见会用于修稿', 'Checked notes are used for the revision', '選択した指摘を改稿に使います。')}</span>
          <span className="stage-ch-sheet-count">{includedCount(items)} / {actionable.length}</span>
        </div>
      )}
    >
      <StatGrid
        label={text('审稿统计', 'Review summary', 'レビューの集計')}
        items={[
          { id: 'error', label: text('严重', 'Critical', '重大'), value: count('error') },
          { id: 'warning', label: text('建议', 'Suggestions', '提案'), value: count('warning') },
          { id: 'unknown', label: text('待核实', 'To verify', '要確認'), value: count('unknown') },
        ]}
      />
      {followUp
        ? <p className="stage-ch-sheet-summary">{text(`上次勾选 ${asked.length} 条：已改好 ${tally('fixed')}，没改好 ${tally('open')}，说不准 ${tally('unsure')}`,
          `Of ${asked.length} selected last time: ${tally('fixed')} fixed, ${tally('open')} not fixed, ${tally('unsure')} unclear`,
          `前回選んだ${asked.length}件：直った${tally('fixed')}、直っていない${tally('open')}、判断できない${tally('unsure')}`)}</p>
        : checklist.summary && <p className="stage-ch-sheet-summary">{checklist.summary}</p>}
      {!followUp && checklist.goalReview && (
        <p className="stage-ch-sheet-note">
          {checklist.goalReview.coverage === 'complete'
            ? text('本章目标已逐项检查；覆盖完整不代表全部完成。', 'Chapter goals checked individually; full coverage does not mean all goals are completed.', 'この章の目標を一つずつ確認しました。すべての目標を達成したかは各項目で確認してください。')
            : checklist.goalReview.coverage === 'not_configured'
              ? text('本章未配置可检查的目标，未进行目标验收。', 'No chapter goals are configured; goal acceptance was not performed.', 'この章には確認できる目標が設定されていないため、達成状況は確認していません。')
              : text('本章目标检查不完整，尚有待核实项。', 'Chapter goal review is incomplete and needs verification.', 'この章の目標のチェックは未完了で、確認が必要な項目が残っています。')}
        </p>
      )}
      {followUpState === 'running' && <p className="stage-ch-sheet-note" role="status">{followUpStateCopy(followUpState, text)}</p>}
      {followUpState && followUpState !== 'running' && (
        <Notice
          tone={followUpState === 'unchanged' || followUpState === 'unavailable' ? 'info' : 'warn'}
          title={followUpStateCopy(followUpState, text)}
          actions={followUpRetryable(followUpState) && (
            <>
              {followUpState === 'auth' && <Button variant="text" size="sm" onClick={() => navigate({ kind: 'settings', section: 'llm' })}>{text('去设置', 'Open Settings', '設定を開く')}</Button>}
              <Button variant="secondary" size="sm" disabled={checklist.rechecking} onClick={() => void checklist.retryFollowUp()}>
                <RotateCcw size={13} aria-hidden />{text('重新复查', 'Retry follow-up review', 'もう一度再確認')}
              </Button>
            </>
          )}
        >{followUpState === 'failed' && failureReason}</Notice>
      )}
      {checklist.recheckMessage && (
        <p role={checklist.recheckMessage.kind === 'error' ? 'alert' : 'status'} className="stage-ch-sheet-message" data-tone={checklist.recheckMessage.kind}>
          {checklist.recheckMessage.text}
        </p>
      )}
      {followUp && asked.length > 0 && (
        <section className="stage-ch-followup" aria-label={text('上次勾选的意见', 'Notes you selected last time', '前回選んだ指摘')}>
          <h3 className="stage-ch-followup-head">{text('上次勾选的意见', 'Notes you selected last time', '前回選んだ指摘')}</h3>
          <div className="stage-ch-issues">{asked.filter(item => item.verdict !== 'fixed' || item === fixed[0]).map(card)}</div>
          {fixed.length > 1 && (
            <details className="stage-ch-passed">
              <summary>{text(`另有 ${fixed.length - 1} 条已改好`, `${fixed.length - 1} more fixed`, `ほかに直った${fixed.length - 1}件`)}</summary>
              <div className="stage-ch-issues">{fixed.slice(1).map(card)}</div>
            </details>
          )}
        </section>
      )}
      {fresh.length > 0 && (
        <section className="stage-ch-followup" aria-label={text('这次修改带来的问题', 'Issues from this revision', '今回の修正で出た問題')}>
          <h3 className="stage-ch-followup-head">{text('这次修改带来的问题', 'Issues from this revision', '今回の修正で出た問題')}</h3>
          <div className="stage-ch-issues">{fresh.map(card)}</div>
        </section>
      )}
      {skipped.length > 0 && (
        <details className="stage-ch-passed">
          <summary>{text(`上次没勾选的 ${skipped.length} 条`, `${skipped.length} ${pluralEn(skipped.length, 'note')} not selected last time`, `前回選ばなかった${skipped.length}件`)}</summary>
          <div className="stage-ch-issues">{skipped.map(card)}</div>
        </details>
      )}
      {followUp && <p className="stage-ch-sheet-note stage-ch-followup-scope"><Info size={13} aria-hidden />{text('没改动的段落这次没有重审。', 'Unchanged paragraphs were not reviewed again.', '変更のない段落は今回レビューしていません。')}</p>}
      {!followUp && actionable.length === 0 && (
        <p className="stage-ch-sheet-note">
          {!checklist.reportRead
            ? readOnly
              ? text('这份报告读不出逐条意见。展开下方「查看原始 AI 审稿文本」自己看。', 'No individual notes could be read from this report. Open “View original AI review text” below to read it.', 'レポートから個別の指摘を読み取れませんでした。「AIレビューの原文を見る」を開いて確認してください。')
              : text('这份报告读不出逐条意见。展开下方「查看原始 AI 审稿文本」自己看，要改的用「添加我的意见」记下。', 'No individual notes could be read from this report. Open “View original AI review text” below to read it, and use “Add my note” for anything to change.', 'レポートから個別の指摘を読み取れませんでした。「AIレビューの原文を見る」で確認し、直したい点を「自分の指摘を追加」で記録してください。')
            : checklist.goalReview && checklist.goalReview.coverage !== 'complete'
              ? text('暂无已确认的检查结果', 'No confirmed review results yet', '確認済みのチェック結果はまだありません。')
              : text('审稿通过，未发现问题', 'Review passed. No issues found.', 'レビューに合格しました。問題は見つかりませんでした。')}
        </p>
      )}
      <div className="stage-ch-issues">
        {restActionable.map(card)}
      </div>
      {!readOnly && <Button variant="text" size="sm" className="stage-ch-add" onClick={() => { checklist.addAuthorItem(); checklist.setEditingChecklist(true) }}>
        <Plus size={14} aria-hidden />{text('添加我的意见', 'Add my note', '自分の指摘を追加')}
      </Button>}
      {readOnly ? checklist.authorGuidance && (
        <p className="stage-ch-sheet-note">{text('总体修稿指导：', 'Overall revision guidance: ', '全体の改稿方針：')}{checklist.authorGuidance}</p>
      ) : <details className="stage-write-more stage-ch-guidance" open={Boolean(checklist.authorGuidance) || undefined}>
        <summary>{text('总体修稿指导', 'Overall revision guidance', '全体の改稿方針')}<small>{text('可选', 'Optional', '任意')}</small></summary>
        <textarea
          className="pi-input stage-ch-textarea"
          aria-label={text('总体修稿指导', 'Overall revision guidance', '全体の改稿方針')}
          rows={3}
          value={checklist.authorGuidance}
          placeholder={text('例如：优先修复角色动机的前后不一致，保持本章克制的节奏。', 'For example: fix the inconsistent motivation first and keep this chapter’s restrained pace.', '例：人物の動機の食い違いを優先して直し、この章の落ち着いたテンポを保ってください。')}
          onChange={event => { checklist.setAuthorGuidance(event.target.value); checklist.setEditingChecklist(true) }}
        />
      </details>}
      {checklist.confirmed && !checklist.editingChecklist && (
        <p className="stage-ch-sheet-note" role="status">{text('清单已确认，保存为新的不可变快照；原始 AI 审稿没有被修改。', 'The checklist is confirmed as a new immutable snapshot; the original AI review is unchanged.', '確定したリストを編集できない新しい記録として保存しました。AIレビューの原文はそのままです。')}</p>
      )}
      {checklist.checklistError && <p role="alert" className="stage-ch-sheet-message" data-tone="error">{checklist.checklistError}</p>}
      {fromPreviousChapter.length > 0 && (
        <details className="stage-ch-passed">
          <summary>{text(`引自上一章 ${fromPreviousChapter.length} 条`, `${fromPreviousChapter.length} ${pluralEn(fromPreviousChapter.length, 'note')} from the previous chapter`, `前の章からの引用 ${fromPreviousChapter.length}件`)}</summary>
          <p className="stage-ch-sheet-note">{text('引用的句子只在上一章，本章正文没有，不计入条数。', 'Quoted only from the previous chapter, so not counted.', '引用文は前の章にしかないため、件数に含めていません。')}</p>
          {fromPreviousChapter.map(card)}
        </details>
      )}
      {passedItems.length > 0 && (
        <details className="stage-ch-passed">
          <summary>{text(`检查通过 ${passedItems.length} 项`, `${passedItems.length} ${pluralEn(passedItems.length, 'check')} passed`, `チェック合格 ${passedItems.length}件`)}</summary>
          {passedItems.map(card)}
        </details>
      )}
      <details className="stage-ch-passed">
        <summary>{text('标记说明', 'What the marks mean', 'マークの説明')}</summary>
        <ul className="stage-ch-legend">
          {(['error', 'warning', 'unknown', 'pass'] as const).map(severity => {
            const copy = severityCopy(severity, text)
            return <li key={severity} data-severity={severity}><b>{copy.label}</b>{copy.actionLabel}</li>
          })}
        </ul>
      </details>
      <details className="stage-ch-passed">
        <summary>{checklist.confirmed ? text('查看此确认记录原文', 'View this confirmation record', 'この確認記録の原文を見る') : text('查看原始 AI 审稿文本', 'View original AI review text', 'AIレビューの原文を見る')}</summary>
        <pre className="stage-ch-raw">{reportText}</pre>
      </details>
    </Sheet>
  )
}
