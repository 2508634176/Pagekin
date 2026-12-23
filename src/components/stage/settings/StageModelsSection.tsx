import { useId, useRef, useState } from 'react'
import { ArrowRight, Plus } from 'lucide-react'
import { MODEL_STAGES, isGenerationModel, routeStageModel, type ModelStage } from '../../../shared/model-stage-routing'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { leaveSettings } from '../../settings/unsaved-settings'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Notice } from '../../ui/Notice'

type Pair = readonly [string, string, string]

const STAGE_COPY: Record<ModelStage, { name: Pair; scope: Pair }> = {
  planning: {
    name: ['规划', 'Planning', '計画'],
    scope: ['设定、架构、角色、大纲与蓝图；剧情树与伏笔线索；资料提取、文风分析、导入和旧角色名单修复。',
      'Setup, architecture, characters, outline and blueprints; the plot tree and foreshadowing threads; material extraction, style analysis, imports and legacy cast repair.',
      '設定、物語の構成、人物、あらすじ、ブループリント、プロットツリー、伏線を扱います。資料の抽出、文体分析、インポート、旧形式の登場人物一覧の修復にも使います。'],
  },
  drafting: {
    name: ['写稿', 'Drafting', '執筆'],
    scope: ['单章与批量写作、编辑器行内改写。批量写作停在写稿时，在这里换了再继续，就改用这里的。', 'Chapter and batch drafting, and inline edits in the editor. If a batch stops while drafting, change the model here, and the batch uses it when you continue.', '1章ずつの執筆、一括執筆、エディター内での部分的な書き直しに使います。一括執筆が執筆の段階で止まったときは、ここで変えてから続行すると、そのモデルを使います。'],
  },
  review: {
    name: ['审稿', 'Review', 'レビュー'],
    scope: ['AI 审稿。合并后的复验沿用首次审稿的模型。', 'AI reviews. The check after merging keeps the model of the first review.', 'AIレビューに使います。マージ後の再検証には、最初のレビューと同じモデルを使います。'],
  },
  refinement: {
    name: ['修稿', 'Revision', '改稿'],
    scope: ['按审稿意见修稿、直接修稿。', 'Revisions from review notes and direct revisions.', 'レビューの指摘に基づく改稿と、直接改稿に使います。'],
  },
  finalization: {
    name: ['定稿后处理', 'After finalizing', '定稿後処理'],
    scope: ['单章定稿后的处理和失败重试。批量写作先跟写稿用同一个模型，停下时可在这里换。导入沿用原来的模型。',
      'Processing and retries after you finalize a chapter. Batch writing starts with the drafting model; if it stops, you can change it here. Imports keep their original model.',
      '1章を定稿した後の処理と、失敗したときの再試行に使います。一括執筆は執筆と同じモデルで始まり、止まったときはここで変えられます。インポートには元のモデルを使います。'],
  },
}

const openModels = (addModelRequested: boolean) => leaveSettings(() => useLayoutStore.setState({ settingsSection: 'llm', addModelRequested }))

