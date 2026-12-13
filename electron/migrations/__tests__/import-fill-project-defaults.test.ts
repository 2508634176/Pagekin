import BetterSqlite3 from 'better-sqlite3'
import { expect, it } from 'vitest'

import { IMPORT_FILL_FIELDS, planImportFill, type ImportFillField, type ImportFillValues } from '../../../src/shared/import-fill-empty'
import { applyBaselineTables } from '../baseline-schema'

const inferred: ImportFillValues = {
  genre: '悬疑', subGenre: '本格', targetAudience: '成人', totalChapters: 5, wordsPerChapter: 2400,
  plotStructure: 'heros_journey', narrativePov: 'first_person', goldenFinger: '过目不忘',
  globalGuidance: '冷静克制', coreOutline: '侦探追查旧案', worldSetting: '民国上海',
  protagonistProfile: '沈默，前巡捕', premise: '旧案重启', worldbuilding: '租界与华界',
  synopsis: '五章查清真相', writingStyle: '短句，白描',
}

const column = (field: string) => field.replace(/[A-Z]/gu, letter => `_${letter.toLowerCase()}`)

it('新建作品里没动过的设定都算空白，导入反推时全部补上', () => {
  const db = new BetterSqlite3(':memory:')
  applyBaselineTables(db)
  db.exec("INSERT INTO project_core (id) VALUES ('main')")
  const row = db.prepare('SELECT * FROM project_core').get() as Record<string, unknown>
  db.close()
  const created = Object.fromEntries(IMPORT_FILL_FIELDS.map(field => [field, row[column(field)]])) as Record<ImportFillField, unknown>
  expect(Object.values(created)).not.toContain(undefined)
  expect(planImportFill(IMPORT_FILL_FIELDS, created, inferred)).toEqual({ patch: inferred, suggestions: [] })
})
