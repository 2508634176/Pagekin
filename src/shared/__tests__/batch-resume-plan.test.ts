import { expect, it } from 'vitest'
import { planBatchResume } from '../batch-resume-plan'
import type { GenerationBatchStall } from '../generation-owner-contract'

const plan = (cause: GenerationBatchStall['cause'], configured: string | null, { failed = '甲', inUse = '甲', stage = 'finalization' as GenerationBatchStall['stage'] } = {}) =>
  planBatchResume({ models: { drafting: '甲', finalization: inUse }, stalled: { stage, chapterNumber: 3, modelId: failed, cause } }, configured)
const toYi = { stage: 'finalization', modelId: '乙' }

it.each(['content-blocked', 'model-missing'] as const)('%s：换过设置就只给换模型，没换过就先去换', cause => {
  expect(plan(cause, '乙')).toEqual({ kind: 'switch', to: toYi })
  expect(plan(cause, '甲')).toEqual({ kind: 'change-model-first', cause })
  expect(plan(cause, null)).toEqual({ kind: 'change-model-first', cause })
})

it.each(['provider-failed', 'auth-failed', 'reply-unusable'] as const)('%s：换过设置就两个都给，没换过只给继续', cause => {
  expect(plan(cause, '乙')).toEqual({ kind: 'continue', alsoOffer: toYi })
  expect(plan(cause, '甲')).toEqual({ kind: 'continue' })
  expect(plan(cause, null)).toEqual({ kind: 'continue' })
})

it('已经换成乙，乙又报错：设置没再变就只给继续', () => {
  expect(plan('provider-failed', '乙', { failed: '乙', inUse: '乙' })).toEqual({ kind: 'continue' })
})

it('停下的原因和模型无关，或停在写稿：只给继续', () => {
  expect(planBatchResume({ models: { drafting: '甲', finalization: '甲' } }, '乙')).toEqual({ kind: 'continue' })
  for (const cause of ['content-blocked', 'provider-failed', 'auth-failed', 'model-missing'] as const)
    expect(plan(cause, '乙', { stage: 'drafting' })).toEqual({ kind: 'continue' })
})
