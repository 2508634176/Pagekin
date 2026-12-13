import { isGenerationModel } from '../../shared/model-stage-routing'
import { useLLMStore } from '../../stores/llm-store'
import { useLocaleStore } from '../../stores/locale-store'
import { navigate } from '../../stores/navigation/navigation-intents'
import { Button } from '../ui/Button'
import { Notice } from '../ui/Notice'

export default function ModelMissingNotice() {
  const text = useLocaleStore(s => s.text)
  const addModel = useLLMStore(s => !s.models.some(isGenerationModel))
  return (
    <Notice
      tone="info"
      title={text('还没有配置 AI 模型', 'No AI model yet', 'AIモデルが未設定です')}
      actions={(
        <Button variant="secondary" size="sm" onClick={() => navigate({ kind: 'settings', section: 'llm', addModel })}>
          {text('添加模型', 'Add a model', 'モデルを追加')}
        </Button>
      )}
    >
      {text('AI 写作、审稿、修稿和填充设定都要用到它。', 'AI writing, reviews, revisions, and setup fill all need one.', 'AIでの執筆、レビュー、改稿、設定の自動入力に必要です。')}
    </Notice>
  )
}
