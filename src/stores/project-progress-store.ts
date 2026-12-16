import { create } from 'zustand'
import { projectPathKey } from '../shared/project-session-context'
import { useProjectStore } from './project-store'

export function createProjectProgressStore<Progress extends { projectPath: string }>() {
  const store = create<{ byProject: ReadonlyMap<string, Progress> }>(() => ({ byProject: new Map() }))
  return {
    store,
    show(update: Progress | { projectPath: string; ended: true }): void {
      store.setState(({ byProject }) => {
        const next = new Map(byProject)
        const key = projectPathKey(update.projectPath)!
        if ('ended' in update) next.delete(key)
        else next.set(key, update)
        return { byProject: next }
      })
    },
    useCurrent(): Progress | undefined {
      const key = projectPathKey(useProjectStore(s => s.currentProject?.path))
      return store(s => key ? s.byProject.get(key) : undefined)
    },
  }
}
