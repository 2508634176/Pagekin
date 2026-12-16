import type { Table } from '@lancedb/lancedb'
import type { Table as ArrowTable } from 'apache-arrow'
import { byRank, containsTerm, firstOfEach, occurrences, quoteText, wordScore, wordStatistics, type RankedText } from '../../src/shared/full-text-search'

const FEW_ROWS = 2_500
const COUNTED_TERMS = 4
const FIRST_READ = 256
const PARALLEL_SCANS = 4

export type WordRow = { id: string; docId: string; fileName: string; text: string }

interface MatchedRows {
  documentIds: string[]
  lengths: ArrayLike<number>
  mostCounts: ArrayLike<number>[]
  read(rows: readonly number[]): Promise<WordRow[]>
}

export interface WordScope {
  totalRows: number
  includes?: (documentId: string) => boolean
  identity?: (row: WordRow) => string
}

export type WordRanking = (limit: number, withoutDocuments: ReadonlySet<unknown>) => Promise<RankedText<WordRow>[]>

const WORD_COLUMNS = ['id', 'docId', 'fileName', 'text']
const mostCountIn = (term: string) => `CAST((character_length(text) - character_length(replace(text, ${quoteText(term)}, ''))) AS INT)`
const anyTerm = (terms: readonly string[]) => terms.length ? `(${terms.map(containsTerm).join(' OR ')})` : ''
const allOf = (...conditions: string[]) => conditions.filter(Boolean).join(' AND ') || 'true'

function wordRows(found: ArrowTable): WordRow[] {
  if (!found.numRows) return []
  const [ids, documentIds, fileNames, texts] = WORD_COLUMNS.map(name => [...found.getChild(name)!] as string[])
  return texts!.map((text, row) => ({ id: ids![row]!, docId: documentIds![row]!, fileName: fileNames![row]!, text }))
}

async function fewRows(table: Table, terms: readonly string[], filter: string): Promise<MatchedRows | undefined> {
  const query = table.query().where(allOf(anyTerm(terms), filter)).select(WORD_COLUMNS)
  const found = await (terms.length ? query.limit(FEW_ROWS + 1) : query).toArrow()
  if (terms.length && found.numRows > FEW_ROWS) return undefined
  const rows = wordRows(found)
  return {
    documentIds: rows.map(row => row.docId),
    lengths: rows.map(row => Array.from(row.text).length),
    mostCounts: terms.map(term => rows.map(row => occurrences(row.text, term))),
    read: async wanted => wanted.map(row => rows[row]!),
  }
}

function alignedTo(rowIds: BigUint64Array, scan: ArrowTable): (column: string) => Int32Array {
  const scannedIds: BigUint64Array = scan.getChild('_rowid')!.toArray()
  const sameRows = scannedIds.length === rowIds.length
  if (sameRows && scannedIds.every((id, row) => id === rowIds[row])) return column => scan.getChild(column)!.toArray()
  const positions = new Map(Array.from(scannedIds, (id, position) => [id, position]))
  if (!sameRows || !rowIds.every(id => positions.has(id))) throw new Error('KNOWLEDGE_WORD_SCANS_DIFFER')
  return column => {
    const values: Int32Array = scan.getChild(column)!.toArray()
    return Int32Array.from(rowIds, id => values[positions.get(id)!]!)
  }
}

async function scannedRows(table: Table, terms: readonly string[], filter: string): Promise<MatchedRows> {
  const counted = terms.length <= COUNTED_TERMS
  const where = allOf(counted ? anyTerm(terms) : '', filter)
  const perScan = Math.ceil(terms.length / PARALLEL_SCANS)
  const scan = (columns: [string, string][]) => table.query().where(where).select(new Map(columns)).withRowId().toArrow()
  const termColumns = terms.map((term, index): [string, string] => [`term${index}`, counted ? mostCountIn(term) : `CAST(${containsTerm(term)} AS INT)`])
  const [firstTerms, ...otherTerms] = Array.from({ length: PARALLEL_SCANS }, (_, group) => termColumns.slice(group * perScan, (group + 1) * perScan))
  const scans = await Promise.all([
    scan([['length', 'CAST(character_length(text) AS INT)'], ['documentId', '`docId`'], ...firstTerms!]),
    ...otherTerms.filter(columns => columns.length).map(scan),
  ])
  const scanned = scans[0]
  const rowIds: BigUint64Array = scanned.getChild('_rowid')!.toArray()
  const lengths: Int32Array = scanned.getChild('length')!.toArray()
  const aligned = scans.map(scan => alignedTo(rowIds, scan))
  return {
    documentIds: [...scanned.getChild('documentId')!],
    lengths,
    mostCounts: terms.map((term, index) => {
      const characters = Array.from(term).length
      return aligned[Math.floor(index / perScan)]!(`term${index}`).map((value, row) => counted ? value / characters : value && Math.floor(lengths[row]! / characters))
    }),
    read: async wanted => {
      const found = await table.takeRowIds(wanted.map(row => Number(rowIds[row]))).select(WORD_COLUMNS).withRowId().toArrow()
      const foundIds: BigUint64Array = found.getChild('_rowid')!.toArray()
      const byRowId = new Map(wordRows(found).map((row, index) => [foundIds[index]!, row]))
      return wanted.map(row => byRowId.get(rowIds[row]!)!)
    },
  }
}

export async function searchWords(table: Table, terms: readonly string[], filter: string): Promise<(scope: WordScope) => WordRanking> {
  const { documentIds, lengths, mostCounts, read } = await fewRows(table, terms, filter) ?? await scannedRows(table, terms, filter)

  return ({ totalRows, includes = () => true, identity }) => {
    const rowsWithTerm = terms.map(() => 0)
    const matched: number[] = []
    let characters = 0
    for (let row = 0; row < documentIds.length; row++) {
      if (!includes(documentIds[row]!)) continue
      let found = false
      for (let term = 0; term < terms.length; term++) {
        if (!mostCounts[term]![row]) continue
        rowsWithTerm[term]! += 1
        found = true
      }
      if (!found && terms.length) continue
      matched.push(row)
      characters += lengths[row]!
    }
    const statistics = wordStatistics(rowsWithTerm, totalRows, characters / matched.length)
    const highest = new Float64Array(documentIds.length)
    for (const row of matched) highest[row] = wordScore(statistics, lengths[row]!, term => mostCounts[term]![row]!)
    const order = matched.sort((left, right) => highest[right]! - highest[left]!)
    let readUpTo = 0, nextRead = terms.length ? FIRST_READ : order.length
    let ranked: RankedText<WordRow>[] = []

    return async (limit, withoutDocuments) => {
      for (;;) {
        const allowed = ranked.filter(({ row }) => !withoutDocuments.has(row.docId))
        const hits = (identity ? firstOfEach(allowed, ({ row }) => identity(row)) : allowed).slice(0, limit)
        if (readUpTo === order.length || hits.length === limit && hits[limit - 1]!.score > highest[order[readUpTo]!]!) return hits
        const reading = order.slice(readUpTo, readUpTo + nextRead)
        readUpTo += reading.length
        nextRead *= 2
        const scored = (await read(reading)).map((row, index) => {
          const at = reading[index]!
          return { row, score: wordScore(statistics, lengths[at]!, term => mostCounts[term]![at] ? occurrences(row.text, terms[term]!) : 0) }
        })
        ranked = [...ranked, ...scored].sort(byRank)
      }
    }
  }
}
