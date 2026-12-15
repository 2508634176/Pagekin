import { useId } from 'react'
import { ipc } from '../../../services/ipc-client'
import type { KnowledgeTidyProgress } from '../../../shared/ipc-channels'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'

export function KnowledgeTidyCard({ progress }: { progress: KnowledgeTidyProgress }) {
  const text = useLocaleStore(s => s.text)
  const titleId = useId()
  const { projectPath, step, total, stopping } = progress
  return (
    <article className="run-card" aria-labelledby={titleId}>
      <header className="run-card-head">
        <div className="run-card-heading">
          <h3 id={titleId} className="run-card-title">{step === 1
            ? text('资料已存好，正在整理知识库', 'Your material is saved. Tidying the knowledge base', '資料は保存済みです。ナレッジベースを整理しています')
            : text('正在整理知识库，可以照常写', 'Tidying the knowledge base. You can keep writing', 'ナレッジベースを整理しています。執筆は続けられます')}</h3>
          <p className="run-card-meta" role="status">
            {stopping
              ? text('做完这一步就停，以后会再整理', 'Stops after this step and tidies again later', 'この手順が終わると停止します。整理はまた後で行います')
              : text(`第 ${step} 步，共 ${total} 步`, `Step ${step} of ${total}`, `全${total}手順中の${step}番目`)}
          </p>
        </div>
        {!stopping && (
          <div className="run-card-actions">
            <Button variant="text" size="sm" aria-label={text('停止整理知识库', 'Stop tidying the knowledge base', 'ナレッジベースの整理を停止')} onClick={() => void ipc.invoke('kb:tidy-stop', projectPath)}>
              {text('停止', 'Stop', '停止')}
            </Button>
          </div>
        )}
      </header>
    </article>
  )
}
