import type { LocalizedText } from '../../../i18n/core'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, CircleCheck, CircleDashed, CircleMinus, CircleX, Pause, Play, TriangleAlert } from 'lucide-react'
import { finalizationGap, finalizationGapAction, finalizationGapLabel, finalizationGapTitle, stoppedBatchGap, type FinalizationGap } from '../../../shared/finalization-gap'
import { failureText } from '../../../i18n/app-errors'
import { formatPromptBudgetFailure, PROMPT_BUDGET_FAILURE_CODE } from '../../../services/generation/prompt-budget-failure'
import { copyLocale, errorLocaleForRun, localize } from '../../../i18n/core'
import { pluralEn } from '../../../shared/plural-en'
import { knowledgeUseText, type UsedMaterial } from '../../../shared/knowledge-use'
import { runStepName } from '../../../shared/run-step-names'
import { useLLMStore } from '../../../stores/llm-store'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowReasoningStore } from '../../../stores/workflow-reasoning-store'
import { useWorkflowStore, type WorkflowRun, type WorkflowStep } from '../../../stores/workflow-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { runProgress, stepWait, type StepWait } from '../../../stores/navigation/stage-progress'
import { CharacterProposalSelectionPanel } from '../../characters/CharacterProposalSelectionPanel'
import { finalizationGapReasons } from '../../run/finalization-gap-reasons'
import { isCurrentSessionRun, openArchitectureFor, openNovelConfigurationFor, runFailure, useResumePlotOutline } from '../../run/run-failure'
import { ACTIVE_RUN_STATUSES, splitThinking } from '../../run/run-output'
import { useNow } from '../../run/use-now'
import { useReviewWaitLines, type WaitLine } from '../../run/use-review-wait'
import { useWorkflowConfirmation, type WorkflowConfirmation } from '../../run/use-workflow-confirmation'
import { Button } from '../../ui/Button'
import MarkdownContent from '../../ui/MarkdownContent'
import { Notice } from '../../ui/Notice'
import { ProgressRing } from '../ProgressRing'
import { ImportSuggestions } from './ImportSuggestions'
import { clockTime, durationText, stepDuration } from './run-format'

const STATUS_TEXT: Record<WorkflowRun['status'], [string, string, string]> = {
  idle: ['未开始', 'Not started', '未着手'],
  running: ['运行中', 'Running', '実行中'],
  waiting: ['等你确认', 'Needs you', '確認待ち'],
  paused: ['已暂停', 'Paused', '一時停止中'],
  cancelling: ['正在取消，等当前操作退出', 'Cancelling; waiting for the current operation', 'キャンセル中、現在の操作の終了待ち'],
  completed: ['已完成', 'Complete', '完了'],
  failed: ['失败', 'Failed', '失敗'],
  cancelled: ['已取消', 'Cancelled', 'キャンセル済み'],
}

function runMeta(run: WorkflowRun, model: string | undefined, text: LocalizedText, locale: Parameters<typeof clockTime>[1]): string {
  const started = text(`${clockTime(run.createdAt, locale)} 开始`, `Started ${clockTime(run.createdAt, locale)}`, `${clockTime(run.createdAt, locale)}開始`)
  const percent = `${Math.round(runProgress(run) * 100)}%`
  const gap = finalizationGap(run)
  const status = gap ? finalizationGapLabel(gap, text)
    : run.status === 'running' && run.pauseRequested ? text('本章写完后暂停', 'Pausing after this chapter', 'この章の執筆後に一時停止')
    : run.status === 'running' || run.status === 'waiting' ? percent
      : text(...STATUS_TEXT[run.status])
  return [started, model, status].filter(Boolean).join(' · ')
}

