import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initializeLegacyBaselineSchema } from '../../migrations/baseline-schema'
import { getDesktopMigrationRegistry, CURRENT_DESKTOP_SCHEMA_VERSION } from '../../migrations/desktop-registry'
import { insertContinuityBaseline } from '../../migrations/m08-continuity-foundation'
import { SqliteSchemaAdapter } from '../../migrations/sqlite-schema-adapter'
import { migrateSchema } from '../../migrations/runner'
import { getProjectDb } from '../../database'
import { FinalizationRepository } from '../finalization-repository'
import { SummaryRepository } from '../summary-repository'
import { CharacterRosterRepository, commitCharacterIdentities, refreshCharacterIdentityProjection, type CharacterIdentityCommitRequest } from '../character-roster-repository'
import { CHARACTER_STATE_COLUMNS, readCharacterContinuityNodes, readCharacterContinuityTimeline } from '../character-continuity-repository'
import { currentCharacterProjection, currentDerivedCharacterFields } from '../../services/current-character-projection'
import { commitAuthorCharacterRoster } from '../../services/character-roster-author'
import { characterTimeline, latestNodesBefore } from '../../../src/shared/character-continuity'
import { blueprintCharacterStates, blueprintCharacterStatesFor } from '../../../src/shared/blueprint-character-states'
import { characterTimelinePromptLines } from '../../../src/shared/character-timeline-prompt'
import { findBlueprintContinuityRisks } from '../../../src/shared/consistency-preflight'
import { CHARACTER_STATE_TEXT_FIELDS, type CharacterRosterEntry, type CharacterRosterCharacterState } from '../../../src/shared/character-roster'
import { parseFinalizedCharacterStateResponse } from '../../../src/shared/finalized-continuity'
import { registerAsReopenDraft } from '../../../test/helpers/reopened-draft'
import { isDeathState, writesCausedDeath } from '../../../src/shared/character-death-state'
import authorDeathCorpus from './fixtures/author-death-corpus.json'

vi.mock('../../database', () => ({ getProjectDb: vi.fn() }))
const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
type Db = import('better-sqlite3').Database
const open: Db[] = []
afterEach(() => { for (const db of open.splice(0)) db.close(); vi.restoreAllMocks() })

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const scope = { projectId: '合成项目', epoch: '原会话' }
const prose = '🌙林岚走进北塔。周研留在旧站。'
const evidence = { start: 2, end: 9, text: prose.slice(2, 9) }

interface EventRow { event_id: string; subject_id: string; target_id: string | null; aspect: string; value: string; effective_chapter: number; provenance_json: string; draft_id: number | null; evidence_json: string }

function fixture() {
  const db = new Database(':memory:'); open.push(db)
  db.pragma('foreign_keys=ON')
  vi.mocked(getProjectDb).mockReturnValue(db)
  initializeLegacyBaselineSchema(db)
  db.exec("INSERT INTO characters(name,notes) VALUES('林岚','静态'),('周研','静态')")
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.exec("INSERT INTO project_core(id,project_name,writing_language) VALUES('main','合成','zh-CN')")
  db.transaction(() => refreshCharacterIdentityProjection(db))()
  const id = (name: string) => db.prepare('SELECT character_id FROM characters WHERE name=?').pluck().get(name) as string
  const lin = id('林岚'), zhou = id('周研')
  let operations = 0

  const finalize = (draftId: number, chapter: number, content = prose, version = 1) => {
    db.prepare('INSERT OR IGNORE INTO blueprints(chapter_number,title) VALUES(?,?)').run(chapter, '合成章节')
    db.prepare('INSERT INTO contents(id,body) VALUES(?,?)').run(draftId, '尚未定稿')
    db.prepare("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(?,?,?,'draft',?,0)").run(draftId, chapter, version, draftId)
    registerAsReopenDraft(db, draftId)
    FinalizationRepository.commit({ finalizationId: `finalization-${draftId}`, draftId, chapterNumber: chapter, chapterTitle: '合成章节', content,
      contentHash: hash(content), contentRevision: 1, targetFileName: `${chapter}-${draftId}.txt` })
  }
  const context = (draftId: number) => SummaryRepository.readFinalizedCharacterContext(draftId, scope, db)
  const derive = (draftId: number, currentState: Record<string, string>, characterId = lin) => {
    const captured = context(draftId)
    return SummaryRepository.commitFinalizedCharacterStates(captured, parseFinalizedCharacterStateResponse(
      JSON.stringify({ updates: [{ characterId, currentState, evidence }] }), captured), db)
  }
  const saveNotes = (draftId: number, chapter: number) => {
    const captured = context(draftId)
    SummaryRepository.saveFinalizedContinuity({ draftId, chapterNumber: chapter, chapterNotes: '要点', facts: [], source: captured.source, projectionGeneration: captured.projectionGeneration }, db)
  }
  const accept = (draftId: number, operationId = `accept-${++operations}`) => {
    const summary = SummaryRepository.listPendingFinalizedCharacterStateCandidates(db).find(item => item.draftId === draftId)!
    const candidate = SummaryRepository.readPendingFinalizedCharacterStateCandidate(draftId, summary.candidateKey, db)
    return SummaryRepository.decideFinalizedCharacterStateCandidate({ draftId, candidateKey: candidate.candidateKey, characterId: candidate.characterId, field: candidate.field,
      expectedFieldRevision: candidate.expectedFieldRevision, expectedFieldValueHash: candidate.expectedFieldValueHash, operationId, decision: 'accept' }, db)
  }
  const save = (mutate: (entries: CharacterRosterEntry[]) => void, stateEffectiveChapter?: unknown) => {
    const read = CharacterRosterRepository.read(db), entries = structuredClone(read.entries)
    mutate(entries)
    return commitAuthorCharacterRoster(db, { operationId: `save-${++operations}`, schemaVersion: 1, intent: 'manual_edit',
      expectedRevision: read.revision, expectedIdentityRevision: read.identityRevision!, entries, stateEffectiveChapter: stateEffectiveChapter as number }, scope, () => {})
  }
  const setState = (entries: CharacterRosterEntry[], characterId: string, patch: Partial<CharacterRosterCharacterState>) => {
    const entry = entries.find(item => item.characterId === characterId)!
    entry.currentState = { location: '', powerLevel: '', physicalState: '', mentalState: '', keyItems: '', recentEvents: '', updatedAtChapter: 1, ...entry.currentState, ...patch }
  }
  const setRelations = (entries: CharacterRosterEntry[], from: string, to: string, relations: string[]) => {
    entries.find(item => item.characterId === from)!.relationships = relations.map(relation => ({ target: '', targetCharacterId: to, relation }))
  }
  const events = () => db.prepare('SELECT * FROM character_continuity_events ORDER BY rowid').all() as EventRow[]
  const now = (chapter = Number.POSITIVE_INFINITY) => latestNodesBefore(readCharacterContinuityNodes(db), chapter)
  const column = (characterId: string, field: keyof typeof CHARACTER_STATE_COLUMNS) =>
    db.prepare(`SELECT ${CHARACTER_STATE_COLUMNS[field]} FROM characters WHERE character_id=?`).pluck().get(characterId) as string
  const assertFoldMatchesCurrent = () => {
    const folded = now()
    for (const characterId of db.prepare('SELECT character_id FROM characters WHERE retired=0').pluck().all() as string[])
      for (const field of CHARACTER_STATE_TEXT_FIELDS)
        expect([field, folded.states.find(node => node.subjectId === characterId && node.aspect === field)?.value ?? '']).toEqual([field, column(characterId, field) ?? ''])
    const currentRelations = (db.prepare(`SELECT r.source_character_id AS a,r.target_character_id AS b,r.relation AS c FROM character_relationships r
      JOIN characters x ON x.character_id=r.source_character_id JOIN characters y ON y.character_id=r.target_character_id WHERE x.retired=0 AND y.retired=0`).all() as { a: string; b: string; c: string }[])
      .map(row => JSON.stringify([row.a, row.b, row.c])).sort()
    expect(folded.relations.flatMap(pair => pair.lines.map(line => JSON.stringify([line.subjectId, line.targetId, line.value]))).sort()).toEqual(currentRelations)
  }
  return { db, lin, zhou, finalize, context, derive, saveNotes, accept, save, setState, setRelations, events, now, column, assertFoldMatchesCurrent }
}
const stateEvents = (f: ReturnType<typeof fixture>) => f.events().filter(event => event.aspect !== 'relation')
const relationEvents = (f: ReturnType<typeof fixture>) => f.events().filter(event => event.aspect === 'relation')
const failInserts = (db: Db) => db.exec("CREATE TRIGGER fail_node BEFORE INSERT ON character_continuity_events BEGIN SELECT RAISE(ABORT,'节点写入失败'); END")

