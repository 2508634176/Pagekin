import { translate, type LocalizedText } from '../../../i18n/core'
import { ChevronRight, X } from 'lucide-react'
import { useId, useRef, useState, type ReactNode } from 'react'
import { planBatchResume } from '../../../shared/batch-resume-plan'
import { countDraftUnits } from '../../../shared/draft-units'
import { routeStageModel } from '../../../shared/model-stage-routing'
import { useLLMStore } from '../../../stores/llm-store'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import GenerationBudgetDiagnostics from '../../panels/GenerationBudgetDiagnostics'
import { useProjectStore } from '../../../stores/project-store'
import type { WorkflowRun } from '../../../stores/workflow-store'
import { abandonHandle, canResumeDraft, isInFlight, type BatchEntry, type CandidateEntry, type DraftEntry, type PlanningEntry, type RecoveryEntry } from '../../run/run-recovery'
import type { RunRecovery } from '../../run/use-run-recovery'
import { Button } from '../../ui/Button'
import { Check } from '../../ui/Check'
import { InlineConfirm } from '../../ui/InlineConfirm'
import { useDraftUnits } from '../../../hooks/useDraftUnits'

export function RunRecoveryList({ recovery, liveRuns }: { recovery: RunRecovery; liveRuns: readonly WorkflowRun[] }) {
  const text = useLocaleStore(s => s.text)
  const leaseId = useProjectStore(s => s.currentProject?.sessionLease)
  const entries = recovery.entries.filter(entry => !isInFlight(entry, leaseId, liveRuns))
  const errors = [recovery.generationError, recovery.candidateError].filter(Boolean)
  if (!entries.length && !errors.length) return null
  return (
    <section className="run-recovery" aria-label={text('可恢复的内容', 'Recoverable work', '復元できる内容')}>
      {errors.map(error => <p key={error} className="run-note" data-tone="danger" role="alert">{error}</p>)}
      {entries.map(entry => <RecoveryCard key={`${entry.kind}:${entry.key}`} entry={entry} recovery={recovery} text={text} />)}
    </section>
  )
}

function RecoveryCard({ entry, recovery, text }: { entry: RecoveryEntry; recovery: RunRecovery; text: LocalizedText }) {
  const locale = useLocaleStore(s => s.locale)
  const { busy } = recovery
  const abandon = abandonHandle(entry) && <AbandonButton disabled={busy} onClick={() => recovery.abandon(entry)} text={text} />
  switch (entry.kind) {
    case 'candidate':
      return <CandidateCard entry={entry} recovery={recovery} text={text} />
    case 'planning':
      return <PlanningCard entry={entry} recovery={recovery} text={text} abandon={abandon} />
    case 'editor':
      return (
        <RecoveryShell title={entry.title} text={text} abandon={abandon} notes={[entry.instructionNote, entry.usage, entry.conflictNote]}
          budget={<GenerationBudgetDiagnostics diagnostics={entry.budget} locale={locale} />}
          actions={<>
            <Button variant="secondary" size="sm" disabled={busy || !entry.canContinue} onClick={() => recovery.continueEditor(entry)}>{entry.labels.continue}</Button>
            <Button variant="text" size="sm" onClick={() => recovery.copy(entry.documentText)}>{entry.labels.copyDocument}</Button>
          </>}>
          <Excerpt text={entry.selectedText} />
          {entry.suggestions.map(item => (
            <Excerpt key={item.id} text={item.text} note={item.incompleteNote} copyLabel={entry.labels.copySuggestion} onCopy={() => recovery.copy(item.text)} />
          ))}
          {entry.tails.map(item => <Excerpt key={item.id} text={item.text} copyLabel={entry.labels.copyTail} onCopy={() => recovery.copy(item.text)} />)}
        </RecoveryShell>
      )
    case 'review':
      return (
        <RecoveryShell title={entry.title} text={text} abandon={abandon} saved={entry.saved} notes={[entry.usage, ...entry.notes]}
          budget={<GenerationBudgetDiagnostics diagnostics={entry.budget} locale={locale} />}
          actions={<Button variant="secondary" size="sm" disabled={busy || !entry.canAct} onClick={() => recovery.resumeReview(entry)}>{entry.actionLabel}</Button>}>
          {entry.artifacts.map(item => <Excerpt key={item.id} text={item.display} copyLabel={entry.labels.copy} onCopy={() => recovery.copy(item.text)} />)}
          {entry.tails.map(item => <Excerpt key={item.id} text={item.display} copyLabel={entry.labels.copyTail} onCopy={() => recovery.copy(item.text)} />)}
        </RecoveryShell>
      )
    case 'batch':
      return <BatchCard entry={entry} recovery={recovery} text={text} abandon={abandon} />
    case 'draft':
      return <DraftCard entry={entry} recovery={recovery} text={text} abandon={abandon} />
  }
}

