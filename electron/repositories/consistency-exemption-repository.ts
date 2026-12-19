import { getProjectDb } from '../database'
import type {
  ConsistencyExemption,
  ConsistencyExemptionRevokeInput,
  ConsistencyExemptionSaveInput,
} from '../../src/shared/consistency-preflight'

function requireText(value: unknown, code: string): string {
  if (typeof value !== 'string') throw new Error(code)
  const normalized = value.trim()
  if (!normalized || normalized.length > 500) throw new Error(code)
  return normalized
}

function requireChapter(value: unknown): number | null {
  if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)) {
    throw new Error('CONSISTENCY_EXEMPTION_KEY_INVALID')
  }
  return value
}

function requireEntry(entry: unknown): Record<string, unknown> {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new Error('CONSISTENCY_EXEMPTION_KEY_INVALID')
  }
  return entry as Record<string, unknown>
}

export class ConsistencyExemptionRepository {
  static list(db = getProjectDb()): ConsistencyExemption[] {
    if (!db) return []
    const rows = db.prepare(`
      SELECT stable_fact_key AS stableFactKey, reason, revoked, chapter_number AS chapterNumber
      FROM consistency_exemptions ORDER BY stable_fact_key, chapter_number
    `).all() as Array<{ stableFactKey: string; reason: string; revoked: number; chapterNumber: number | null }>
    return rows.map(row => ({ ...row, revoked: row.revoked === 1 }))
  }

  static save(stableFactKey: string, reason: string, chapterNumber: number | null = null): void {
    ConsistencyExemptionRepository.saveMany([{ stableFactKey, reason, chapterNumber }])
  }

  static saveMany(entries: readonly ConsistencyExemptionSaveInput[]): void {
    const db = getProjectDb()
    if (!db) throw new Error('PROJECT_NOT_OPEN')
    if (!Array.isArray(entries) || entries.length === 0) throw new Error('CONSISTENCY_EXEMPTION_KEY_INVALID')
    db.transaction(() => {
      const insertBook = db.prepare(`
        INSERT INTO consistency_exemptions (stable_fact_key, chapter_number, reason, revoked)
        VALUES (?, NULL, ?, 0)
        ON CONFLICT(stable_fact_key) WHERE chapter_number IS NULL DO UPDATE SET reason = excluded.reason, revoked = 0
      `)
      const insertChapter = db.prepare(`
        INSERT INTO consistency_exemptions (stable_fact_key, chapter_number, reason, revoked)
        VALUES (?, ?, ?, 0)
        ON CONFLICT(stable_fact_key, chapter_number) DO UPDATE SET reason = excluded.reason, revoked = 0
      `)
      for (const raw of entries) {
        const entry = requireEntry(raw)
        const key = requireText(entry.stableFactKey, 'CONSISTENCY_EXEMPTION_KEY_INVALID')
        const chapter = requireChapter(entry.chapterNumber)
        const reason = requireText(entry.reason, 'CONSISTENCY_EXEMPTION_REASON_INVALID')
        if (chapter === null) insertBook.run(key, reason)
        else insertChapter.run(key, chapter, reason)
      }
    })()
  }

  static revoke(stableFactKey: string, chapterNumber: number | null = null): void {
    ConsistencyExemptionRepository.revokeMany([{ stableFactKey, chapterNumber }])
  }

  static revokeMany(entries: readonly ConsistencyExemptionRevokeInput[]): void {
    const db = getProjectDb()
    if (!db) throw new Error('PROJECT_NOT_OPEN')
    if (!Array.isArray(entries) || entries.length === 0) throw new Error('CONSISTENCY_EXEMPTION_KEY_INVALID')
    db.transaction(() => {
      const statement = db.prepare('UPDATE consistency_exemptions SET revoked = 1 WHERE stable_fact_key = ? AND chapter_number IS ?')
      for (const raw of entries) {
        const entry = requireEntry(raw)
        statement.run(
          requireText(entry.stableFactKey, 'CONSISTENCY_EXEMPTION_KEY_INVALID'),
          requireChapter(entry.chapterNumber),
        )
      }
    })()
  }
}
