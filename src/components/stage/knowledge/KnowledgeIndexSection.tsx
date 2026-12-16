import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import type { LocalizedText } from '../../../i18n/core'
import type { InterfaceLocale } from '../../../i18n/types'
import type { VectorRebuildStatus } from '../../../services/knowledge-service'
import { getVectorRebuildPresentation, type VectorRebuildPresentation } from '../../pages/knowledge-rebuild-presentation'
import { Button } from '../../ui/Button'
import { StopRebuildButton } from '../run/KnowledgeRebuildCard'
import { rebuildDone, rebuildProgressText } from '../run/run-format'
import { useKnowledgeIndex } from './use-knowledge-base'
import { pluralEn } from '../../../shared/plural-en'
import type { ProjectData } from '../../../shared/ipc-channels'

export default function KnowledgeIndexSection() {
  const project = useProjectStore(s => s.currentProject)
  return <KnowledgeIndexSectionSession key={`${project?.id}\0${project?.sessionLease}\0${project?.path}`} project={project} />
}

function KnowledgeIndexSectionSession({ project }: { project: ProjectData | null }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(activeInterfaceLocale)
  const { status, statusError, backfilling, rebuilding, loadStatus, backfill } = useKnowledgeIndex()
  const presentation = getVectorRebuildPresentation(status)
  const sectionTitle = text('当前作品的检索索引', 'Search index of the current book', 'この作品の検索インデックス')
  const { title, description } = rebuilding
    ? {
        title: text('正在重建检索，可以照常写', 'Rebuilding search. You can keep writing', '検索を再構築しています。執筆は続けられます'),
        description: rebuildProgressText(rebuilding, text, locale),
      }
    : {
        title: presentation ? text(presentation.title.zhCN, presentation.title.enUS, presentation.title.jaJP) : sectionTitle,
        description: indexDescription(project !== null, presentation?.kind, status, text, locale),
      }

  return (
    <section className="stage-set-rows" aria-label={sectionTitle}>
      <div className="stage-set-row">
        <div>
          <h3 className="stage-set-row-title">{title}</h3>
          <p className="stage-set-row-desc">{description}</p>
          {statusError && <p role="alert" className="stage-set-error">{statusError}</p>}
        </div>
        {rebuilding ? (
          <div className="stage-set-row-ctl"><StopRebuildButton variant="secondary" projectPath={rebuilding.projectPath} /></div>
        ) : presentation && (
          <div className="stage-set-row-ctl">
            <Button variant="secondary" size="sm" disabled={backfilling} aria-busy={backfilling || undefined} onClick={() => void backfill().then(loadStatus)}>
              {backfilling ? text('检查与重建中…', 'Checking and rebuilding…', '確認・再構築中…') : text(presentation.action.zhCN, presentation.action.enUS, presentation.action.jaJP)}
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

function indexDescription(opened: boolean, kind: VectorRebuildPresentation['kind'] | undefined, status: VectorRebuildStatus | null, text: LocalizedText, locale: InterfaceLocale): string {
  if (!opened) return text('打开一部作品后，可以在这里检查它的检索索引。', 'Open a book to check its search index here.', '作品を開くと、ここで検索インデックスを確認できます。')
  if (!kind || !status) return text('配置并启用检索模型后，可以在这里检查和补全当前作品的检索索引。', 'Once a retrieval model is set up, check and complete the current book’s search index here.', '検索モデルを設定して有効にすると、この作品の検索インデックスを確認し、不足分を補えます。')
  const { totalChunks: total, vectorlessCount } = status
  if (kind === 'resumable') {
    const done = rebuildDone({ done: total - vectorlessCount, total }, text, locale)
    return text(`${done}，继续时只补剩下的。`, `${done}. Continuing indexes only the rest.`, `${done}。続けると残りだけを補います。`)
  }
  if (kind === 'missing-vectors') return text(`当前作品有 ${vectorlessCount} 段资料还没有按检索模型建立索引；检查后会安全补全或重建。`, `${vectorlessCount} ${pluralEn(vectorlessCount, 'passage')} of the current book ${pluralEn(vectorlessCount, 'is', 'are')} not indexed for the retrieval model yet. The check completes or rebuilds the index safely.`, `この作品の資料のうち${vectorlessCount}件には、検索モデルのインデックスがありません。確認後、不足分を補うか、安全に再構築します。`)
  return text('换了检索模型后，用一段本地资料确认它的索引是否需要重建；需要时先完整建好新索引再切换。', 'After changing the retrieval model, one local passage confirms whether the index must be rebuilt. If so, a complete new index is built before search switches.', '検索モデルを変更したら、ローカルの資料を1件使って再構築が必要か確認します。必要な場合は新しいインデックスが完成してから切り替えます。')
}
