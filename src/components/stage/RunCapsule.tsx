import { useEffect, useState } from 'react'
import { Check, TriangleAlert } from 'lucide-react'
import { finalizationGap, finalizationGapLabel } from '../../shared/finalization-gap'
import { sameProjectPathKey } from '../../shared/project-session-context'
import { runStepName } from '../../shared/run-step-names'
import { activeInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { navigate } from '../../stores/navigation/navigation-intents'
import { useStageStore } from '../../stores/navigation/stage-store'
import { useKnowledgeRebuild } from '../../stores/knowledge-rebuild-store'
import { useKnowledgeTidy } from '../../stores/knowledge-tidy-store'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore, type WorkflowRun } from '../../stores/workflow-store'
import { runProgress, stepWait } from '../../stores/navigation/stage-progress'
import { useNow } from '../run/use-now'
import { ProgressRing } from './ProgressRing'
import { durationText, rebuildDone, rebuildOutlook } from './run/run-format'

const DONE_VISIBLE_MS = 1800

export default function RunCapsule() {
  const text = useLocaleStore(s => s.text)
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const projectPath = useProjectStore(s => s.currentProject?.path)
  const allRuns = useWorkflowStore(s => s.activeRuns)
  const lastEnded = useWorkflowStore(s => projectPath ? s.history.find(run => sameProjectPathKey(run.projectPath, projectPath)) : undefined)
  const tidy = useKnowledgeTidy()
  const rebuild = useKnowledgeRebuild()
  const sheetOpen = useStageStore(s => s.sheet?.kind === 'run')
  const runs = projectPath ? allRuns.filter(run => sameProjectPathKey(run.projectPath, projectPath)) : []
  const doneUntil = lastEnded?.status === 'completed' && lastEnded.completedAt ? Date.parse(lastEnded.completedAt) + DONE_VISIBLE_MS : 0

  const toggle = (runId?: string) => {
    if (sheetOpen) useStageStore.setState({ sheet: null })
    else navigate({ kind: 'run', facet: 'output', runId })
  }

  const waiting = runs.filter(run => run.status === 'waiting').length
  if (tidy && waiting === 0) {
    const label = tidy.step === 1
      ? text('资料已存好，正在整理知识库', 'Material saved, tidying knowledge base', '資料は保存済み、ナレッジベース整理中')
      : text('正在整理知识库，可以照常写', 'Tidying knowledge base, keep writing', 'ナレッジベース整理中、執筆は続けられます')
    return (
      <button type="button" className="stage-capsule" data-kind="tidy" title={label} aria-expanded={sheetOpen} onClick={() => toggle()}>
        <ProgressRing size={18} stroke={2} ratio={(tidy.step - 1) / tidy.total} />
        <span className="stage-capsule-label">{label}</span>
        <b className="stage-capsule-value">{text(`第 ${tidy.step}/${tidy.total} 步`, `${tidy.step}/${tidy.total}`, `${tidy.step}/${tidy.total}`)}</b>
      </button>
    )
  }

  if (rebuild && runs.length === 0) {
    const label = text('重建检索', 'Rebuilding search', '検索を再構築中')
    const outlook = rebuildOutlook(rebuild, text, interfaceLocale)
    return (
      <button type="button" className="stage-capsule" data-kind="rebuild" title={label} aria-expanded={sheetOpen} onClick={() => toggle()}>
        <ProgressRing size={18} stroke={2} ratio={rebuild.total ? rebuild.done / rebuild.total : 0} />
        <span className="stage-capsule-label">{label}</span>
        <b className="stage-capsule-value">{rebuildDone(rebuild, text, interfaceLocale)}</b>
        {outlook && <span className="stage-capsule-wait">{outlook}</span>}
      </button>
    )
  }

  if (runs.length === 0) {
    const gap = lastEnded && finalizationGap(lastEnded)
    if (gap) {
      const label = finalizationGapLabel(gap, text)
      return (
        <button type="button" className="stage-capsule" data-kind="gap" data-tone="warn" title={label} aria-expanded={sheetOpen} onClick={() => toggle()}>
          <TriangleAlert size={14} aria-hidden="true" />
          <span className="stage-capsule-label">{label}</span>
        </button>
      )
    }
    return doneUntil ? <DoneCapsule key={doneUntil} until={doneUntil} expanded={sheetOpen} onToggle={() => toggle()} /> : null
  }

  if (runs.length > 1) {
    return (
      <button type="button" className="stage-capsule" aria-expanded={sheetOpen} onClick={() => toggle()}>
        <ProgressRing size={18} stroke={2} ratio={runs.reduce((sum, run) => sum + runProgress(run), 0) / runs.length} />
        <span className="stage-capsule-label">{text(`${runs.length} 项运行中`, `${runs.length} running`, `${runs.length}件実行中`)}</span>
        {waiting > 0
          ? <span className="stage-capsule-cue">{text(` · ${waiting} 项等你确认`, ` · ${waiting} need you`, ` · ${waiting}件確認待ち`)}</span>
          : <CapsuleWait runs={runs} />}
      </button>
    )
  }

  const [run] = runs
  const step = run.steps[run.currentStepIndex]
  const stepInTitle = step && run.title.includes(runStepName(interfaceLocale, step.name))
  const percent = Math.round(runProgress(run) * 100)
  return (
    <button type="button" className="stage-capsule" data-tone={waiting ? 'warn' : undefined} aria-expanded={sheetOpen} onClick={() => toggle(run.id)}>
      <ProgressRing size={18} stroke={2} ratio={percent / 100} />
      <span className="stage-capsule-label">{waiting ? run.title : step && !stepInTitle ? `${run.title} · ${runStepName(interfaceLocale, step.name)}` : run.title}</span>
      {waiting > 0 && <span className="stage-capsule-cue">{text(' · 等你确认', ' · needs you', ' · 確認待ち')}</span>}
      <b className="stage-capsule-value">{percent}%</b>
      <CapsuleWait runs={runs} />
    </button>
  )
}

function CapsuleWait({ runs }: { runs: readonly WorkflowRun[] }) {
  const text = useLocaleStore(s => s.text)
  const now = useNow()
  const longest = Math.max(0, ...runs.map(run => stepWait(run.steps[run.currentStepIndex], run.status, now)?.waitedMs ?? 0))
  if (longest === 0) return null
  const waited = durationText(longest, text)
  return <span className="stage-capsule-wait">{text(`已等 ${waited}`, `Waiting ${waited}`, `待ち時間：${waited}`)}</span>
}

function DoneCapsule({ until, expanded, onToggle }: { until: number; expanded: boolean; onToggle: () => void }) {
  const text = useLocaleStore(s => s.text)
  const [visible, setVisible] = useState(() => until > Date.now())

  useEffect(() => {
    if (!visible) return
    const timer = setTimeout(() => setVisible(false), until - Date.now())
    return () => clearTimeout(timer)
  }, [until, visible])

  if (!visible) return null
  return (
    <button type="button" className="stage-capsule" data-tone="ok" aria-expanded={expanded} onClick={onToggle}>
      <Check size={14} aria-hidden="true" />
      {text('运行已完成', 'Run complete', '実行完了')}
    </button>
  )
}
