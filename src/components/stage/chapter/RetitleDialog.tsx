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
  const noModel = text('还没配生成模型，可以自己写。', 'No generation model set. Write your own.', '生成モデルが未設定です。自分で付けられます。')
  const status = (message: string, retry = false) => (
    <div className="stage-ch-titlestatus" role="status">
      <span>{message}</span>
      {retry && <Button variant="text" size="sm" disabled={saving} onClick={onSuggest}>{text('重试', 'Retry', '再試行')}</Button>}
    </div>
  )
  const failed = (code?: string) => {
    switch (code) {
      case 'GENERATION_PROVIDER_AUTH_FAILED': return text('API Key 不可用或余额不足，请到设置检查。', 'API key rejected or out of credit. Check Settings.', 'API Keyが使えないか残高不足です。設定を確認してください。')
      case 'GENERATION_CONTEXT_LENGTH_EXCEEDED': return text('这一章超出模型长度上限，可以自己写。', 'This chapter is too long for the model. Write your own.', 'この章はモデルの上限を超えています。自分で付けられます。')
      case 'NETWORK_ERROR': return text('连不上模型服务，可以重试或自己写。', 'Can’t reach the model. Retry or write your own.', 'モデルに接続できません。再試行するか、自分で付けてください。')
      case 'GENERATION_MODEL_MISSING': return noModel
      default: return text('AI 没拟成，可以重试或自己写。', 'AI couldn’t suggest titles. Retry or write your own.', '候補を出せませんでした。再試行するか、自分で付けてください。')
    }
  }
  const suggested = () => {
    switch (suggestions.kind) {
      case 'reading': return status(text('正在按正文拟章名…', 'Suggesting titles from the text…', '本文から章タイトルを考えています…'))
      case 'ready': return suggestions.titles.filter(title => title !== currentTitle)
        .map(title => option(title, typeof choice === 'object' && choice.candidate === title, { candidate: title }))
      case 'none': return status(text('这次没拟出能用的章名。', 'No usable titles this time.', '使える候補が出ませんでした。'), true)
      case 'failed': return status(failed(suggestions.code), true)
      case 'no-model': return status(noModel)
      case 'empty-body': return status(text('正文还是空的，可以自己写。', 'The chapter is empty. Write your own.', '本文が空です。自分で付けられます。'))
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
        : <Notice tone="warn" title={text('蓝图有没保存的修改，先保存或放弃。', 'Save or discard the blueprint changes first.', '先にブループリントの変更を保存または破棄してください。')} />}
    </InkDialog>
  )
}