export default function StageModelsSection() {
  const text = useLocaleStore(s => s.text)
  const models = useLLMStore(s => s.models)
  const defaultModelId = useLLMStore(s => s.defaultModelId)
  const stageModelIds = useLLMStore(s => s.stageModelIds)
  const setStageModel = useLLMStore(s => s.setStageModel)
  const [pending, setPending] = useState<Partial<Record<ModelStage, string>>>({})
  const latestRequest = useRef<Partial<Record<ModelStage, number>>>({})
  const idPrefix = useId()
  const generationModels = models.filter(isGenerationModel)
  const label = (modelId: string | null) => {
    const model = generationModels.find(candidate => candidate.id === modelId)
    return model ? model.name || model.modelName : null
  }
  const toModels = <Button variant="secondary" size="sm" onClick={() => openModels(false)}>{text('去 AI 模型', 'Go to AI models', '「AIモデル」を開く')}<ArrowRight size={14} aria-hidden="true" /></Button>

  if (generationModels.length === 0) {
    return (
      <div className="stage-set-card">
        <EmptyState
          heading={text('还没有 AI 模型', 'No AI models yet', 'AIモデルがまだありません。')}
          description={text('先在「AI 模型」里添加，再回来给各环节分工。', 'Add one in AI models first, then come back to assign stages.', '先に「AIモデル」でモデルを追加してから、ここで各工程に割り当ててください。')}
          action={<Button variant="primary" onClick={() => openModels(true)}><Plus size={14} aria-hidden="true" />{text('去添加模型', 'Add a model', 'モデルを追加')}</Button>}
        />
      </div>
    )
  }

  const defaultLabel = label(defaultModelId)
  const stageRoutes = MODEL_STAGES.map(stage => ({
    stage,
    route: routeStageModel(stage, { models, defaultModelId, stageModelIds }),
  }))
  const missingDefaultBanner = defaultLabel === null && stageRoutes.some(({ route }) => route.source === 'none')
  const single = generationModels.length === 1 && defaultLabel !== null
  const choose = async (stage: ModelStage, modelId: string | null) => {
    const request = (latestRequest.current[stage] ?? 0) + 1
    latestRequest.current[stage] = request
    setPending(current => ({ ...current, [stage]: modelId ?? '' }))
    await setStageModel(stage, modelId)
    if (latestRequest.current[stage] !== request) return
    setPending(current => {
      const next = { ...current }
      delete next[stage]
      return next
    })
  }

  return (
    <>
      {missingDefaultBanner && (
        <Notice
          tone="warn"
          title={text('还没有可用的默认模型', 'No usable default AI model', '使えるデフォルトのAIモデルがありません')}
          actions={(
            <Button variant="secondary" size="sm" onClick={() => openModels(false)}>
              {text('前往配置默认模型', 'Configure default model', 'デフォルトモデルを設定')}
              <ArrowRight size={14} aria-hidden="true" />
            </Button>
          )}
        >
          {text(
            '跟随默认的环节现在无法生成，请设默认模型或单独指定。',
            'Stages following the default cannot generate. Set a default or assign each stage.',
            'デフォルトに従う工程は今すぐ生成できません。デフォルトを設定するか各工程に指定してください。',
          )}
        </Notice>
      )}
      {single && (
        <Notice tone="info" title={text('只有一个 AI 模型时，各环节都用它', 'With one AI model, every stage uses it', 'AIモデルが1つのときはすべての工程で使います。')} actions={toModels}>
          {text('在「AI 模型」里再添加一个，就能给环节分工。', 'Add another in AI models to split the work.', '「AIモデル」で別のモデルを追加すると、工程ごとに割り当てられます。')}
        </Notice>
      )}
      <div className="stage-set-rows">
        {stageRoutes.map(({ stage, route }) => {
          const selectId = `${idPrefix}-${stage}`
          const saving = pending[stage] !== undefined
          const value = pending[stage] ?? (route.source === 'stage' ? route.modelId : '')
          return (
            <div key={stage} className="stage-set-row" data-stage={stage}>
              <div>
                <label className="stage-set-row-title" htmlFor={selectId}>{text(...STAGE_COPY[stage].name)}</label>
                <p className="stage-set-row-desc">{text(...STAGE_COPY[stage].scope)}</p>
              </div>
              <div className="stage-set-row-ctl">
                <select id={selectId} className="stage-select" value={value} disabled={single} aria-busy={saving}
                  onChange={event => void choose(stage, event.target.value || null)}>
                  <option value="">{defaultLabel ? text(`跟随默认（${defaultLabel}）`, `Default (${defaultLabel})`, `デフォルトに従う（${defaultLabel}）`) : text('跟随默认（未设置）', 'Default (not set)', 'デフォルトに従う（未設定）')}</option>
                  {generationModels.map(model => <option key={model.id} value={model.id}>{model.name || model.modelName}</option>)}
                </select>
              </div>
              {route.staleAssignmentId && !saving && (
                <div className="stage-set-row-extra">
                  <p className="stage-set-stale">
                    <span role="status">{route.source === 'none'
                      ? text('所选模型和默认模型都不能用了，请重新选择。', 'Neither the chosen model nor the default works. Choose another.', '選んだモデルもデフォルトモデルも使えません。選び直してください。')
                      : text('所选模型不能用了，现在改用默认模型。', 'The chosen model is unavailable, so the default is used.', '選んだモデルが使えないため、デフォルトモデルを使います。')}</span>
                    <Button variant="text" size="sm" onClick={() => void choose(stage, null)}>{text('改回跟随默认', 'Use the default', 'デフォルトに戻す')}</Button>
                  </p>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <p className="stage-set-foot">
        {text('默认模型在「AI 模型」里设置。', 'The default model is set in AI models.', 'デフォルトモデルは「AIモデル」で設定できます。')}
        <Button variant="text" size="sm" onClick={() => openModels(false)}>{text('去 AI 模型', 'Go to AI models', '「AIモデル」を開く')}</Button>
      </p>
    </>
  )
}
