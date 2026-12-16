import { useId } from 'react'
import { ipc } from '../../../services/ipc-client'
import type { KnowledgeRebuildProgress } from '../../../shared/ipc-channels'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { rebuildProgressText } from './run-format'

export function StopRebuildButton({ projectPath, variant = 'text' }: { projectPath: string; variant?: 'text' | 'secondary' }) {
  const text = useLocaleStore(s => s.text)
  return (
    <Button variant={variant} size="sm" aria-label={text('停止重建检索', 'Stop rebuilding search', '検索の再構築を停止')} onClick={() => void ipc.invoke('kb:rebuild-stop', projectPath)}>
      {text('停止', 'Stop', '停止')}
    </Button>
  )
}

export function KnowledgeRebuildCard({ progress }: { progress: KnowledgeRebuildProgress }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(activeInterfaceLocale)
  const titleId = useId()
  return (
    <article className="run-card" aria-labelledby={titleId}>
      <header className="run-card-head">
        <div className="run-card-heading">
          <h3 id={titleId} className="run-card-title">{text('正在重建检索，可以照常写', 'Rebuilding search. You can keep writing', '検索を再構築しています。執筆は続けられます')}</h3>
          <p className="run-card-meta">{rebuildProgressText(progress, text, locale)}</p>
        </div>
        <div className="run-card-actions"><StopRebuildButton projectPath={progress.projectPath} /></div>
      </header>
    </article>
  )
}
