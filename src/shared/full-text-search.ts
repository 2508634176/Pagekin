const K1 = 1.2
const B = 0.75

export function quoteText(text: string): string {
  return `'${text.replace(/'/g, "''")}'`
}

export function containsTerm(term: string): string {
  return `text LIKE ${quoteText(`%${term}%`)}`
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export function occurrences(text: string, term: string): number {
  let count = 0
  for (let index = text.indexOf(term); index >= 0; index = text.indexOf(term, index + term.length)) count++
  return count
}

export interface WordStatistics {
  readonly idf: readonly number[]
  readonly averageLength: number
}

export function wordStatistics(rowsWithTerm: readonly number[], totalRows: number, averageLength: number): WordStatistics {
  return { idf: rowsWithTerm.map(rows => Math.log(1 + (totalRows - rows + 0.5) / (rows + 0.5))), averageLength }
}

export function wordScore({ idf, averageLength }: WordStatistics, length: number, countOf: (term: number) => number): number {
  let score = 0
  for (let term = 0; term < idf.length; term++) {
    const count = countOf(term)
    if (count) score += idf[term]! * count * (K1 + 1) / (count + K1 * (1 - B + B * length / averageLength))
  }
  return score
}

export interface RankedText<T> {
  row: T
  score: number
}

export function byRank<T extends { text: string; fileName: string }>(left: RankedText<T>, right: RankedText<T>): number {
  return right.score - left.score || compare(left.row.text, right.row.text) || compare(left.row.fileName, right.row.fileName)
}

export function firstOfEach<T>(items: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set<string>()
  return items.filter(item => {
    const value = key(item)
    if (seen.has(value)) return false
    seen.add(value)
    return true
  })
}
