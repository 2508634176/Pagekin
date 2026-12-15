import type { PlanningImportConflict, SameNameChoice } from '../../../shared/planning-import'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { InkDialog } from '../InkDialog'

interface SameNameDialogProps {
  conflicts: PlanningImportConflict[] | null
  onChoose: (choice: SameNameChoice) => void
}

export function SameNameDialog({ conflicts, onChoose }: SameNameDialogProps) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(activeInterfaceLocale)
  const details = ({ importedAt, edited }: PlanningImportConflict['documents'][number]) => {
    const at = new Date(importedAt)
    const when = at.toLocaleString(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    return [
      at.getTime() > 0 && text(`${when} 导入`, `Imported ${when}`, `${when}にインポート`),
      edited && text('改过', 'Edited', '編集済み'),
    ].filter(Boolean).join(' · ')
  }
  return (
    <InkDialog
      open={conflicts !== null}
      onOpenChange={open => { if (!open) onChoose('cancel') }}
      title={text('知识库里已有同名资料', 'Material with this name already exists', '同じ名前の資料があります')}
      description={text('新的内容和旧的不一样。', 'The new content differs from the old.', '新しい内容は古い資料と異なります。')}
      footer={(
        <>
          <Button variant="text" onClick={() => onChoose('cancel')}>{text('取消', 'Cancel', 'キャンセル')}</Button>
          <Button variant="danger" onClick={() => onChoose('replace')}>{text('替换旧的', 'Replace the old', '古い資料を置き換え')}</Button>
          <Button variant="primary" onClick={() => onChoose('keep')}>{text('两份都留', 'Keep both', '両方残す')}</Button>
        </>
      )}
    >
      <ul className="stage-kb-same" tabIndex={0} aria-label={text('旧的资料', 'Old material', '古い資料')}>
        {conflicts?.flatMap(({ fileName, documents }) => documents.map(document => (
          <li key={document.id}>
            <b>{fileName}</b>
            <span>{details(document)}</span>
          </li>
        )))}
      </ul>
      <p className="pi-dialog-text">{text('替换后，旧的和里面的修改无法恢复。', 'Replacing permanently removes the old material and its edits.', '置き換えると、古い資料とその編集内容は元に戻せません。')}</p>
    </InkDialog>
  )
}