export function RunCard({ run, caption, focused, primary = false }: { run: WorkflowRun; caption?: string; focused?: boolean; primary?: boolean }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const titleId = useId()
  const ref = useRef<HTMLElement>(null)
  const live = ACTIVE_RUN_STATUSES.has(run.status)
  const confirmation = useWorkflowConfirmation(run)
  const batch = run.type === 'batch_generate'
  const model = useLLMStore(s => s.models.find(candidate => candidate.id === run.generationModelId)?.name)

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [focused])

  const store = useWorkflowStore.getState
  return (
    <article ref={ref} className="run-card" data-state={run.status} aria-labelledby={titleId}>
      <header className="run-card-head">
        <div className="run-card-heading">
          {caption && <p className="run-card-kicker">{caption}</p>}
          <div className="run-card-titleline">
            {confirmation && <span className="run-badge" data-tone="accent">{text('等你确认', 'Needs you', '確認待ち')}</span>}
            <h3 id={titleId} className="run-card-title">{run.title}</h3>
          </div>
          <p className="run-card-meta">{runMeta(run, model, text, locale)}</p>
        </div>
        {live && (
          <div className="run-card-actions">
            {batch && run.status === 'running' && !run.pauseRequested && (
              <Button variant="icon" size="sm" aria-label={text('暂停批量创作', 'Pause batch writing', '一括執筆を一時停止')}
                title={text('写完当前这一章后暂停', 'Pause after the current chapter', 'この章を書き終えたら一時停止')} onClick={() => store().pauseWorkflow(run.id)}>
                <Pause size={14} aria-hidden />
              </Button>
            )}
            {batch && run.status === 'paused' && (
              <Button variant="icon" size="sm" aria-label={text('继续批量创作', 'Resume batch writing', '一括執筆を再開')} onClick={() => store().resumeWorkflow(run.id)}>
                <Play size={14} aria-hidden />
              </Button>
            )}
            {run.status !== 'cancelling' && (
              <Button variant="text" size="sm" aria-label={text(`取消「${run.title}」`, `Cancel “${run.title}”`, `「${run.title}」をキャンセル`)} onClick={() => store().cancelWorkflow(run.id)}>
                {text('取消', 'Cancel', 'キャンセル')}
              </Button>
            )}
          </div>
        )}
      </header>
      {confirmation && <RunConfirmation confirmation={confirmation} primary={primary} text={text} />}
      <RunDetails run={run} primary={primary} />
    </article>
  )
}

export function RunDetails({ run, primary = true }: { run: WorkflowRun; primary?: boolean }) {
  const text = useLocaleStore(s => s.text)
  const gap = finalizationGap(run)
  return (
    <>
      <RunSteps run={run} live={ACTIVE_RUN_STATUSES.has(run.status)} text={text} />
      {run.type === 'novel_import' && run.status === 'completed' && <ImportSuggestions run={run} />}
      {run.status === 'failed' && <RunFailureNotice run={run} primary={primary} />}
      {gap && <FinalizationGapNotice gap={gap} text={text} />}
    </>
  )
}

function RunConfirmation({ confirmation, primary, text }: { confirmation: WorkflowConfirmation; primary: boolean; text: LocalizedText }) {
  const { proposal, blocked, ready, nextStepName } = confirmation
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  return (
    <section className="run-confirm" aria-label={text('需要你确认', 'Needs your confirmation', '確認が必要です')}>
      {proposal && (
        <>
          <p className="run-confirm-summary">{text(`${proposal.batch.items.length} 个角色候选`, `${proposal.batch.items.length} character ${pluralEn(proposal.batch.items.length, 'candidate')}`, `人物の候補${proposal.batch.items.length}人`)}</p>
          <div className="run-proposals">
            <CharacterProposalSelectionPanel batch={proposal.batch} choices={proposal.choices}
              disabled={!ready} onChange={proposal.onChange} />
          </div>
        </>
      )}
      {blocked && <p className="run-note" role="status">{blocked}</p>}
      <p className="run-confirm-next">{text('下一步：', 'Next: ', '次のステップ：')}{runStepName(interfaceLocale, nextStepName)}</p>
      <Button variant={primary ? 'primary' : 'secondary'} className="run-confirm-button" disabled={!ready} onClick={confirmation.confirm}>
        {confirmation.confirmLabel}
      </Button>
    </section>
  )
}

function RunSteps({ run, live, text }: { run: WorkflowRun; live: boolean; text: LocalizedText }) {
  const reasoning = useWorkflowReasoningStore(s => live ? s.entries[run.id]?.text ?? '' : '')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const gap = finalizationGap(run) !== null
  return (
    <ol className="run-steps" aria-label={text('步骤', 'Steps', 'ステップ')}>
      {run.steps.map((step, index) => {
        const current = live && index === run.currentStepIndex
        const openByDefault = current && step.status === 'running'
        return (
          <RunStep
            key={step.id}
            step={step}
            gap={gap}
            runStatus={run.status}
            runLocale={run.uiLocale}
            live={live && step.status === 'running'}
            reasoning={current ? reasoning : ''}
            open={open[step.id] ?? openByDefault}
            onToggle={() => setOpen(previous => ({ ...previous, [step.id]: !(previous[step.id] ?? openByDefault) }))}
            text={text}
          />
        )
      })}
    </ol>
  )
}

