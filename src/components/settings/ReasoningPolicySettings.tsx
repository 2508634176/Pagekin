import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { ModelProfile } from '../../shared/ipc-channels'
import { projectSessionContextFromProject } from '../../shared/project-session-context'
import { resolveReasoningPolicy } from '../../shared/reasoning-policy'
import { MODEL_VALUE_SOURCE_LABELS, modelCapabilitySource, sameModelIdentity } from '../../shared/model-profile-draft'
import { hasRequiredApiKey, parseHttpEndpoint, resolveModelProfileReasoningMapping, resolveModelProfileReasoningSource } from '../../shared/provider-presets'
import { isReasoningMapping, reasoningAdapterFitsProtocol } from '../../shared/reasoning-types'
import type {
  CreativeStrategy,
  EffectiveReasoningEffort,
  ReasoningEffort,
  ReasoningOverride,
  ReasoningProbeOutcome,
  ReasoningProbeResult,
  ReasoningProbeStatus,
  ReasoningResolutionStatus,
} from '../../shared/reasoning-types'
import { useLLMStore } from '../../stores/llm-store'
import { useLocaleStore } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import ProjectSettingsLock from './ProjectSettingsLock'
import { Button } from '../ui/Button'
import { Label } from '../ui/Label'
import { NativeSelect } from '../ui/NativeSelect'
import { SETTINGS_AREA, SETTINGS_FIELD } from './settings-field'
import { cn } from '../../lib/utils'

export function ModelCapabilitySources({ model }: { model: ModelProfile }) {
  const text = useLocaleStore(state => state.text)
  const sourceWord = (key: 'maxOutputTokens' | 'reasoning' | 'structuredOutput' | 'usage') => {
    const source = modelCapabilitySource(model, key)
    return text(...MODEL_VALUE_SOURCE_LABELS[source === 'unknown' ? 'default' : source])
  }
  return <div className="text-xs text-[var(--ink-3)]" data-capability-sources>
    {([
      ['maxOutputTokens', text('模型输出容量', 'Model output capacity', 'モデルの出力容量')],
      ['reasoning', text('推理能力', 'Reasoning capability', '推論能力')], ['structuredOutput', text('结构化输出', 'Structured output', '構造化出力')],
      ['usage', text('用量报告', 'Usage reporting', '使用量レポート')],
    ] as const).map(([key, label]) => <span className="mr-3" key={key}>{label}{text('：', ': ', '：')}{sourceWord(key)}</span>)}
  </div>
}

