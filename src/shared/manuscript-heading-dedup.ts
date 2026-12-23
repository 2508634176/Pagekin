import { titleIsOwnChapterNumber } from './chapter-number-title'

export interface LeadingChapterHeadingTarget {
  chapterNumber: number
  chapterTitle: string
  content: string
}

interface ParsedChapterPrefix {
  parsedNumber: number
  afterPrefix: string
}

const FIRST_NON_BLANK_LINE = /^(?:[^\S\r\n]*\r?\n)*([^\r\n]*)/u
const TRAILING_BLANK_LINES = /^\r?\n(?:[^\S\r\n]*\r?\n)*/u
const ATX_OPENING = /^#{1,6}[ \t]+/u
const CHINESE_CHAPTER_PREFIX = /^第[ \t]*([0-9零〇一二两三四五六七八九十百千万]+)[ \t]*章(.*)$/u
const ENGLISH_CHAPTER_PREFIX = /^chapter[ \t]+(.+)$/iu
const CANONICAL_ROMAN = /^m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/u
const STANDALONE_TRAILING = /^(?:[:\-–—]|——)?$/u
const WHITESPACE_SEPARATOR = /^[ \t]+/u
const PUNCTUATION_SEPARATOR = /^[:\-–—]+[ \t]*/u
const MAX_ENGLISH_NUMBER_WORDS = 11
const ENGLISH_WORD_SEPARATOR = /[ \t]+|-/yu
const ENGLISH_WORD = /[a-z]+/iyu

const CHINESE_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}

const CHINESE_SECTION_UNITS: Readonly<Record<string, number>> = {
  十: 10,
  百: 100,
  千: 1000,
}

const ROMAN_VALUES: Readonly<Record<string, number>> = {
  i: 1,
  v: 5,
  x: 10,
  l: 50,
  c: 100,
  d: 500,
  m: 1000,
}

const ENGLISH_ONES: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
}

const ENGLISH_UNDER_TWENTY: Readonly<Record<string, number>> = {
  ...ENGLISH_ONES,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
}

const ENGLISH_TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
}

const ENGLISH_NUMBER_WORDS = new Set([
  ...Object.keys(ENGLISH_UNDER_TWENTY),
  ...Object.keys(ENGLISH_TENS),
  'hundred',
  'thousand',
  'and',
])

function normalizeHeadingText(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase()
}

