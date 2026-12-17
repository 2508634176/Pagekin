import type { GenerationBatchHistory, GenerationBatchModelSwitch, GenerationBatchStall } from './generation-owner-contract'

export type BatchResumePlan =
  | { kind: 'continue'; alsoOffer?: GenerationBatchModelSwitch }
  | { kind: 'switch'; to: GenerationBatchModelSwitch }
  | { kind: 'change-model-first'; cause: Extract<GenerationBatchStall['cause'], 'content-blocked' | 'model-missing'> }

export function planBatchResume({ models, stalled }: Pick<GenerationBatchHistory, 'models' | 'stalled'>, configuredModelId: string | null): BatchResumePlan {
  if (stalled?.stage !== 'finalization') return { kind: 'continue' }
  const switchUnless = (modelId: string): GenerationBatchModelSwitch | undefined =>
    configuredModelId && configuredModelId !== modelId ? { stage: 'finalization', modelId: configuredModelId } : undefined
  if (stalled.cause !== 'content-blocked' && stalled.cause !== 'model-missing') {
    const alsoOffer = switchUnless(models.finalization)
    return { kind: 'continue', ...(alsoOffer ? { alsoOffer } : {}) }
  }
  const to = switchUnless(stalled.modelId)
  return to ? { kind: 'switch', to } : { kind: 'change-model-first', cause: stalled.cause }
}
