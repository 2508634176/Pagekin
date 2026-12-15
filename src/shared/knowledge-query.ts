export type KnowledgeQueryFieldKind = 'author-hint' | 'names' | 'title' | 'events' | 'review-focus' | 'author-request' | 'review-items'

export interface KnowledgeQueryField {
  readonly kind: KnowledgeQueryFieldKind
  readonly text: string
}

export interface KnowledgeQuery {
  readonly version: 2
  readonly fields: readonly KnowledgeQueryField[]
}

export const MAX_KNOWLEDGE_TERMS = 48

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
  return { version: 2, fields: fields.filter(field => field.text) }
}

export function textKnowledgeQuery(text: string): KnowledgeQuery {
  return { version: 2, fields: [{ kind: 'author-request', text }] }
}

export function knowledgeQueryText(query: KnowledgeQuery): string {
  return query.fields.map(field => field.text).filter(Boolean).join(' ')
}

function wordTerms(word: string, kind: KnowledgeQueryFieldKind): string[] {
  const chars = Array.from(word)
  if (!/\p{Script=Han}/u.test(word) || chars.length <= 2) return [word]
  const bigrams = chars.slice(1).map((char, index) => chars[index] + char)
  return WHOLE_WORD_KINDS.has(kind) ? [word, ...bigrams] : bigrams
}

function fieldTerms(field: KnowledgeQueryField, meaningfulOnly: boolean): string[] {
  const words = field.text.match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}-])+/gu) ?? []
  const queues = words.map(word => wordTerms(word, field.kind).filter(term => !meaningfulOnly || Array.from(term).length >= 2))
  return roundRobin(queues, Number.POSITIVE_INFINITY)
}

function roundRobin(queues: readonly (readonly string[])[], limit: number): string[] {
  const taken = new Set<string>()
  const cursors = queues.map(() => 0)
  while (taken.size < limit && cursors.some((cursor, index) => cursor < queues[index].length)) {
    for (const [index, queue] of queues.entries()) {
      while (cursors[index] < queue.length && taken.has(queue[cursors[index]])) cursors[index]++
      if (cursors[index] < queue.length && taken.size < limit) taken.add(queue[cursors[index]++])
    }
  }
  return [...taken]
}

export function knowledgeTerms(query: KnowledgeQuery): string[] {
  const meaningful = query.fields.map(field => fieldTerms(field, true))
  const queues = meaningful.some(terms => terms.length) ? meaningful : query.fields.map(field => fieldTerms(field, false))
  return roundRobin(queues, MAX_KNOWLEDGE_TERMS)
}
