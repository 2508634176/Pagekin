import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initializeLegacyBaselineSchema } from '../../migrations/baseline-schema'
import { CURRENT_DESKTOP_SCHEMA_VERSION, getDesktopMigrationRegistry } from '../../migrations/desktop-registry'
import { migrateSchema } from '../../migrations/runner'
import { SqliteSchemaAdapter } from '../../migrations/sqlite-schema-adapter'
import { getProjectDb } from '../../database'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import { CharacterRosterRepository, commitCharacterIdentities, refreshCharacterIdentityProjection } from '../../repositories/character-roster-repository'
import { SummaryRepository, invalidateContinuityProjectionFrom } from '../../repositories/summary-repository'
import { readCharacterContinuityTimeline, writeCharacterStateField } from '../../repositories/character-continuity-repository'
import { sanitizePortableDatabase } from '../project-archive-service'
import { GenerationRunRepository, textHash } from '../../repositories/generation-run-repository'
import { createMainGenerationOwner } from '../main-generation-owner'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { currentCharacterProjection, currentDerivedCharacterFields } from '../current-character-projection'
import { generationOutputContract } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { GenerationRunServiceDependencies } from '../generation-run-service'
import type { CharacterRosterEntry } from '../../../src/shared/character-roster'
import type { ImportGlobalFactsReceipt } from '../../../src/shared/import-global-facts'
import { CharacterProposalService } from '../character-proposal-service'
import { proveCharacterProposal } from '../generation-character-proposal-proof'

vi.mock('../../database', () => ({ getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn(() => null) }))
const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  vi.restoreAllMocks()
})

const MODEL: ModelProfile = {
  id: 'synthetic',
  name: '合成模型',
  provider: 'openai',
  protocol: 'openai',
  modelName: 'gpt-4.1',
  apiKey: 'synthetic-fixture-key',
  baseUrl: 'https://api.openai.com/v1',
  temperature: 0.7,
  maxTokens: 2048,
  purposes: ['generation'],
  capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: true, usage: true },
}

interface ChapterFixture {
  draftId: number
  chapterNumber: number
  finalizationId: string
  prose: string
}

function createFixture(options?: {
  chapters?: { chapterNumber: number; title: string; prose: string; withSummarySnapshot?: boolean }[]
  dispatch?: GenerationRunServiceDependencies['dispatch']
  initialCharacters?: { name: string; role?: 'protagonist' | 'supporting' }[]
}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-prop-state-'))
  const db = new Database(':memory:')
  vi.mocked(getProjectDb).mockReturnValue(db)
  initializeLegacyBaselineSchema(db)
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.exec("INSERT INTO project_core(id,project_name) VALUES('main','测试作品')")

  const seededIds = new Map<string, string>()
  if (options?.initialCharacters?.length) {
    db.transaction(() => {
      const receipt = commitCharacterIdentities(db, {
        approval: {
          operationId: 'seed-initial-characters',
          expectedRevision: 0,
          action: 'author-edit',
          source: {
            kind: 'author',
            source: { projectId: 'project', epoch: 'epoch', sourceId: 'seed', revision: 1, contentHash: textHash('seed') },
          },
        },
        changes: [],
        creations: options.initialCharacters!.map((character, index) => ({
          selectionKey: `seed:${index}`,
          fields: { name: character.name, role: character.role ?? 'supporting' },
        })),
        retireIds: [],
        relationships: [],
        resolutions: [],
      }, () => true)
      refreshCharacterIdentityProjection(db)
      receipt.created.forEach((created, index) => {
        seededIds.set(options.initialCharacters![index]!.name, created.characterId)
      })
    })()
  }

  const chapters: ChapterFixture[] = []
  for (const chapter of options?.chapters ?? []) {
    const contentResult = db.prepare('INSERT INTO contents(body) VALUES(?)').run('草稿')
    const draftResult = db.prepare("INSERT INTO drafts_all(chapter_number,version,status,content_id,word_count) VALUES(?,1,'draft',?,2)")
      .run(chapter.chapterNumber, Number(contentResult.lastInsertRowid))
    const draftId = Number(draftResult.lastInsertRowid)
    const finalizationId = `finalized-${chapter.chapterNumber}`
    db.prepare('INSERT INTO blueprints(chapter_number,title) VALUES(?,?)').run(chapter.chapterNumber, chapter.title)
    FinalizationRepository.commit({
      finalizationId,
      draftId,
      chapterNumber: chapter.chapterNumber,
      chapterTitle: chapter.title,
      content: chapter.prose,
      contentHash: textHash(chapter.prose),
      contentRevision: 1,
      targetFileName: `第${chapter.chapterNumber}章.txt`,
    })
    if (chapter.withSummarySnapshot !== false) {
      SummaryRepository.saveFinalizedContinuity({
        draftId,
        chapterNumber: chapter.chapterNumber,
        chapterNotes: `第${chapter.chapterNumber}章要点`,
        facts: [],
        projectionGeneration: 0,
        source: { draftId, finalizationId, chapterNumber: chapter.chapterNumber, contentHash: textHash(chapter.prose) },
      }, db)
    }
    chapters.push({ draftId, chapterNumber: chapter.chapterNumber, finalizationId, prose: chapter.prose })
  }

  const dispatchSpy = vi.fn<GenerationRunServiceDependencies['dispatch']>(options?.dispatch ?? (async (_req, opts) => {
    opts.onVisible({ kind: 'delta', text: '{"updates":[]}' })
    return { finishReason: 'stop', usage: null }
  }))
  const deps = {
    db,
    projectStorageRoot: root,
    globalDataRoot: root,
    readBuiltinPrompt: (key: string) => JSON.stringify({ key, systemRole: '编辑', content: '{{chapter_content}} {{existing_cards_json}}' }),
  }
  const owner = createMainGenerationOwner({
    database: db,
    projectId: 'project',
    epoch: 'epoch',
    assertCurrent: () => {},
    leases: new ModelExecutionLeaseRegistry({ loadModel: () => MODEL }),
    loadModel: () => MODEL,
    dispatch: dispatchSpy,
    buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(deps, {
      ...selection,
      projectId: 'project',
      epoch: 'epoch',
      modelReceipt,
      policy,
      outputContract: generationOutputContract(selection),
    }).binding,
    rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(
      deps,
      previous,
      'epoch',
      modelReceipt,
      readMainGenerationPolicy(previous.sourceManifest.policy),
    ).binding,
  })
  cleanup.push(() => {
    owner.suspendForProjectClose()
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const stageImportProposal = (operationId: string, entries: CharacterRosterEntry[]) => {
    const core = {
      genre: '悬疑',
      subGenre: '',
      targetAudience: '大众',
      totalChapters: 10,
      wordsPerChapter: 3000,
      plotStructure: 'three_act' as const,
      narrativePov: 'third_limited' as const,
      goldenFinger: '',
      globalGuidance: '',
      coreOutline: '',
      worldSetting: '',
      protagonistProfile: '',
      premise: '',
      worldbuilding: '',
      synopsis: '',
    }
    const proposalSource = {
      operationId,
      expectedRosterRevision: 0,
      core,
      characterEntries: entries,
    }
    const payloadHash = textHash(JSON.stringify(proposalSource))
    const receipt: ImportGlobalFactsReceipt = {
      operationId,
      payloadHash,
      idempotent: false,
      core,
      characterProposal: { proposalBatchId: `cpb:${operationId}`, sourceHash: payloadHash },
      proposalSource,
    }
    db.prepare('INSERT INTO import_global_fact_operations(operation_id,payload_hash,receipt_json) VALUES(?,?,?)')
      .run(operationId, payloadHash, JSON.stringify(receipt))
    const runs = new GenerationRunRepository(() => db)
    const service = new CharacterProposalService(db, 'project', (source, forWrite) => {
      const proved = proveCharacterProposal(db, runs, 'project', source, forWrite, () => {})
      if (source.kind === 'import' && !proved.provenance) {
        return {
          ...proved,
          provenance: {
            kind: 'generated',
            modelRevision: textHash('model-v1'),
            source: { projectId: 'project', epoch: 'epoch', sourceId: source.operationId, revision: 0, contentHash: proved.sourceHash },
          },
        }
      }
      return proved
    })
    return { service, batch: service.stage({ kind: 'import', operationId }) }
  }

  const runFinalizedExtraction = async (chapter: ChapterFixture, payload: unknown) => {
    dispatchSpy.mockImplementationOnce(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: JSON.stringify(payload) })
      return { finishReason: 'stop', usage: null }
    })
    const prepared = owner.readFinalizedCharacterContext(chapter.draftId)
    const opened = owner.beginFinalizationGeneration({ slot: { source: prepared.context.source, stepKey: 'character_cards' }, modelId: MODEL.id })
    const executed = await owner.executeFinalizationGeneration({ handle: opened.view.handle })
    const artifact = executed.run.artifacts.at(-1)!
    const receipt = owner.commitFinalizationGeneration({
      handle: opened.view.handle,
      artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash },
    })
    if (receipt.stepKey !== 'character_cards') throw new Error('expected character_cards receipt')
    return receipt
  }

  return { db, owner, chapters, seededIds, stageImportProposal, runFinalizedExtraction }
}