function AbandonButton({ disabled, onClick, text }: { disabled: boolean; onClick: () => void; text: LocalizedText }) {
  return <Button variant="text" size="sm" className="run-card-abandon" disabled={disabled} onClick={onClick}><X aria-hidden />{text('不再恢复', 'Dismiss', '復元を見送る')}</Button>
}

function RecoveryShell({ title, meta, text, abandon, saved = false, notes = [], budget, actions, children, after }: {
  title: string
  abandon?: ReactNode
  meta?: string
  text: LocalizedText
  saved?: boolean
  notes?: (string | undefined)[]
  budget?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  after?: ReactNode
}) {
  const titleId = useId()
  return (
    <article className="run-card" data-state="recoverable" aria-labelledby={titleId}>
      <header className="run-card-head">
        <div className="run-card-heading">
          <p className="run-card-kicker">{saved ? text('已保存', 'Saved', '保存済み') : text('可恢复', 'Recoverable', '復元可能')}</p>
          <h3 id={titleId} className="run-card-title">{title}</h3>
          {meta && <p className="run-card-meta">{meta}</p>}
        </div>
        {abandon}
      </header>
      {notes.filter(Boolean).map(note => <p key={note} className="run-note">{note}</p>)}
      {children}
      {budget}
      {actions && <div className="run-card-buttons">{actions}</div>}
      {after}
    </article>
  )
}

