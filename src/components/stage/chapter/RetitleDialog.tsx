import { useId } from 'react'
import { chapterTitleFitsFileName } from '../../../shared/chapter-title-limit'
import { isGenerationModel } from '../../../shared/model-stage-routing'
import { useLLMStore } from '../../../stores/llm-store'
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
  onLeave: () => void
}

const usable = (state: ChoosingTitle, chapterNumber: number) => {
  const title = chosenTitle(state)
  return !state.saving && title !== '' && title !== state.currentTitle && chapterTitleFitsFileName(chapterNumber, title)
}

function TitleChoices({ state, chapterNumber, onSuggest, onChoose, onWrite, onApply, onLeave }: ChoosingProps & { state: ChoosingTitle }) {
  const text = useLocaleStore(s => s.text)
  const name = useId()
  const tooLongId = useId()
  const { currentTitle, suggestions, choice, own, notice, saving } = state
  const tooLong = choice === 'own' && !chapterTitleFitsFileName(chapterNumber, own.trim())
  const option = (title: string, checked: boolean, value: TitleChoice, hint?: string) => (
    <label key={title} className="stage-ch-titleoption">
      <input type="radio" name={name} checked={checked} disabled={saving} onChange={() => onChoose(value)} />
      <span>{title}</span>
      {hint && <small>{hint}</small>}
    </label>
  )
  const status = (message: string, action?: 'retry' | 'settings') => (
    <div className="stage-ch-titlestatus" role="status">
      <span>{message}</span>
      {action === 'retry' && <Button variant="text" size="sm" disabled={saving} onClick={onSuggest}>{text('重试', 'Retry', '再試行')}</Button>}
      {action === 'settings' && <Button variant="text" size="sm" disabled={saving} onClick={() => { onLeave(); navigate({ kind: 'settings', section: 'llm', addModel: !useLLMStore.getState().models.some(isGenerationModel) }) }}>{text('去设置', 'Open Settings', '設定を開く')}</Button>}
    </div>
  )
  const noModel = () => status(text('没有可用模型，请到「设置 → AI 模型」添加或设为默认。', 'No model ready. Add one or set a default in Settings > AI models.', '使えるモデルがありません。「設定 → AIモデル」で追加するか既定にしてください。'), 'settings')
  const failed = (code?: string) => {
    switch (code) {
      case 'GENERATION_PROVIDER_AUTH_FAILED': return status(text('API Key 无效或没余额，请查「设置 → AI 模型」。', 'API key rejected or out of credit. Check Settings > AI models.', 'API Keyが使えないか残高不足です。「設定 → AIモデル」で確認してください。'), 'settings')
      case 'GENERATION_CONTEXT_LENGTH_EXCEEDED': return status(text('正文超出模型上限，请到「设置 → AI 模型」换一个。', 'This chapter is too long for the model. Switch in Settings > AI models.', 'この章はモデルの上限を超えています。「設定 → AIモデル」で変更してください。'), 'settings')
      case 'GENERATION_MODEL_REQUIRED': return noModel()
      case 'MODEL_NOT_FOUND':
      case 'GENERATION_MODEL_MISSING': return status(text('所选 AI 模型不能用了，请重新选择。', 'The selected AI model is unavailable. Choose another.', '選択したAIモデルは使えません。選び直してください。'), 'settings')
      case 'NETWORK_ERROR': return status(text('连不上模型服务，请检查网络后重试。', 'Can’t reach the model service. Check your network and retry.', 'モデルサービスに接続できません。ネットワークを確認して再試行してください。'), 'retry')
      default: return status(text('AI 没拟成，请重试。', 'AI couldn’t suggest titles. Please retry.', '候補を出せませんでした。再試行してください。'), 'retry')
    }
  }
  const suggested = () => {
    switch (suggestions.kind) {
      case 'reading': return status(text('正在按正文拟章名…', 'Suggesting titles from the text…', '本文から章タイトルを考えています…'))
      case 'ready': return suggestions.titles.filter(title => title !== currentTitle)
        .map(title => option(title, typeof choice === 'object' && choice.candidate === title, { candidate: title }))
      case 'none': return status(text('这次没拟出能用的章名。', 'No usable titles this time.', '使える候補が出ませんでした。'), 'retry')
      case 'failed': return failed(suggestions.code)
      case 'no-model': return noModel()
      case 'empty-body': return status(text('正文还是空的，先写正文。', 'The chapter is empty. Write it first.', '本文が空です。先に本文を書いてください。'))
    }
  }

  return (
    <>
      {notice && <Notice tone="warn" title={notice} />}
      <div className="stage-ch-titles" role="radiogroup" aria-label={text('章名', 'Chapter title', '章タイトル')}>
        {option(currentTitle || text('还没有章名', 'No title yet', '章タイトル未設定'), choice === 'current', 'current', text('保持现名', 'Keep current', '今のまま'))}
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
        {tooLong && <p id={tooLongId} className="stage-ch-titletoolong" role="status">{text('章名太长，请改短一点。', 'Title too long. Please shorten it.', '章タイトルが長すぎます。短くしてください。')}</p>}
      </div>
    </>
  )
}

export default function RetitleDialog({ state, onClose, ...choosing }: ChoosingProps & {
  state: ChapterRetitleState
  onClose: () => void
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
          <Button variant="primary" onClick={() => { choosing.onLeave(); navigate({ kind: 'stage', stage: 'blueprint' }) }}>{text('去蓝图页', 'Go to blueprint', 'ブループリントへ')}</Button>
        </>
      )}
    >
      {state.kind === 'choosing'
        ? <TitleChoices state={state} {...choosing} />
        : <Notice tone="warn" title={text('蓝图有没保存的修改，先保存或放弃。', 'Save or discard the blueprint changes first.', '先にブループリントの変更を保存または破棄してください。')} />}
    </InkDialog>
  )
}
