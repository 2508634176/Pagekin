import type { ModelProfile } from '../../src/shared/ipc-channels'
import { isReasoningAutoProbeRecord } from '../../src/shared/reasoning-types'

export type StoredModelProfile = Omit<ModelProfile, 'protocol' | 'purposes'> &
  Partial<Pick<ModelProfile, 'protocol' | 'purposes'>>

export function normalizeModelProfiles(models: readonly StoredModelProfile[]): ModelProfile[] {
  return models.map(({ protocol = 'openai', purposes = ['generation'], reasoningAutoProbe, ...profile }) => ({
    ...profile,
    protocol,
    purposes,
    ...(isReasoningAutoProbeRecord(reasoningAutoProbe) ? { reasoningAutoProbe } : {}),
  }))
}
