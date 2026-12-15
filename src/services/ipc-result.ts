import { authorError, catalogNote, failureOr, resultFailure } from '../i18n/app-errors'
import { AuthorNote, authorOwned, type Failure } from '../shared/failure'
import { currentInterfaceLocale } from '../stores/locale-store'

export interface IpcMutationResult {
  success: boolean
  error?: string
  failure?: Failure
}

export type ActionName = readonly [zhCN: string, enUS: string, jaJP: string]

export function requireIpcSuccess<T extends IpcMutationResult>(
  result: T,
  unexplained: ActionName | AuthorNote,
): T {
  if (result.success) return result
  const failure = resultFailure(result)
  const note = AuthorNote.minted(unexplained) ? unexplained : catalogNote('error.actionFailed', {
    actionZh: authorOwned(unexplained[0]), actionEn: authorOwned(unexplained[1]), actionJa: authorOwned(unexplained[2]),
  })
  throw authorError(currentInterfaceLocale(), failureOr(note, failure))
}
