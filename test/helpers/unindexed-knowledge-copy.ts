import { getProjectDataRoot } from '../../electron/services/project-data-locator'
import { readKnowledgeCopy, writeKnowledgeCopy } from '../../electron/vector-store'

export function leaveCopyUnindexed(projectPath: string, docId: string, content: string): void {
  const storage = getProjectDataRoot(projectPath)
  writeKnowledgeCopy(storage, docId, { ...readKnowledgeCopy(storage, docId)!, content, edited: true, indexDirty: true })
}