describe('角色状态写入追加时间线节点', () => {
  it('定稿第 N 章的派生状态：节点生效章为 N，绑定该稿，证据随节点保存', () => {
    const f = fixture()
    f.finalize(1, 1); f.finalize(2, 2)
    f.derive(2, { location: '北塔' })
    const [event] = f.events()
    expect(f.events()).toHaveLength(1)
    expect(event).toMatchObject({ subject_id: f.lin, aspect: 'location', value: '北塔', effective_chapter: 2, draft_id: 2 })
    expect(JSON.parse(event.provenance_json)).toMatchObject({ kind: 'derived', source: { finalizationId: 'finalization-2', draftId: 2, chapterNumber: 2 } })
    expect(f.now().states[0].quote).toEqual(evidence)
  })

  it('作者手改状态：追加 author 节点，生效章为最大定稿章的下一章', () => {
    const f = fixture()
    f.finalize(1, 1); f.finalize(2, 2)
    f.save(entries => f.setState(entries, f.lin, { powerLevel: '筑基' }))
    expect(stateEvents(f)).toHaveLength(1)
    expect(stateEvents(f)[0]).toMatchObject({ aspect: 'powerLevel', value: '筑基', effective_chapter: 3, draft_id: null })
    expect(JSON.parse(stateEvents(f)[0].provenance_json).kind).toBe('author')
  })

  it('还没有定稿章时作者手改从第 1 章生效', () => {
    const f = fixture()
    f.save(entries => f.setState(entries, f.lin, { powerLevel: '凡人' }))
    expect(stateEvents(f)[0].effective_chapter).toBe(1)
  })

  it('作者把字段清空：节点值为空串，折叠后不再有这个字段', () => {
    const f = fixture()
    f.save(entries => f.setState(entries, f.lin, { powerLevel: '筑基' }))
    f.save(entries => f.setState(entries, f.lin, { powerLevel: '' }))
    expect(stateEvents(f).map(event => event.value)).toEqual(['筑基', ''])
    expect(f.now().states).toEqual([])
  })

  it('接受候选：追加 adopted 节点，生效章为候选来源章，不挂稿', () => {
    const f = fixture()
    f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    f.finalize(1, 1); f.saveNotes(1, 1)
    expect(f.derive(1, { location: '北塔' }).candidates).toHaveLength(1)
    expect(stateEvents(f)).toHaveLength(1)
    f.accept(1)
    const adopted = stateEvents(f)[1]
    expect(adopted).toMatchObject({ aspect: 'location', value: '北塔', effective_chapter: 1, draft_id: null })
    expect(JSON.parse(adopted.provenance_json)).toMatchObject({ kind: 'adopted', source: { finalizationId: 'finalization-1' } })
    expect(f.column(f.lin, 'location')).toBe('北塔')
    f.assertFoldMatchesCurrent()
  })

  it('拒绝候选不追加节点', () => {
    const f = fixture()
    f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    f.finalize(1, 1); f.saveNotes(1, 1)
    f.derive(1, { location: '北塔' })
    const before = f.events().length
    const summary = SummaryRepository.listPendingFinalizedCharacterStateCandidates(f.db)[0]
    const candidate = SummaryRepository.readPendingFinalizedCharacterStateCandidate(1, summary.candidateKey, f.db)
    SummaryRepository.decideFinalizedCharacterStateCandidate({ draftId: 1, candidateKey: candidate.candidateKey, characterId: candidate.characterId, field: candidate.field,
      expectedFieldRevision: candidate.expectedFieldRevision, expectedFieldValueHash: candidate.expectedFieldValueHash, operationId: '拒绝', decision: 'decline' }, f.db)
    expect(f.events()).toHaveLength(before)
  })

  it('接受来自较早章的候选时，节点不早于同字段已有节点，折叠仍等于当前值', () => {
    const f = fixture()
    f.finalize(1, 1); f.saveNotes(1, 1)
    f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    f.derive(1, { location: '北塔' })
    f.accept(1)
    expect(stateEvents(f).map(event => event.effective_chapter)).toEqual([2, 2])
    f.assertFoldMatchesCurrent()
  })

  describe('重新生成某章蓝图时，采纳的结果按它来自哪一章算', () => {
    const setup = (adoptedFrom: number, authorFrom: number) => {
      const f = fixture()
      for (const chapter of [1, 2, 3, 4, 5]) { f.finalize(chapter, chapter); f.saveNotes(chapter, chapter) }
      f.save(entries => f.setState(entries, f.lin, { physicalState: '左臂擦伤' }), authorFrom)
      f.derive(adoptedFrom, { physicalState: '已死' })
      f.accept(adoptedFrom)
      const nodes = readCharacterContinuityNodes(f.db)
      const batch = (from: number, to: number) => blueprintCharacterStatesFor(blueprintCharacterStates({ nodes, startChapter: from, endChapter: to, firstFinalizedChapter: 1,
        outline: '', batchChapters: 5, language: 'zh-CN' }), Array.from({ length: to - from + 1 }, (_, index) => from + index), 'zh-CN')
      const promptAt = (chapter: number) => batch(chapter, chapter)
      const remindsAt = (chapterNumber: number) => findBlueprintContinuityRisks([], { chapterNumber, title: '', role: '', purpose: '', keyEvents: '', characters: ['林岚'],
        suspenseHook: '', userGuidance: '', notes: '' }, [], nodes).length > 0
      const writeAt = (chapter: number) => JSON.stringify(characterTimelinePromptLines({ nodes, chapter, characterIds: [f.lin], currentNames: new Map(), language: 'zh-CN' }))
      return { f, promptAt, remindsAt, writeAt, batch }
    }

    it('来自第 3 章、因作者写过第 5 章而存到第 5 章：重写第 5 章时用它，不退回作者的旧值', () => {
      const { f, promptAt, remindsAt, writeAt, batch } = setup(3, 5)
      expect(stateEvents(f).map(event => [event.value, event.effective_chapter])).toEqual([['左臂擦伤', 5], ['已死', 5]])
      expect(promptAt(5)).toContain('章起）：已死')
      expect(promptAt(5)).not.toContain('左臂擦伤')
      expect(remindsAt(5)).toBe(true)
      expect(promptAt(4)).toContain('已死')
      expect(remindsAt(4)).toBe(false)
      expect(promptAt(3)).toBe('')
      expect(writeAt(4)).toContain('已死')
      expect(writeAt(3)).not.toContain('已死')
      expect(batch(4, 6)).not.toContain('又有变化')
    })

    it('来自第 5 章：重写第 5 章时还没发生，第 6 章起才用', () => {
      const { promptAt, remindsAt, writeAt } = setup(5, 1)
      expect(promptAt(5)).toContain('左臂擦伤')
      expect(promptAt(5)).not.toContain('章起）：已死')
      expect(remindsAt(5)).toBe(false)
      expect(promptAt(6)).toContain('章起）：已死')
      expect(remindsAt(6)).toBe(true)
      expect(writeAt(5)).not.toContain('已死')
      expect(writeAt(6)).toContain('已死')
    })
  })
})

