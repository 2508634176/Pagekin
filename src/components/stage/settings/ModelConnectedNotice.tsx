import type { ModelProfile } from '../../../shared/ipc-channels'
import { resolveModelProfileReasoningSource } from '../../../shared/provider-presets'
import { resolveReasoningPolicy } from '../../../shared/reasoning-policy'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { Notice } from '../../ui/Notice'

const AUTO_PROBE_STAGES = ['drafting', 'planning', 'review', 'extraction'] as const

export default function ModelConnectedNotice({ model }: { model: ModelProfile }) {
  const text = useLocaleStore(s => s.text)
  const autoProbePhase = useLLMStore(s => s.autoProbeStates[model.id]?.phase)
  const creativeStrategy = useProjectStore(s => s.currentProject?.novelConfig.creativeStrategy ?? 'auto')
  const name = model.name || model.modelName

  const isRunning = autoProbePhase === 'running'
  const showProbed = autoProbePhase === 'probed' && resolveModelProfileReasoningSource(model) === 'probed'
  const fullCoverage = showProbed && AUTO_PROBE_STAGES.every(
    stage => resolveReasoningPolicy({ model, creativeStrategy, stage }).status !== 'unsupported',
  )

  return (
    <Notice tone="ok" title={text(`「${name}」已连通`, `“${name}” is connected`, `「${name}」に接続できました`)}>
      {isRunning && (
        <p data-auto-probe-notice="running">
          {text(
            '正在自动适配思考控制（会发送几次很短的测试请求）…',
            'Adapting reasoning control automatically (a few short test requests will be sent)…',
            '思考制御を自動で調整しています（短いテストリクエストを数回送信します）…',
          )}
        </p>
      )}
      {showProbed && (
        <p data-auto-probe-notice={fullCoverage ? 'probed-full' : 'probed-partial'}>
          {fullCoverage
            ? text(
                '已自动适配思考控制，后续按各环节推荐档位运行。',
                'Reasoning control adapted automatically. Each stage will use its recommended level.',
                '思考制御を自動で調整しました。各工程は推奨レベルで動作します。',
              )
            : text(
                '已自动适配思考控制（部分环节仍按服务商默认）。',
                'Reasoning control adapted automatically (some stages still use provider default).',
                '思考制御を自動で調整しました（一部の工程はプロバイダーのデフォルトのままです）。',
              )}
        </p>
      )}
    </Notice>
  )
}
