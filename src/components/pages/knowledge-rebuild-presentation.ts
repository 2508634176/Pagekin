import type { VectorRebuildStatus } from '../../services/knowledge-service'

export interface VectorRebuildPresentation {
  kind: 'resumable' | 'missing-vectors' | 'check-current-model'
  title: { zhCN: string; enUS: string; jaJP: string }
  action: { zhCN: string; enUS: string; jaJP: string }
}

export function getVectorRebuildPresentation(
  status: VectorRebuildStatus | null,
): VectorRebuildPresentation | null {
  if (!status?.embeddingConfigured || !status.canRebuild) return null
  if (status.resumable) {
    return {
      kind: 'resumable',
      title: { zhCN: '检索还没重建完', enUS: 'Search rebuild is unfinished', jaJP: '検索の再構築が途中です' },
      action: { zhCN: '继续重建', enUS: 'Continue rebuilding', jaJP: '再構築を続ける' },
    }
  }
  if (status.vectorlessCount > 0) {
    return {
      kind: 'missing-vectors',
      title: {
        zhCN: '向量索引待补全',
        enUS: 'Vector index needs completion',
        jaJP: 'ベクトルインデックスに不足あり',
      },
      action: {
        zhCN: '检查并重建向量索引',
        enUS: 'Check and rebuild vector index',
        jaJP: 'ベクトルインデックスを確認して再構築',
      },
    }
  }
  return {
    kind: 'check-current-model',
    title: {
      zhCN: '检查当前模型的向量索引',
      enUS: 'Check the current model vector index',
      jaJP: '現在のモデルのベクトルインデックスを確認',
    },
    action: {
      zhCN: '检查并重建向量索引',
      enUS: 'Check and rebuild vector index',
      jaJP: 'ベクトルインデックスを確認して再構築',
    },
  }
}