function parsePositiveInteger(raw: string): number | null {
  if (!/^\d+$/u.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 1 ? value : null
}

function parseChineseUnder10000(raw: string, allowLeadingZero: boolean): number | null {
  if (!raw) return null
  let text = raw
  let sawLeadingZero = false
  if (allowLeadingZero && text.startsWith('零')) {
    sawLeadingZero = true
    text = text.slice(1)
    if (!text) return null
  }
  let total = 0
  let currentDigit: number | null = null
  let lastUnit = 10000
  let sawZero = sawLeadingZero
  for (const ch of text) {
    if (ch === '零') {
      if (currentDigit !== null || sawZero || total === 0) return null
      sawZero = true
      continue
    }
    const digit = CHINESE_DIGITS[ch]
    if (digit !== undefined) {
      if (currentDigit !== null) return null
      currentDigit = digit
      continue
    }
    const unit = CHINESE_SECTION_UNITS[ch]
    if (unit === undefined || unit >= lastUnit) return null
    if (currentDigit === null) {
      if (unit !== 10 || (total !== 0 && !sawZero)) return null
      currentDigit = 1
    }
    total += currentDigit * unit
    currentDigit = null
    lastUnit = unit
    sawZero = false
  }
  if (sawZero && currentDigit === null) return null
  if (currentDigit !== null) {
    if (!sawZero && lastUnit !== 10 && lastUnit !== 10000) return null
    total += currentDigit
  }
  return total
}

function parseChineseNumber(raw: string): number | null {
  const digits = parsePositiveInteger(raw)
  if (digits !== null) return digits
  const normalized = raw.replaceAll('〇', '零').replaceAll('两', '二')
  if (/^[零一二三四五六七八九]+$/u.test(normalized)) {
    const positional = Number(Array.from(normalized, ch => String(CHINESE_DIGITS[ch])).join(''))
    return Number.isSafeInteger(positional) && positional >= 1 ? positional : null
  }
  const wanParts = normalized.split('万')
  if (wanParts.length > 2) return null
  if (wanParts.length === 2) {
    const high = parseChineseUnder10000(wanParts[0]!, false)
    if (high === null || high < 1) return null
    if (!wanParts[1]) return high * 10000
    const low = parseChineseUnder10000(wanParts[1], true)
    return low !== null && low >= 1 ? high * 10000 + low : null
  }
  const parsed = parseChineseUnder10000(normalized, false)
  return parsed !== null && parsed >= 1 ? parsed : null
}

function parseRomanNumber(raw: string): number | null {
  const lower = raw.toLowerCase()
  if (!lower || !CANONICAL_ROMAN.test(lower)) return null
  let total = 0
  for (let index = 0; index < lower.length; index += 1) {
    const current = ROMAN_VALUES[lower[index]!]!
    const next = ROMAN_VALUES[lower[index + 1] ?? ''] ?? 0
    total += current < next ? -current : current
  }
  return total >= 1 ? total : null
}

function parseEnglishUnder1000(words: readonly string[]): number | null {
  if (words.length === 0) return null
  let index = 0
  let total = 0
  if (words[index + 1] === 'hundred') {
    const hundreds = ENGLISH_ONES[words[index]!]
    if (hundreds === undefined) return null
    total += hundreds * 100
    index += 2
    if (words[index] === 'and') {
      if (index + 1 >= words.length) return null
      index += 1
    }
  }
  if (index === words.length) return total > 0 ? total : null
  const underTwenty = ENGLISH_UNDER_TWENTY[words[index]!]
  if (underTwenty !== undefined) {
    return index + 1 === words.length ? total + underTwenty : null
  }
  const tens = ENGLISH_TENS[words[index]!]
  if (tens === undefined) return null
  total += tens
  index += 1
  if (index === words.length) return total
  const ones = ENGLISH_ONES[words[index]!]
  return ones !== undefined && index + 1 === words.length ? total + ones : null
}

function parseEnglishNumberWords(words: readonly string[]): number | null {
  if (words.length === 0) return null
  const thousandIndex = words.indexOf('thousand')
  if (thousandIndex === -1) return parseEnglishUnder1000(words)
  if (words.indexOf('thousand', thousandIndex + 1) !== -1) return null
  const thousands = parseEnglishUnder1000(words.slice(0, thousandIndex))
  if (thousands === null) return null
  const after = words.slice(thousandIndex + 1)
  if (after.length === 0) return thousands * 1000
  if (after[0] === 'and') {
    if (after.length === 1) return null
    const remainder = parseEnglishUnder1000(after.slice(1))
    return remainder !== null && remainder < 100 ? thousands * 1000 + remainder : null
  }
  const remainder = parseEnglishUnder1000(after)
  return remainder !== null ? thousands * 1000 + remainder : null
}

function parseEnglishWordPrefixes(tail: string): ParsedChapterPrefix[] {
  const candidates: ParsedChapterPrefix[] = []
  const words: string[] = []
  let position = 0
  while (position < tail.length && words.length < MAX_ENGLISH_NUMBER_WORDS) {
    let wordStart = position
    if (position > 0) {
      ENGLISH_WORD_SEPARATOR.lastIndex = position
      const sepMatch = ENGLISH_WORD_SEPARATOR.exec(tail)
      if (!sepMatch) break
      wordStart = position + sepMatch[0].length
    }
    ENGLISH_WORD.lastIndex = wordStart
    const wordMatch = ENGLISH_WORD.exec(tail)
    if (!wordMatch) break
    const word = wordMatch[0].toLowerCase()
    if (!ENGLISH_NUMBER_WORDS.has(word)) break
    const wordEnd = wordStart + wordMatch[0].length
    const nextChar = tail[wordEnd]
    if (nextChar !== undefined && !/[ \t:\-–—]/u.test(nextChar)) break
    words.push(word)
    position = wordEnd
    const parsedNumber = parseEnglishNumberWords(words)
    if (parsedNumber !== null) {
      candidates.push({ parsedNumber, afterPrefix: tail.slice(wordEnd) })
    }
  }
  return candidates.reverse()
}

function parseChapterPrefixes(line: string): ParsedChapterPrefix[] {
  const chineseMatch = CHINESE_CHAPTER_PREFIX.exec(line)
  if (chineseMatch) {
    const parsedNumber = parseChineseNumber(chineseMatch[1]!)
    return parsedNumber !== null ? [{ parsedNumber, afterPrefix: chineseMatch[2]! }] : []
  }
  const englishMatch = ENGLISH_CHAPTER_PREFIX.exec(line)
  if (!englishMatch) return []
  const tail = englishMatch[1]!
  const digitsMatch = /^(\d+)(?=$|[ \t:\-–—])/u.exec(tail)
  if (digitsMatch) {
    const parsedNumber = parsePositiveInteger(digitsMatch[1]!)
    return parsedNumber !== null
      ? [{ parsedNumber, afterPrefix: tail.slice(digitsMatch[1]!.length) }]
      : []
  }
  const candidates = parseEnglishWordPrefixes(tail)
  const romanMatch = /^([ivxlcdm]+)(?=$|[ \t:\-–—])/iu.exec(tail)
  if (romanMatch) {
    const parsedNumber = parseRomanNumber(romanMatch[1]!)
    if (parsedNumber !== null) {
      candidates.push({ parsedNumber, afterPrefix: tail.slice(romanMatch[1]!.length) })
    }
  }
  return candidates
}

function matchesDuplicateChapterPrefix(
  parsed: ParsedChapterPrefix,
  chapterNumber: number,
  normalizedTitle: string,
  effectiveTitle: string,
): boolean {
  const { parsedNumber, afterPrefix } = parsed
  const trimmedAfterPrefix = afterPrefix.trim()
  if (parsedNumber === chapterNumber && STANDALONE_TRAILING.test(trimmedAfterPrefix)) {
    return true
  }
  const expectedTitle = parsedNumber === chapterNumber ? normalizedTitle : effectiveTitle
  if (!expectedTitle) return false
  if (WHITESPACE_SEPARATOR.test(afterPrefix)) {
    if (trimmedAfterPrefix && normalizeHeadingText(trimmedAfterPrefix) === expectedTitle) {
      return true
    }
  }
  if (PUNCTUATION_SEPARATOR.test(trimmedAfterPrefix)) {
    const afterPunctuation = trimmedAfterPrefix.replace(PUNCTUATION_SEPARATOR, '').trim()
    if (afterPunctuation && normalizeHeadingText(afterPunctuation) === expectedTitle) {
      return true
    }
  }
  return false
}

function stripClosingAtxHashes(body: string): string {
  let hashStart = body.length
  while (hashStart > 0 && body[hashStart - 1] === '#') {
    hashStart -= 1
  }
  if (hashStart === body.length || hashStart === 0) return body
  let spaceStart = hashStart
  while (spaceStart > 0 && (body[spaceStart - 1] === ' ' || body[spaceStart - 1] === '\t')) {
    spaceStart -= 1
  }
  if (spaceStart === hashStart || spaceStart === 0) return body
  return body.slice(0, spaceStart)
}

function unwrapHeadingLine(rawLine: string): string {
  const trimmed = rawLine.replace(/^\uFEFF/u, '').normalize('NFKC').trim()
  const opening = ATX_OPENING.exec(trimmed)
  if (!opening) return trimmed
  const body = trimmed.slice(opening[0].length)
  return stripClosingAtxHashes(body).trim()
}

export function stripLeadingDuplicateChapterHeading({
  chapterNumber,
  chapterTitle,
  content,
}: LeadingChapterHeadingTarget): string {
  if (!Number.isSafeInteger(chapterNumber) || chapterNumber < 1 || !content) {
    return content
  }
  const firstLineMatch = FIRST_NON_BLANK_LINE.exec(content)
  if (!firstLineMatch) return content
  const candidateLine = unwrapHeadingLine(firstLineMatch[1]!)
  if (!candidateLine) return content

  const prefixes = parseChapterPrefixes(candidateLine)
  if (prefixes.length === 0) return content

  const normalizedTitle = normalizeHeadingText(chapterTitle)
  const effectiveTitle = titleIsOwnChapterNumber(chapterNumber, chapterTitle) ? '' : normalizedTitle
  const matched = prefixes.some(parsed =>
    matchesDuplicateChapterPrefix(parsed, chapterNumber, normalizedTitle, effectiveTitle))
  if (!matched) return content

  return content.slice(firstLineMatch[0].length).replace(TRAILING_BLANK_LINES, '')
}
