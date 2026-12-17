import type { LocalizedText } from '../i18n/core'
import { planFinalizationRetry } from './finalization-step-error'

export interface FinalizeOutcome {
  chapterNumber: number
  steps: Readonly<Record<string, { storedLabel: string; ok: boolean; error?: string }>>
}

export interface FinalizationGap {
  chapterNumber: number
  unfinished: { key: string; storedLabel: string; error?: string }[]
  retryable: boolean
}

interface FinalizedRun { type: string; status: string; finalizeOutcome?: FinalizeOutcome }

export function finalizationGap({ status, finalizeOutcome }: Omit<FinalizedRun, 'type'>): FinalizationGap | null {
  return status === 'completed' && finalizeOutcome ? gapOf(finalizeOutcome) : null
}

export function stoppedBatchGap({ type, status, finalizeOutcome }: FinalizedRun): FinalizationGap | null {
  return type === 'batch_generate' && status === 'failed' && finalizeOutcome ? gapOf(finalizeOutcome) : null
}

function gapOf({ chapterNumber, steps }: FinalizeOutcome): FinalizationGap | null {
  const { card, retired } = planFinalizationRetry(steps)
  const unfinished = Object.entries(steps).filter(([key, step]) => !step.ok && !retired.has(key))
    .map(([key, { storedLabel, error }]) => ({ key, storedLabel, error }))
  return unfinished.length > 0 ? { chapterNumber, unfinished, retryable: card.length > 0 } : null
}

export const charactersMissed = (gap: FinalizationGap) => gap.unfinished.some(step => step.key === 'character_cards')

export function finalizationGapLabel(gap: FinalizationGap, text: LocalizedText): string {
  const count = gap.unfinished.length
  return charactersMissed(gap)
    ? text('角色没更新', 'Characters not updated', '人物は未更新')
    : text(`有${count === 1 ? '一' : ` ${count} `}步没完成`, `${count} ${count === 1 ? 'step' : 'steps'} not finished`, `${count}ステップ未完了`)
}

export function finalizationGapAction(gap: FinalizationGap, text: LocalizedText): string {
  return gap.retryable ? text('去重试', 'Go to retry', '再試行へ') : text('去查看', 'View', '確認する')
}

export function finalizationGapTitle(gap: FinalizationGap, text: LocalizedText): string {
  const { chapterNumber } = gap
  const characters = charactersMissed(gap)
  const rest = gap.unfinished.length - (characters ? 1 : 0)
  const restZh = `有${rest === 1 ? '一' : ` ${rest} `}步没完成`
  const restEn = `${rest} ${characters ? 'more ' : ''}${rest === 1 ? "step didn't" : "steps didn't"} finish`
  if (!characters) {
    return text(`第 ${chapterNumber} 章已定稿，${restZh}`, `Chapter ${chapterNumber} finalized, but ${restEn}`, `第${chapterNumber}章は定稿済みですが、${rest}ステップが完了していません`)
  }
  return text(
    `第 ${chapterNumber} 章已定稿，角色没更新${rest > 0 ? `，另${restZh}` : ''}`,
    `Chapter ${chapterNumber} finalized, but characters weren't updated${rest > 0 ? ` and ${restEn}` : ''}`,
    `第${chapterNumber}章は定稿済みですが、人物の状態は未更新です${rest > 0 ? `（ほか${rest}ステップも未完了）` : ''}`,
  )
}
