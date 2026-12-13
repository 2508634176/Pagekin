import type { UnsavedEdits } from '../../src/shared/unsaved-edits'
import { handle } from '../ipc/handle'
import { readUnsavedEdits, setAsideUnsavedEdits, writeUnsavedEdits } from '../services/unsaved-edits-store'

export function registerUnsavedEditsController(): void {
  handle('unsaved-edits:read', async (event, projectId: string) => readUnsavedEdits(event.sender, projectId))
  handle('unsaved-edits:set-aside', async (_event, projectId: string) => setAsideUnsavedEdits(projectId))
  handle('unsaved-edits:write', async (event, projectId: string, edits: UnsavedEdits | null) => (
    { success: writeUnsavedEdits(event.sender, projectId, edits) }
  ))
}
