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
          <h3 id={titleId} className="run-card-title">{text('正在整理知识库，可以照常写', 'Tidying the knowledge base. You can keep writing', 'ナレッジベースを整理しています。執筆は続けられます')}</h3>
          <p className="run-card-meta">
            {stopping
              ? text('做完这一步就停，下次存资料时接着整理', 'Stops after this step and resumes the next time material is saved', 'この手順が終わると停止し、次に資料を保存したときに再開します')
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
