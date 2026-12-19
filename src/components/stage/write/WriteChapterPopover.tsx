import { ignoreFailure } from '../../../shared/ignore-failure'
import { useEffect, useId, useRef, useState } from 'react'
import { ChevronRight, PenLine } from 'lucide-react'
import { saveFindingExemption, type ConsistencyPreflightResult, type ExemptionScope, type PreflightFinding } from '../../../services/consistency-preflight'
import type { ConsistencyExemption } from '../../../shared/consistency-preflight'
import { ipc } from '../../../services/ipc-client'
import {
  chapterDefaultWordsTarget,
  chapterWriteFormFromPrefill,
  generationModelError,
  isGenerationModel,
  launchChapterWrite,
  preferredGenerationModelId,
} from '../../../services/chapter-write-launch'
import { globalEventBus } from '../../../shared/event-bus'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { routeStageModel } from '../../../shared/model-stage-routing'
import type { ChapterWritePrefill } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { displayedErrorMessage, failureText, resultFailure, titledFallback } from '../../../i18n/app-errors'
import { note, type AuthorNote, type Failure } from '../../../shared/failure'
import { pluralEn } from '../../../shared/plural-en'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession, isProjectSessionCurrent } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { useAnchoredLayer } from '../../ui/use-anchored-layer'
import SplitAction from './SplitAction'
import { useChapterThreadTasks } from './use-chapter-thread-tasks'
import WritePreflight from './WritePreflight'
import { queuedWriteHint, useProcessingWait } from '../../../hooks/use-processing-wait'
import WriteThreadTasks from './WriteThreadTasks'

interface WriteChapterPopoverProps {
  chapterNumber: number
  blueprint: ChapterWritePrefill
  label: string
  align?: 'start' | 'end'
}

