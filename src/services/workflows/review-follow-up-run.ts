import { create } from 'zustand'

export type FollowUpLaunch = { runId: string } | { unchanged: true }

interface FollowUpRunsState {
  byCycle: Record<string, FollowUpLaunch>
  record: (cycleId: string, launch: FollowUpLaunch) => void
}

export const useFollowUpRuns = create<FollowUpRunsState>(set => ({
  byCycle: {},
  record: (cycleId, launch) => set(state => ({ byCycle: { ...state.byCycle, [cycleId]: launch } })),
}))

