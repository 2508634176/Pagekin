export interface LocatedQuote { quote: string; start: number; end: number }
export type QuoteMatching = 'verbatim' | 'lenient'
export interface QuoteLocator {
  locate(quote: string): LocatedQuote | null
  includes(quote: string): boolean
}

const QUOTE_MARK = /["“”„‟＂「」『』〝〞﹁﹂﹃﹄'‘’‚‛＇]/u
const APOSTROPHE = /['’＇]/u
const SPACED_WRITING = /[\p{Script=Latin}\p{N}]/u
const READABLE = /[\p{L}\p{N}]/u

const betweenLetters = (before: string | undefined, after: string | undefined) =>
  before !== undefined && after !== undefined && SPACED_WRITING.test(before) && SPACED_WRITING.test(after)

function comparable(text: string): { text: string; offsets: number[] } {
  const offsets: number[] = []
  let result = '', gap = -1, previous: string | undefined
  const push = (character: string, offset: number) => { result += character; offsets.push(offset) }
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!
    if (/\s/u.test(character)) {
      if (gap < 0) gap = index
      continue
    }
    if (gap >= 0 && betweenLetters(previous, character)) push(' ', gap)
    if (APOSTROPHE.test(character) && betweenLetters(text[index - 1], text[index + 1])) push("'", index)
    else push(QUOTE_MARK.test(character) ? '"' : character, index)
    gap = -1
    previous = character
  }
  return { text: result, offsets }
}

function uniqueIndex(text: string, needle: string): number {
  const start = text.indexOf(needle)
  return start >= 0 && text.indexOf(needle, start + 1) < 0 ? start : -1
}

function unwrapped(quote: string): string {
  return quote.length > 2 && QUOTE_MARK.test(quote[0]!) && QUOTE_MARK.test(quote.at(-1)!) ? quote.slice(1, -1) : ''
}

export function createQuoteLocator(source: string, matching: QuoteMatching = 'lenient'): QuoteLocator {
  const at = (start: number, end: number): LocatedQuote => ({ quote: source.slice(start, end), start, end })
  let cached: ReturnType<typeof comparable> | undefined
  const comparableSource = () => cached ??= comparable(source)
  const needles = (quote: string) => {
    const needle = comparable(quote).text
    return [needle, unwrapped(needle)].filter(candidate => READABLE.test(candidate))
  }
  const verbatim = (quote: string): LocatedQuote | null => {
    const start = source.indexOf(quote)
    if (start >= 0) return at(start, start + quote.length)
    if (!((quote.startsWith('“') && quote.endsWith('”')) || (quote.startsWith('"') && quote.endsWith('"')))) return null
    const inner = quote.slice(1, -1)
    if (!inner.trim()) return null
    const innerStart = uniqueIndex(source, inner)
    return innerStart < 0 ? null : at(innerStart, innerStart + inner.length)
  }
  const lenient = (quote: string): LocatedQuote | null => {
    const { text, offsets } = comparableSource()
    for (const needle of needles(quote)) {
      const start = uniqueIndex(text, needle)
      if (start >= 0) return at(offsets[start]!, offsets[start + needle.length - 1]! + 1)
    }
    return null
  }
  return {
    locate: quote => !quote.trim() ? null : verbatim(quote) ?? (matching === 'lenient' ? lenient(quote) : null),
    includes: quote => source.includes(quote) || needles(quote).some(needle => comparableSource().text.includes(needle)),
  }
}