describe('关系写入追加时间线节点', () => {
  const relationIds = (f: ReturnType<typeof fixture>) => f.db.prepare('SELECT relationship_id FROM character_relationships ORDER BY relationship_id').pluck().all() as string[]

  it('新增、修改、删除各追加节点，删除的节点值为空并指明删的是哪一行', () => {
    const f = fixture()
    f.finalize(1, 1)
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['盟友']))
    const [added] = relationEvents(f), firstId = relationIds(f)[0]
    expect(added).toMatchObject({ subject_id: f.lin, target_id: f.zhou, value: '盟友', effective_chapter: 2 })
    expect(JSON.parse(added.evidence_json).relationshipId).toBe(firstId)
    expect(JSON.parse(added.provenance_json).kind).toBe('author')

    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['死敌']))
    expect(relationEvents(f).map(event => event.value)).toEqual(['盟友', '', '死敌'])
    expect(JSON.parse(relationEvents(f)[1].evidence_json).relationshipId).toBe(firstId)
    expect(f.now().relations[0].lines.map(line => line.value)).toEqual(['死敌'])

    f.save(entries => f.setRelations(entries, f.lin, f.zhou, []))
    expect(relationEvents(f).map(event => event.value)).toEqual(['盟友', '', '死敌', ''])
    expect(f.now().relations).toEqual([])
  })

  it.each([
    ['author-edit', 'author'], ['confirm-identity', 'author'], ['adopt-generated', 'adopted'], ['adopt-import', 'adopted'],
  ] as const)('身份提交动作 %s 写入的关系节点来历为 %s', (action, kind) => {
    const f = fixture()
    const sourceKind = kind === 'author' ? { kind: 'author' as const } : { kind: 'generated' as const, modelRevision: 'a'.repeat(64) }
    const request: CharacterIdentityCommitRequest = {
      approval: { operationId: `批准-${action}`, expectedRevision: f.db.prepare("SELECT revision FROM character_identity_meta WHERE id='main'").pluck().get() as number, action,
        source: { ...sourceKind, source: { projectId: scope.projectId, epoch: scope.epoch, sourceId: '来源', revision: 0, contentHash: 'b'.repeat(64) } } as never },
      changes: [], creations: [], retireIds: [], resolutions: [], relationships: [{ sourceCharacterId: f.lin, targetCharacterId: f.zhou, relation: '师徒' }],
    }
    f.db.transaction(() => commitCharacterIdentities(f.db, request, () => true))()
    expect(JSON.parse(relationEvents(f)[0].provenance_json)).toEqual({ kind, operationId: `批准-${action}` })
  })

  it('整表保存只对真正变化的内容追加节点', () => {
    const f = fixture()
    f.save(entries => { f.setState(entries, f.lin, { location: '北塔' }); f.setRelations(entries, f.lin, f.zhou, ['盟友']) })
    const before = f.events().length
    f.save(() => {})
    f.save(entries => { entries.find(item => item.characterId === f.lin)!.notes = '只改静态档案' })
    expect(f.events()).toHaveLength(before)
    f.save(entries => f.setState(entries, f.lin, { powerLevel: '筑基' }))
    expect(f.events()).toHaveLength(before + 1)
    expect(f.events().at(-1)).toMatchObject({ aspect: 'powerLevel' })
  })

  it('新建角色的空状态不产生节点', () => {
    const f = fixture()
    f.save(entries => {
      entries.push({ characterId: 'draft:11111111-1111-4111-8111-111111111111', name: '新人', role: entries[0].role, gender: '', age: '', appearance: '', personality: '',
        background: '', abilities: '', motivation: '', arc: '', notes: '', relationships: [],
        currentState: { location: '', powerLevel: '', physicalState: '', mentalState: '', keyItems: '', recentEvents: '', updatedAtChapter: 0 } })
    })
    expect(f.events()).toEqual([])
  })

  it('删除高章后，同一对角色另一条关系的删除节点不被钳到更晚的章', () => {
    const f = fixture()
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['早结的盟']))
    f.finalize(1, 1); f.finalize(2, 2)
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['早结的盟', '晚结的仇']))
    expect(relationEvents(f).map(event => event.effective_chapter)).toEqual([1, 3])
    f.db.prepare('DELETE FROM drafts_all WHERE id=2').run()
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['晚结的仇']))
    expect(relationEvents(f).at(-1)).toMatchObject({ value: '', effective_chapter: 2 })
    expect(f.now(2).relations).toEqual([])
    expect(f.now(3).relations[0].lines.map(line => line.value)).toEqual(['晚结的仇'])
  })

  it('基线里同一对角色的冲突关系都读得到，删掉一条后只剩另一条', () => {
    const f = fixture()
    f.db.exec("INSERT INTO character_identity_approvals VALUES('op-1','h','{}'),('op-2','h','{}')")
    f.db.prepare('INSERT INTO character_relationships VALUES(?,?,?,?,?,?,?,?)').run('一', f.lin, f.zhou, '结盟', '林岚', '周研', '{}', 'op-1')
    f.db.prepare('INSERT INTO character_relationships VALUES(?,?,?,?,?,?,?,?)').run('二', f.lin, f.zhou, '死敌', '林岚', '周研', '{}', 'op-2')
    f.db.transaction(() => refreshCharacterIdentityProjection(f.db))()
    f.db.transaction(() => insertContinuityBaseline(f.db))()
    expect(f.now().relations[0]).toMatchObject({ conflict: true })
    expect(f.now().relations[0].lines).toHaveLength(2)
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['死敌']))
    expect(f.now().relations[0]).toMatchObject({ conflict: false })
    expect(f.now().relations[0].lines.map(line => line.value)).toEqual(['死敌'])
    f.assertFoldMatchesCurrent()
  })
})

