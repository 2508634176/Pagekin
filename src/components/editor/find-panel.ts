import { getSearchQuery, replaceAll, replaceNext, type SearchQuery } from '@codemirror/search'
import type { EditorState } from '@codemirror/state'
import type { EditorView, Panel, ViewUpdate } from '@codemirror/view'

interface Match { from: number; to: number; precise?: boolean }

export interface FindState {
  query: SearchQuery
  readOnly: boolean
  total: number
  current: number
  replaced: number | null
}

function matchesOf(query: SearchQuery, state: EditorState): Match[] {
  const matches: Match[] = []
  if (!query.valid) return matches
  const cursor = query.getCursor(state)
  for (let next = cursor.next(); !next.done; next = cursor.next()) {
    matches.push(next.value)
  }
  return matches
}

const sameSearch = (a: SearchQuery, b: SearchQuery) =>
  a.search === b.search && a.caseSensitive === b.caseSensitive && a.regexp === b.regexp && a.wholeWord === b.wholeWord

export class FindPanelHandle implements Panel {
  readonly dom = document.createElement('div')
  readonly top = true
  private matches: Match[]
  private state: FindState
  private readonly listeners = new Set<() => void>()

  constructor(readonly view: EditorView, private readonly onDestroy: (panel: FindPanelHandle) => void) {
    this.dom.className = 'cm-find'
    const query = getSearchQuery(view.state)
    this.matches = matchesOf(query, view.state)
    this.state = this.read(view.state, query, null)
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getState = () => this.state

  update({ state, startState, docChanged, selectionSet, transactions }: ViewUpdate) {
    const query = getSearchQuery(state)
    if (!docChanged && query === this.state.query && !selectionSet && state.readOnly === startState.readOnly) return
    const searchChanged = !sameSearch(query, this.state.query)
    let { replaced } = this.state
    if (transactions.some(transaction => transaction.isUserEvent('input.replace.all'))) replaced = this.matches.filter(match => match.precise).length
    else if (docChanged || searchChanged || selectionSet) replaced = null
    if (docChanged || searchChanged) this.matches = matchesOf(query, state)
    this.publish(this.read(state, query, replaced))
  }

  replaceNext() {
    const { doc } = this.view.state
    const stuck = this.matches.length > 0 && !this.matches.some(match => match.precise)
    replaceNext(this.view)
    if (stuck && this.view.state.doc === doc) this.publish({ ...this.state, replaced: 0 })
  }

  replaceAll() {
    if (!replaceAll(this.view)) this.publish({ ...this.state, replaced: this.matches.length > 0 ? 0 : null })
  }

  destroy() {
    this.onDestroy(this)
  }

  private publish(state: FindState) {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  private read(state: EditorState, query: SearchQuery, replaced: number | null): FindState {
    const { from, to } = state.selection.main
    return {
      query,
      readOnly: state.readOnly,
      total: this.matches.length,
      current: this.matches.findIndex(match => match.from === from && match.to === to) + 1,
      replaced,
    }
  }
}
