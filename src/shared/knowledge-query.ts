import type { ReviewRevisionMaterials } from './review-revision-generation'

const KNOWLEDGE_QUERY_FIELD_KINDS = ['author-hint', 'names', 'title', 'events', 'author-request'] as const
export type KnowledgeQueryFieldKind = (typeof KNOWLEDGE_QUERY_FIELD_KINDS)[number]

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

export function reviewKnowledgeQuery({ source, blueprints, authorInputs, operation, confirmation, recheck }:
  Pick<ReviewRevisionMaterials, 'source' | 'blueprints' | 'authorInputs' | 'operation' | 'confirmation' | 'recheck'>): KnowledgeQuery | null {
  if (recheck) return null
  const blueprint = blueprints.find(item => item.chapterNumber === source.chapterNumber)
  const request = [
    ...(operation === 'refine-draft' ? authorInputs.map(input => input.text) : []),
    ...(confirmation?.snapshot.items.filter(item => item.decision === 'apply').map(item => item.description) ?? []),
    confirmation?.snapshot.authorGuidance ?? '',
  ].map(text => text.trim()).filter(Boolean).join(' ')
  const chapter = blueprint ? writingKnowledgeQuery(blueprint).fields : []
  return { version: 2, fields: [...chapter, ...(request ? [{ kind: 'author-request' as const, text: request }] : [])] }
}

export function textKnowledgeQuery(text: string): KnowledgeQuery {
  return { version: 2, fields: [{ kind: 'author-request', text }] }
}

export function isKnowledgeQuery(value: unknown): value is KnowledgeQuery {
  const query = value as KnowledgeQuery | null | undefined
  return query?.version === 2 && Array.isArray(query.fields)
    && query.fields.every(field => KNOWLEDGE_QUERY_FIELD_KINDS.includes(field?.kind) && typeof field.text === 'string')
}

export function knowledgeQueryText(query: KnowledgeQuery): string {
  return query.fields.map(field => field.text).join(' ')
}

function wordTerms(word: string, kind: KnowledgeQueryFieldKind): string[] {
  const chars = Array.from(word)
  if (!/\p{Script=Han}/u.test(word) || chars.length <= 2) return [word]
  const bigrams = chars.slice(1).map((char, index) => chars[index] + char)
  return kind === 'author-hint' ? [word, ...bigrams] : bigrams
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