function StepIcon({ step, gap }: { step: WorkflowStep; gap: boolean }) {
  if (gap) return <TriangleAlert className="run-step-icon" data-tone="warn" size={16} aria-hidden />
  switch (step.status) {
    case 'completed': return <CircleCheck className="run-step-icon" data-tone="ok" size={16} aria-hidden />
    case 'failed': return <CircleX className="run-step-icon" data-tone="danger" size={16} aria-hidden />
    case 'cancelled': return <CircleMinus className="run-step-icon" data-tone="todo" size={16} aria-hidden />
    case 'running': return <ProgressRing className="run-step-icon" size={16} stroke={2} ratio={Math.max(0.08, (step.progress ?? 0) / 100)} />
    default: return <CircleDashed className="run-step-icon" data-tone="todo" size={16} aria-hidden />
  }
}

function stepMeta(step: WorkflowStep, text: LocalizedText): string {
  if (step.status === 'completed') return stepDuration(step.startedAt, step.completedAt, text)
  if (step.status === 'skipped') return text('已跳过', 'Skipped', 'スキップ済み')
  if (step.status === 'failed') return text('失败', 'Failed', '失敗')
  if (step.status === 'cancelled') return text('已取消', 'Cancelled', 'キャンセル済み')
  if (step.status === 'running' && step.progress !== undefined
    && step.generationActivity?.operation !== 'review-chapter'
    && step.generationActivity?.operation !== 'refine-from-review') return `${step.progress}%`
  return ''
}

function StepNote({ note, toggleLabel, listLabel, items, text }: {
  note: string
  toggleLabel: string
  listLabel: string
  items: ReactNode[]
  text: LocalizedText
}) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  return (
    <>
      <div className="run-step-use">
        <p className="run-step-note" role="status">{note}</p>
        {items.length > 0 && (
          <button type="button" className="run-step-use-toggle pi-focusable" aria-expanded={open} aria-controls={open ? listId : undefined}
            aria-label={toggleLabel} onClick={() => setOpen(!open)}>
            {text('查看', 'View', '表示')}<ChevronRight className="run-step-chevron" size={12} aria-hidden />
          </button>
        )}
      </div>
      {open && items.length > 0 && <ul id={listId} className="run-step-materials" aria-label={listLabel}>{items}</ul>}
    </>
  )
}

function StepMaterials({ step, text }: { step: WorkflowStep; text: LocalizedText }) {
  const knowledgeUse = step.status === 'failed' && step.knowledgeUse?.kind === 'no-material' ? undefined : step.knowledgeUse
  const stopped = step.status === 'cancelled' || step.status === 'failed'
  const materials: UsedMaterial[] = knowledgeUse?.kind === 'used' ? knowledgeUse.materials : []
  return (
    <StepNote note={knowledgeUse ? knowledgeUseText(knowledgeUse, text, stopped) : ''} text={text}
      toggleLabel={text('查看用到的创作资料', 'View the planning material used', '使った創作資料を表示')}
      listLabel={text('用到的创作资料', 'Planning material used', '使った創作資料')}
      items={materials.map(({ name, openings }, index) => (
        <li key={index}>
          <p className="run-step-material-name">{name}</p>
          {openings.map((opening, at) => <p key={at} className="run-step-material-opening">{opening}</p>)}
        </li>
      ))} />
  )
}

function StepReplacedReplies({ replies = [], text }: { replies?: readonly string[]; text: LocalizedText }) {
  return (
    <StepNote note={replies.length ? text('AI 重写过这一段，已用重写后的文字', 'AI rewrote this passage; the rewritten text was used', 'AIがこの部分を書き直したため、書き直した文章を使いました') : ''} text={text}
      toggleLabel={text('查看被换掉的文字', 'View the replaced text', '置き換えられた文章を表示')}
      listLabel={text('被换掉的文字', 'Replaced text', '置き換えられた文章')}
      items={replies.map((reply, index) => (
        <li key={index}>
          {replies.length > 1 && <p className="run-step-material-name">{text(`第 ${index + 1} 段`, `Passage ${index + 1}`, `${index + 1}か所目`)}</p>}
          <p className="run-step-replaced-text">{reply}</p>
        </li>
      ))} />
  )
}

