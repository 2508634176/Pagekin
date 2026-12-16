import { ipc } from '../services/ipc-client'
import type { KnowledgeRebuildProgress } from '../shared/ipc-channels'
import { createProjectProgressStore } from './project-progress-store'

export const { store: useKnowledgeRebuildStore, show: showKnowledgeRebuild, useCurrent: useKnowledgeRebuild } = createProjectProgressStore<KnowledgeRebuildProgress>()

export function followKnowledgeRebuild(): () => void {
  return ipc.on('kb:rebuild-progress', showKnowledgeRebuild)
}