export default function WriteChapterPopover({ chapterNumber, blueprint, label, align = 'end' }: WriteChapterPopoverProps) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const models = useLLMStore(s => s.models)
  const defaultModelId = useLLMStore(s => s.defaultModelId)
  const draftingModelId = useLLMStore(s => routeStageModel('drafting', s).modelId)
  const writeRequest = useStageStore(s => s.writeRequest)
  const layer = useAnchoredLayer(align)
  const { open, show, close } = layer
  const threads = useChapterThreadTasks(chapterNumber, open)
  const processing = useProcessingWait()
  const [modelId, setModelId] = useState<string | null>(null)
  const [guidance, setGuidance] = useState<string | null>(null)
  const [knowledgeHint, setKnowledgeHint] = useState('')
  const [preflight, setPreflight] = useState<ConsistencyPreflightResult | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [starting, setStarting] = useState(false)
  const modelFieldId = useId()
  const guidanceFieldId = useId()
  const hintFieldId = useId()

  const generationModels = models.filter(isGenerationModel)
  const selectedModelId = modelId ?? preferredGenerationModelId(models, draftingModelId)
  const modelError = generationModelError(models, selectedModelId)
  if (modelError && message === modelError) setMessage(null)
  const userGuidance = guidance ?? blueprint.userGuidance
  const latest = useRef({ blueprint, userGuidance, knowledgeHint, selectedModelId })
  useEffect(() => {
    latest.current = { blueprint, userGuidance, knowledgeHint, selectedModelId }
  })

  useEffect(() => {
    if (writeRequest?.chapterNumber !== chapterNumber) return
    useStageStore.setState({ writeRequest: null })
    show()
  }, [writeRequest, chapterNumber, show])

  useEffect(() => {
    if (!open) return
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session) return
    void ignoreFailure('chapter consistency exemptions unavailable', () =>
      ipc.invokeWithProjectSession(session, 'db:consistency-exemption-list', session.projectPath).then(exemptions => {
        if (isProjectSessionCurrent(session) && exemptions.some(item => !item.revoked)) {
          setPreflight(current => current ?? { findings: [], exemptions })
        }
      }))
  }, [open])

  const start = async (ignoreFindingsOnce: boolean, expected?: ProjectSessionContext) => {
    const project = useProjectStore.getState().currentProject
    const session = captureProjectSession(project)
    if (!session || busy || (expected && !isProjectSessionCurrent(expected))) return
    if (modelError) {
      setMessage(null)
      show()
      return
    }
    setBusy(true)
    setStarting(true)
    try {
      const wordsPerChapter = project?.novelConfig.wordsPerChapter
      const launch = (signal?: AbortSignal) => {
        const choice = latest.current
        const form = chapterWriteFormFromPrefill({ ...choice.blueprint, userGuidance: choice.userGuidance, chapterNumber }, chapterDefaultWordsTarget(wordsPerChapter))
        return launchChapterWrite({
          session,
          form: { ...form, knowledgeHint: choice.knowledgeHint },
          generationModelId: choice.selectedModelId,
          wordsPerChapter,
          ignoreFindingsOnce,
          locale,
          signal,
        })
      }
      let outcome = await launch()
      while (outcome.kind === 'processing') {
        setMessage(null)
        close(false)
        const waited = await processing.waitFor(session, outcome.chapterNumber)
        if (!waited) return
        if ('unfinished' in waited) {
          setMessage(failureText(currentInterfaceLocale(), { note: waited.unfinished }))
          show()
          return
        }
        outcome = await launch(waited.signal)
      }
      switch (outcome.kind) {
        case 'stale':
          return
        case 'started':
          setModelId(null)
          setGuidance(null)
          setKnowledgeHint('')
          setPreflight(null)
          setMessage(null)
          close(false)
          return
        case 'preflight':
          setMessage(null)
          setPreflight(outcome.preflight)
          show()
          return
        default:
          // i18n-exempt: 启动结果的 message 是 chapter-write-launch 按文案语言写好的句子
          setMessage(outcome.message)
          show()
      }
    } finally {
      setBusy(false)
      setStarting(false)
    }
  }

  const changeArrangement = async (fallback: AuthorNote, call: (session: ProjectSessionContext) => Promise<{ success: boolean; failure?: Failure }>) => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session || busy) return null
    setBusy(true)
    setMessage(null)
    try {
      const result = await call(session)
      if (result.success) return session
      if (isProjectSessionCurrent(session)) setMessage(failureText(currentInterfaceLocale(), titledFallback(fallback, resultFailure(result))))
      return null
    } catch (error) {
      if (isProjectSessionCurrent(session)) setMessage(displayedErrorMessage(currentInterfaceLocale(), error))
      return null
    } finally {
      setBusy(false)
    }
  }

  const saveArrangement = async (finding: PreflightFinding, scope: ExemptionScope) => {
    const saved = await changeArrangement(note('保存一致性安排失败', 'Could not save the consistency arrangement.', '一貫性の扱いを保存できませんでした。'),
      session => saveFindingExemption(session, finding, scope, text, preflight?.exemptions))
    if (saved) {
      globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: saved })
      await start(false, saved)
    }
  }

  const revokeArrangement = async (exemption: ConsistencyExemption) => {
    const revoked = await changeArrangement(note('撤销一致性安排失败', 'Could not revoke the consistency arrangement.', '一貫性の扱いを取り消せませんでした。'),
      session => ipc.invokeWithProjectSession(session, 'db:consistency-exemption-revoke', exemption.stableFactKey, exemption.chapterNumber, session.projectPath))
    if (!revoked) return
    globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: revoked })
    setPreflight(current => current ? {
      ...current,
      exemptions: current.exemptions.map(item => item === exemption ? { ...item, revoked: true } : item),
    } : null)
  }

  const showPreflight = preflight && (preflight.findings.length > 0 || preflight.exemptions.some(item => !item.revoked))
  const taskCount = threads.panel.taskCount
  const queued = processing.waitingFor !== null && (
    <span className="stage-write-queued">
      <span role="status">{queuedWriteHint(text, processing.waitingFor)}</span>
      <Button variant="text" size="sm" onClick={processing.cancel}>{text('取消', 'Cancel', 'キャンセル')}</Button>
    </span>
  )
  const threadHint = queued || taskCount > 0 && (
    <Button variant="text" size="sm" onClick={show}>
      {text(`本章要处理 ${taskCount} 条线索`, `${taskCount} ${pluralEn(taskCount, 'thread')} to handle here`, `この章で扱う伏線は${taskCount}件`)}
    </Button>
  )

  return (
    <>
      {align === 'end' && threadHint}
      <SplitAction
        layer={layer}
        label={label}
        icon={<PenLine size={15} aria-hidden />}
        disabled={busy}
        busy={starting}
        optionsDisabled={processing.waitingFor !== null}
        onRun={() => void start(false)}
        optionsLabel={text('本次写作选项', 'Options for this run', '今回の執筆オプション')}
        popoverClassName="stage-write-pop"
      >
        <WriteThreadTasks chapterNumber={chapterNumber} threads={threads} />
        <div className="pi-field">
          <label htmlFor={modelFieldId}>{text('本次模型', 'Model for this run', '今回使うモデル')} <em>{text('只用于这一次', 'This run only', '今回のみ')}</em></label>
          <select
            id={modelFieldId}
            className="pi-input"
            value={selectedModelId ?? ''}
            disabled={generationModels.length === 0}
            onChange={event => { setModelId(event.target.value || null); setMessage(null) }}
          >
            <option value="" disabled>{text('请选择 AI 模型', 'Select an AI model', 'AIモデルを選択')}</option>
            {generationModels.map(model => (
              <option key={model.id} value={model.id}>
                {model.name || model.modelName}{model.id === defaultModelId ? text('（默认）', ' (default)', '（デフォルト）') : ''}
              </option>
            ))}
          </select>
          {modelError && (
            <div className="flex items-center justify-between gap-2">
              <p className="stage-write-error" role="alert">{modelError}</p>
              {generationModels.length === 0 && (
                <Button variant="secondary" size="sm" onClick={() => { close(false); navigate({ kind: 'settings', section: 'llm', addModel: true }) }}>
                  {text('去设置', 'Open settings', '設定を開く')}
                </Button>
              )}
            </div>
          )}
        </div>
        <div className="pi-field">
          <label htmlFor={guidanceFieldId}>{text('作者微操指导', 'Author guidance', '作者の詳細な指示')} <em>{text('可选', 'Optional', '任意')}</em></label>
          <textarea
            id={guidanceFieldId}
            className="pi-input stage-write-textarea"
            rows={3}
            value={userGuidance}
            placeholder={text('比如：开头只写声音；结尾停在回头之前。', 'For example: open on sound only; end just before they turn around.', '例：冒頭は音だけを描写し、結末は振り返る直前で止める。')}
            onChange={event => setGuidance(event.target.value)}
          />
        </div>
        <details className="stage-write-more">
          <summary>
            <ChevronRight size={14} aria-hidden />
            {text('更多', 'More', 'その他')}
            <small>{text('知识库检索关键词', 'Knowledge search terms', 'ナレッジベースの検索キーワード')}</small>
          </summary>
          <div className="pi-field">
            <label htmlFor={hintFieldId}>{text('知识库检索关键词', 'Knowledge search terms', 'ナレッジベースの検索キーワード')} <em>{text('可选', 'Optional', '任意')}</em></label>
            <input
              id={hintFieldId}
              className="pi-input"
              value={knowledgeHint}
              placeholder={text('如：剑法传承、草原地貌', 'e.g. sword inheritance, grassland terrain', '例：剣術の伝承、草原の地形')}
              onChange={event => setKnowledgeHint(event.target.value)}
            />
          </div>
        </details>
        {showPreflight && (
          <WritePreflight
            preflight={preflight}
            busy={busy}
            onIgnoreOnce={() => void start(true)}
            onRerun={() => void start(false)}
            onExempt={(finding, scope) => void saveArrangement(finding, scope)}
            onRevoke={exemption => void revokeArrangement(exemption)}
          />
        )}
        {message && <p className="stage-write-error" role="alert">{message}</p>}
        <p className="stage-write-foot">{text(`这些选项只用于本次写作，点「${label}」开始。`, `These options apply to this run only. Choose “${label}” to start.`, `設定は今回の執筆にのみ適用されます。「${label}」で開始してください。`)}</p>
      </SplitAction>
      {align === 'start' && threadHint}
    </>
  )
}
