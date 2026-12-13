import { useId } from 'react'
import { chapterTitleByteLimit, chapterTitleFitsFileName } from '../../../shared/chapter-title-limit'
import { useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { InkDialog } from '../InkDialog'
import { isComposing } from '../shortcut-keys'
import { chosenTitle, type ChapterRetitleState, type ChoosingTitle, type TitleChoice } from './use-chapter-retitle'

interface ChoosingProps {
  chapterNumber: number
  onSuggest: () => void
  onChoose: (choice: TitleChoice) => void
  onWrite: (title: string) => void
  onApply: () => void
}

const usable = (state: ChoosingTitle, chapterNumber: number) => {
  const title = chosenTitle(state)
  return !state.saving && title !== '' && title !== state.currentTitle && chapterTitleFitsFileName(chapterNumber, title)
}

function TitleChoices({ state, chapterNumber, onSuggest, onChoose, onWrite, onApply }: ChoosingProps & { state: ChoosingTitle }) {
  const text = useLocaleStore(s => s.text)
  const name = useId()
  const tooLongId = useId()
  const { currentTitle, suggestions, choice, own, notice, saving } = state
  const tooLong = !chapterTitleFitsFileName(chapterNumber, own.trim())
  const limit = chapterTitleByteLimit(chapterNumber)
  const characters = Math.floor(limit / 3)
  const option = (title: string, checked: boolean, value: TitleChoice, hint?: string) => (
    <label key={title} className="stage-ch-titleoption">
      <input type="radio" name={name} checked={checked} disabled={saving} onChange={() => onChoose(value)} />
      <span>{title}</span>
      {hint && <small>{hint}</small>}
    </label>
  )
  const status = (message: string, retry = false) => (
    <div className="stage-ch-titlestatus" role="status">
      <span>{message}</span>
      {retry && <Button variant="text" size="sm" disabled={saving} onClick={onSuggest}>{text('重试', 'Retry', '再試行')}</Button>}
    </div>
  )
  const suggested = () => {
    switch (suggestions.kind) {
      case 'reading': return status(text('正在按正文拟章名…', 'Suggesting titles from the text…', '本文から章タイトルを考えています…'))
      case 'ready': return suggestions.titles.filter(title => title !== currentTitle)
        .map(title => option(title, typeof choice === 'object' && choice.candidate === title, { candidate: title }))
      case 'none': return status(text('这次没拟出能用的章名。', 'No usable titles this time.', '使える候補が出ませんでした。'), true)
      case 'failed': return status(suggestions.reason, true)
      case 'no-model': return status(text('还没有生成模型，AI 拟不了章名。', 'No generation model yet, so AI cannot suggest titles.', '生成モデルがないため、AIの候補は出せません。'))
      case 'empty-body': return status(text('正文还是空的，AI 拟不了章名。', 'The chapter is empty, so AI cannot suggest titles.', '本文が空のため、AIの候補は出せません。'))
    }
  }

  return (
    <>
      {notice && <Notice tone="warn" title={notice} />}
      <div className="stage-ch-titles" role="radiogroup" aria-label={text('章名', 'Chapter title', '章タイトル')}>
        {option(currentTitle, choice === 'current', 'current', text('保持现名', 'Keep current', '今のまま'))}
        {suggested()}
        <div className="stage-ch-titleoption">
          <input type="radio" name={name} checked={choice === 'own'} disabled={saving} aria-label={text('用自拟的', 'Use my own', '自分で付けたもの')} onChange={() => onChoose('own')} />
          <input
            type="text"
            className="stage-ch-owntitle"
            value={own}
            readOnly={saving}
            aria-label={text('自拟章名', 'Your own title', '自分で付ける章タイトル')}
            aria-invalid={tooLong}
            aria-describedby={tooLong ? tooLongId : undefined}
            placeholder={text('也可以自己拟一个章名', 'Or write your own title', '自分で付けることもできます')}
            onClick={() => onChoose('own')}
            onChange={event => onWrite(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || isComposing({ isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode })) return
              event.preventDefault()
              if (usable(state, chapterNumber)) onApply()
            }}
          />
        </div>
        {tooLong && <p id={tooLongId} className="stage-ch-titletoolong" role="status">{text(`太长了，最多约 ${characters} 个汉字。`, `Too long. Use at most ${limit} letters.`, `長すぎます。全角で${characters}文字以内にしてください。`)}</p>}
      </div>
    </>
  )
}

export default function RetitleDialog({ state, onClose, onLeave, ...choosing }: ChoosingProps & {
  state: ChapterRetitleState
  onClose: () => void
  onLeave: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const saving = state.kind === 'choosing' && state.saving
  const closeButton = <Button variant="secondary" disabled={saving} onClick={onClose}>{text('关闭', 'Close', '閉じる')}</Button>

  return (
    <InkDialog
      open
      onOpenChange={open => { if (!open && !saving) onClose() }}
      keepOnOutsideClick
      title={text('改章名', 'Rename chapter', '章タイトルを変更')}
      footer={state.kind === 'choosing' ? (
        <>
          {closeButton}
          {state.suggestions.kind === 'ready' && <Button variant="secondary" disabled={saving} onClick={choosing.onSuggest}>{text('再来一组', 'Try again', '別の候補を出す')}</Button>}
          <Button variant="primary" disabled={!usable(state, choosing.chapterNumber)} onClick={choosing.onApply}>{text('用这个章名', 'Use this title', 'このタイトルにする')}</Button>
        </>
      ) : (
        <>
          {closeButton}
          <Button variant="primary" onClick={() => { onLeave(); navigate({ kind: 'stage', stage: 'blueprint' }) }}>{text('去蓝图页', 'Go to blueprint', 'ブループリントへ')}</Button>
        </>
      )}
    >
      {state.kind === 'choosing'
        ? <TitleChoices state={state} {...choosing} />
        : <Notice tone="warn" title={text('蓝图里这一章有没保存的修改，先保存或放弃。', 'This chapter’s blueprint has unsaved changes. Save or discard them first.', 'この章のブループリントに未保存の変更があります。先に保存するか破棄してください。')} />}
    </InkDialog>
  )
}
