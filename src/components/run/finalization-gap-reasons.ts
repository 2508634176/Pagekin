import type { LocalizedText } from '../../i18n/core'
import type { ErrorDisplayLocale } from '../../i18n/types'
import { finalizationStepErrorMessage } from '../../services/workflows/workflow-utils'
import { charactersMissed, type FinalizationGap } from '../../shared/finalization-gap'
import { postProcessStepName } from '../../shared/run-step-names'

export function finalizationGapReasons(gap: FinalizationGap, locale: ErrorDisplayLocale, text: LocalizedText): string[] {
  const onlyCharacters = gap.unfinished.length === 1 && charactersMissed(gap)
  return gap.unfinished.map(step => {
    const reason = finalizationStepErrorMessage(locale, step.error, text)
    return onlyCharacters ? reason : `${postProcessStepName(locale, step.key, step)}${text('：', ': ', '：')}${reason}`
  })
}
