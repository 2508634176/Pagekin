import type { GenerationBatchHistory, GenerationBatchModelSwitch, GenerationBatchStage, GenerationBatchStall } from './generation-owner-contract'

export type BatchResumePlan =
  | { kind: 'continue'; alsoOffer?: GenerationBatchModelSwitch }
  | { kind: 'switch'; to: GenerationBatchModelSwitch }
  | { kind: 'change-model-first'; stage: GenerationBatchStage; cause: Extract<GenerationBatchStall['cause'], 'content-blocked' | 'model-missing'> }

export function planBatchResume({ models, stalled, currentChapterRun }: Pick<GenerationBatchHistory, 'models' | 'stalled' | 'currentChapterRun'>,
  configured: Record<GenerationBatchStage, string | null>): BatchResumePlan {
  if (!stalled || (stalled.stage === 'drafting' && currentChapterRun?.composed)) return { kind: 'continue' }
  const { stage } = stalled, configuredModelId = configured[stage]
  const switchUnless = (modelId: string): GenerationBatchModelSwitch | undefined =>
    configuredModelId && configuredModelId !== modelId ? { stage, modelId: configuredModelId } : undefined
  if (stalled.cause !== 'content-blocked' && stalled.cause !== 'model-missing') {
    const alsoOffer = switchUnless(models[stage])
    return { kind: 'continue', ...(alsoOffer ? { alsoOffer } : {}) }
  }
  const to = switchUnless(stalled.modelId)
  return to ? { kind: 'switch', to } : { kind: 'change-model-first', stage, cause: stalled.cause }
}
