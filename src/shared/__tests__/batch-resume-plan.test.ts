import { describe, expect, it } from 'vitest'
import { planBatchResume } from '../batch-resume-plan'
import type { GenerationBatchStage, GenerationBatchStall } from '../generation-owner-contract'

describe.each(['drafting', 'finalization'] as const)('停在 %s', stage => {
  const other = stage === 'drafting' ? 'finalization' : 'drafting'
  const plan = (cause: GenerationBatchStall['cause'], configured: string | null, { failed = '甲', inUse = '甲', composed = false } = {}) =>
    planBatchResume({ models: { [stage]: inUse, [other]: '丙' } as Record<GenerationBatchStage, string>, currentChapterRun: { modelId: failed, composed },
      stalled: { stage, chapterNumber: 3, modelId: failed, cause } }, { [stage]: configured, [other]: '丁' } as Record<GenerationBatchStage, string | null>)
  const toYi = { stage, modelId: '乙' }

  it.each(['content-blocked', 'model-missing'] as const)('%s：换过设置就只给换模型，没换过就先去换', cause => {
    expect(plan(cause, '乙')).toEqual({ kind: 'switch', to: toYi })
    expect(plan(cause, '甲')).toEqual({ kind: 'change-model-first', stage, cause })
    expect(plan(cause, null)).toEqual({ kind: 'change-model-first', stage, cause })
  })

  it.each(['provider-failed', 'auth-failed', 'reply-unusable', 'other'] as const)('%s：换过设置就两个都给，没换过只给继续', cause => {
    expect(plan(cause, '乙')).toEqual({ kind: 'continue', alsoOffer: toYi })
    expect(plan(cause, '甲')).toEqual({ kind: 'continue' })
    expect(plan(cause, null)).toEqual({ kind: 'continue' })
  })

  it('已经换成乙，乙又报错：设置没再变就只给继续', () => {
    expect(plan('provider-failed', '乙', { failed: '乙', inUse: '乙' })).toEqual({ kind: 'continue' })
  })

  it('这一章已有写好的正文：停在写稿时不给换模型', () => {
    expect(plan('content-blocked', '乙', { composed: true })).toEqual(stage === 'drafting' ? { kind: 'continue' } : { kind: 'switch', to: toYi })
    expect(plan('other', '乙', { composed: true })).toEqual(stage === 'drafting' ? { kind: 'continue' } : { kind: 'continue', alsoOffer: toYi })
  })
})

it('读不出停在哪个环节：只给继续', () => {
  expect(planBatchResume({ models: { drafting: '甲', finalization: '甲' } }, { drafting: '乙', finalization: '乙' })).toEqual({ kind: 'continue' })
})