function RunStep({ step, gap, runStatus, runLocale, live, reasoning, open, onToggle, text }: {
  step: WorkflowStep
  gap: boolean
  runStatus: WorkflowRun['status']
  runLocale: WorkflowRun['uiLocale']
  live: boolean
  reasoning: string
  open: boolean
  onToggle: () => void
  text: LocalizedText
}) {
  const output = useMemo(() => splitThinking(step.result), [step.result])
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const locale = errorLocaleForRun(runLocale, interfaceLocale)
  const thinking = reasoning || output.thinking
  const failed = step.failureCode === PROMPT_BUDGET_FAILURE_CODE && step.promptBudgetReport
    ? formatPromptBudgetFailure(step.promptBudgetReport, copyLocale(locale))
    : step.failure || step.status === 'failed' ? failureText(locale, step.failure) : undefined
  const hideLiveStructured = live && step.generationActivity?.operation === 'refine-from-review'
  const visibleContent = hideLiveStructured ? '' : output.content
  const hasDetail = Boolean((hideLiveStructured ? false : output.raw) || thinking || failed)
  const expanded = hasDetail && open
  const reviewing = runStatus === 'running' && step.generationActivity?.operation === 'review-chapter'
  const row = (
    <>
      <StepIcon step={step} gap={gap} />
      <span className="run-step-name">{runStepName(interfaceLocale, step.name)}</span>
      <span className="run-step-meta">{stepMeta(step, text)}</span>
      {hasDetail && <ChevronRight className="run-step-chevron" size={14} aria-hidden />}
    </>
  )
  return (
    <li className="run-step" data-status={step.status}>
      {hasDetail
        ? <button type="button" className="run-step-row pi-focusable" aria-expanded={expanded} onClick={onToggle}>{row}</button>
        : <div className="run-step-row">{row}</div>}
      <StepMaterials step={step} text={text} />
      <StepReplacedReplies replies={step.replacedReplies} text={text} />
      {live && (reviewing ? <ReviewWait step={step} runStatus={runStatus} text={text} /> : <StepWait step={step} runStatus={runStatus} text={text} />)}
      {expanded && (
        <div className="run-step-detail">
          {thinking && (
            <details className="run-thinking" open={!visibleContent}>
              <summary>{live && !visibleContent ? text('思考中', 'Thinking', '思考中') : text('思考过程', 'Thinking', '思考過程')}</summary>
              <p className="run-thinking-text">{thinking}</p>
            </details>
          )}
          {visibleContent && <StepOutput content={visibleContent} live={live} text={text} />}
          {failed && <p className="run-step-error">{failed}</p>}
        </div>
      )}
    </li>
  )
}

function waitLine(wait: StepWait, text: LocalizedText): string {
  const waited = durationText(wait.waitedMs, text)
  return wait.on === 'model'
    ? text(`正在等模型回复，已等 ${waited}`, `Waiting for the model, ${waited} so far`, `モデルの応答待ち（${waited}経過）`)
    : text(`这一步还在进行，已等 ${waited}`, `This step is still running, ${waited} so far`, `このステップを実行中（${waited}経過）`)
}

function ReviewWait({ step, runStatus, text }: { step: WorkflowStep; runStatus: WorkflowRun['status']; text: LocalizedText }) {
  const locale = useLocaleStore(s => s.locale)
  return <StepWait step={step} runStatus={runStatus} text={text} more={useReviewWaitLines(step, locale)} />
}

function StepWait({ step, runStatus, text, more = [] }: { step: WorkflowStep; runStatus: WorkflowRun['status']; text: LocalizedText; more?: WaitLine[] }) {
  const wait = stepWait(step, runStatus, useNow())
  const lines: WaitLine[] = [
    ...(runStatus === 'running' && step.activityText ? [{ key: 'activity', text: step.activityText }] : []),
    ...(wait ? [{ key: 'wait', text: waitLine(wait, text), ticking: true }] : []),
    ...more,
  ]
  if (lines.length === 0) return null
  return <div className="run-step-wait">{lines.map(line => <p key={line.key} role={line.ticking ? undefined : 'status'}>{line.text}</p>)}</div>
}

