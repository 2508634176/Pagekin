import { getProjectDataRoot } from '../../electron/services/project-data-locator'
import { readKnowledgeCopy, writeKnowledgeCopy } from '../../electron/vector-store'

export function leaveCopyUnindexed(projectPath: string, docId: string, content: string): void {
  const storage = getProjectDataRoot(projectPath)
  const copy = readKnowledgeCopy(storage, docId)
  if (!copy) throw new Error(`资料 ${docId} 没有原文副本`)
  writeKnowledgeCopy(storage, docId, { ...copy, content, edited: true, indexDirty: true })
}
