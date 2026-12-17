import { useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent } from 'react'
import { closeSearchPanel, findNext, findPrevious, replaceNext, SearchQuery, setSearchQuery } from '@codemirror/search'
import { runScopeHandlers } from '@codemirror/view'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import type { LocalizedText } from '../../i18n/core'
import { pluralEn } from '../../shared/plural-en'
import { useLocaleStore } from '../../stores/locale-store'
import { proseFindLabel } from '../stage/chapter/prose-find-label'
import { isComposing, isTextEntry } from '../stage/shortcut-keys'
import { Button } from '../ui/Button'
import { Check } from '../ui/Check'
import type { FindPanelHandle, FindState } from './find-panel'

function findStatus({ query, total, current, replaced }: FindState, text: LocalizedText): string {
  if (replaced !== null) return text(`已替换 ${replaced} 处`, `Replaced ${replaced}`, `${replaced}件を置換しました`)
  if (!query.search) return ''
  if (!query.valid) return text('正则写法有误', 'Invalid regex', '正規表現に誤りがあります')
  if (total === 0) return text('没找到', 'No matches', '見つかりません')
  if (current === 0) return text(`共 ${total} 处`, `${total} ${pluralEn(total, 'match', 'matches')}`, `全${total}件`)
  return text(`第 ${current} 处，共 ${total} 处`, `${current} of ${total}`, `${total}件中${current}件目`)
}

const isUndoKey = (event: KeyboardEvent) => (event.ctrlKey || event.metaKey) && !event.altKey && /^[zy]$/i.test(event.key)

export default function FindPanel({ panel }: { panel: FindPanelHandle }) {
  const text = useLocaleStore(s => s.text)
  const state = useSyncExternalStore(panel.subscribe, panel.getState)
  const searchRef = useRef<HTMLInputElement>(null)
  const { view } = panel
  const { query, readOnly } = state

  useLayoutEffect(() => {
    searchRef.current?.focus({ preventScroll: true })
    searchRef.current?.select()
  }, [])

  const change = (patch: Partial<Pick<SearchQuery, 'search' | 'replace' | 'caseSensitive' | 'regexp' | 'wholeWord'>>) => {
    const { search, replace, caseSensitive, regexp, wholeWord } = query
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search, replace, caseSensitive, regexp, wholeWord, ...patch })) })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isComposing(event.nativeEvent)) return
    const field = isTextEntry(event.target) ? (event.target as HTMLInputElement).name : null
    if (runScopeHandlers(view, event.nativeEvent, 'search-panel')) event.preventDefault()
    else if (!field && isUndoKey(event) && runScopeHandlers(view, event.nativeEvent, 'editor')) event.preventDefault()
    else if (field && event.key === 'Enter') {
      event.preventDefault()
      if (field === 'replace') replaceNext(view)
      else (event.shiftKey ? findPrevious : findNext)(view)
    }
  }

  const findLabel = text('查找', 'Find', '検索')
  const replaceLabel = text('替换', 'Replace', '置換')
  return (
    <div role="search" className="cm-search" aria-label={proseFindLabel({ replace: !readOnly }, text)} onKeyDown={onKeyDown}>
      <div className="cm-search-row">
        <input ref={searchRef} main-field="true" type="text" name="search" className="pi-input" aria-label={findLabel} placeholder={findLabel}
          autoComplete="off" spellCheck={false} value={query.search} onChange={event => change({ search: event.target.value })} />
        <Button variant="icon" size="sm" name="prev" aria-label={text('上一处', 'Previous match', '前の一致')} onClick={() => findPrevious(view)}><ChevronUp aria-hidden="true" /></Button>
        <Button variant="icon" size="sm" name="next" aria-label={text('下一处', 'Next match', '次の一致')} onClick={() => findNext(view)}><ChevronDown aria-hidden="true" /></Button>
        <span role="status" className="cm-search-status">{findStatus(state, text)}</span>
      </div>
      <div className="cm-search-row cm-search-options">
        <Check label={text('区分大小写', 'Match case', '大文字と小文字を区別')} checked={query.caseSensitive} onChange={caseSensitive => change({ caseSensitive })} />
        <Check label={text('正则表达式', 'Regex', '正規表現')} checked={query.regexp} onChange={regexp => change({ regexp })} />
        <Check label={text('全词匹配', 'Whole word', '単語全体')} checked={query.wholeWord} onChange={wholeWord => change({ wholeWord })} />
      </div>
      {!readOnly && (
        <div className="cm-search-row">
          <input type="text" name="replace" className="pi-input" aria-label={replaceLabel} placeholder={replaceLabel}
            autoComplete="off" spellCheck={false} value={query.replace} onChange={event => change({ replace: event.target.value })} />
          <Button variant="text" size="sm" name="replace" onClick={() => replaceNext(view)}>{replaceLabel}</Button>
          <Button variant="text" size="sm" name="replaceAll" onClick={() => panel.replaceAll()}>{text('全部替换', 'Replace all', 'すべて置換')}</Button>
        </div>
      )}
      <Button variant="icon" size="sm" name="close" className="cm-search-close" aria-label={text('关闭查找', 'Close find', '検索を閉じる')} onClick={() => closeSearchPanel(view)}><X aria-hidden="true" /></Button>
    </div>
  )
}
