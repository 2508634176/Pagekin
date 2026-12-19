import type { ModelProfile } from '../../src/shared/ipc-channels'
import { isMatchingAutoProbeRecord } from '../../src/shared/reasoning-auto-probe'

export type StoredModelProfile = Omit<ModelProfile, 'protocol' | 'purposes'> &
  Partial<Pick<ModelProfile, 'protocol' | 'purposes'>>

export function normalizeModelProfiles(models: readonly StoredModelProfile[]): ModelProfile[] {
  return models.map(({ protocol = 'openai', purposes = ['generation'], reasoningAutoProbe, ...profile }) => {
    const base: ModelProfile = {
      ...profile,
      protocol,
      purposes,
    }
    if (reasoningAutoProbe === undefined) return base
    const candidate: ModelProfile = { ...base, reasoningAutoProbe }
    return isMatchingAutoProbeRecord(candidate) ? candidate : base
  })
}
