import { globalEventBus } from '../shared/event-bus'
import type { StateFinding } from '../shared/blueprint-state-check'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import { createGraphGeneration } from './graph-generation'
import { ipc } from './ipc-client'
import { routeModelId } from './model-routing'

export const BATCH_STATE_CHECK_FINALIZATION_ID_KEY = 'batchStateCheckFinalizationId'

export async function readBlueprintStateFindings(session: ProjectSessionContext): Promise<StateFinding[]> {
  const findings = await ipc.invokeWithProjectSession(session, 'graph-generation:state-findings')
  return Array.isArray(findings) ? findings : []
}

export async function triggerBlueprintStateCheck(session: ProjectSessionContext, finalizationId: string): Promise<void> {
  const modelId = routeModelId('blueprint-state-check')
  if (!modelId) return
  const config = await ipc.invoke('config:get').catch(() => null)
  if (!config || config.blueprintStateCheckAfterFinalize === false) return
  const client = createGraphGeneration(session)
  try {
    await client.open({
      input: { kind: 'state-check', finalizationId },
      modelId,
      uiActionNonce: `state-check:${finalizationId}`,
    })
    const recovery = await client.execute()
    if (recovery.result?.kind === 'state-check') {
      globalEventBus.emit('STATE_CHECK_UPDATED', { projectSession: session })
    }
  } catch {
    return
  } finally {
    client.detach()
  }
}