function PlanningCard({ entry, recovery, text, abandon }: { entry: PlanningEntry; recovery: RunRecovery; text: LocalizedText; abandon: ReactNode }) {
  return (
    <RecoveryShell title={entry.title} meta={entry.meta} text={text} abandon={abandon} notes={[entry.note]}
      actions={<Button variant="secondary" size="sm" disabled={recovery.busy} onClick={() => recovery.openPlanning(entry)}>{entry.actionLabel}</Button>}
      after={entry.earlier.length > 0 && (
        <details className="run-earlier">
          <summary><ChevronRight size={14} aria-hidden />{entry.labels.earlier}</summary>
          <ul className="run-earlier-list">
            {entry.earlier.map(item => (
              <li key={item.key} className="run-earlier-item">
                <p className="run-card-meta">{item.meta}</p>
                {item.note !== entry.note && <p className="run-note">{item.note}</p>}
                <div className="run-card-buttons">
                  <Button variant="secondary" size="sm" disabled={recovery.busy} onClick={() => recovery.openPlanning(item)}>{item.actionLabel}</Button>
                  {abandonHandle(item) && <AbandonButton disabled={recovery.busy} onClick={() => recovery.abandon(item)} text={text} />}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )} />
  )
}

function BatchCard({ entry, recovery, text, abandon }: { entry: BatchEntry; recovery: RunRecovery; text: LocalizedText; abandon: ReactNode }) {
  const models = useLLMStore(s => s.models)
  const drafting = useLLMStore(s => routeStageModel('drafting', s).modelId)
  const finalization = useLLMStore(s => routeStageModel('finalization', s).modelId)
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const [explained, setExplained] = useState(false)
  const plan = planBatchResume(entry.batch, { drafting, finalization })
  const alsoOffer = plan.kind === 'continue' ? plan.alsoOffer : undefined
  const switchTo = plan.kind === 'switch' ? plan.to : alsoOffer
  const model = switchTo && models.find(candidate => candidate.id === switchTo.modelId)
  const name = model ? model.name || model.modelName : ''
  return (
    <RecoveryShell title={entry.title} text={text} abandon={abandon} actions={<>
      {plan.kind !== 'switch' && (
        <Button variant="secondary" size="sm" disabled={recovery.busy}
          onClick={() => plan.kind === 'continue' ? recovery.resumeBatch(entry) : setExplained(true)}>
          {text('继续此批次', 'Continue this batch', 'この一括執筆を続行')}
        </Button>
      )}
      {switchTo && (
        <Button variant="secondary" size="sm" className="run-batch-switch" disabled={recovery.busy} onClick={() => recovery.resumeBatch(entry, switchTo)}>
          {text(`改用「${name}」继续`, `Continue with ${name}`, `「${name}」で続行`)}
        </Button>
      )}
    </>}>
      {explained && plan.kind === 'change-model-first' && (
        <p className="run-note" data-tone="danger" role="alert">
          {plan.cause !== 'content-blocked'
            ? translate(interfaceLocale, 'error.generationModelMissing')
            : plan.stage === 'drafting'
              ? text('内容被模型服务拦截。请给「写稿」换模型再继续。', 'The model service blocked this content. Change the model for Drafting, then continue.', 'モデルサービスが内容をブロックしました。「執筆」のモデルを変えてから続行してください。')
              : text('内容被模型服务拦截。请给「定稿后处理」换模型再继续。', 'The model service blocked this content. Change the model for After finalizing, then continue.', 'モデルサービスが内容をブロックしました。「定稿後処理」のモデルを変えてから続行してください。')}
        </p>
      )}
    </RecoveryShell>
  )
}

function Excerpt({ text, note, copyLabel, onCopy }: { text: string; note?: string; copyLabel?: string; onCopy?: () => void }) {
  return (
    <figure className="run-excerpt">
      <blockquote className="run-excerpt-text">{text}</blockquote>
      {note && <figcaption className="run-note">{note}</figcaption>}
      {onCopy && <Button variant="text" size="sm" className="run-excerpt-copy" onClick={onCopy}>{copyLabel}</Button>}
    </figure>
  )
}

function DraftCard({ entry, recovery, text, abandon }: { entry: DraftEntry; recovery: RunRecovery; text: LocalizedText; abandon: ReactNode }) {
  const locale = useLocaleStore(s => s.locale)
  const picked = recovery.picked(entry)
  return (
    <RecoveryShell title={entry.title} text={text} abandon={abandon} notes={[entry.usage, entry.note]}
      budget={<GenerationBudgetDiagnostics diagnostics={entry.budget} locale={locale} />}
      actions={<Button variant="secondary" size="sm" disabled={recovery.busy || !canResumeDraft(entry, picked)} onClick={() => recovery.resumeDraft(entry)}>{entry.actionLabel}</Button>}>
      {entry.artifacts.map(item => (
        <figure key={item.id} className="run-excerpt">
          <Check
            checked={picked.includes(item.id)}
            disabled={recovery.busy || !item.selectable}
            onChange={checked => recovery.togglePick(entry, item.id, checked)}
            label={<span className="run-excerpt-text">{item.text}</span>}
          />
          <Button variant="text" size="sm" className="run-excerpt-copy" onClick={() => recovery.copy(item.text)}>{entry.labels.copy}</Button>
        </figure>
      ))}
      {entry.tails.length > 0 && <p className="run-note">{entry.labels.tailLead}</p>}
      {entry.tails.map(item => <Excerpt key={item.id} text={item.text} copyLabel={entry.labels.copy} onCopy={() => recovery.copy(item.text)} />)}
    </RecoveryShell>
  )
}

function CandidateCard({ entry, recovery, text }: { entry: CandidateEntry; recovery: RunRecovery; text: LocalizedText }) {
  const [confirming, setConfirming] = useState(false)
  const discardButton = useRef<HTMLButtonElement>(null)
  const count = countDraftUnits(entry.text)
  const units = useDraftUnits().amount(count, String(count))
  return (
    <RecoveryShell title={entry.title} text={text} notes={[entry.staleNote]}
      actions={confirming
        ? (
          <InlineConfirm
            message={text(`放弃后这 ${units}无法找回。`, `Discarding loses this draft (${units}) for good.`, `破棄すると、この${units}は復元できません。`)}
            confirmLabel={text('放弃', 'Discard', '破棄')}
            cancelLabel={text('保留', 'Keep', '残す')}
            onConfirm={() => { setConfirming(false); recovery.discardCandidate(entry) }}
            onCancel={() => setConfirming(false)}
            returnFocusRef={discardButton}
          />
        )
        : <>
          <Button variant="secondary" size="sm" disabled={!entry.canContinue} onClick={() => recovery.continueCandidate(entry)}>{text('继续编辑', 'Continue editing', '編集を続ける')}</Button>
          <Button variant="text" size="sm" onClick={() => recovery.copyCandidate(entry)}>{text('复制', 'Copy', 'コピー')}</Button>
          <Button ref={discardButton} variant="danger" size="sm" onClick={() => setConfirming(true)}>{text('放弃…', 'Discard…', '破棄…')}</Button>
        </>}>
      <Excerpt text={entry.text} />
    </RecoveryShell>
  )
}
