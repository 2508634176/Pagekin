import { localize, type Locale, type LocalizedText } from '../../i18n/core'
import { planFinalizationRetry } from '../../shared/finalization-step-error'
import type { StageNotice } from '../../shared/ipc-channels'
import type { WorkflowRun } from '../../stores/workflow-store'
import type { ErrorDisplayLocale } from '../../i18n/types'
import { postProcessStepName } from '../../shared/run-step-names'
import { finalizationStepErrorMessage, type PostProcessStatus } from './workflow-utils'

export type BackgroundNotice =
  | { stage: 'draft' | 'review' | 'revise' | 'finalize'; chapterNumber: number }
  | { stage: 'batch'; startChapter: number; endChapter: number }

export const FINALIZE_POST_PROCESS_KEY = 'finalizePostProcess'

export interface FinalizeOutcome {
  chapterNumber: number
  steps: Readonly<Record<string, Pick<PostProcessStatus['steps'][string], 'storedLabel' | 'ok' | 'error'>>>
}

export interface FinalizationGap {
  chapterNumber: number
  unfinished: { key: string; storedLabel: string; error?: string }[]
  retryable: boolean
}

export function finalizationGap({ status, finalizeOutcome }: Pick<WorkflowRun, 'status' | 'finalizeOutcome'>): FinalizationGap | null {
  if (status !== 'completed' || !finalizeOutcome) return null
  const { chapterNumber, steps } = finalizeOutcome
  const { card, retired } = planFinalizationRetry(steps)
  const unfinished = Object.entries(steps).filter(([key, step]) => !step.ok && !retired.has(key))
    .map(([key, { storedLabel, error }]) => ({ key, storedLabel, error }))
  return unfinished.length > 0 ? { chapterNumber, unfinished, retryable: card.length > 0 } : null
}

const charactersMissed = (gap: FinalizationGap) => gap.unfinished.some(step => step.key === 'character_cards')

export function finalizationGapLabel(gap: FinalizationGap, text: LocalizedText): string {
  const count = gap.unfinished.length
  return charactersMissed(gap)
    ? text('角色没更新', 'Characters not updated', '人物は未更新')
    : text(`有${count === 1 ? '一' : ` ${count} `}步没完成`, `${count} ${count === 1 ? 'step' : 'steps'} not finished`, `${count}ステップ未完了`)
}

export function finalizationGapAction(gap: FinalizationGap, text: LocalizedText): string {
  return gap.retryable ? text('去重试', 'Go to retry', '再試行へ') : text('去查看', 'View', '確認する')
}

export function finalizationGapReasons(gap: FinalizationGap, locale: ErrorDisplayLocale, text: LocalizedText): string[] {
  return gap.unfinished.map(step => {
    const reason = finalizationStepErrorMessage(locale, step.error, text)
    return gap.unfinished.length === 1 && charactersMissed(gap) ? reason : `${postProcessStepName(locale, step.key, step)}${text('：', ': ', '：')}${reason}`
  })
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

const STAGE_NAME = {
  draft: ['写作', 'draft'],
  review: ['审稿', 'review'],
  revise: ['修稿', 'revision'],
  finalize: ['定稿', 'finalization'],
} as const

export function stageNotice(
  locale: Locale,
  notice: BackgroundNotice,
  run: Pick<WorkflowRun, 'status' | 'steps' | 'finalizeOutcome'>,
): StageNotice | null {
  if (run.status !== 'completed' && run.status !== 'failed') return null
  const text = (zh: string, en: string) => localize(locale, zh, en)
  const done = text('回到书童查看结果。', 'Return to Pagekin to see the result.')
  const why = text('回到书童查看原因。', 'Return to Pagekin to see why.')

  if (notice.stage === 'batch') {
    const { startChapter, endChapter } = notice
    if (run.status === 'completed') {
      return {
        title: startChapter === endChapter
          ? text(`第 ${startChapter} 章批量创作完成`, `Batch writing finished for chapter ${startChapter}`)
          : text(`第 ${startChapter} 至 ${endChapter} 章批量创作完成`, `Batch writing finished for chapters ${startChapter}–${endChapter}`),
        body: done,
      }
    }
    const finished = run.steps.filter(step => step.status === 'completed').length
    const stoppedAt = Math.min(startChapter + finished, endChapter)
    return {
      title: text(`批量创作停在第 ${stoppedAt} 章`, `Batch writing stopped at chapter ${stoppedAt}`),
      body: finished === 0 ? why : text(
        `已完成 ${finished} 章，回到书童查看原因。`,
        `${finished} ${finished === 1 ? 'chapter is' : 'chapters are'} done. Return to Pagekin to see why.`,
      ),
    }
  }

  const { chapterNumber } = notice
  const [zh, en] = STAGE_NAME[notice.stage]
  if (run.status === 'failed') {
    return { title: text(`第 ${chapterNumber} 章${zh}没完成`, `Chapter ${chapterNumber} ${en} didn't finish`), body: why }
  }
  const gap = finalizationGap(run)
  if (gap) {
    return {
      title: finalizationGapTitle(gap, text),
      body: gap.retryable ? text('回到书童查看并重试。', 'Return to Pagekin to check and retry.') : why,
    }
  }
  return { title: text(`第 ${chapterNumber} 章${zh}完成`, `Chapter ${chapterNumber} ${en} finished`), body: done }
}
