export type KnowledgeQueryFieldKind = 'author-hint' | 'names' | 'title' | 'events' | 'author-request'

export interface KnowledgeQueryField {
  readonly kind: KnowledgeQueryFieldKind
  readonly text: string
}

export interface KnowledgeQuery {
  readonly version: 2
  readonly fields: readonly KnowledgeQueryField[]
}

export const MAX_KNOWLEDGE_TERMS = 48
const AUTHOR_HINT_TERMS = 24
const AUTHOR_HINT_END = '\u2029'

const WHOLE_WORD_KINDS: ReadonlySet<KnowledgeQueryFieldKind> = new Set(['author-hint', 'names'])

export function writingKnowledgeQuery(chapter: {
  knowledgeQueryHint?: string
  title: string
  keyEvents: string
  characters: readonly string[]
}): KnowledgeQuery {
  const fields: KnowledgeQueryField[] = [
    { kind: 'author-hint', text: chapter.knowledgeQueryHint?.trim() ?? '' },
    { kind: 'title', text: chapter.title },
    { kind: 'events', text: chapter.keyEvents },
    { kind: 'names', text: chapter.characters.join(' ') },
  ]
  return { version: 2, fields: fields
    .map(field => ({ ...field, text: field.text.replaceAll(AUTHOR_HINT_END, ' ') }))
    .filter(field => field.text) }
}

export function textKnowledgeQuery(text: string): KnowledgeQuery {
  const hintEnd = text.indexOf(AUTHOR_HINT_END)
  if (hintEnd < 0) return { version: 2, fields: [{ kind: 'author-request', text }] }
  return { version: 2, fields: [
    { kind: 'author-hint', text: text.slice(0, hintEnd) },
    { kind: 'author-request', text: text.slice(hintEnd + AUTHOR_HINT_END.length) },
  ] }
}

export function knowledgeQueryText(query: KnowledgeQuery): string {
  const textOf = (fields: readonly KnowledgeQueryField[]) => fields.map(field => field.text).filter(Boolean).join(' ')
  const hint = textOf(query.fields.filter(field => field.kind === 'author-hint'))
  const rest = textOf(query.fields.filter(field => field.kind !== 'author-hint'))
  return hint ? hint + AUTHOR_HINT_END + rest : rest
}

function wordTerms(word: string, kind: KnowledgeQueryFieldKind): string[] {
  const chars = Array.from(word)
  if (!/\p{Script=Han}/u.test(word) || chars.length <= 2) return [word]
  const bigrams = chars.slice(1).map((char, index) => chars[index] + char)
  return WHOLE_WORD_KINDS.has(kind) ? [word, ...bigrams] : bigrams
}

function* takeTurns(sources: readonly Iterable<string>[], taken: ReadonlySet<string>): Generator<string> {
  let active = sources.map(source => source[Symbol.iterator]())
  while (active.length) {
    const remaining: typeof active = []
    for (const source of active) {
      let next = source.next()
      while (!next.done && taken.has(next.value)) next = source.next()
      if (next.done) continue
      yield next.value
      remaining.push(source)
    }
    active = remaining
  }
}

function fieldTerms(field: KnowledgeQueryField, minLength: number, taken: ReadonlySet<string>): Generator<string> {
  const words = field.text.match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}-])+/gu) ?? []
  return takeTurns(words.map(word => wordTerms(word, field.kind).filter(term => Array.from(term).length >= minLength)), taken)
}

function selectTerms(query: KnowledgeQuery, minLength: number): string[] {
  const taken = new Set<string>()
  const fill = (fields: readonly KnowledgeQueryField[], limit: number) => {
    for (const term of takeTurns(fields.map(field => fieldTerms(field, minLength, taken)), taken)) {
      taken.add(term)
      if (taken.size >= limit) return
    }
  }
  fill(query.fields.filter(field => field.kind === 'author-hint'), AUTHOR_HINT_TERMS)
  fill(query.fields, MAX_KNOWLEDGE_TERMS)
  return [...taken]
}

export function knowledgeTerms(query: KnowledgeQuery): string[] {
  const terms = selectTerms(query, 2)
  return terms.length ? terms : selectTerms(query, 1)
}
