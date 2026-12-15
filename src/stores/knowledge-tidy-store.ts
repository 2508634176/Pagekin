import { create } from 'zustand'
import { ipc } from '../services/ipc-client'
import type { KnowledgeTidyProgress } from '../shared/ipc-channels'
import { sameProjectPathKey } from '../shared/project-session-context'
import { useProjectStore } from './project-store'

export const useKnowledgeTidyStore = create<{ progress: KnowledgeTidyProgress | null }>(() => ({ progress: null }))

export function followKnowledgeTidy(): () => void {
  return ipc.on('kb:tidy-progress', progress => useKnowledgeTidyStore.setState({ progress }))
}

export function useKnowledgeTidy(): KnowledgeTidyProgress | null {
  const projectPath = useProjectStore(s => s.currentProject?.path)
  const progress = useKnowledgeTidyStore(s => s.progress)
  return progress && sameProjectPathKey(progress.projectPath, projectPath) ? progress : null
}
