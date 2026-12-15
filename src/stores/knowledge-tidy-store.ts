import { create } from 'zustand'
import { ipc } from '../services/ipc-client'
import type { KnowledgeTidyProgress, KnowledgeTidyUpdate } from '../shared/ipc-channels'
import { projectPathKey } from '../shared/project-session-context'
import { useProjectStore } from './project-store'

export const useKnowledgeTidyStore = create<{ byProject: ReadonlyMap<string, KnowledgeTidyProgress> }>(() => ({ byProject: new Map() }))

export function showKnowledgeTidy(update: KnowledgeTidyUpdate): void {
  useKnowledgeTidyStore.setState(({ byProject }) => {
    const next = new Map(byProject)
    const key = projectPathKey(update.projectPath)!
    if ('ended' in update) next.delete(key)
    else next.set(key, update)
    return { byProject: next }
  })
}

export function followKnowledgeTidy(): () => void {
  return ipc.on('kb:tidy-progress', showKnowledgeTidy)
}

export function useKnowledgeTidy(): KnowledgeTidyProgress | undefined {
  const key = projectPathKey(useProjectStore(s => s.currentProject?.path))
  return useKnowledgeTidyStore(s => key ? s.byProject.get(key) : undefined)
}
