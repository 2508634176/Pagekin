import type Database from 'better-sqlite3'
import { GENERATION_LEDGER_UNREADABLE, sealingsOf } from './generation-ledger-admission'

export interface GenerationClick { projectId: string; operation: string; uiActionNonce: string }

export function clickOfRootKey(key: unknown): GenerationClick | undefined {
    if (typeof key !== 'string') return undefined
    try {
        const parts: unknown = JSON.parse(key)
        return Array.isArray(parts) && parts.length >= 3 && parts.slice(0, 3).every(part => typeof part === 'string')
            ? { projectId: parts[0], operation: parts[1], uiActionNonce: parts[2] } : undefined
    } catch {
        return undefined
    }
}

export function clickOfOpenKey(openKey: unknown): GenerationClick | undefined {
    if (typeof openKey !== 'string') return undefined
    try {
        const outer: unknown = JSON.parse(openKey)
        return Array.isArray(outer) ? clickOfRootKey(outer[0]) : undefined
    } catch {
        return undefined
    }
}

export interface RunIndexEntry {
    readonly runId: string
    readonly order: bigint
    readonly click: GenerationClick | undefined
    readonly sealed: boolean
}

export interface RunLookup {
    readonly hits: readonly RunIndexEntry[]
    readonly unidentified: readonly RunIndexEntry[]
}

export interface GenerationRunIndex {
    lookup(matches: (click: GenerationClick) => boolean): RunLookup
    runsOfRoot(rootActionId: string): readonly RunIndexEntry[]
    runsOfRoots(rootActionIds: readonly string[]): ReadonlyMap<string, readonly RunIndexEntry[]>
}

export const inNonceChain = (nonce: string) => (click: GenerationClick) => click.uiActionNonce === nonce || click.uiActionNonce.startsWith(`${nonce}:`)

export function candidateRunIds(lookup: RunLookup, options: { skip?: ReadonlySet<string>; unidentified?: 'include' } = {}): string {
    const entries = options.unidentified === 'include' ? [...lookup.hits, ...lookup.unidentified] : lookup.hits
    return JSON.stringify(entries.filter(entry => !entry.sealed && !options.skip?.has(entry.runId)).map(entry => entry.runId))
}

interface Snapshot {
    readonly entries: readonly RunIndexEntry[]
    readonly byRoot: ReadonlyMap<string, readonly RunIndexEntry[]>
    readonly top: bigint
    readonly count: bigint
    readonly keySig: string
    readonly sealed: ReadonlySet<string>
    readonly sealings: number
}

const EMPTY_RUNS: readonly RunIndexEntry[] = Object.freeze([])
const snapshots = new WeakMap<Database.Database, Snapshot>()

function entryOf(row: { row: bigint; run_id: string; root_action_id: string; open_key: unknown }, sealed: ReadonlySet<string>): RunIndexEntry {
    return { runId: row.run_id, order: row.row, click: clickOfOpenKey(row.open_key), sealed: sealed.has(row.root_action_id) }
}

function fullScan(db: Database.Database, sealed: ReadonlySet<string>): { entries: RunIndexEntry[]; byRoot: Map<string, RunIndexEntry[]> } {
    const keys = new Map((db.prepare('SELECT rowid AS row, open_key FROM generation_runs ORDER BY open_key').safeIntegers().all() as { row: bigint; open_key: unknown }[])
        .map(row => [row.row, row.open_key]))
    const rows = db.prepare('SELECT rowid AS row, run_id, root_action_id FROM generation_runs ORDER BY rowid').safeIntegers().all() as { row: bigint; run_id: string; root_action_id: string }[]
    const entries: RunIndexEntry[] = []
    const byRoot = new Map<string, RunIndexEntry[]>()
    for (const row of rows) {
        const entry = entryOf({ ...row, open_key: keys.get(row.row) }, sealed)
        entries.push(entry)
        if (row.run_id !== null && row.root_action_id !== null) {
            const bucket = byRoot.get(row.root_action_id)
            if (bucket) bucket.push(entry)
            else byRoot.set(row.root_action_id, [entry])
        }
    }
    return { entries, byRoot }
}

function snapshot(db: Database.Database): Snapshot {
    const probe = db.prepare('SELECT count(*) AS count, coalesce(max(rowid), 0) AS top, min(open_key) AS lo, max(open_key) AS hi, coalesce(sum(length(open_key) + unicode(open_key)), 0) AS keySum FROM generation_runs')
        .safeIntegers().get() as { count: bigint; top: bigint; lo: unknown; hi: unknown; keySum: bigint }
    const { count, top } = probe
    const keySig = `${String(probe.lo ?? '')}\0${String(probe.hi ?? '')}\0${probe.keySum}`
    const sealings = sealingsOf(db)
    const prior = snapshots.get(db)?.sealings === sealings ? snapshots.get(db) : undefined
    if (prior && prior.count === count && prior.top === top && prior.keySig === keySig) return prior
    const sealed = prior?.sealed ?? new Set(db.prepare('SELECT root_action_id FROM generation_roots WHERE blocked_code=?').pluck().all(GENERATION_LEDGER_UNREADABLE) as string[])
    let next: { entries: readonly RunIndexEntry[]; byRoot: ReadonlyMap<string, readonly RunIndexEntry[]> } | undefined
    if (prior && count > prior.count && top > prior.top) {
        const addedRows = db.prepare('SELECT rowid AS row, run_id, root_action_id, open_key FROM generation_runs WHERE rowid>? ORDER BY rowid').safeIntegers().all(prior.top) as { row: bigint; run_id: string; root_action_id: string; open_key: unknown }[]
        if (addedRows.length > 0 && BigInt(prior.entries.length + addedRows.length) === count) {
            const addedEntries: RunIndexEntry[] = []
            const byRoot = new Map(prior.byRoot)
            const copied = new Set<string>()
            for (const row of addedRows) {
                const entry = entryOf(row, sealed)
                addedEntries.push(entry)
                if (row.run_id !== null && row.root_action_id !== null) {
                    const rootId = row.root_action_id
                    if (!copied.has(rootId)) {
                        byRoot.set(rootId, [...(byRoot.get(rootId) ?? EMPTY_RUNS), entry])
                        copied.add(rootId)
                    } else {
                        (byRoot.get(rootId) as RunIndexEntry[]).push(entry)
                    }
                }
            }
            next = { entries: [...prior.entries, ...addedEntries], byRoot }
        }
    }
    next ??= fullScan(db, sealed)
    const result: Snapshot = { ...next, top, count, keySig, sealed, sealings }
    if (!db.inTransaction) snapshots.set(db, result)
    return result
}

export function runIndexOf(db: Database.Database): GenerationRunIndex {
    return {
        lookup: matches => {
            const all = snapshot(db).entries.filter(entry => entry.runId !== null)
            return { hits: all.filter(entry => entry.click !== undefined && matches(entry.click)), unidentified: all.filter(entry => entry.click === undefined && !entry.sealed) }
        },
        runsOfRoot: rootActionId => snapshot(db).byRoot.get(rootActionId) ?? EMPTY_RUNS,
        runsOfRoots: rootActionIds => {
            const { byRoot } = snapshot(db)
            const out = new Map<string, readonly RunIndexEntry[]>()
            for (const rootId of rootActionIds) {
                const list = byRoot.get(rootId)
                if (list) out.set(rootId, list)
            }
            return out
        },
    }
}