export function ProjectCreativeStrategySettings() {
  const text = useLocaleStore(state => state.text)
  const currentProject = useProjectStore(state => state.currentProject)
  const updateNovelConfig = useProjectStore(state => state.updateNovelConfig)
  const saveProject = useProjectStore(state => state.saveProject)
  const [projectSaveState, setProjectSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const creativeStrategy = currentProject?.novelConfig.creativeStrategy ?? 'auto'
  const updateCreativeStrategy = async (value: CreativeStrategy) => {
    const session = projectSessionContextFromProject(currentProject)
    if (!session) return
    setProjectSaveState('saving')
    updateNovelConfig({ creativeStrategy: value }, session)
    const saved = await saveProject(session)
    setProjectSaveState(saved ? 'saved' : 'error')
  }

  return (
    <div className="rounded-lg border border-[var(--rule)] p-3">
      <ProjectSettingsLock>
        <Label>{text('创作策略（当前项目）', 'Creative strategy (current project)', '執筆方針（このプロジェクト）')}</Label>
        <NativeSelect className={SETTINGS_FIELD}
          value={creativeStrategy}
          disabled={!currentProject || projectSaveState === 'saving'}
          onChange={event => { void updateCreativeStrategy(event.target.value as CreativeStrategy) }}
          aria-label={text('创作策略（当前项目）', 'Creative strategy (current project)', '執筆方針（このプロジェクト）')}
        >
          <option value="auto">{text('自动', 'Auto', '自動')}</option>
          <option value="fluent-drafting">{text('流畅起草', 'Fluent drafting', 'テンポよく起草')}</option>
          <option value="consistency-first">{text('一致性优先', 'Consistency first', '一貫性を優先')}</option>
          <option value="deep-planning">{text('深度规划', 'Deep planning', '綿密に計画')}</option>
        </NativeSelect>
        <p className="mt-1 text-[0.7rem] text-[var(--ink-3)]">
          {!currentProject
            ? text('打开项目后可配置；该设置跟随项目，不随模型切换。', 'Open a project to configure this. It follows the project, not the selected model.', 'プロジェクトを開くと設定できます。方針はプロジェクトごとに保存され、モデルを切り替えても変わりません。')
            : projectSaveState === 'saving'
              ? text('正在保存项目策略…', 'Saving project strategy…', 'プロジェクトの執筆方針を保存中…')
              : projectSaveState === 'error'
                ? text('项目策略保存失败。', 'Could not save the project strategy.', 'プロジェクトの執筆方針を保存できませんでした。')
                : text('该设置跟随项目，不随模型切换。', 'This setting follows the project and does not change with the model.', '方針はプロジェクトごとに保存され、モデルを切り替えても変わりません。')}
        </p>
      </ProjectSettingsLock>
    </div>
  )
}

export function ModelReasoningOverrideSettings({
  model,
  onModelChange,
  onClearReasoningMapping,
}: {
  model: ModelProfile
  onModelChange: (model: ModelProfile) => void
  onClearReasoningMapping?: () => void
}) {
  const text = useLocaleStore(state => state.text)
  const probeReasoning = useLLMStore(state => state.probeReasoning)
  const cancelProbeReasoning = useLLMStore(state => state.cancelProbeReasoning)
  const creativeStrategy = useProjectStore(state => state.currentProject?.novelConfig.creativeStrategy ?? 'auto')
  const mappingSource = resolveModelProfileReasoningSource(model)
  const mapping = resolveModelProfileReasoningMapping(model)
  const hasPresetMapping = resolveModelProfileReasoningMapping({
    ...model,
    reasoningMapping: undefined,
    reasoningMappingProvenance: undefined,
  }) !== undefined
  const switchOnly = mapping?.adapter === 'deepseek-v4-thinking'
    && Object.values(mapping.providerValues).every(value => value === 'enabled' || value === 'disabled')
  const [mappingDraft, setMappingDraft] = useState<string | null>(null)
  const [mappingError, setMappingError] = useState(false)
  const [probing, setProbing] = useState(false)
  const [probeReceipt, setProbeReceipt] = useState<{
    identity: Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'modelName'>
    result: ReasoningProbeResult
  } | null>(null)
  const probeRunRef = useRef(0)
  const probingRef = useRef(false)
  const probeIdentityRef = useRef<Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'modelName'> | null>(null)
  const latestIdentityRef = useRef<Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'modelName'>>({
    provider: model.provider,
    protocol: model.protocol,
    baseUrl: model.baseUrl,
    modelName: model.modelName,
  })
  useLayoutEffect(() => {
    const nextIdentity = {
      provider: model.provider,
      protocol: model.protocol,
      baseUrl: model.baseUrl,
      modelName: model.modelName,
    }
    latestIdentityRef.current = nextIdentity
    if (probingRef.current && probeIdentityRef.current && !sameModelIdentity(probeIdentityRef.current, nextIdentity)) {
      probeRunRef.current += 1
      probingRef.current = false
      probeIdentityRef.current = null
      setProbing(false)
      void cancelProbeReasoning().catch(() => {})
    }
  }, [cancelProbeReasoning, model.baseUrl, model.modelName, model.protocol, model.provider])
  useEffect(() => () => {
    probeRunRef.current += 1
    if (probingRef.current) {
      probingRef.current = false
      probeIdentityRef.current = null
      void cancelProbeReasoning().catch(() => {})
    }
  }, [cancelProbeReasoning])

  const activeReceipt = probeReceipt && sameModelIdentity(probeReceipt.identity, model)
    ? probeReceipt.result
    : null
  const supportsProbe = model.protocol === 'openai' && model.provider !== 'novelai'
  const canProbe = supportsProbe
    && parseHttpEndpoint(model.baseUrl) !== null
    && model.modelName.trim().length > 0
    && hasRequiredApiKey(model)

  const runProbe = async () => {
    if (!canProbe || probing) return
    const run = probeRunRef.current + 1
    probeRunRef.current = run
    const identity = {
      provider: model.provider,
      protocol: model.protocol,
      baseUrl: model.baseUrl,
      modelName: model.modelName,
    }
    probingRef.current = true
    probeIdentityRef.current = identity
    setProbing(true)
    setProbeReceipt(null)
    try {
      const result = await probeReasoning(model)
      if (probeRunRef.current !== run || !sameModelIdentity(identity, latestIdentityRef.current)) return
      setProbeReceipt({ identity, result })
    } catch (error) {
      if (probeRunRef.current !== run || !sameModelIdentity(identity, latestIdentityRef.current)) return
      setProbeReceipt({
        identity,
        result: {
          status: 'error',
          attempts: [],
          error: error instanceof Error ? error.message.slice(0, 120) : 'PROBE_FAILED',
        },
      })
    } finally {
      if (probeRunRef.current === run) {
        probingRef.current = false
        probeIdentityRef.current = null
        setProbing(false)
      }
    }
  }

  const applyProbeResult = () => {
    if (!activeReceipt || activeReceipt.status !== 'probed' || !activeReceipt.mapping || !activeReceipt.provenance) return
    if (!sameModelIdentity(probeReceipt!.identity, model)) return
    onModelChange({
      ...model,
      reasoningMapping: activeReceipt.mapping,
      reasoningMappingProvenance: activeReceipt.provenance,
    })
    setProbeReceipt(null)
    setMappingDraft(null)
    setMappingError(false)
  }

  const canonicalJson = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
    if (value && typeof value === 'object') {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
      return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
    }
    return JSON.stringify(value)
  }

  const applyMapping = () => {
    try {
      const raw = mappingDraft ?? JSON.stringify(model.reasoningMapping ?? null, null, 2)
      const value: unknown = raw.trim() ? JSON.parse(raw) : undefined
      if (value !== undefined && value !== null && (!isReasoningMapping(value)
        || !reasoningAdapterFitsProtocol(model.protocol, value.adapter))) throw new Error('mapping')
      const nextMapping = value == null ? undefined : value as ModelProfile['reasoningMapping']
      const unchanged = nextMapping !== undefined
        && model.reasoningMapping !== undefined
        && canonicalJson(model.reasoningMapping) === canonicalJson(nextMapping)
      onModelChange({
        ...model,
        reasoningMapping: nextMapping,
        reasoningMappingProvenance: nextMapping === undefined
          ? undefined
          : unchanged ? model.reasoningMappingProvenance : { source: 'manual' },
        ...(nextMapping === undefined ? { reasoningAutoProbe: undefined } : {}),
      })
      if (nextMapping === undefined) onClearReasoningMapping?.()
      setMappingDraft(null)
      setMappingError(false)
    } catch { setMappingError(true) }
  }

  const probeStatusLabel = (status: ReasoningProbeStatus) => ({
    probed: text('已探测到可控参数', 'Controllable parameters found', '制御可能なパラメーターを検出'),
    'non-reasoning': text('未检测到思考输出', 'No reasoning output detected', '思考出力は検出されませんでした'),
    inconclusive: text('本次探测未能得出结论', 'Probe was inconclusive', '今回の検証では判断できませんでした'),
    unobservable: text('端点未上报思考用量', 'Endpoint hides reasoning usage', '思考使用量が取得できません'),
    uncontrollable: text('未找到有效的控制参数', 'No working control parameter found', '有効な制御パラメーターが見つかりません'),
    'unsupported-protocol': text('当前协议暂不支持探测', 'Probe unsupported for this protocol', 'このプロトコルは計測非対応です'),
    error: text('探测失败', 'Probe failed', '計測に失敗しました'),
  }[status])

  const attemptOutcomeLabel = (outcome: ReasoningProbeOutcome) => ({
    passed: text('通过', 'Passed', '有効'),
    'silent-ignore': text('忽略未生效', 'Ignored', '無視'),
    rejected: text('被拒收', 'Rejected', '拒否'),
    error: text('错误', 'Error', 'エラー'),
    'invalid-output': text('输出异常', 'Invalid output', '出力異常'),
  }[outcome])

  const mappingSourceLabel = {
    manual: text('手动设置', 'Manual setting', '手動設定'),
    preset: text('资料匹配', 'Catalog match', '資料に基づく判定'),
    probed: text('实测匹配', 'Probed match', '実測に基づく判定'),
    none: text('未识别 / 服务默认', 'Unknown / provider default', '未認識 / サービスのデフォルト'),
  }[mappingSource]
  const effortLabel = (value: ReasoningEffort | EffectiveReasoningEffort | null): string => {
    if (value === null) return '—'
    return {
      off: text('关闭', 'Off', 'オフ'),
      low: text('低', 'Low', '低'),
      medium: text('中', 'Medium', '中'),
      high: text('高', 'High', '高'),
      xhigh: text('极高', 'XHigh', '極めて高い'),
      max: text('最高', 'Max', '最高'),
    }[value]
  }
  const drafting = resolveReasoningPolicy({ model, creativeStrategy, stage: 'drafting' })
  const planning = resolveReasoningPolicy({
    model,
    creativeStrategy,
    stage: 'planning',
  })
  const review = resolveReasoningPolicy({
    model,
    creativeStrategy,
    stage: 'review',
  })
  const extraction = resolveReasoningPolicy({
    model,
    creativeStrategy,
    stage: 'extraction',
  })

  const statusLabel = (status: ReasoningResolutionStatus) => ({
    mapped: text('已映射', 'Mapped', 'マッピング済み'),
    capped: text('已限制', 'Capped', '制限あり'),
    forced: text('模型强制', 'Model-forced', 'モデルが固定'),
    unsupported: text('未发送 / 供应商默认', 'Not sent / provider default', '未送信 / プロバイダーのデフォルト'),
  }[status])

  const outcome = (
    label: string,
    resolution: typeof drafting,
  ) => (
    <div className="flex items-center justify-between gap-3 text-xs" data-reasoning-status={resolution.status}>
      <span className="text-[var(--ink-3)]">{label}</span>
      <span className="text-right text-[var(--ink)]">
        {effortLabel(resolution.requested)} → {effortLabel(resolution.effective)}
        <span className="ml-1 text-[var(--ink-3)]">({statusLabel(resolution.status)})</span>
        {resolution.providerDirective && <span className="ml-1" data-reasoning-wire>
          {resolution.providerDirective.adapter === 'openai-thinking-budget'
            ? `enable_thinking=${resolution.providerDirective.thinkingBudget > 0}${resolution.providerDirective.thinkingBudget > 0 ? `; thinking_budget=${resolution.providerDirective.thinkingBudget}` : ''}`
            : resolution.providerDirective.adapter === 'gemini-thinking-budget'
            ? `thinking_budget=${resolution.providerDirective.thinkingBudget}`
            : resolution.providerDirective.adapter === 'gemini-thinking-level'
            ? `thinking_level=${resolution.providerDirective.thinkingLevel}`
            : resolution.providerDirective.adapter === 'deepseek-v4-thinking'
              ? `thinking=${resolution.providerDirective.thinking}${resolution.providerDirective.thinking === 'enabled' && resolution.providerDirective.reasoningEffort ? `; reasoning_effort=${resolution.providerDirective.reasoningEffort}` : ''}`
              : resolution.providerDirective.adapter === 'siliconflow-v4-thinking' && resolution.providerDirective.reasoningEffort === 'off'
                ? 'enable_thinking=false'
                : `${resolution.providerDirective.adapter === 'siliconflow-v4-thinking' ? 'enable_thinking=true; ' : ''}${model.protocol === 'openai-responses' ? 'reasoning.effort' : 'reasoning_effort'}=${resolution.providerDirective.reasoningEffort}`}
        </span>}
      </span>
    </div>
  )

  return (
    <div className="space-y-3" data-model-reasoning-override-settings>
      <div>
        <Label>{text('模型推理覆盖', 'Model reasoning override', 'モデルの推論設定を上書き')}</Label>
        <NativeSelect className={SETTINGS_FIELD}
          value={model.reasoningOverride ?? 'auto'}
          onChange={event => onModelChange({
            ...model,
            reasoningOverride: event.target.value as ReasoningOverride,
          })}
          aria-label={text('模型推理覆盖', 'Model reasoning override', 'モデルの推論設定を上書き')}
        >
          <option value="auto">{text('自动（遵循项目与阶段）', 'Auto (project and stage)', '自動（プロジェクトと工程に従う）')}</option>
          <option value="off">{text('关闭', 'Off', 'オフ')}</option>
          <option value="low">{text('低', 'Low', '低')}</option>
          <option value="medium">{text('中', 'Medium', '中')}</option>
          <option value="high">{text('高', 'High', '高')}</option>
          <option value="xhigh">{text('极高', 'XHigh', '極めて高い')}</option>
          <option value="max">{text('最高', 'Max', '最高')}</option>
        </NativeSelect>
        <p className="mt-1 text-[0.7rem] text-[var(--ink-3)]">
          {text(
            '这是请求偏好，不是跨服务商的统一质量刻度；实际值取决于已验证的模型映射。',
            'This is a request preference, not a universal quality scale; the effective value depends on a verified model mapping.',
            'ここで指定するのは希望する推論強度で、プロバイダーに共通の品質尺度ではありません。実際の値はモデルごとに検証されたマッピングで決まります。',
          )}
        </p>
        {mapping?.adapter === 'gemini-thinking-level' && mapping.supportedEfforts.some(e => e === 'off' || e === 'low') && (
          <p className="mt-1 text-[0.7rem] text-[var(--ink-3)]">
            {text(
              'Gemini 3 无法完全关闭思考。选「关闭」时发送该模型支持的最低一档。',
              'Gemini 3 cannot turn thinking fully off. Off sends the lowest level this model supports.',
              'Gemini 3 は思考を完全には無効にできません。「オフ」ではモデルが対応する最低レベルを送信します。',
            )}
          </p>
        )}
      </div>
      <details>
        <summary className="text-xs cursor-pointer">{text('高级参数映射', 'Advanced parameter mapping', '詳細なパラメーターのマッピング')}</summary>
        <p className="text-xs">{text('仅按服务文档填写现有适配器映射；应用后再保存配置。清空恢复自动匹配。', 'Use documented adapter mappings. Apply, then save the profile. Clear to restore automatic matching.', 'サービスのドキュメントに従って既存アダプターのマッピングを入力し、適用してから設定を保存してください。空にすると自動判定に戻ります。')}</p>
        <textarea aria-label={text('推理参数映射 JSON', 'Reasoning mapping JSON', '推論パラメーターのマッピング JSON')} className={cn("w-full font-mono text-xs", SETTINGS_AREA)} rows={6}
          value={mappingDraft ?? JSON.stringify(model.reasoningMapping ?? null, null, 2)}
          onChange={event => { setMappingDraft(event.target.value); setMappingError(false) }} />
        <button type="button" onClick={applyMapping}>{text('应用映射', 'Apply mapping', 'マッピングを適用')}</button>
        {mappingError && <p role="alert">{text('映射无效，未应用。请检查适配器、档位和值类型。', 'Invalid mapping; not applied. Check adapter, efforts and value types.', 'マッピングが無効なため適用できませんでした。アダプター、レベル、値の型を確認してください。')}</p>}
      </details>

      <div className="space-y-1.5 rounded-md bg-[var(--surface)] p-2" aria-label={text('实际生效推理强度', 'Effective reasoning effort', '実際に適用される推論強度')}>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs" data-reasoning-mapping-source={mappingSource}>{mappingSourceLabel}</p>
          {supportsProbe && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canProbe || probing}
              aria-busy={probing || undefined}
              onClick={() => { void runProbe() }}
            >
              {probing
                ? text('探测中…', 'Probing…', '計測中…')
                : text('探测思考控制', 'Probe reasoning control', '思考制御を計測')}
            </Button>
          )}
        </div>
        {supportsProbe && mappingSource === 'preset' && (
          <p className="text-[0.7rem] text-[var(--ink-3)]">
            {text(
              '已有内置资料匹配，探测结果仅供参考。',
              'A built-in catalog match already applies. Probe results are for reference.',
              '組み込み資料と一致済みです。計測結果は参考として表示します。',
            )}
          </p>
        )}
        {activeReceipt && (
          <div className="space-y-2 rounded-md border border-[var(--rule-strong)] bg-[var(--paper)] p-2 text-xs" data-reasoning-probe-receipt={activeReceipt.status}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--ink)]">{probeStatusLabel(activeReceipt.status)}</span>
              {activeReceipt.baseline && (
                <span className="text-[0.7rem] text-[var(--ink-3)]">
                  {text('基线', 'Baseline', '基準')}{text('：', ': ', '：')}
                  {activeReceipt.baseline.reasoningTokens !== null
                    ? `${activeReceipt.baseline.reasoningTokens} tok / `
                    : ''}
                  {activeReceipt.baseline.reasoningChars} ch / {activeReceipt.baseline.elapsedMs}ms
                </span>
              )}
            </div>
            {activeReceipt.error && (
              <p className="text-[0.7rem] text-[var(--ink-2)]">{activeReceipt.error}</p>
            )}
            {activeReceipt.attempts.length > 0 && (
              <ul className="space-y-1">
                {activeReceipt.attempts.map((attempt, idx) => (
                  <li key={`${attempt.axis}-${attempt.adapter}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 text-[0.7rem] text-[var(--ink-2)]">
                    <span className="font-mono text-[var(--ink)]">{attempt.axis}: {attempt.wireSummary}</span>
                    <span className="text-[var(--ink-3)]">
                      {attempt.outcome === 'passed' && attempt.selected === false
                        ? text('通过（未选用）', 'Passed (not selected)', '有効（未採用）')
                        : attemptOutcomeLabel(attempt.outcome)}
                      {attempt.httpStatus !== null ? ` · ${attempt.httpStatus}` : ''}
                      {attempt.reasoningTokens !== null ? ` · ${attempt.reasoningTokens} tok` : ` · ${attempt.reasoningChars} ch`}
                      {` · ${attempt.elapsedMs}ms`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {activeReceipt.status === 'probed' && activeReceipt.mapping && activeReceipt.provenance && (
              <div className="flex items-center justify-end gap-2 pt-1">
                <Button type="button" variant="text" size="sm" onClick={() => setProbeReceipt(null)}>
                  {text('忽略', 'Dismiss', '無視')}
                </Button>
                {!hasPresetMapping && (
                  <Button type="button" variant="secondary" size="sm" onClick={applyProbeResult}>
                    {text('应用实测映射', 'Apply probed mapping', '実測マッピングを適用')}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
        {switchOnly && <p className="text-xs">{text('仅支持思考开关', 'Thinking toggle only', '思考のオン・オフのみ対応')}</p>}
        {mapping?.adapter === 'openai-thinking-budget' && <p className="text-xs">{text(
          '数字预算是应用映射，不是服务对同名档位的定义。思考预算与最终回答上限分别发送。',
          'The numeric budget is an application mapping, not a provider-defined effort. Thinking and final-answer limits are sent separately.',
          '数値の予算はアプリが各レベルに割り当てたもので、サービスが定めた同名レベルの値とは異なります。思考の予算と最終回答の上限は別々に送信します。',
        )}</p>}
        {outcome(text('章节起草', 'Chapter drafting', '章の起草'), drafting)}
        {outcome(text('故事规划', 'Story planning', '物語の計画'), planning)}
        {outcome(text('审稿与修订', 'Review and revision', 'レビューと改稿'), review)}
        {outcome(text('定稿提取', 'Post-finalization extraction', '定稿後の抽出'), extraction)}
        {mappingSource === 'probed' && (planning.status === 'unsupported' || review.status === 'unsupported') && (
          <p className="text-[0.7rem] text-[var(--ink-3)]" data-reasoning-probed-partial>
            {text(
              '部分高档位仍使用服务商默认；如需限制，可手动切换模型推理覆盖。',
              'Some higher stages still use provider default. Switch Model reasoning override manually if you need to limit them.',
              '一部の高レベル工程はプロバイダーのデフォルトのままです。制限したい場合はモデルの推論設定を手動で切り替えてください。',
            )}
          </p>
        )}
      </div>
      <p className="text-[0.7rem] text-[var(--ink-3)]">
        {text(
          '原始推理不会作为章节正文或写入小说长期记忆。',
          'Raw reasoning is not treated as chapter prose or persisted into long-term novel memory.',
          '推論の生データは章の本文にも作品の長期記憶にも保存しません。',
        )}
      </p>
    </div>
  )
}

export default function ReasoningPolicySettings(props: {
  model: ModelProfile
  onModelChange: (model: ModelProfile) => void
  onClearReasoningMapping?: () => void
}) {
  return (
    <div className="space-y-3 rounded-lg border border-[var(--rule)] p-3" data-reasoning-policy-settings>
      <ProjectCreativeStrategySettings />
      <ModelReasoningOverrideSettings {...props} />
    </div>
  )
}
