import type { ModelProfile } from '../../../shared/ipc-channels'
import { useLocaleStore } from '../../../stores/locale-store'
import { Notice } from '../../ui/Notice'

export default function ModelConnectedNotice({ model }: { model: ModelProfile }) {
  const text = useLocaleStore(s => s.text)
  const name = model.name || model.modelName
  return <Notice tone="ok" title={text(`「${name}」已连通`, `“${name}” is connected`, `「${name}」に接続できました`)} />
}