describe('时间线与当前值的不变式', () => {
  it('定稿、手改、接受候选、改关系、整表保存、删角色之后，折叠结果等于当前值', () => {
    const f = fixture()
    f.save(entries => { f.setState(entries, f.lin, { keyItems: '玉佩' }); f.setRelations(entries, f.lin, f.zhou, ['同门']) })
    f.assertFoldMatchesCurrent()
    f.finalize(1, 1); f.saveNotes(1, 1)
    f.derive(1, { location: '北塔', keyItems: '断剑' })
    f.derive(1, { mentalState: '警觉' }, f.zhou)
    f.assertFoldMatchesCurrent()
    f.accept(1)
    f.assertFoldMatchesCurrent()
    f.save(entries => { f.setState(entries, f.lin, { powerLevel: '筑基', location: '南港' }); f.setRelations(entries, f.lin, f.zhou, ['死敌', '债主']) })
    f.assertFoldMatchesCurrent()
    f.finalize(2, 2); f.saveNotes(2, 2)
    f.derive(2, { mentalState: '释然' }, f.zhou)
    f.save(() => {})
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['债主']))
    f.assertFoldMatchesCurrent()
    f.save(entries => { entries.splice(entries.findIndex(item => item.characterId === f.zhou), 1); f.setRelations(entries, f.lin, f.zhou, []) })
    f.assertFoldMatchesCurrent()
  })

  it('读取时排除已退休角色的状态和指向他们的关系', () => {
    const f = fixture()
    f.save(entries => { f.setState(entries, f.zhou, { location: '旧站' }); f.setRelations(entries, f.lin, f.zhou, ['同门']) })
    f.save(entries => { entries.splice(entries.findIndex(item => item.characterId === f.zhou), 1); f.setRelations(entries, f.lin, f.zhou, []) })
    expect(f.now()).toEqual({ states: [], relations: [] })
  })
})

describe('节点与业务写入同事务', () => {
  it('节点写入失败时，派生状态回滚', () => {
    const f = fixture()
    f.finalize(1, 1)
    failInserts(f.db)
    expect(() => f.derive(1, { location: '北塔' })).toThrow('节点写入失败')
    expect(f.column(f.lin, 'location')).toBe('')
  })

  it('节点写入失败时，作者保存整体回滚', () => {
    const f = fixture(), revision = CharacterRosterRepository.read(f.db).revision
    failInserts(f.db)
    expect(() => f.save(entries => f.setState(entries, f.lin, { location: '北塔' }))).toThrow('节点写入失败')
    expect(f.column(f.lin, 'location')).toBe('')
    expect(CharacterRosterRepository.read(f.db).revision).toBe(revision)
  })

  it('节点写入失败时，关系增删回滚', () => {
    const f = fixture()
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['盟友']))
    failInserts(f.db)
    expect(() => f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['死敌']))).toThrow('节点写入失败')
    expect(f.db.prepare('SELECT relation FROM character_relationships').pluck().all()).toEqual(['盟友'])
  })

  it('节点写入失败时，接受候选回滚，候选仍待决定', () => {
    const f = fixture()
    f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    f.finalize(1, 1); f.saveNotes(1, 1)
    f.derive(1, { location: '北塔' })
    failInserts(f.db)
    expect(() => f.accept(1)).toThrow('节点写入失败')
    expect(f.column(f.lin, 'location')).toBe('作者地点')
    expect(SummaryRepository.listPendingFinalizedCharacterStateCandidates(f.db)).toHaveLength(1)
  })

  it('业务写入失败时不留节点', () => {
    const f = fixture()
    f.finalize(1, 1)
    f.db.exec(`CREATE TRIGGER fail_state BEFORE UPDATE OF cs_provenance ON characters BEGIN SELECT RAISE(ABORT,'业务写入失败'); END;
      CREATE TRIGGER fail_relation BEFORE INSERT ON character_relationships BEGIN SELECT RAISE(ABORT,'业务写入失败'); END;`)
    expect(() => f.derive(1, { location: '北塔' })).toThrow('业务写入失败')
    expect(() => f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['盟友']))).toThrow('业务写入失败')
    expect(f.events()).toEqual([])
  })
})

describe('定稿后处理重试与重开替换', () => {
  it('同一次定稿的后处理跑两次，节点数不变', () => {
    const f = fixture()
    f.finalize(1, 1)
    f.derive(1, { location: '北塔', mentalState: '警觉' })
    const before = f.events().map(event => event.event_id)
    expect(f.derive(1, { location: '北塔', mentalState: '警觉' })).toMatchObject({ applied: 0 })
    expect(f.events().map(event => event.event_id)).toEqual(before)
  })

  it('重试时模型给出不同的值：当前值跟着变，折叠读到新值', () => {
    const f = fixture()
    f.finalize(1, 1)
    f.derive(1, { location: '北塔' })
    f.derive(1, { location: '南港' })
    expect(f.column(f.lin, 'location')).toBe('南港')
    f.assertFoldMatchesCurrent()
  })

  it('第 N 章被替换后读不到旧稿的派生节点，新稿节点和作者节点照常', () => {
    const f = fixture()
    f.finalize(1, 1)
    f.derive(1, { location: '北塔' })
    f.save(entries => f.setState(entries, f.lin, { powerLevel: '筑基' }))
    expect(f.now().states.map(node => node.value).sort()).toEqual(['北塔', '筑基'].sort())

    f.finalize(2, 1, `${prose}新定稿。`, 2)
    expect(f.now().states.map(node => node.value)).toEqual(['筑基'])
    expect(f.events().map(event => event.value).sort()).toEqual(['北塔', '筑基'].sort())

    f.derive(2, { location: '南港' })
    expect(f.now().states.map(node => node.value).sort()).toEqual(['南港', '筑基'].sort())
    expect(f.now().states.find(node => node.aspect === 'location')).toMatchObject({ draftId: 2, effectiveChapter: 1 })
  })

  it('不反写：节点不影响当前列', () => {
    const f = fixture()
    f.finalize(1, 1)
    f.derive(1, { location: '北塔' })
    f.finalize(2, 1, `${prose}新定稿。`, 2)
    expect(f.column(f.lin, 'location')).toBe('北塔')
  })
})

