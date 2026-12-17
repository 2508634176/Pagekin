import { getSearchQuery, type SearchQuery } from '@codemirror/search'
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
    const match: Match = next.value
    if (match.precise !== false) matches.push(match)
  }
  return matches
}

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
    const queryChanged = query !== this.state.query
    if (!docChanged && !queryChanged && !selectionSet && state.readOnly === startState.readOnly) return
    const replacing = transactions.some(transaction => transaction.isUserEvent('input.replace.all'))
    const replaced = replacing ? this.matches.length : docChanged || queryChanged || selectionSet ? null : this.state.replaced
    if (docChanged || queryChanged) this.matches = matchesOf(query, state)
    this.state = this.read(state, query, replaced)
    for (const listener of this.listeners) listener()
  }

  destroy() {
    this.onDestroy(this)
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
