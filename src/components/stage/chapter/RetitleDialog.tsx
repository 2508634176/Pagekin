import { useId, useRef } from 'react'
import { failureKey, failureText } from '../../../i18n/app-errors'
import type { MessageKey } from '../../../i18n/core'
import { chapterTitleFitsFileName } from '../../../shared/chapter-title-limit'
import { codeOf, note, type Failure } from '../../../shared/failure'
import { isGenerationModel } from '../../../shared/model-stage-routing'
import type { SettingsSection } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { InkDialog } from '../InkDialog'
import { isComposing } from '../shortcut-keys'
import { chosenTitle, recoveryPendingText, type ChapterRetitleState, type ChoosingTitle, type TitleChoice } from './use-chapter-retitle'

const SUGGEST_FAILED = note('AI 没拟成，请重试。', 'AI couldn’t suggest titles. Please retry.', '候補を出せませんでした。再試行してください。')

const SETTINGS_NAMED_BY: Partial<Record<MessageKey, SettingsSection>> = {
  'error.generationNetworkFailed': 'proxy',
  'error.generationUnreachable': 'proxy',
  'error.generationConnectionInterrupted': 'proxy',
  'error.generationNoResponse': 'proxy',
  'error.proxyUnreachable': 'proxy',
  'error.proxyLoginRequired': 'proxy',
  'error.generationProviderFailed': 'llm',
  'error.generationProviderHttp': 'llm',
  'error.connectionRedirected': 'llm',
  'error.modelEndpointInvalid': 'llm',
  'error.modelOutputLimitInvalid': 'llm',
  'error.kimiTemperatureInvalid': 'llm',
  'error.promptFileDamaged': 'prompts',
  'error.promptFilesDamaged': 'prompts',
  'error.promptFilesDamagedMore': 'prompts',
  'error.generationPromptInvalid': 'prompts',
}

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
  const t = useLocaleStore(s => s.t)
  const name = useId()
  const tooLongId = useId()
  const ownInput = useRef<HTMLInputElement>(null)
  const { currentTitle, suggestions, choice, own, notice, saving } = state
  const tooLong = choice === 'own' && !chapterTitleFitsFileName(chapterNumber, own.trim())
  const option = (title: string, checked: boolean, value: TitleChoice, hint?: string) => (
    <label key={title} className="stage-ch-titleoption">
      <input type="radio" name={name} checked={checked} disabled={saving} onChange={() => onChoose(value)} />
      <span>{title}</span>
      {hint && <small>{hint}</small>}
    </label>
  )
  const status = (message: string, { retry, settings }: { retry?: boolean; settings?: SettingsSection } = {}) => (
    <div className="stage-ch-titlestatus">
      <span role="status">{message}</span>
      {retry && <Button variant="text" size="sm" disabled={saving} onClick={onSuggest}>{text('重试', 'Retry', '再試行')}</Button>}
      {settings && <Button variant="text" size="sm" disabled={saving} onClick={() => { onLeave(); navigate({ kind: 'settings', section: settings, addModel: settings === 'llm' && !useLLMStore.getState().models.some(isGenerationModel) }) }}>{text('去设置', 'Open Settings', '設定を開く')}</Button>}
    </div>
  )
  const noModel = () => status(t('error.generationModelMissing'), { settings: 'llm' })
  const failed = (failure?: Failure) => {
    switch (failure && codeOf(failure)) {
      case 'GENERATION_PROVIDER_AUTH_FAILED': return status(t('error.generationProviderAuthFailed'), { settings: 'llm' })
      case 'GENERATION_CONTEXT_LENGTH_EXCEEDED': return status(text('正文超出模型上限，请到「设置 → AI 模型」换一个。', 'This chapter is too long for the model. Switch in Settings > AI models.', 'この章はモデルの上限を超えています。「設定 → AIモデル」で変更してください。'), { settings: 'llm' })
      case 'GENERATION_MODEL_REQUIRED': return noModel()
      case 'MODEL_NOT_FOUND':
      case 'GENERATION_MODEL_MISSING': return status(t('error.generationModelUnavailable'), { settings: 'llm' })
      default: {
        const key = failure && failureKey(failure)
        return status(failureText(currentInterfaceLocale(), failure, { fallback: SUGGEST_FAILED }), { retry: true, settings: key && SETTINGS_NAMED_BY[key] })
      }
    }
  }
  const suggested = () => {
    switch (suggestions.kind) {
      case 'reading': return status(text('正在按正文拟章名…', 'Suggesting titles from the text…', '本文から章タイトルを考えています…'))
      case 'ready': return suggestions.titles.filter(title => title !== currentTitle)
        .map(title => option(title, typeof choice === 'object' && choice.candidate === title, { candidate: title }))
      case 'none': return status(text('这次没拟出能用的章名。', 'No usable titles this time.', '使える候補が出ませんでした。'), { retry: true })
      case 'failed': return failed(suggestions.failure)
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
        <div
          className="stage-ch-titleoption"
          onClick={event => {
            if (event.target !== event.currentTarget) return
            ownInput.current?.focus()
            onChoose('own')
          }}
        >
          <input type="radio" name={name} checked={choice === 'own'} disabled={saving} aria-label={text('用自拟的', 'Use my own', '自分で付けたもの')} onChange={() => onChoose('own')} />
          <input
            ref={ownInput}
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
      ) : state.kind === 'recovery-pending' ? (
        <>
          {closeButton}
          <Button variant="primary" onClick={() => { choosing.onLeave(); navigate({ kind: 'run', facet: 'output' }) }}>{text('去运行', 'Open Run', '実行を開く')}</Button>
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
        : <Notice tone="warn" title={state.kind === 'recovery-pending' ? recoveryPendingText(text) : text('蓝图有没保存的修改，先保存或放弃。', 'Save or discard the blueprint changes first.', '先にブループリントの変更を保存または破棄してください。')} />}
    </InkDialog>
  )
}