describe('角色时间线的读取', () => {
  const timeline = (f: ReturnType<typeof fixture>, id = f.lin) => characterTimeline(readCharacterContinuityTimeline(f.db, id).nodes)
  const rows = (f: ReturnType<typeof fixture>, id = f.lin) =>
    timeline(f, id).flatMap(group => group.changes.map(change => [group.chapter, change.node.aspect, change.value, change.source]))
  const chapterOf = (f: ReturnType<typeof fixture>, aspect: string) => timeline(f).find(group => group.changes.some(change => change.node.aspect === aspect))?.chapter
  const plan = (f: ReturnType<typeof fixture>, chapters: number) => {
    for (let chapter = 1; chapter <= chapters; chapter += 1) f.db.prepare('INSERT OR IGNORE INTO blueprints(chapter_number,title) VALUES(?,?)').run(chapter, '合成章节')
  }

  it('派生、作者、采用、升级前节点按章显示，章号和值正确', () => {
    const f = fixture()
    f.db.prepare("UPDATE characters SET cs_location='旧站' WHERE character_id=?").run(f.lin)
    f.db.transaction(() => insertContinuityBaseline(f.db))()
    f.finalize(1, 1); f.derive(1, { powerLevel: '练气' })
    f.save(entries => f.setState(entries, f.lin, { keyItems: '玉佩', physicalState: '轻伤' }))
    f.finalize(2, 2); f.saveNotes(2, 2)
    expect(f.derive(2, { physicalState: '重伤' }).candidates).toHaveLength(1)
    f.accept(2)
    expect(rows(f)).toEqual([
      [2, 'physicalState', '重伤', 'author'],
      [2, 'keyItems', '玉佩', 'author'],
      [1, 'powerLevel', '练气', 'finalized'],
      [0, 'location', '旧站', 'legacy'],
    ])
  })

  it('派生节点带着原文证据', () => {
    const f = fixture()
    f.finalize(1, 1); f.derive(1, { location: '北塔' })
    expect(timeline(f)[0].changes[0].node.quote).toEqual(evidence)
  })

  it('只读这个角色的节点', () => {
    const f = fixture()
    f.finalize(1, 1); f.derive(1, { location: '北塔' })
    expect(rows(f, f.zhou)).toEqual([])
  })

  it('第 N 章被替换后旧稿的节点不再显示，作者节点还在', () => {
    const f = fixture()
    f.finalize(1, 1); f.derive(1, { location: '北塔' })
    f.save(entries => f.setState(entries, f.lin, { keyItems: '玉佩' }))
    expect(rows(f).map(row => row[1]).sort()).toEqual(['keyItems', 'location'])
    f.finalize(2, 1, prose, 2)
    expect(rows(f)).toEqual([[2, 'keyItems', '玉佩', 'author']])
  })

  it('关系的新增、修改、解除都显示，解除带出原来的关系，同一对角色多条不丢', () => {
    const f = fixture()
    const sorted = (chapter: number) => timeline(f).find(group => group.chapter === chapter)!.changes
      .map(change => JSON.stringify([change.node.aspect === 'relation' && change.node.targetName, change.value, change.removed])).sort()
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['盟友', '同门']))
    f.finalize(1, 1)
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['死敌', '同门']))
    f.finalize(2, 2)
    f.save(entries => f.setRelations(entries, f.lin, f.zhou, ['同门']))
    const zhou = (value: string, removed: boolean) => JSON.stringify(['周研', value, removed])
    expect(sorted(1)).toEqual([zhou('同门', false), zhou('盟友', false)].sort())
    expect(sorted(2)).toEqual([zhou('死敌', false), zhou('盟友', true)].sort())
    expect(sorted(3)).toEqual([zhou('死敌', true)])
  })

  it('作者不动章号：落在下一章，读取给出同样的默认章', () => {
    const f = fixture()
    plan(f, 40); f.finalize(1, 1); f.finalize(2, 2)
    expect(readCharacterContinuityTimeline(f.db, f.lin).chapterRange).toEqual({ next: 3, last: 40 })
    f.save(entries => f.setState(entries, f.lin, { keyItems: '玉佩' }))
    expect(chapterOf(f, 'keyItems')).toBe(3)
  })

  it('没有蓝图时可选章的上限就是下一章', () => {
    const f = fixture()
    expect(readCharacterContinuityTimeline(f.db, f.lin).chapterRange).toEqual({ next: 1, last: 1 })
  })

  it('作者改了生效章：节点按所选章号写入', () => {
    const f = fixture()
    plan(f, 40); f.finalize(1, 1); f.finalize(2, 2)
    f.save(entries => f.setState(entries, f.lin, { keyItems: '玉佩' }), 8)
    expect(chapterOf(f, 'keyItems')).toBe(8)
    expect(f.column(f.lin, 'keyItems')).toBe('玉佩')
    expect(f.now(7).states).toEqual([])
    expect(f.now(8).states.map(node => node.value)).toEqual(['玉佩'])
    f.assertFoldMatchesCurrent()
  })

  it('同一次保存还删除了别的角色：节点仍按所选章号写入', () => {
    const f = fixture()
    plan(f, 40); f.finalize(1, 1); f.finalize(2, 2)
    f.save(entries => {
      entries.splice(entries.findIndex(entry => entry.characterId === f.zhou), 1)
      f.setState(entries, f.lin, { keyItems: '玉佩' })
    }, 12)
    expect(chapterOf(f, 'keyItems')).toBe(12)
    expect(CharacterRosterRepository.read(f.db).entries.map(entry => entry.characterId)).toEqual([f.lin])
  })

  it.each([[0], [-1], [1.5], [41], ['八']])('章号 %s 不合法：不报错，退回下一章', requested => {
    const f = fixture()
    plan(f, 40); f.finalize(1, 1)
    expect(() => f.save(entries => f.setState(entries, f.lin, { keyItems: '玉佩' }), requested)).not.toThrow()
    expect(chapterOf(f, 'keyItems')).toBe(2)
  })

  it('选的章早于这个字段已有的记录：按已有的记录往后放，折叠结果仍等于当前值', () => {
    const f = fixture()
    plan(f, 40); f.finalize(1, 1); f.finalize(2, 2); f.finalize(3, 3)
    f.derive(3, { location: '北塔' })
    f.save(entries => f.setState(entries, f.lin, { location: '南港' }), 2)
    expect(rows(f)[0]).toEqual([3, 'location', '南港', 'author'])
    f.assertFoldMatchesCurrent()
  })

  it('同一次保存重放时生效章不变，节点不重复', () => {
    const f = fixture()
    plan(f, 40); f.finalize(1, 1)
    const read = CharacterRosterRepository.read(f.db), entries = structuredClone(read.entries)
    f.setState(entries, f.lin, { keyItems: '玉佩' })
    const request = { operationId: 'replay', schemaVersion: 1 as const, intent: 'manual_edit' as const, expectedRevision: read.revision, expectedIdentityRevision: read.identityRevision!, entries, stateEffectiveChapter: 9 }
    commitAuthorCharacterRoster(f.db, request, scope, () => {})
    expect(commitAuthorCharacterRoster(f.db, request, scope, () => {}).idempotent).toBe(true)
    expect(stateEvents(f).map(event => event.effective_chapter)).toEqual([9])
  })
})

describe('一章彻底删除后重写', () => {
  const finalize = (f: ReturnType<typeof fixture>, draftId: number, chapter: number, version = 1) => {
    f.finalize(draftId, chapter, `${prose}第${draftId}稿。`, version)
    f.saveNotes(draftId, chapter)
  }
  const purge = (f: ReturnType<typeof fixture>, chapter: number) => f.db.prepare('DELETE FROM drafts_all WHERE chapter_number=?').run(chapter)
  const threeVersions = (f: ReturnType<typeof fixture>, state: Record<string, string>) => {
    for (const version of [1, 2, 3]) { finalize(f, 30 + version, 3, version); f.derive(30 + version, state) }
  }

  it('稿号从 1 重新算起，定稿照常更新角色状态', () => {
    const f = fixture()
    threeVersions(f, { location: '北塔' })
    purge(f, 3); finalize(f, 40, 3)
    expect(f.derive(40, { location: '南港' })).toMatchObject({ applied: 1, candidates: [] })
    expect(f.column(f.lin, 'location')).toBe('南港')
    f.assertFoldMatchesCurrent()
  })

  it('作者后填的值不被重写稿盖掉，只给建议', () => {
    const f = fixture()
    threeVersions(f, { location: '北塔' })
    f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    purge(f, 3); finalize(f, 40, 3)
    expect(f.derive(40, { location: '南港' })).toMatchObject({ applied: 0, candidates: [{ value: '南港' }] })
    expect(f.column(f.lin, 'location')).toBe('作者地点')
  })

  it('作者写明已死，重写稿写成受伤只给建议', () => {
    const f = fixture()
    finalize(f, 1, 1); f.save(entries => f.setState(entries, f.lin, { physicalState: '已死' }))
    finalize(f, 2, 2); threeVersions(f, { physicalState: '已身亡' })
    purge(f, 3); finalize(f, 40, 3)
    expect(f.derive(40, { physicalState: '左肩有伤' })).toMatchObject({ applied: 0, candidates: [{ value: '左肩有伤' }] })
    expect(f.now().states.map(node => node.value)).toEqual(['已死'])
  })

  it('新稿已经定稿时，旧稿的整理结果写不进来', () => {
    const f = fixture()
    finalize(f, 31, 3)
    const captured = f.context(31)
    const late = parseFinalizedCharacterStateResponse(JSON.stringify({ updates: [{ characterId: f.lin, currentState: { location: '旧稿地点' }, evidence }] }), captured)
    finalize(f, 32, 3, 2); f.derive(32, { location: '北塔' })
    expect(() => SummaryRepository.commitFinalizedCharacterStates(captured, late, f.db)).toThrow('FINALIZED_CHARACTER_SOURCE_CHANGED')
    expect(f.column(f.lin, 'location')).toBe('北塔')
  })
})

