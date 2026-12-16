import { ipc } from '../services/ipc-client'
import type { KnowledgeTidyProgress } from '../shared/ipc-channels'
import { createProjectProgressStore } from './project-progress-store'

export const { store: useKnowledgeTidyStore, show: showKnowledgeTidy, useCurrent: useKnowledgeTidy } = createProjectProgressStore<KnowledgeTidyProgress>()

export function followKnowledgeTidy(): () => void {
  return ipc.on('kb:tidy-progress', showKnowledgeTidy)
}