function importEntry(name: string, currentState?: CharacterRosterEntry['currentState']): CharacterRosterEntry {
  return {
    name,
    role: 'protagonist',
    gender: '女',
    age: '24',
    appearance: '黑发',
    personality: '沉静',
    background: '灯塔看守',
    abilities: '航海',
    motivation: '寻找真相',
    relationships: [],
    arc: '成长',
    notes: '',
    ...(currentState ? { currentState } : {}),
  }
}

describe('character proposal approval currentState preservation (#1371)', () => {
  it('writes import currentState on create, filters placeholders, and keeps roster ready and trusted', () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '北塔', prose: '林岚登上北塔。' }],
    })
    const { service, batch } = f.stageImportProposal('import-op-1', [
      importEntry('林岚', {
        location: '北塔阁楼',
        powerLevel: '（待确认）',
        physicalState: '左肩微伤',
        mentalState: '(to be confirmed)',
        keyItems: '青铜罗盘',
        recentEvents: '(unknown)',
        updatedAtChapter: 0,
      }),
      importEntry('沈砚', {
        location: '旧港码头',
        powerLevel: '待确认',
        physicalState: '(待确认)',
        mentalState: '警觉',
        keyItems: '',
        recentEvents: '收到密信',
        updatedAtChapter: 1,
      }),
    ])

    const approved = service.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-import-1',
      selections: [
        { selectionKey: batch.items[0]!.selectionKey, action: 'create' },
        { selectionKey: batch.items[1]!.selectionKey, action: 'create' },
      ],
    })

    const linId = approved.created.find(item => item.selectionKey === batch.items[0]!.selectionKey)!.characterId
    const shenId = approved.created.find(item => item.selectionKey === batch.items[1]!.selectionKey)!.characterId

    const linRow = f.db.prepare('SELECT cs_location,cs_power_level,cs_physical_state,cs_mental_state,cs_key_items,cs_recent_events,cs_updated_at_chapter,cs_provenance FROM characters WHERE character_id=?')
      .get(linId) as Record<string, unknown>
    expect(linRow.cs_location).toBe('北塔阁楼')
    expect(linRow.cs_power_level).toBe('')
    expect(linRow.cs_physical_state).toBe('左肩微伤')
    expect(linRow.cs_mental_state).toBe('')
    expect(linRow.cs_key_items).toBe('青铜罗盘')
    expect(linRow.cs_recent_events).toBe('')
    expect(linRow.cs_updated_at_chapter).toBe(0)
    expect(JSON.parse(String(linRow.cs_provenance))).toEqual({
      location: { kind: 'author', chapterNumber: 0, revision: 1 },
      physicalState: { kind: 'author', chapterNumber: 0, revision: 1 },
      keyItems: { kind: 'author', chapterNumber: 0, revision: 1 },
    })

    const shenRow = f.db.prepare('SELECT cs_location,cs_mental_state,cs_recent_events,cs_updated_at_chapter,cs_provenance FROM characters WHERE character_id=?')
      .get(shenId) as Record<string, unknown>
    expect(shenRow.cs_location).toBe('旧港码头')
    expect(shenRow.cs_mental_state).toBe('警觉')
    expect(shenRow.cs_recent_events).toBe('收到密信')
    expect(shenRow.cs_updated_at_chapter).toBe(0)
    expect(JSON.parse(String(shenRow.cs_provenance))).toEqual({
      location: { kind: 'author', chapterNumber: 0, revision: 1 },
      mentalState: { kind: 'author', chapterNumber: 0, revision: 1 },
      recentEvents: { kind: 'author', chapterNumber: 0, revision: 1 },
    })

    const linTimeline = readCharacterContinuityTimeline(f.db, linId)
    expect(linTimeline.nodes).toHaveLength(3)
    expect(linTimeline.nodes.every(node => node.effectiveChapter === 0 && node.provenance.kind === 'adopted' && node.draftId === null)).toBe(true)

    const roster = CharacterRosterRepository.read(f.db)
    expect(roster.status).toBe('ready')
    expect(roster.entries.find(entry => entry.characterId === linId)?.currentState).toMatchObject({
      location: '北塔阁楼',
      physicalState: '左肩微伤',
      keyItems: '青铜罗盘',
      updatedAtChapter: 0,
    })

    const projection = currentCharacterProjection(f.db, 'project')
    const linProjected = projection.find(row => row.character_id === linId)!
    expect(linProjected.cs_location).toBe('北塔阁楼')
    expect(linProjected.cs_physical_state).toBe('左肩微伤')
    expect(linProjected.cs_key_items).toBe('青铜罗盘')
  })

  it('fills only genuinely empty or stale-derived fields on import map while keeping author-set and author-cleared fields', () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '北塔', prose: '林岚登上北塔。' }],
      initialCharacters: [{ name: '林岚', role: 'protagonist' }],
    })
    const linId = f.seededIds.get('林岚')!
    f.db.transaction(() => {
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'location',
        value: '作者手写地点',
        origin: { kind: 'author', operationId: 'author-loc', effectiveChapter: 1 },
      })
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'mentalState',
        value: '',
        origin: { kind: 'author', operationId: 'author-clear-mental', effectiveChapter: 1 },
      })
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'physicalState',
        value: '过期的派生旧伤',
        origin: { kind: 'author', operationId: 'seed-stale-derived', effectiveChapter: 0 },
      })
      f.db.prepare("DELETE FROM character_continuity_events WHERE subject_id=? AND aspect='physicalState'").run(linId)
      f.db.prepare('UPDATE characters SET cs_provenance=?,cs_updated_at_chapter=1 WHERE character_id=?')
        .run(JSON.stringify({
          location: { kind: 'author', chapterNumber: 1, revision: 1 },
          mentalState: { kind: 'author', chapterNumber: 1, revision: 1 },
          physicalState: {
            kind: 'derived',
            revision: 1,
            source: { draftId: 999, finalizationId: 'deleted-final', chapterNumber: 1, contentHash: textHash('gone') },
            sourceOrder: { continuityEpoch: 'project:0', chapterNumber: 1, authoritativeFinalizationRevision: 1 },
          },
        }), linId)
      refreshCharacterIdentityProjection(f.db)
    })()

    const { service, batch } = f.stageImportProposal('import-map-op', [
      importEntry('林岚', {
        location: '导入地点不应覆盖',
        powerLevel: '',
        physicalState: '疲惫',
        mentalState: '不应覆盖作者清空',
        keyItems: '旧钥匙',
        recentEvents: '',
        updatedAtChapter: 0,
      }),
    ])

    service.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-import-map',
      selections: [{ selectionKey: batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('作者手写地点')
    expect(projected.cs_mental_state).toBe('')
    expect(projected.cs_physical_state).toBe('疲惫')
    expect(projected.cs_key_items).toBe('旧钥匙')
    expect(JSON.parse(String(projected.cs_provenance))).toEqual({
      location: { kind: 'author', chapterNumber: 1, revision: 1 },
      mentalState: { kind: 'author', chapterNumber: 1, revision: 1 },
      physicalState: { kind: 'author', chapterNumber: 0, revision: 2 },
      keyItems: { kind: 'author', chapterNumber: 0, revision: 1 },
    })
  })

  it('writes derived currentState with trusted projection when finalized-generation has summary_snapshots and falls back to adopted when absent', async () => {
    const f = createFixture({
      chapters: [
        { chapterNumber: 1, title: '北塔', prose: '林岚独自走上北塔。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '旧港', prose: '沈砚在旧港清点船货。', withSummarySnapshot: false },
      ],
    })

    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [{ name: '林岚', currentState: { location: '北塔', recentEvents: '独自登上北塔' }, evidence: { text: '林岚独自走上北塔。' } }],
    })
    const b1 = f.owner.characterProposals.read(r1.proposalBatchId!)
    const a1 = f.owner.characterProposals.approve({
      proposalBatchId: b1.proposalBatchId,
      expectedRevision: b1.revision,
      operationId: 'approve-ch1-derived',
      selections: [{ selectionKey: b1.items[0]!.selectionKey, action: 'create' }],
    })
    const linId = a1.created[0]!.characterId

    const linProjection = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(linProjection.cs_location).toBe('北塔')
    expect(linProjection.cs_recent_events).toBe('独自登上北塔')
    expect(JSON.parse(String(linProjection.cs_provenance)).location.kind).toBe('derived')
    expect(currentDerivedCharacterFields(f.db, 'project')[linId]).toEqual(expect.arrayContaining(['location', 'recentEvents']))

    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{ name: '沈砚', currentState: { location: '旧港', recentEvents: '清点船货' }, evidence: { text: '沈砚在旧港清点船货。' } }],
    })
    const b2 = f.owner.characterProposals.read(r2.proposalBatchId!)
    const a2 = f.owner.characterProposals.approve({
      proposalBatchId: b2.proposalBatchId,
      expectedRevision: b2.revision,
      operationId: 'approve-ch2-adopted',
      selections: [{ selectionKey: b2.items[0]!.selectionKey, action: 'create' }],
    })
    const shenId = a2.created[0]!.characterId

    const shenProjection = currentCharacterProjection(f.db, 'project').find(row => row.character_id === shenId)!
    expect(shenProjection.cs_location).toBe('旧港')
    expect(shenProjection.cs_recent_events).toBe('清点船货')
    expect(JSON.parse(String(shenProjection.cs_provenance)).location).toEqual({ kind: 'author', chapterNumber: 2, revision: 1 })
  })

  it('converges to the latest chapter regardless of forward or reverse finalized-generation approval order', async () => {
    const runOrder = async (order: 'forward' | 'reverse') => {
      const f = createFixture({
        chapters: [
          { chapterNumber: 1, title: '第一章', prose: '林岚抵达南门。', withSummarySnapshot: true },
          { chapterNumber: 2, title: '第二章', prose: '林岚潜入东楼。', withSummarySnapshot: true },
        ],
        initialCharacters: [{ name: '林岚', role: 'protagonist' }],
      })
      const linId = f.seededIds.get('林岚')!
      const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
        updates: [{ name: '林岚', currentState: { location: '南门', recentEvents: '抵达南门' }, evidence: { text: '林岚抵达南门。' } }],
      })
      const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
        updates: [{ name: '林岚', currentState: { location: '东楼', recentEvents: '潜入东楼' }, evidence: { text: '林岚潜入东楼。' } }],
      })
      const sequence = order === 'forward' ? [r1.proposalBatchId!, r2.proposalBatchId!] : [r2.proposalBatchId!, r1.proposalBatchId!]
      for (const [index, batchId] of sequence.entries()) {
        const batch = f.owner.characterProposals.read(batchId)
        f.owner.characterProposals.approve({
          proposalBatchId: batch.proposalBatchId,
          expectedRevision: batch.revision,
          operationId: `approve-${order}-${index}`,
          selections: [{ selectionKey: batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
        })
      }
      const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
      return { location: projected.cs_location, recentEvents: projected.cs_recent_events }
    }

    expect(await runOrder('forward')).toEqual({ location: '东楼', recentEvents: '潜入东楼' })
    expect(await runOrder('reverse')).toEqual({ location: '东楼', recentEvents: '潜入东楼' })
  })

  it('protects author, legacy, and writesCausedDeath fields without throwing when fcs snapshot is absent', async () => {
    const f = createFixture({
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚在北塔现身，神色如常。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '第二章', prose: '林岚走进雾港。', withSummarySnapshot: true },
      ],
      initialCharacters: [{ name: '林岚', role: 'protagonist' }],
    })
    const linId = f.seededIds.get('林岚')!
    f.db.prepare("DELETE FROM character_identity_proposals WHERE source_key='finalized-character-snapshot:v1'").run()

    f.db.transaction(() => {
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'location',
        value: '作者锁定地点',
        origin: { kind: 'author', operationId: 'author-lock', effectiveChapter: 2 },
      })
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'physicalState',
        value: '左肋中刀，失血身亡',
        origin: { kind: 'author', operationId: 'author-death', effectiveChapter: 1 },
      })
      f.db.prepare('UPDATE characters SET cs_provenance=?,cs_updated_at_chapter=2 WHERE character_id=?')
        .run(JSON.stringify({
          location: { kind: 'author', chapterNumber: 2, revision: 1 },
          physicalState: { kind: 'author', chapterNumber: 1, revision: 1 },
        }), linId)
      refreshCharacterIdentityProjection(f.db)
    })()

    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{
        name: '林岚',
        currentState: { location: '雾港', physicalState: '行动自如', recentEvents: '走进雾港' },
        evidence: { text: '林岚走进雾港。' },
      }],
    })
    const batch = f.owner.characterProposals.read(r2.proposalBatchId!)
    expect(batch.items[0]!.resolution).toEqual({ status: 'unresolved', candidateIds: [linId] })

    const approved = f.owner.characterProposals.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-legacy-no-fcs',
      selections: [{ selectionKey: batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })
    expect(approved.batch.status).toBe('approved')

    const row = f.db.prepare('SELECT cs_location,cs_physical_state,cs_recent_events FROM characters WHERE character_id=?')
      .get(linId) as Record<string, unknown>
    expect(row.cs_location).toBe('作者锁定地点')
    expect(row.cs_physical_state).toBe('左肋中刀，失血身亡')
    expect(row.cs_recent_events).toBe('走进雾港')
  })

  it('merges multiple finalized-generation items mapped to the same character without revision or event collisions', async () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '第一章', prose: '老周走进码头。周明拿出怀表。', withSummarySnapshot: true }],
      initialCharacters: [{ name: '周明', role: 'supporting' }],
    })
    const zhouId = f.seededIds.get('周明')!
    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [
        { name: '老周', currentState: { location: '码头', mentalState: '沉着' }, evidence: { text: '老周走进码头。' } },
        { name: '周明', currentState: { location: '码头仓房', keyItems: '怀表' }, evidence: { text: '周明拿出怀表。' } },
      ],
    })
    const batch = f.owner.characterProposals.read(r1.proposalBatchId!)
    expect(batch.items).toHaveLength(2)

    const approved = f.owner.characterProposals.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-merged-same-char',
      selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'map' as const, characterId: zhouId })),
    })
    expect(approved.batch.status).toBe('approved')

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === zhouId)!
    expect(projected.cs_location).toBe('码头仓房')
    expect(projected.cs_mental_state).toBe('沉着')
    expect(projected.cs_key_items).toBe('怀表')
    expect(JSON.parse(String(projected.cs_provenance)).location.revision).toBe(1)
  })

  it('upgrades baseline chapter-0 import state when a later finalized-generation proposal is approved', async () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '第一章', prose: '林岚抵达灯塔顶层。', withSummarySnapshot: true }],
    })
    const { service, batch: importBatch } = f.stageImportProposal('import-baseline', [
      importEntry('林岚', {
        location: '旧港',
        powerLevel: '',
        physicalState: '',
        mentalState: '',
        keyItems: '',
        recentEvents: '准备启程',
        updatedAtChapter: 0,
      }),
    ])
    const created = service.approve({
      proposalBatchId: importBatch.proposalBatchId,
      expectedRevision: importBatch.revision,
      operationId: 'approve-import-baseline',
      selections: [{ selectionKey: importBatch.items[0]!.selectionKey, action: 'create' }],
    })
    const linId = created.created[0]!.characterId

    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [{ name: '林岚', currentState: { location: '灯塔顶层', recentEvents: '抵达灯塔顶层' }, evidence: { text: '林岚抵达灯塔顶层。' } }],
    })
    const finalizedBatch = f.owner.characterProposals.read(r1.proposalBatchId!)
    expect(finalizedBatch.items[0]!.resolution).toEqual({ status: 'unresolved', candidateIds: [linId] })

    f.owner.characterProposals.approve({
      proposalBatchId: finalizedBatch.proposalBatchId,
      expectedRevision: finalizedBatch.revision,
      operationId: 'approve-ch1-upgrade',
      selections: [{ selectionKey: finalizedBatch.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('灯塔顶层')
    expect(projected.cs_recent_events).toBe('抵达灯塔顶层')
    expect(JSON.parse(String(projected.cs_provenance)).location.kind).toBe('derived')
  })

  it('preserves genuine legacy-protected fields and stages a portable-safe candidate when fcs snapshot contains the mapped character', async () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '第一章', prose: '林岚在北塔守夜。', withSummarySnapshot: true }],
      initialCharacters: [{ name: '林岚', role: 'protagonist' }],
    })
    const linId = f.seededIds.get('林岚')!
    f.db.transaction(() => {
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'location',
        value: '旧版手写地点',
        origin: { kind: 'author', operationId: 'seed-legacy', effectiveChapter: 0 },
      })
      f.db.prepare('DELETE FROM character_continuity_events WHERE subject_id=?').run(linId)
      f.db.prepare('UPDATE characters SET cs_provenance=?,cs_updated_at_chapter=0 WHERE character_id=?')
        .run(JSON.stringify({ location: { kind: 'legacy' } }), linId)
      refreshCharacterIdentityProjection(f.db)
    })()

    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [{ name: '林岚', currentState: { location: '北塔', recentEvents: '在北塔守夜' }, evidence: { text: '林岚在北塔守夜。' } }],
    })
    const batch = f.owner.characterProposals.read(r1.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-with-fcs-candidate',
      selections: [{ selectionKey: batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('旧版手写地点')
    expect(projected.cs_recent_events).toBe('在北塔守夜')

    const pendingCandidates = SummaryRepository.listPendingFinalizedCharacterStateCandidates(f.db)
    expect(pendingCandidates).toHaveLength(1)
    const detail = SummaryRepository.readPendingFinalizedCharacterStateCandidate(
      pendingCandidates[0]!.draftId,
      pendingCandidates[0]!.candidateKey,
      f.db,
    )
    expect(detail.reason).toBe('legacy-protected')
    expect(detail.rawValue).toEqual({
      characterId: linId,
      currentState: { location: '北塔' },
      evidence: { start: 0, end: '林岚在北塔守夜。'.length, text: '林岚在北塔守夜。' },
    })

    const portableDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-portable-1371-'))
    cleanup.push(() => fs.rmSync(portableDir, { recursive: true, force: true }))
    const portableDbPath = path.join(portableDir, 'project.db')
    await f.db.backup(portableDbPath)
    expect(() => sanitizePortableDatabase(portableDbPath)).not.toThrow()
  })

  it('keeps legacy-protected fields untouched on import map and preserves exact pre-change sourceHash', () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '北塔', prose: '林岚在北塔。' }],
      initialCharacters: [{ name: '林岚', role: 'protagonist' }],
    })
    const linId = f.seededIds.get('林岚')!
    f.db.transaction(() => {
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'keyItems',
        value: '旧版手记',
        origin: { kind: 'author', operationId: 'seed-legacy-like', effectiveChapter: 0 },
      })
      f.db.prepare('DELETE FROM character_continuity_events WHERE subject_id=?').run(linId)
      f.db.prepare("UPDATE characters SET cs_provenance='{}',cs_updated_at_chapter=0 WHERE character_id=?").run(linId)
      refreshCharacterIdentityProjection(f.db)
    })()

    const entries = [
      importEntry('林岚', {
        location: '新地点',
        powerLevel: '',
        physicalState: '',
        mentalState: '',
        keyItems: '不应覆盖旧值',
        recentEvents: '',
        updatedAtChapter: 0,
      }),
    ]
    const { service, batch } = f.stageImportProposal('import-legacy-preserve', entries)
    const payloadHash = (f.db.prepare('SELECT payload_hash FROM import_global_fact_operations WHERE operation_id=?')
      .pluck().get('import-legacy-preserve') as string)
    const exactPreChangeHash = textHash(JSON.stringify([payloadHash, entries]))
    expect(service.evidence(batch.proposalBatchId).sourceHash).toBe(exactPreChangeHash)

    service.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-import-legacy-preserve',
      selections: [{ selectionKey: batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const roster = CharacterRosterRepository.read(f.db)
    const linCard = roster.entries.find(entry => entry.characterId === linId)!
    expect(linCard.currentState?.location).toBe('新地点')
    expect(linCard.currentState?.keyItems).toBe('旧版手记')
  })

  it('rejects stale finalized-generation approval past an invalidated continuity watermark instead of falling back to author provenance', async () => {
    for (const withSummarySnapshot of [true, false]) {
      const f = createFixture({
        chapters: [
          { chapterNumber: 1, title: '第一章', prose: '林岚抵达旧港。', withSummarySnapshot },
          { chapterNumber: 2, title: '第二章', prose: '林岚登上北塔。', withSummarySnapshot },
        ],
        initialCharacters: [{ name: '林岚', role: 'protagonist' }],
      })
      const linId = f.seededIds.get('林岚')!
      const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
        updates: [{ name: '林岚', currentState: { location: '北塔' }, evidence: { text: '林岚登上北塔。' } }],
      })
      const batch = f.owner.characterProposals.read(r2.proposalBatchId!)
      invalidateContinuityProjectionFrom(f.db, 1)

      expect(() => f.owner.characterProposals.approve({
        proposalBatchId: batch.proposalBatchId,
        expectedRevision: batch.revision,
        operationId: `approve-stale-${String(withSummarySnapshot)}`,
        selections: [{ selectionKey: batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
      })).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')

      const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
      expect(projected.cs_location).toBeUndefined()
      expect(readCharacterContinuityTimeline(f.db, linId).nodes).toEqual([])
    }
  })

  it('records derived chapter ownership when a chapter repeats ch0 import baseline so reverse approval converges to the latest chapter', async () => {
    const f = createFixture({
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚抵达旧港。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '第二章', prose: '林岚退回南门。', withSummarySnapshot: true },
        { chapterNumber: 3, title: '第三章', prose: '林岚最终守在北塔。', withSummarySnapshot: true },
      ],
    })
    const { service, batch: importBatch } = f.stageImportProposal('import-repeat-ch0', [
      importEntry('林岚', {
        location: '北塔',
        powerLevel: '',
        physicalState: '',
        mentalState: '',
        keyItems: '',
        recentEvents: '',
        updatedAtChapter: 3,
      }),
    ])
    const created = service.approve({
      proposalBatchId: importBatch.proposalBatchId,
      expectedRevision: importBatch.revision,
      operationId: 'approve-import-repeat-ch0',
      selections: [{ selectionKey: importBatch.items[0]!.selectionKey, action: 'create' }],
    })
    const linId = created.created[0]!.characterId

    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{ name: '林岚', currentState: { location: '南门' }, evidence: { text: '林岚退回南门。' } }],
    })
    const r3 = await f.runFinalizedExtraction(f.chapters[2]!, {
      updates: [{ name: '林岚', currentState: { location: '北塔' }, evidence: { text: '林岚最终守在北塔。' } }],
    })

    const b3 = f.owner.characterProposals.read(r3.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: b3.proposalBatchId,
      expectedRevision: b3.revision,
      operationId: 'approve-ch3-repeat',
      selections: [{ selectionKey: b3.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })
    expect(currentDerivedCharacterFields(f.db, 'project')[linId]).toEqual(['location'])

    const b2 = f.owner.characterProposals.read(r2.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: b2.proposalBatchId,
      expectedRevision: b2.revision,
      operationId: 'approve-ch2-after-ch3-repeat',
      selections: [{ selectionKey: b2.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('北塔')
    expect(JSON.parse(String(projected.cs_provenance)).location.source.chapterNumber).toBe(3)
  })

  it('ignores blank fields in finalized-generation proposals so existing derived state is not silently cleared', async () => {
    const f = createFixture({
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚抵达旧港码头。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '第二章', prose: '林岚夜探石桥。', withSummarySnapshot: true },
      ],
      initialCharacters: [{ name: '林岚', role: 'protagonist' }],
    })
    const linId = f.seededIds.get('林岚')!
    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [{ name: '林岚', currentState: { location: '旧港码头', recentEvents: '抵达码头' }, evidence: { text: '林岚抵达旧港码头。' } }],
    })
    const b1 = f.owner.characterProposals.read(r1.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: b1.proposalBatchId,
      expectedRevision: b1.revision,
      operationId: 'approve-ch1-derived-loc',
      selections: [{ selectionKey: b1.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{ name: '林岚', currentState: { location: '   ', recentEvents: '夜探石桥' }, evidence: { text: '林岚夜探石桥。' } }],
    })
    const b2 = f.owner.characterProposals.read(r2.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: b2.proposalBatchId,
      expectedRevision: b2.revision,
      operationId: 'approve-ch2-blank-loc',
      selections: [{ selectionKey: b2.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('旧港码头')
    expect(projected.cs_recent_events).toBe('夜探石桥')
  })

  it('merges same-character finalized-generation patches in proposal item order regardless of request.selections order', async () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '第一章', prose: '老周走进码头。周明转入仓库。', withSummarySnapshot: true }],
      initialCharacters: [{ name: '周明', role: 'supporting' }],
    })
    const zhouId = f.seededIds.get('周明')!
    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [
        { name: '老周', currentState: { location: '码头', mentalState: '警惕' }, evidence: { text: '老周走进码头。' } },
        { name: '周明', currentState: { location: '仓库', keyItems: '铁钥匙' }, evidence: { text: '周明转入仓库。' } },
      ],
    })
    const batch = f.owner.characterProposals.read(r1.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-reversed-selections',
      selections: [...batch.items].reverse().map(item => ({ selectionKey: item.selectionKey, action: 'map' as const, characterId: zhouId })),
    })

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === zhouId)!
    expect(projected.cs_location).toBe('仓库')
    expect(projected.cs_mental_state).toBe('警惕')
    expect(projected.cs_key_items).toBe('铁钥匙')
  })

  it('rejects all-keep-unresolved approval on finalized-generation and leaves the proposal pending', async () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '第一章', prose: '林岚站在北塔下。', withSummarySnapshot: true }],
    })
    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [{ name: '林岚', currentState: { location: '北塔' }, evidence: { text: '林岚站在北塔下。' } }],
    })
    const batch = f.owner.characterProposals.read(r1.proposalBatchId!)
    expect(() => f.owner.characterProposals.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-all-deferred',
      selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'keep-unresolved' as const })),
    })).toThrow('CHARACTER_APPROVAL_SELECTION_REQUIRED')
    expect(f.owner.characterProposals.listPendingFinalized()).toHaveLength(1)
  })

  it('rejects an invalidated finalized-generation proposal even after chapter notes are regenerated for the same draft', async () => {
    const f = createFixture({
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚抵达旧港。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '第二章', prose: '林岚走进北岸灯塔。', withSummarySnapshot: true },
      ],
    })
    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{ name: '林岚', currentState: { location: '北岸灯塔' }, evidence: { text: '林岚走进北岸灯塔。' } }],
    })
    const batch = f.owner.characterProposals.read(r2.proposalBatchId!)
    invalidateContinuityProjectionFrom(f.db, 1)
    const ch2 = f.chapters[1]!
    const generation = f.db.prepare("SELECT generation FROM continuity_projection_meta WHERE id='main'").pluck().get() as number
    SummaryRepository.saveFinalizedContinuity({
      draftId: ch2.draftId,
      chapterNumber: 2,
      chapterNotes: '重跑后的第二章摘要',
      facts: [],
      projectionGeneration: generation,
      source: { draftId: ch2.draftId, finalizationId: ch2.finalizationId, chapterNumber: 2, contentHash: textHash(ch2.prose) },
    }, f.db)

    expect(() => f.owner.characterProposals.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-stale-after-notes-regen',
      selections: [{ selectionKey: batch.items[0]!.selectionKey, action: 'create' }],
    })).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
  })

  it('falls back to the imported baseline instead of restoring an invalidated derived node after continuity invalidation', async () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '第一章', prose: '林岚站在北岸灯塔顶层。', withSummarySnapshot: true }],
    })
    const { service, batch: importBatch } = f.stageImportProposal('import-baseline-fallback', [
      importEntry('林岚', {
        location: '旧港石桥',
        powerLevel: '',
        physicalState: '',
        mentalState: '',
        keyItems: '',
        recentEvents: '',
        updatedAtChapter: 0,
      }),
    ])
    const created = service.approve({
      proposalBatchId: importBatch.proposalBatchId,
      expectedRevision: importBatch.revision,
      operationId: 'approve-import-baseline-fallback',
      selections: [{ selectionKey: importBatch.items[0]!.selectionKey, action: 'create' }],
    })
    const linId = created.created[0]!.characterId

    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [{ name: '林岚', currentState: { location: '北岸灯塔顶层' }, evidence: { text: '林岚站在北岸灯塔顶层。' } }],
    })
    const b1 = f.owner.characterProposals.read(r1.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: b1.proposalBatchId,
      expectedRevision: b1.revision,
      operationId: 'approve-ch1-upgrade-before-invalidation',
      selections: [{ selectionKey: b1.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })
    expect(currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)?.cs_location).toBe('北岸灯塔顶层')

    invalidateContinuityProjectionFrom(f.db, 1)
    const afterInvalidation = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(afterInvalidation.cs_location).toBe('旧港石桥')
    expect(JSON.parse(String(afterInvalidation.cs_provenance)).location).toEqual({ kind: 'adopted', chapterNumber: 0 })

    const ch1 = f.chapters[0]!
    const generation = f.db.prepare("SELECT generation FROM continuity_projection_meta WHERE id='main'").pluck().get() as number
    SummaryRepository.saveFinalizedContinuity({
      draftId: ch1.draftId,
      chapterNumber: 1,
      chapterNotes: '重跑后的第一章摘要',
      facts: [],
      projectionGeneration: generation,
      source: { draftId: ch1.draftId, finalizationId: ch1.finalizationId, chapterNumber: 1, contentHash: textHash(ch1.prose) },
    }, f.db)
    const afterNotesRegen = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(afterNotesRegen.cs_location).toBe('旧港石桥')
    expect(JSON.parse(String(afterNotesRegen.cs_provenance)).location).toEqual({ kind: 'adopted', chapterNumber: 0 })
  })

  it('preserves chapter-zero continuity placement when import replaces a stale later-chapter derived field', async () => {
    const f = createFixture({
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚来到南码头。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '第二章', prose: '林岚进入旧港诊所。', withSummarySnapshot: true },
        { chapterNumber: 3, title: '第三章', prose: '林岚登上雾岛灯塔。', withSummarySnapshot: true },
      ],
      initialCharacters: [{ name: '林岚', role: 'protagonist' }],
    })
    const linId = f.seededIds.get('林岚')!
    const ch3 = f.chapters[2]!
    const ch2 = f.chapters[1]!
    const ch3Source = { draftId: ch3.draftId, finalizationId: ch3.finalizationId, chapterNumber: 3, contentHash: textHash(ch3.prose) }
    f.db.transaction(() => {
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'location',
        value: '雾岛灯塔',
        origin: { kind: 'derived', source: ch3Source, quote: { start: 0, end: 9, text: '林岚登上雾岛灯塔。' }, fieldRevision: 1 },
      })
      f.db.prepare('UPDATE characters SET cs_provenance=?, cs_updated_at_chapter=3 WHERE character_id=?').run(
        JSON.stringify({
          location: {
            kind: 'derived',
            revision: 1,
            source: ch3Source,
            sourceOrder: { chapterNumber: 3, authoritativeFinalizationRevision: 1, continuityEpoch: 'project:0' },
          },
        }),
        linId,
      )
      refreshCharacterIdentityProjection(f.db)
    })()
    invalidateContinuityProjectionFrom(f.db, 1)

    const { service, batch: importBatch } = f.stageImportProposal('import-replace-stale-ch3', [
      importEntry('林岚', {
        location: '导入基线地点',
        powerLevel: '',
        physicalState: '',
        mentalState: '',
        keyItems: '',
        recentEvents: '',
        updatedAtChapter: 0,
      }),
    ])
    service.approve({
      proposalBatchId: importBatch.proposalBatchId,
      expectedRevision: importBatch.revision,
      operationId: 'approve-import-replace-stale-ch3',
      selections: [{ selectionKey: importBatch.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const timeline = readCharacterContinuityTimeline(f.db, linId)
    const adoptedNode = timeline.nodes.find(node => node.aspect === 'location' && node.provenance.kind === 'adopted')
    expect(adoptedNode?.effectiveChapter).toBe(0)
    expect(adoptedNode?.value).toBe('导入基线地点')
    const writingNodes = SummaryRepository.readContinuityNodesForWriting([linId], f.db)
    const preflightNodes = SummaryRepository.readContinuityNodesForPreflight(f.db)
    expect(writingNodes.some(node => node.aspect === 'location' && node.value === '雾岛灯塔')).toBe(false)
    expect(preflightNodes.some(node => node.aspect === 'location' && node.value === '雾岛灯塔')).toBe(false)
    expect(writingNodes.some(node => node.aspect === 'location' && node.value === '导入基线地点')).toBe(true)

    const generation = f.db.prepare("SELECT generation FROM continuity_projection_meta WHERE id='main'").pluck().get() as number
    SummaryRepository.saveFinalizedContinuity({
      draftId: ch2.draftId,
      chapterNumber: 2,
      chapterNotes: '重跑后的第二章摘要',
      facts: [],
      projectionGeneration: generation,
      source: { draftId: ch2.draftId, finalizationId: ch2.finalizationId, chapterNumber: 2, contentHash: textHash(ch2.prose) },
    }, f.db)
    const r2 = await f.runFinalizedExtraction(ch2, {
      updates: [{ name: '林岚', currentState: { location: '旧港诊所' }, evidence: { text: '林岚进入旧港诊所。' } }],
    })
    const b2 = f.owner.characterProposals.read(r2.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: b2.proposalBatchId,
      expectedRevision: b2.revision,
      operationId: 'approve-ch2-after-ch0-replacement',
      selections: [{ selectionKey: b2.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('旧港诊所')
    expect(currentDerivedCharacterFields(f.db, 'project')[linId]).toEqual(['location'])
  })

  it('preserves valid derived field clears during import mapping', async () => {
    const f = createFixture({
      chapters: [{ chapterNumber: 1, title: '第一章', prose: '林岚把铜钥匙丢进了海里。', withSummarySnapshot: true }],
      initialCharacters: [{ name: '林岚', role: 'protagonist' }],
    })
    const linId = f.seededIds.get('林岚')!
    const ch1 = f.chapters[0]!
    const ch1Source = { draftId: ch1.draftId, finalizationId: ch1.finalizationId, chapterNumber: 1, contentHash: textHash(ch1.prose) }
    f.db.transaction(() => {
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'keyItems',
        value: '',
        origin: { kind: 'derived', source: ch1Source, quote: { start: 0, end: 12, text: '林岚把铜钥匙丢进了海里。' }, fieldRevision: 1 },
      })
      f.db.prepare('UPDATE characters SET cs_provenance=?, cs_updated_at_chapter=1 WHERE character_id=?').run(
        JSON.stringify({
          keyItems: {
            kind: 'derived',
            revision: 1,
            source: ch1Source,
            sourceOrder: { chapterNumber: 1, authoritativeFinalizationRevision: 1, continuityEpoch: 'project:0' },
          },
        }),
        linId,
      )
      refreshCharacterIdentityProjection(f.db)
    })()

    const { service, batch } = f.stageImportProposal('import-respect-derived-clear', [
      importEntry('林岚', {
        location: '旧港',
        powerLevel: '',
        physicalState: '',
        mentalState: '',
        keyItems: '青铜钥匙',
        recentEvents: '',
        updatedAtChapter: 0,
      }),
    ])
    service.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-import-respect-derived-clear',
      selections: [{ selectionKey: batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('旧港')
    expect(projected.cs_key_items).toBe('')
    expect(currentDerivedCharacterFields(f.db, 'project')[linId]).toEqual(['keyItems'])
  })

  it('advances chapter ownership when a later no-notes fallback repeats an earlier fallback value', async () => {
    const f = createFixture({
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚守在北塔。', withSummarySnapshot: false },
        { chapterNumber: 2, title: '第二章', prose: '林岚暂避南码头。', withSummarySnapshot: false },
        { chapterNumber: 3, title: '第三章', prose: '林岚再度守在北塔。', withSummarySnapshot: false },
      ],
      initialCharacters: [{ name: '林岚', role: 'protagonist' }],
    })
    const linId = f.seededIds.get('林岚')!
    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [{ name: '林岚', currentState: { location: '北塔' }, evidence: { text: '林岚守在北塔。' } }],
    })
    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{ name: '林岚', currentState: { location: '南码头' }, evidence: { text: '林岚暂避南码头。' } }],
    })
    const r3 = await f.runFinalizedExtraction(f.chapters[2]!, {
      updates: [{ name: '林岚', currentState: { location: '北塔' }, evidence: { text: '林岚再度守在北塔。' } }],
    })

    for (const [label, batchId] of [['ch1', r1.proposalBatchId!], ['ch3', r3.proposalBatchId!], ['ch2', r2.proposalBatchId!]] as const) {
      const batch = f.owner.characterProposals.read(batchId)
      f.owner.characterProposals.approve({
        proposalBatchId: batch.proposalBatchId,
        expectedRevision: batch.revision,
        operationId: `approve-fallback-order-${label}`,
        selections: [{ selectionKey: batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
      })
    }

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('北塔')
    expect(JSON.parse(String(projected.cs_provenance)).location).toMatchObject({ kind: 'author', chapterNumber: 3 })
  })
})
