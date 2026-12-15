import { resultFailure } from '../i18n/app-errors'
import type { Failure } from '../shared/failure'

export function draftWriteFailure(result: { failure?: Failure }): Failure | undefined {
  const failure = resultFailure(result)
  return failure?.code === 'DRAFT_WRITE_FAILED' ? undefined : failure
}
