import { discardAllEditorChanges } from '../../stores/editor-discard'
import { flushUnsavedEdits } from '../../stores/unsaved-edits-mirror'

export async function discardChangesThenRequestInstall(
  requestInstall: () => Promise<void>,
): Promise<void> {
  discardAllEditorChanges()
  await flushUnsavedEdits()
  await requestInstall()
}
