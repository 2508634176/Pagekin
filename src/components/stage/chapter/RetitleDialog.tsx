import { useId } from 'react'
import { useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { InkDialog } from '../InkDialog'
import type { ChapterRetitleState } from './use-chapter-retitle'

export default function RetitleDialog({ state, onRead, onPick, onApply, onClose, onLeave }: {
  state: ChapterRetitleState
  onRead: () => void
  onPick: (title: string) => void
  onApply: () => void
  onClose: () => void
  onLeave: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const name = useId()
  const saving = state.kind === 'choosing' && state.saving
  const unchanged = text('章名没动。', 'The title is unchanged.', '章タイトルは変わっていません。')
  const closeButton = <Button variant="secondary" disabled={saving} onClick={onClose}>{text('关闭', 'Close', '閉じる')}</Button>
  const retry = <Button variant="primary" onClick={onRead}>{text('重试', 'Retry', '再試行')}</Button>

  const [body, footer] = (() => {
    switch (state.kind) {
      case 'blueprint-unsaved':
        return [
          <Notice tone="warn" title={text('蓝图里这一章有没保存的修改，先保存或放弃。', 'This chapter’s blueprint has unsaved changes. Save or discard them first.', 'この章のブループリントに未保存の変更があります。先に保存するか破棄してください。')} />,
          <>{closeButton}<Button variant="primary" onClick={() => { onLeave(); navigate({ kind: 'stage', stage: 'blueprint' }) }}>{text('去蓝图页', 'Go to blueprint', 'ブループリントへ')}</Button></>,
        ]
      case 'reading':
        return [
          <p className="pi-dialog-text" role="status">{text('正在读本章正文…', 'Reading this chapter…', 'この章の本文を読んでいます…')}</p>,
          <Button variant="secondary" onClick={onClose}>{text('取消', 'Cancel', 'キャンセル')}</Button>,
        ]
      case 'choosing':
        return [
          <>
            {state.notice && <Notice tone="warn" title={state.notice} />}
            <div className="stage-ch-titles" role="radiogroup" aria-label={text('章名候选', 'Title options', '章タイトルの候補')}>
              {[state.currentTitle, ...state.titles].map((title, index) => (
                <label key={title} className="stage-ch-titleoption">
                  <input type="radio" name={name} checked={state.picked === title} disabled={saving} onChange={() => onPick(title)} />
                  <span>{title}</span>
                  {index === 0 && <small>{text('保持现名', 'Keep current', '今のまま')}</small>}
                </label>
              ))}
            </div>
          </>,
          <>
            {closeButton}
            <Button variant="secondary" disabled={saving} onClick={onRead}>{text('再来一组', 'Try again', '別の候補を出す')}</Button>
            <Button variant="primary" disabled={saving || state.picked === state.currentTitle} onClick={onApply}>{text('用这个章名', 'Use this title', 'このタイトルにする')}</Button>
          </>,
        ]
      case 'no-candidates':
        return [<Notice tone="warn" title={text('这次没拟出能用的章名，章名没动。', 'No usable titles this time. The title is unchanged.', '使える候補が出ませんでした。章タイトルは変わっていません。')} />, <>{closeButton}{retry}</>]
      case 'failed':
        return [<Notice tone="warn" title={state.reason}>{unchanged}</Notice>, <>{closeButton}{retry}</>]
    }
  })()

  return (
    <InkDialog
      open
      onOpenChange={open => { if (!open && !saving) onClose() }}
      keepOnOutsideClick
      title={text('重拟章名', 'Retitle chapter', '章タイトルの付け直し')}
      footer={footer}
    >
      {body}
    </InkDialog>
  )
}