describe('最近哪一章更新了当前状态', () => {
  const updatedChapter = (f: ReturnType<typeof fixture>) => readCharacterContinuityTimeline(f.db, f.lin).stateUpdatedChapter
  const finalize = (f: ReturnType<typeof fixture>, chapter: number) => { f.finalize(chapter, chapter); f.saveNotes(chapter, chapter) }

  it('删掉较晚的章就退回较早的章，都删掉就没有', () => {
    const f = fixture()
    expect(updatedChapter(f)).toBe(0)
    finalize(f, 1); f.derive(1, { location: '北塔' })
    finalize(f, 2); f.derive(2, { location: '南港' })
    expect(updatedChapter(f)).toBe(2)
    f.db.prepare('DELETE FROM drafts_all WHERE id=2').run()
    expect(updatedChapter(f)).toBe(1)
    f.db.prepare('DELETE FROM drafts_all WHERE id=1').run()
    expect(updatedChapter(f)).toBe(0)
  })

  it('采用过建议的章算更新过，那一章删掉后不算，采用的内容还在', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2); f.derive(2, { location: '北塔' }); f.accept(2)
    expect(updatedChapter(f)).toBe(2)
    f.db.prepare('DELETE FROM drafts_all WHERE id=2').run()
    expect(updatedChapter(f)).toBe(0)
    expect(f.now().states.map(node => node.value)).toEqual(['北塔'])
  })

  it('重写后还没整理出变化，不算更新过', () => {
    const f = fixture()
    finalize(f, 1); f.derive(1, { location: '北塔' })
    f.db.prepare('DELETE FROM drafts_all WHERE id=1').run()
    f.finalize(9, 1); f.saveNotes(9, 1)
    expect(updatedChapter(f)).toBe(0)
  })

  it.each([
    { kind: '作者手填或导入的', write: (f: ReturnType<typeof fixture>) => f.save(entries => f.setState(entries, f.lin, { location: '旧站', updatedAtChapter: 2 })) },
    { kind: '升级前没有来历的', write: (f: ReturnType<typeof fixture>) => {
      f.db.prepare("UPDATE characters SET cs_location='旧站',cs_updated_at_chapter=2 WHERE character_id=?").run(f.lin)
      insertContinuityBaseline(f.db)
    } },
    { kind: '升级前整理出来的', write: (f: ReturnType<typeof fixture>) => {
      f.derive(2, { location: '旧站' })
      f.db.exec('DELETE FROM character_continuity_events')
      insertContinuityBaseline(f.db)
    } },
  ])('$kind状态，没有逐章记录也照记下的章显示，那一章删掉就不显示', ({ write }) => {
    const f = fixture()
    finalize(f, 1); finalize(f, 2)
    write(f)
    expect(updatedChapter(f)).toBe(2)
    f.db.prepare('DELETE FROM drafts_all WHERE id=2').run()
    expect(updatedChapter(f)).toBe(0)
  })
})

