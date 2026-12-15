import { resultFailure } from '../i18n/app-errors'
import type { Failure } from '../shared/failure'

const GENERIC_WRITE_FAILURES: ReadonlySet<string> = new Set(['BLUEPRINT_WRITE_FAILED', 'PROJECT_CORE_WRITE_FAILED'])

export function specificWriteFailure(result: { failure?: Failure }): Failure | undefined {
  const failure = resultFailure(result)
  return failure?.code && GENERIC_WRITE_FAILURES.has(failure.code) ? undefined : failure
}
