import type { GenerationAuthorInput } from '../../shared/generation-owner-contract'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import type { MainGenerationRunHandle } from '../generation/generation-runtime'
import { ipc } from '../ipc-client'

export async function readContinuationAuthorInputs(session: ProjectSessionContext, restartFrom: MainGenerationRunHandle): Promise<readonly GenerationAuthorInput[] | undefined> {
  const source = await ipc.invokeWithProjectSession(session, 'generation:read-context', { handle: restartFrom })
  const continued = source?.planningContinuation?.nextHandle
  return (continued ? await ipc.invokeWithProjectSession(session, 'generation:read-context', { handle: continued }) : source)?.authorInputs
}