describe('作者填过的状态从生效章起算，之后定稿的章照常更新', () => {
  const finalize = (f: ReturnType<typeof fixture>, chapter: number, draftId = chapter, version = 1) => {
    f.finalize(draftId, chapter, version === 1 ? prose : `${prose}第${version}稿。`, version)
    f.saveNotes(draftId, chapter)
  }
  const suggestions = (f: ReturnType<typeof fixture>) =>
    SummaryRepository.listPendingFinalizedCharacterStateCandidates(f.db).map(item => [item.draftId, item.field])
  const timeline = (f: ReturnType<typeof fixture>) => characterTimeline(readCharacterContinuityTimeline(f.db, f.lin).nodes)
    .flatMap(group => group.changes.map(change => [group.chapter, change.value, change.source]))

  it('第 1 章后手填：第 2 章同章走建议，第 3 章直接更新，手填那条还在时间线里', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2)
    expect(f.derive(2, { location: '北塔' })).toMatchObject({ applied: 0, candidates: [{ value: '北塔' }] })
    expect(f.column(f.lin, 'location')).toBe('作者地点')
    finalize(f, 3)
    expect(f.derive(3, { location: '南港' })).toMatchObject({ applied: 1, candidates: [] })
    expect(f.column(f.lin, 'location')).toBe('南港')
    expect(timeline(f)).toEqual([[3, '南港', 'finalized'], [2, '作者地点', 'author']])
    f.assertFoldMatchesCurrent()
  })

  it('自动更新之后，同一栏更早的建议不再列出，作者再改也不冒出来', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2); f.derive(2, { location: '北塔' })
    expect(suggestions(f)).toEqual([[2, 'location']])
    finalize(f, 3); f.derive(3, { location: '南港' })
    expect(suggestions(f)).toEqual([])
    f.save(entries => f.setState(entries, f.lin, { location: '作者改的地点' }))
    expect(suggestions(f)).toEqual([])
  })

  it('采用第 2 章的建议后，第 3 章直接更新', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2); f.derive(2, { location: '北塔' }); f.accept(2)
    finalize(f, 3)
    expect(f.derive(3, { location: '南港' })).toMatchObject({ applied: 1, candidates: [] })
    expect(timeline(f)).toEqual([[3, '南港', 'finalized'], [2, '北塔', 'author']])
    f.assertFoldMatchesCurrent()
  })

  it('作者在第 3 章后又手填：从第 4 章重新起算', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2); finalize(f, 3); f.derive(3, { location: '南港' })
    f.save(entries => f.setState(entries, f.lin, { location: '作者改的地点' }))
    finalize(f, 4)
    expect(f.derive(4, { location: '西山' })).toMatchObject({ applied: 0 })
    expect(f.column(f.lin, 'location')).toBe('作者改的地点')
    finalize(f, 5)
    expect(f.derive(5, { location: '东海' })).toMatchObject({ applied: 1 })
    f.assertFoldMatchesCurrent()
  })

  it.each([undefined, 2])('重新定稿旧章不越过作者后填的值（作者选的生效章：%s）', chosen => {
    const f = fixture()
    for (const chapter of [1, 2, 3, 4]) finalize(f, chapter)
    f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }), chosen)
    for (const chapter of [3, 4]) {
      finalize(f, chapter, chapter + 10, 2)
      expect(f.derive(chapter + 10, { location: '旧章地点' })).toMatchObject({ applied: 0, candidates: [{ value: '旧章地点' }] })
      expect(f.column(f.lin, 'location')).toBe('作者地点')
    }
    finalize(f, 5); finalize(f, 6)
    expect(f.derive(6, { location: '东海' })).toMatchObject({ applied: 1 })
    f.assertFoldMatchesCurrent()
  })

  it('盖过作者的那一章删掉后，重新整理更早的章不越过作者的值', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2); finalize(f, 3); f.derive(3, { location: '南港' })
    f.db.prepare('DELETE FROM drafts_all WHERE id=3').run()
    expect(f.derive(2, { location: '北塔' })).toMatchObject({ applied: 0 })
    expect(f.now().states.map(node => node.value)).toEqual(['作者地点'])
    f.save(entries => f.setState(entries, f.lin, { mentalState: '只改这一栏' }))
    expect(f.now().states.map(node => node.value).sort()).toEqual(['作者地点', '只改这一栏'].sort())
  })

  it('作者选了较早的生效章、盖过它的章又删掉：重新整理填写之前的旧章只给建议', () => {
    const f = fixture()
    for (const chapter of [1, 2, 3, 4]) finalize(f, chapter)
    f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }), 2)
    finalize(f, 5); f.derive(5, { location: '南港' })
    f.db.prepare('DELETE FROM drafts_all WHERE id=5').run()
    expect(f.derive(3, { location: '旧章地点' })).toMatchObject({ applied: 0, candidates: [{ value: '旧章地点' }] })
    expect(f.now().states.map(node => node.value)).toEqual(['作者地点'])
  })

  it.each(['李四重伤，被救活', '由李四照看，终于复活', '复活后才能离开冰棺', '醒来后才发现是梦', '死而复生，伤势未愈', '林岚复活', '林岚醒来后不久断气'])('作者写明已死，后一章写「%s」：只给建议', value => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { physicalState: '死亡' }))
    finalize(f, 2); finalize(f, 3)
    expect(f.derive(3, { physicalState: value })).toMatchObject({ applied: 0, candidates: [{ value }] })
    expect(f.column(f.lin, 'physicalState')).toBe('死亡')
  })

  it('作者写「已死，据说凶手姓李」，后一章写成受伤只给建议', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { physicalState: '已死，据说凶手姓李' }))
    finalize(f, 2); finalize(f, 3)
    expect(f.derive(3, { physicalState: '左肩有伤' })).toMatchObject({ applied: 0, candidates: [{ value: '左肩有伤' }] })
    expect(f.column(f.lin, 'physicalState')).toBe('已死，据说凶手姓李')
  })

  it.each(['左肋中刀，失血身亡', '左肋中刀，透背，伤重身亡', '心口中箭，当场身亡'])('作者写「%s」，后一章写成受伤只给建议', value => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { physicalState: value }))
    finalize(f, 2); finalize(f, 3)
    expect(f.derive(3, { physicalState: '左肩有伤' })).toMatchObject({ applied: 0, candidates: [{ value: '左肩有伤' }] })
    finalize(f, 4)
    expect(f.derive(4, { physicalState: ' ' })).toMatchObject({ applied: 0, unchanged: 1, candidates: [] })
    expect(f.column(f.lin, 'physicalState')).toBe(value)
  })

  it('死因加死是后来定稿整理写的、不是作者写的：再后一章照常更新', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { physicalState: '左肩有伤' }))
    finalize(f, 2); finalize(f, 3)
    expect(f.derive(3, { physicalState: '左肋中刀，失血身亡' })).toMatchObject({ applied: 1 })
    finalize(f, 4)
    expect(f.derive(4, { physicalState: '左肩结痂' })).toMatchObject({ applied: 1, candidates: [] })
  })

  it('作者写的身体状态，master 护住的这里全都护住', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { physicalState: '已死，据说凶手姓李' }))
    finalize(f, 2); finalize(f, 3)
    expect(f.derive(3, { physicalState: '左肩有伤' }).candidates).toMatchObject([{ value: '左肩有伤' }])
    expect(authorDeathCorpus.masterGuarded).toHaveLength(30)
    expect(authorDeathCorpus.masterGuarded.filter(value => !isDeathState(value) && !writesCausedDeath(value))).toEqual([])
  })

  it('盖过作者的那一章删掉后，写章材料用时间线上还算数的值，名单里的派生判定不变', () => {
    const f = fixture()
    const material = () => currentCharacterProjection(f.db, scope.projectId).find(row => row.character_id === f.lin)!
    const derivedFields = () => currentDerivedCharacterFields(f.db, scope.projectId)[f.lin]
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2); finalize(f, 3); f.derive(3, { location: '南港', mentalState: '平静' })
    finalize(f, 4); f.derive(4, { location: '北塔' })
    expect(material()).toMatchObject({ cs_location: '北塔', cs_mental_state: '平静' })
    expect(derivedFields()).toEqual(['location', 'mentalState'])
    f.db.prepare('DELETE FROM drafts_all WHERE id=4').run()
    expect(material().cs_location).toBe('南港')
    expect(derivedFields()).toEqual(['mentalState'])
    f.db.prepare('DELETE FROM drafts_all WHERE id=3').run()
    expect(material().cs_location).toBe('作者地点')
    expect(JSON.parse(material().cs_provenance as string).location).toEqual({ kind: 'author', chapterNumber: 2 })
    expect(material()).not.toHaveProperty('cs_mental_state')
    expect(derivedFields()).toEqual([])
  })

  const rewriteFromThird = () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    for (const chapter of [2, 3, 4]) finalize(f, chapter)
    finalize(f, 5); f.derive(5, { location: '南港' })
    f.db.prepare('DELETE FROM drafts_all WHERE id IN (3,4,5)').run()
    finalize(f, 3, 13)
    expect(f.derive(13, { location: '重写三' })).toMatchObject({ applied: 0, candidates: [{ value: '重写三' }] })
    expect(suggestions(f)).toEqual([[13, 'location']])
    return f
  }

  it('自动更新过的后几章都删掉重写：第一章只给建议，采用后下一章恢复自动更新', () => {
    const f = rewriteFromThird()
    f.accept(13)
    expect(f.column(f.lin, 'location')).toBe('重写三')
    finalize(f, 4, 14)
    expect(f.derive(14, { location: '重写四' })).toMatchObject({ applied: 1, candidates: [] })
    expect(f.column(f.lin, 'location')).toBe('重写四')
  })

  it('自动更新过的后几章都删掉重写：一直不采用，写到原来更新过的那一章照常自动更新', () => {
    const f = rewriteFromThird()
    finalize(f, 4, 14)
    expect(f.derive(14, { location: '重写四' })).toMatchObject({ applied: 0, candidates: [{ value: '重写四' }] })
    finalize(f, 5, 15)
    expect(f.derive(15, { location: '重写五' })).toMatchObject({ applied: 1, candidates: [] })
    expect(f.column(f.lin, 'location')).toBe('重写五')
    expect(suggestions(f)).toEqual([])
  })

  it.each([['换了稿', 13], ['重试', 3]])('盖过作者的那一章重新定稿（%s）：照样更新，空值不清掉作者的值', (_label, draftId) => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2); finalize(f, 3); f.derive(3, { location: '南港' })
    if (draftId === 13) finalize(f, 3, 13, 2)
    expect(f.derive(draftId, { location: '' })).toMatchObject({ applied: 0, candidates: [] })
    expect(f.now().states.map(node => node.value)).toEqual([draftId === 13 ? '作者地点' : '南港'])
    f.derive(draftId, { location: '南港' })
    f.assertFoldMatchesCurrent()
    expect(f.now().states.map(node => node.value)).toEqual(['南港'])
  })

  it('自动整理出来的栏遇到空值，行为不变', () => {
    const f = fixture()
    finalize(f, 1); f.derive(1, { keyItems: '断剑' })
    finalize(f, 2)
    expect(f.derive(2, { keyItems: '' })).toMatchObject({ applied: 1 })
    f.assertFoldMatchesCurrent()
  })

  it('作者选了更晚的生效章：到那一章为止都以作者为准', () => {
    const f = fixture()
    for (let chapter = 1; chapter <= 9; chapter += 1) f.db.prepare('INSERT INTO blueprints(chapter_number,title) VALUES(?,?)').run(chapter, '合成章节')
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }), 4)
    for (const chapter of [2, 3, 4]) { finalize(f, chapter); expect(f.derive(chapter, { location: `第${chapter}章地点` })).toMatchObject({ applied: 0 }) }
    finalize(f, 5)
    expect(f.derive(5, { location: '东海' })).toMatchObject({ applied: 1 })
    f.assertFoldMatchesCurrent()
  })

  it('只填了一栏：没填的栏照常更新', () => {
    const f = fixture()
    f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 1)
    expect(f.derive(1, { mentalState: '警觉', keyItems: '断剑' })).toMatchObject({ applied: 2, candidates: [] })
    f.assertFoldMatchesCurrent()
  })

  it('升级前把没填的栏也记成作者的作品：空着的栏照常更新', () => {
    const f = fixture()
    f.db.prepare('UPDATE characters SET cs_location=?,cs_provenance=?,cs_updated_at_chapter=0 WHERE character_id=?').run('作者地点',
      JSON.stringify({ location: { kind: 'author', chapterNumber: 0 }, keyItems: { kind: 'author', chapterNumber: 0 } }), f.lin)
    finalize(f, 1)
    expect(f.derive(1, { location: '北塔', keyItems: '断剑' })).toMatchObject({ applied: 1, candidates: [{ field: 'location' }] })
    expect(f.column(f.lin, 'keyItems')).toBe('断剑')
  })

  it('升级前填的旧值不知道从哪章算起：一直走建议，采用一次后按新规则', () => {
    const f = fixture()
    f.db.prepare('UPDATE characters SET cs_location=?,cs_provenance=?,cs_updated_at_chapter=0 WHERE character_id=?')
      .run('旧地点', JSON.stringify({ location: { kind: 'author', chapterNumber: 0 } }), f.lin)
    f.db.transaction(() => insertContinuityBaseline(f.db))()
    for (const chapter of [1, 2]) { finalize(f, chapter); expect(f.derive(chapter, { location: `第${chapter}章地点` })).toMatchObject({ applied: 0 }) }
    expect(f.column(f.lin, 'location')).toBe('旧地点')
    f.accept(2)
    finalize(f, 3)
    expect(f.derive(3, { location: '南港' })).toMatchObject({ applied: 1 })
    f.assertFoldMatchesCurrent()
  })

  it.each(['', '  \n'])('模型返回空值 %j：作者的值不清空，也不发建议', blank => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    for (const chapter of [2, 3]) {
      finalize(f, chapter)
      expect(f.derive(chapter, { location: blank })).toMatchObject({ applied: 0, candidates: [] })
    }
    expect(f.column(f.lin, 'location')).toBe('作者地点')
    f.assertFoldMatchesCurrent()
  })

  it('作者设「已死」：后一章写了别的都走建议，采用复活后下一章恢复自动更新', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { physicalState: '已死' }))
    finalize(f, 2); finalize(f, 3)
    expect(f.derive(3, { physicalState: '左肩有伤' })).toMatchObject({ applied: 0, candidates: [{ value: '左肩有伤' }] })
    expect(f.now(4).states.map(node => node.value)).toEqual(['已死'])
    finalize(f, 4)
    expect(f.derive(4, { physicalState: '已复活，左肩有伤' })).toMatchObject({ applied: 0, candidates: [{ value: '已复活，左肩有伤' }] })
    f.accept(4)
    expect(f.column(f.lin, 'physicalState')).toBe('已复活，左肩有伤')
    finalize(f, 5)
    expect(f.derive(5, { physicalState: '左肩结痂' })).toMatchObject({ applied: 1, candidates: [] })
    f.assertFoldMatchesCurrent()
  })

  it('作者写「林岚已死」后把人改名：后一章别的写法仍走建议', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { physicalState: '林岚已死' }))
    f.save(entries => { entries.find(entry => entry.characterId === f.lin)!.name = '林舟' })
    finalize(f, 2); finalize(f, 3)
    expect(f.derive(3, { physicalState: '左肩有伤' })).toMatchObject({ applied: 0, candidates: [{ value: '左肩有伤' }] })
  })

  it('作者设「已死」，后一章换个说法写死亡并自动更新：再后面的章照样不能用看不出死活的值或空值盖掉', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { physicalState: '已死' }))
    finalize(f, 2); finalize(f, 3)
    expect(f.derive(3, { physicalState: '已身亡' })).toMatchObject({ applied: 1 })
    finalize(f, 4)
    expect(f.derive(4, { physicalState: '左肩有伤' })).toMatchObject({ applied: 0, candidates: [{ value: '左肩有伤' }] })
    finalize(f, 5)
    expect(f.derive(5, { physicalState: ' ' })).toMatchObject({ applied: 0, unchanged: 1, candidates: [] })
    expect(f.column(f.lin, 'physicalState')).toBe('已身亡')
    finalize(f, 6)
    expect(f.derive(6, { physicalState: '已复活' })).toMatchObject({ applied: 0, candidates: [{ value: '已复活' }] })
    f.assertFoldMatchesCurrent()
  })

  it('从没有作者记录的角色：定稿写的死亡照原样被后一章更新', () => {
    const f = fixture()
    finalize(f, 1); f.derive(1, { physicalState: '已死' })
    finalize(f, 2)
    expect(f.derive(2, { physicalState: '左肩有伤' })).toMatchObject({ applied: 1, candidates: [] })
    finalize(f, 3); f.derive(3, { physicalState: '已死' })
    finalize(f, 4)
    expect(f.derive(4, { physicalState: '' })).toMatchObject({ applied: 1 })
  })

  it('自动更新之后作者又改回原来那句话：更早的建议不冒出来，没改的栏记录原样', () => {
    const f = fixture()
    const provenance = () => JSON.parse(f.db.prepare('SELECT cs_provenance FROM characters WHERE character_id=?').pluck().get(f.lin) as string)
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2); f.derive(2, { location: '北塔' })
    finalize(f, 3); f.derive(3, { location: '南港', mentalState: '平静' })
    const { location, mentalState } = provenance()
    f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    expect(suggestions(f)).toEqual([])
    expect(provenance()).toMatchObject({ location: { kind: 'author', revision: location.revision + 1 } })
    expect(provenance().mentalState).toEqual(mentalState)
  })

  it.each(['作者改的地点', '作者地点'])('定稿整理途中作者保存过这一栏（最后是「%s」）：这次整理按冲突停下', last => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '作者地点' }))
    finalize(f, 2); finalize(f, 3)
    const captured = f.context(3)
    f.save(entries => f.setState(entries, f.lin, { location: '途中改的地点' }))
    f.save(entries => f.setState(entries, f.lin, { location: last }))
    expect(() => SummaryRepository.commitFinalizedCharacterStates(captured, parseFinalizedCharacterStateResponse(
      JSON.stringify({ updates: [{ characterId: f.lin, currentState: { location: '南港' }, evidence }] }), captured), f.db)).toThrow('FINALIZED_CHARACTER_FIELD_CONFLICT')
    expect(f.column(f.lin, 'location')).toBe(last)
  })

  it('作者的值和定稿说法一样时，仍算作者的', () => {
    const f = fixture()
    finalize(f, 1); f.save(entries => f.setState(entries, f.lin, { location: '北塔' }))
    finalize(f, 2); finalize(f, 3)
    expect(f.derive(3, { location: '北塔' })).toMatchObject({ applied: 0, unchanged: 1 })
    expect(timeline(f)).toEqual([[2, '北塔', 'author']])
  })
})