function StepOutput({ content, live, text }: { content: string; live: boolean; text: LocalizedText }) {
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const box = ref.current
    if (live && box && pinned.current) box.scrollTop = box.scrollHeight
  }, [content, live])
  return (
    <div className="run-output-frame">
      {live && <p className="run-output-label">{text('实时输出', 'Live output', 'リアルタイム出力')}</p>}
      <div
        ref={ref}
        className="run-output"
        onScroll={event => {
          const box = event.currentTarget
          pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40
        }}
      >
        <MarkdownContent content={content} streaming={live} />
      </div>
    </div>
  )
}

const openFinalizedChapter = ({ chapterNumber }: FinalizationGap) => navigate({ kind: 'chapter', chapterNumber, postProcess: true })

function FinalizationGapNotice({ gap, text }: { gap: FinalizationGap; text: LocalizedText }) {
  const locale = useLocaleStore(activeInterfaceLocale)
  return (
    <Notice tone="warn" title={finalizationGapTitle(gap, text)}>
      {finalizationGapReasons(gap, locale, text).map(reason => <p key={reason}>{reason}</p>)}
      <div className="run-notice-actions">
        <Button variant="secondary" size="sm" onClick={() => openFinalizedChapter(gap)}>
          {finalizationGapAction(gap, text)}
        </Button>
      </div>
    </Notice>
  )
}

function RunFailureNotice({ run, primary }: { run: WorkflowRun; primary: boolean }) {
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const noticeLocale = errorLocaleForRun(run.uiLocale, interfaceLocale)
  const text = (zh: string, en: string, ja: string) => localize(noticeLocale, zh, en, ja)
  const { presentation, canResumeOutline, canRestartOutline } = runFailure(run, interfaceLocale)
  const current = useProjectStore(() => isCurrentSessionRun(run))
  const outline = useResumePlotOutline(run)
  const openConfig = presentation.action === 'open-novel-config' && presentation.actionLabel
  const gap = stoppedBatchGap(run)
  const hasActions = openConfig || canResumeOutline || canRestartOutline || gap
  return (
    <Notice tone="danger" title={presentation.heading}>
      <p>{presentation.reason}</p>
      {presentation.persistence && <p>{presentation.persistence}</p>}
      {presentation.guidance && <p>{presentation.guidance}</p>}
      {canResumeOutline && (
        <p>{text('写好的部分已保存，可以接着写。',
          'The finished part is saved. You can continue from there.', '書き終えた部分は保存済みです。続きから書けます。')}</p>
      )}
      {hasActions && (
        <div className="run-notice-actions">
          {canResumeOutline && (
            <Button variant={primary ? 'primary' : 'secondary'} size="sm" disabled={!current || outline.resuming} onClick={() => void outline.resume()}>
              {outline.resuming ? text('正在从断点续写…', 'Resuming…', '中断箇所から再開中…') : text('继续生成情节大纲', 'Continue plot outline', 'プロットアウトラインの生成を続ける')}
            </Button>
          )}
          {canRestartOutline && (
            <Button variant={primary ? 'primary' : 'secondary'} size="sm" disabled={!current} onClick={() => openArchitectureFor(run)}>
              {text('打开架构页', 'Open Architecture', '物語の構成を開く')}
            </Button>
          )}
          {openConfig && (
            <Button variant="secondary" size="sm" disabled={!current} onClick={() => openNovelConfigurationFor(run)}>
              {presentation.actionLabel}
            </Button>
          )}
          {gap && (
            <Button variant="secondary" size="sm" disabled={!current} onClick={() => openFinalizedChapter(gap)}>
              {finalizationGapAction(gap, text)}
            </Button>
          )}
        </div>
      )}
      {hasActions && !current && (
        <p className="run-note">{text('这次运行属于另一次打开的作品，回到那部作品后才能继续。', 'This run belongs to another open session of the book. Switch back to it to continue.', 'この実行は別のセッションに属しています。元の作品に戻って続けてください。')}</p>
      )}
    </Notice>
  )
}
