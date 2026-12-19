import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { closeProjectDatabase, getProjectDb } from '../../database'
import { openCanonicalProjectFixture as initProjectDatabase } from '../../../test/helpers/canonical-project-fixture'
import { ImportRunRepository } from '../../repositories/import-run-repository'
import { BlueprintRepository, type BlueprintData } from '../../repositories/blueprint-repository'
import { ProjectCoreRepository } from '../../repositories/project-core-repository'
import { FinalizedDraftImportRepository } from '../../repositories/finalized-draft-import-repository'
import { CharacterRosterRepository, commitCharacterIdentities } from '../../repositories/character-roster-repository'
import { ImportGlobalFactsRepository } from '../../repositories/import-global-facts-repository'
import { CharacterProposalService } from '../character-proposal-service'
import { proveCharacterProposal } from '../generation-character-proposal-proof'
import { GenerationRunRepository } from '../../repositories/generation-run-repository'
import { captureImportGenerationContext } from '../import-generation-source'
import { verifyM02CharacterRows } from '../../migrations/m02-character-identity'
import { verifyM04ImportEffectLedger } from '../../migrations/m04-import-effect-ledger'
import { sanitizePortableDatabase } from '../project-archive-service'
import { projectAccess } from '../project-access'
import {
  createImportRunChapterBatchCheckpointId,
  importStagesFor,
  type ImportRunChapterSnapshot,
} from '../../../src/shared/import-run'
import { countDraftUnits } from '../../../src/shared/draft-units'
import type { CharacterRosterEntry } from '../../../src/shared/character-roster'

let root = ''

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function makeChapter(number: number, content: string): ImportRunChapterSnapshot {
  return {
    number,
    title: `第${number}章`,
    content,
    contentFingerprint: sha256(content),
    contentSize: Buffer.byteLength(content, 'utf8'),
  }
}

function makeBlueprint(number: number, characters: string[], keyEvents: string): BlueprintData {
  return {
    chapterNumber: number,
    title: `第${number}章蓝图`,
    role: '发展',
    purpose: `推进第${number}章`,
    keyEvents,
    characters,
    suspenseHook: `悬念${number}`,
    userGuidance: '',
    notes: '',
    notesUpdatedAt: '',
  }
}

function makeEntry(name: string, extra: Partial<CharacterRosterEntry> = {}): CharacterRosterEntry {
  return {
    name,
    role: 'supporting',
    gender: '男',
    age: '32',
    appearance: '灰袍高瘦',
    personality: '沉稳',
    background: '旧港老掌柜',
    abilities: '鉴宝与暗桩联络',
    motivation: '守住账簿',
    relationships: [],
    arc: '从隐忍到决裂',
    notes: '全书关键人物',
    currentState: {
      location: '旧港当铺',
      powerLevel: '凡人',
      physicalState: '右肩带伤',
      mentalState: '警觉',
      keyItems: '青铜账簿',
      recentEvents: '与林岚秘密接头',
      updatedAtChapter: 0,
    },
    ...extra,
  }
}

function proposalService(projectId: string): CharacterProposalService {
  const db = getProjectDb()!
  return new CharacterProposalService(db, projectId, (source, forWrite) => (
    proveCharacterProposal(db, new GenerationRunRepository(() => db), projectId, source, forWrite, () => {})
  ))
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-fix1370-'))
  initProjectDatabase(root)
  if (!ProjectCoreRepository.get()) ProjectCoreRepository.init('书童测试作品')
})

afterEach(() => {
  vi.restoreAllMocks()
  closeProjectDatabase()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('#1370 Form 2A stage order, CastIndex, aliases persistence, and rename SQL fix', () => {
  it('freezes Form 2A blueprints-before-global in import_effect_ledger, passes M04/archive checks, and keeps legacy runs resumable', () => {
    const chapters = [
      makeChapter(1, '林岚在雨夜踏入旧港，与陈九初次碰面。'),
      makeChapter(2, '陈九爷在茶馆会见沈砚，揭露失踪货船的线索。'),
      makeChapter(3, '老陈把青铜账簿交给林岚，约定三日后再会。'),
    ]
    const prepared = ImportRunRepository.prepare({
      runId: 'form2a-ref-run',
      purpose: 'reference',
      sourceFingerprint: 'a'.repeat(64),
      sourceDisplay: [{ displayName: 'novel.txt', mediaType: 'text/plain', size: 120 }],
      locale: 'zh-CN',
      chapters,
    })

    expect(prepared.run?.blueprintsBeforeGlobal).toBe(true)
    expect(importStagesFor(prepared.run!)).toEqual(['knowledge', 'style', 'blueprints', 'global', 'refresh', 'completed'])
    expect(prepared.run?.completedBatches).toEqual({})
    expect(verifyM04ImportEffectLedger(getProjectDb()!)).toBe(true)
    expect(getProjectDb()!.pragma('user_version', { simple: true })).toBe(13)

    const execution = ImportRunRepository.startOrResume('form2a-ref-run', 'runner-1').execution
    for (const item of chapters) {
      const binding = ImportRunRepository.resolveReferenceImportAuthority('form2a-ref-run', execution, item.number)
      const documentId = sha256(`reference-import:${binding.stableKey}`)
      getProjectDb()!.prepare(`INSERT INTO import_reference_documents(
        document_id,idempotency_key_hash,content_hash,chunk_set_hash,expected_chunk_count,corpus_kind,state
      ) VALUES(?,?,?,?,1,'reference','committed')`).run(documentId, sha256(binding.stableKey), binding.contentFingerprint, sha256(`chunk:${item.number}`))
      ImportRunRepository.commitReferenceImportReceipt('form2a-ref-run', execution, item.number, documentId)
    }
    ImportRunRepository.completeBatch('form2a-ref-run', 'knowledge', createImportRunChapterBatchCheckpointId(chapters), execution)
    expect(() => ImportRunRepository.advanceStage('form2a-ref-run', 'knowledge', 'global', execution)).toThrow('IMPORT_RUN_STAGE_MISMATCH')
    expect(ImportRunRepository.advanceStage('form2a-ref-run', 'knowledge', 'style', execution)).toMatchObject({ stage: 'style' })

    ImportRunRepository.prepareEffectReceipt({
      runId: 'form2a-ref-run', stage: 'style', batchId: 'done', effectKey: 'writing-style',
      kind: 'project-writing-style', payload: { writingStyle: '冷峻白描' },
    }, execution)
    ImportRunRepository.commitEffectReceipt('form2a-ref-run', 'style', 'done', execution)
    expect(ImportRunRepository.advanceStage('form2a-ref-run', 'style', 'blueprints', execution)).toMatchObject({ stage: 'blueprints' })

    const bpBatchId = createImportRunChapterBatchCheckpointId(chapters)
    ImportRunRepository.prepareEffectReceipt({
      runId: 'form2a-ref-run', stage: 'blueprints', batchId: bpBatchId, effectKey: `blueprints:${bpBatchId}`,
      kind: 'chapter-blueprint-range',
      payload: {
        mode: 'replace-range',
        operationId: 'import-blueprints-form2a-ref-run-1-3',
        startChapter: 1,
        endChapter: 3,
        blueprints: [
          makeBlueprint(1, ['林岚', '陈九'], '林岚与陈九在旧港碰面'),
          makeBlueprint(2, ['陈九爷', '沈砚'], '陈九爷与沈砚在茶馆密谈'),
          makeBlueprint(3, ['老陈', '林岚'], '老陈把青铜账簿交给林岚'),
        ],
      },
    }, execution)
    ImportRunRepository.commitEffectReceipt('form2a-ref-run', 'blueprints', bpBatchId, execution)
    expect(ImportRunRepository.advanceStage('form2a-ref-run', 'blueprints', 'global', execution)).toMatchObject({ stage: 'global' })

    const context = captureImportGenerationContext(getProjectDb()!, { runId: 'form2a-ref-run', stage: 'global', batchId: 'done' })
    expect(context.chapters.map(item => item.number)).toEqual([1, 3])
    expect(context.castIndex?.candidates.map(item => item.rawName)).toEqual(['林岚', '陈九', '沈砚', '陈九爷', '老陈'])
    expect(context.castIndex?.candidates.find(item => item.rawName === '沈砚')?.excerpts[0]?.chapterNumber).toBe(2)

    ImportRunRepository.fail('form2a-ref-run', 'global', { code: 'IMPORT_RUN_FAILED' }, execution)
    BlueprintRepository.clearAll()
    expect(ImportRunRepository.get('form2a-ref-run')).toMatchObject({ stage: 'blueprints' })

    const legacyChapters = [makeChapter(1, '旧运行正文')]
    const preview = FinalizedDraftImportRepository.preview(legacyChapters.map(item => ({
      chapterNumber: item.number, title: item.title, content: item.content, wordCount: countDraftUnits(item.content),
    })))
    ImportRunRepository.prepare({
      runId: 'legacy-author-run',
      purpose: 'author-manuscript',
      sourceFingerprint: 'b'.repeat(64),
      sourceDisplay: [{ displayName: 'legacy.txt', mediaType: 'text/plain', size: 64 }],
      locale: 'zh-CN',
      authorityFingerprint: preview.authorityFingerprint,
      expectedManifestFingerprint: preview.manifestFingerprint,
      chapters: legacyChapters,
      authorInference: true,
    })
    getProjectDb()!.prepare("DELETE FROM import_effect_ledger WHERE run_id='legacy-author-run' AND stage='prepared' AND batch_id='blueprints-before-global'").run()
    const legacySnapshot = ImportRunRepository.get('legacy-author-run')!
    expect(legacySnapshot.blueprintsBeforeGlobal).toBeUndefined()
    expect(importStagesFor(legacySnapshot)).toEqual([
      'author-commit', 'author-publish', 'author-postprocess', 'global', 'style', 'blueprints', 'refresh', 'completed',
    ])

    const copyPath = path.join(root, 'portable-copy-sync.db')
    closeProjectDatabase()
    fs.copyFileSync(path.join(root, '.ai-novel', 'project.db'), copyPath)
    const sanitized = sanitizePortableDatabase(copyPath)
    expect(sanitized.tableCounts['table.import_effect_ledger']).toBeGreaterThanOrEqual(2)
    initProjectDatabase(root)
  })

  it('persists secondary aliases on import approval, deduplicates via aliases, preserves legacy sourceHash, and fixes rename SQL', () => {
    const db = getProjectDb()!
    const project = projectAccess.probeExistingProject(root)
    if (project.kind !== 'manifest') throw new Error('expected manifest')

    const legacyReceipt = ImportGlobalFactsRepository.commit({
      operationId: 'novel-import-global-legacy-no-aliases',
      expectedRosterRevision: 0,
      core: {
        genre: '悬疑', subGenre: '民国', targetAudience: '成人', totalChapters: 3, wordsPerChapter: 2000,
        plotStructure: 'three_act', narrativePov: 'third_limited', goldenFinger: '无', globalGuidance: '克制',
        coreOutline: '旧案追查', worldSetting: '旧港', protagonistProfile: '林岚',
        premise: '港口失踪案', worldbuilding: '旧港码头', synopsis: '三章破案',
      },
      characterEntries: [makeEntry('林岚', { role: 'protagonist' })],
    })
    const expectedLegacyHash = sha256(JSON.stringify([legacyReceipt.payloadHash, legacyReceipt.proposalSource!.characterEntries]))
    expect(legacyReceipt.characterProposal?.sourceHash).toBe(expectedLegacyHash)
    expect(legacyReceipt.proposalSource?.characterEntries[0]).not.toHaveProperty('aliases')

    const withAliasesReceipt = ImportGlobalFactsRepository.commit({
      operationId: 'novel-import-global-with-aliases',
      expectedRosterRevision: 0,
      core: {
        genre: '悬疑', subGenre: '民国', targetAudience: '成人', totalChapters: 3, wordsPerChapter: 2000,
        plotStructure: 'three_act', narrativePov: 'third_limited', goldenFinger: '无', globalGuidance: '克制',
        coreOutline: '旧案追查', worldSetting: '旧港', protagonistProfile: '林岚',
        premise: '港口失踪案', worldbuilding: '旧港码头', synopsis: '三章破案',
      },
      characterEntries: [
        makeEntry('陈九', { role: 'protagonist', aliases: ['陈九爷', '老陈', '陈九'] }),
      ],
    })
    expect(withAliasesReceipt.proposalSource?.characterEntries[0]?.aliases).toEqual(['陈九爷', '老陈'])

    const service = new CharacterProposalService(db, project.projectId, (source, forWrite) => {
      const proof = proveCharacterProposal(db, new GenerationRunRepository(() => db), project.projectId, source, forWrite, () => {})
      return {
        ...proof,
        provenance: {
          kind: 'generated',
          modelRevision: '1'.repeat(64),
          source: { projectId: project.projectId, epoch: 'epoch-1', sourceId: 'import-op', revision: 0, contentHash: proof.sourceHash },
        },
      }
    })
    const batch = service.stage({ kind: 'import', operationId: 'novel-import-global-with-aliases' })
    expect(batch.items[0]?.fields).not.toHaveProperty('aliases')

    const approved = service.approve({
      proposalBatchId: batch.proposalBatchId,
      expectedRevision: batch.revision,
      operationId: 'approve-chen-jiu',
      selections: [{ selectionKey: 'import:0', action: 'create' }],
    })
    const chenId = approved.created[0]!.characterId
    const activeAliases = () => (db.prepare(`
      SELECT name, source_key FROM character_aliases
      WHERE character_id = ? AND valid_through IS NULL ORDER BY name
    `).all(chenId) as Array<{ name: string; source_key: string }>)

    expect(activeAliases()).toEqual([
      { name: '老陈', source_key: 'alias:approve-chen-jiu' },
      { name: '陈九', source_key: 'approve-chen-jiu' },
      { name: '陈九爷', source_key: 'alias:approve-chen-jiu' },
    ])
    expect(verifyM02CharacterRows(db)).toBe(true)
    expect(CharacterRosterRepository.read(db)).toMatchObject({ status: 'ready' })

    const followUpReceipt = ImportGlobalFactsRepository.commit({
      operationId: 'novel-import-global-alias-dedup',
      expectedRosterRevision: CharacterRosterRepository.read(db).revision,
      core: {
        genre: '悬疑', subGenre: '民国', targetAudience: '成人', totalChapters: 3, wordsPerChapter: 2000,
        plotStructure: 'three_act', narrativePov: 'third_limited', goldenFinger: '无', globalGuidance: '克制',
        coreOutline: '旧案追查', worldSetting: '旧港', protagonistProfile: '林岚',
        premise: '港口失踪案', worldbuilding: '旧港码头', synopsis: '三章破案',
      },
      characterEntries: [
        makeEntry('老陈', { role: 'supporting', aliases: ['九掌柜'] }),
      ],
    })
    expect(followUpReceipt.characterProposal).toBeDefined()
    const followUpBatch = service.read(followUpReceipt.characterProposal!.proposalBatchId)
    expect(followUpBatch.items[0]?.resolution).toEqual({ status: 'unresolved', candidateIds: [chenId] })

    service.approve({
      proposalBatchId: followUpBatch.proposalBatchId,
      expectedRevision: followUpBatch.revision,
      operationId: 'map-chen-jiu-extra-alias',
      selections: [{ selectionKey: 'import:0', action: 'map', characterId: chenId }],
    })
    expect(activeAliases().map(row => row.name)).toContain('九掌柜')

    const revBeforeRename = (db.prepare("SELECT revision FROM character_identity_meta WHERE id='main'").pluck().get() as number)
    const renameReq = {
      approval: {
        operationId: 'author-rename-chen',
        expectedRevision: revBeforeRename,
        action: 'author-edit' as const,
        source: {
          kind: 'author' as const,
          source: { projectId: project.projectId, epoch: 'epoch-1', sourceId: 'manual-rename', revision: revBeforeRename, contentHash: '2'.repeat(64) },
        },
      },
      changes: [{ characterId: chenId, fields: { name: '陈九郎' } }],
      creations: [],
      retireIds: [],
      relationships: [],
      resolutions: [],
    }
    commitCharacterIdentities(db, renameReq, () => true)

    expect(activeAliases().map(row => row.name).sort()).toEqual(['九掌柜', '老陈', '陈九爷', '陈九郎'].sort())
    const closedPrimary = db.prepare('SELECT valid_through FROM character_aliases WHERE character_id=? AND name=?').get(chenId, '陈九') as { valid_through: number | null }
    expect(closedPrimary.valid_through).toBe(revBeforeRename)
    expect(verifyM02CharacterRows(db)).toBe(true)

    const revBeforeRetire = (db.prepare("SELECT revision FROM character_identity_meta WHERE id='main'").pluck().get() as number)
    commitCharacterIdentities(db, {
      approval: {
        operationId: 'author-retire-chen',
        expectedRevision: revBeforeRetire,
        action: 'author-edit',
        source: {
          kind: 'author',
          source: { projectId: project.projectId, epoch: 'epoch-1', sourceId: 'manual-retire', revision: revBeforeRetire, contentHash: '3'.repeat(64) },
        },
      },
      changes: [],
      creations: [],
      retireIds: [chenId],
      relationships: [],
      resolutions: [],
    }, () => true)
    expect(activeAliases()).toEqual([])
    expect(verifyM02CharacterRows(db)).toBe(true)

    expect(proposalService(project.projectId).identitySnapshot().characters.find(item => item.characterId === chenId)?.retired).toBe(true)
  })

  it('ignores obsolete blueprint relationship hints, cancelled proposals, and superseded finalized proposals for author-manuscript and isolates reference runs', () => {
    const db = getProjectDb()!
    const project = projectAccess.probeExistingProject(root)
    if (project.kind !== 'manifest') throw new Error('expected manifest')
    const chapters = [makeChapter(1, '第一章陆沉来到码头。'), makeChapter(2, '第二章无笔记但有新未决角色。')]
    const preview = FinalizedDraftImportRepository.preview(chapters.map(ch => ({
      chapterNumber: ch.number, title: ch.title, content: ch.content, wordCount: countDraftUnits(ch.content),
    })))
    ImportRunRepository.prepare({
      runId: 'cast-clean-author-run',
      purpose: 'author-manuscript',
      authorInference: true,
      sourceFingerprint: 'e'.repeat(64),
      authorityFingerprint: preview.authorityFingerprint,
      expectedManifestFingerprint: preview.manifestFingerprint,
      sourceDisplay: [{ displayName: 'clean.txt', mediaType: 'text/plain', size: 100 }],
      locale: 'zh-CN',
      chapters,
    })
    BlueprintRepository.commitRange({
      operationId: 'bp-old-hints',
      mode: 'replace-range',
      startChapter: 1,
      endChapter: 1,
      blueprints: [{
        ...makeBlueprint(1, ['陆沉'], '旧蓝图事件'),
        relationshipHints: [{ from: '陆沉', to: '已删旧角色', relation: '旧关系' }],
      }],
    })
    BlueprintRepository.commitRange({
      operationId: 'bp-new-clean',
      mode: 'replace-range',
      startChapter: 1,
      endChapter: 1,
      blueprints: [makeBlueprint(1, ['陆沉'], '新蓝图事件')],
    })

    const contentV1Id = Number(db.prepare('INSERT INTO contents(body) VALUES(?)').run('旧版正文').lastInsertRowid)
    const contentV2Id = Number(db.prepare('INSERT INTO contents(body) VALUES(?)').run('新版正文').lastInsertRowid)
    const contentCh2Id = Number(db.prepare('INSERT INTO contents(body) VALUES(?)').run('第二章正文').lastInsertRowid)
    const draftV1Id = Number(db.prepare("INSERT INTO drafts_all(chapter_number,version,content_id,status,word_count) VALUES(1,1,?,'finalized',4)").run(contentV1Id).lastInsertRowid)
    const draftV2Id = Number(db.prepare("INSERT INTO drafts_all(chapter_number,version,content_id,status,word_count) VALUES(1,2,?,'finalized',4)").run(contentV2Id).lastInsertRowid)
    const draftCh2Id = Number(db.prepare("INSERT INTO drafts_all(chapter_number,version,content_id,status,word_count) VALUES(2,1,?,'finalized',5)").run(contentCh2Id).lastInsertRowid)
    const hashV1 = sha256('旧版正文')
    const hashV2 = sha256('新版正文')
    const hashCh2 = sha256('第二章正文')
    db.prepare(`INSERT INTO finalization_outbox_all(finalization_id,draft_id,chapter_number,chapter_title,content_hash,content_revision,content_snapshot,target_file_name,publication_status)
      VALUES(?,?,?,?,?,1,?,'ch1-v1.md','published')`).run('fin-v1', draftV1Id, 1, '第1章', hashV1, '旧版正文')
    db.prepare(`INSERT INTO finalization_outbox_all(finalization_id,draft_id,chapter_number,chapter_title,content_hash,content_revision,content_snapshot,target_file_name,publication_status)
      VALUES(?,?,?,?,?,2,?,'ch1-v2.md','published')`).run('fin-v2', draftV2Id, 1, '第1章', hashV2, '新版正文')
    db.prepare(`INSERT INTO finalization_outbox_all(finalization_id,draft_id,chapter_number,chapter_title,content_hash,content_revision,content_snapshot,target_file_name,publication_status)
      VALUES(?,?,?,?,?,1,?,'ch2-v1.md','published')`).run('fin-ch2', draftCh2Id, 2, '第2章', hashCh2, '第二章正文')
    db.prepare(`INSERT INTO summary_snapshots_all(chapter_number,draft_id,chapter_notes) VALUES(1,?,'陆沉查案笔记')`).run(draftV2Id)

    const insertProposal = (id: string, status: string, sourceId: string, contentHash: string, revision: number, name: string) => {
      const raw = JSON.stringify({
        batch: {
          proposalBatchId: id,
          status,
          source: { kind: 'finalized-generation' },
          items: [{ fields: { name } }],
        },
        proof: {
          provenance: {
            source: { sourceId, contentHash, revision },
          },
        },
      })
      db.prepare('INSERT INTO character_identity_proposals(proposal_id,owner_character_id,source_key,source_hash,raw_value,candidate_ids_json) VALUES(?,NULL,?,?,?,?)')
        .run(id, `character-proposal-v1:${project.projectId}`, sha256(raw), raw, '[]')
    }
    insertProposal('cpb:superseded', 'pending-approval', 'fin-v1', hashV1, 1, '旧版废稿角色')
    insertProposal('cpb:cancelled', 'cancelled', 'fin-v2', hashV2, 2, '已取消角色')
    insertProposal('cpb:current', 'pending-approval', 'fin-v2', hashV2, 2, '当前未决新角色')
    insertProposal('cpb:ch2-no-notes', 'pending-approval', 'fin-ch2', hashCh2, 1, '无笔记章未决角色')

    const authorCtx = captureImportGenerationContext(db, { runId: 'cast-clean-author-run', stage: 'global', batchId: 'done' })
    const rawNames = authorCtx.castIndex?.candidates.map(item => item.rawName) ?? []
    expect(rawNames).toContain('陆沉')
    expect(rawNames).toContain('当前未决新角色')
    expect(rawNames).toContain('无笔记章未决角色')
    expect(rawNames).not.toContain('已删旧角色')
    expect(rawNames).not.toContain('旧版废稿角色')
    expect(rawNames).not.toContain('已取消角色')

    ImportRunRepository.prepare({
      runId: 'cast-clean-ref-run',
      purpose: 'reference',
      sourceFingerprint: 'f'.repeat(64),
      sourceDisplay: [{ displayName: 'unrelated-ref.txt', mediaType: 'text/plain', size: 100 }],
      locale: 'zh-CN',
      chapters: [makeChapter(1, '参考小说里只有陌生旅人周行舟独自渡江。')],
    })
    const refCtx = captureImportGenerationContext(db, { runId: 'cast-clean-ref-run', stage: 'global', batchId: 'done' })
    expect(refCtx.castIndex).toBeUndefined()
  })

  it('coalesces multiple import map selections to one character, deduplicates case-variant aliases, and resolves cross-character alias ambiguity', () => {
    const db = getProjectDb()!
    const project = projectAccess.probeExistingProject(root)
    if (project.kind !== 'manifest') throw new Error('expected manifest')
    const baseCore = {
      genre: '悬疑', subGenre: '民国', targetAudience: '成人', totalChapters: 2, wordsPerChapter: 2000,
      plotStructure: 'three_act' as const, narrativePov: 'third_limited' as const, goldenFinger: '无', globalGuidance: '克制',
      coreOutline: '旧案追查', worldSetting: '旧港', protagonistProfile: '陆沉',
      premise: '沉船案', worldbuilding: '旧港码头', synopsis: '两章破案',
    }
    const seedReceipt = ImportGlobalFactsRepository.commit({
      operationId: 'novel-import-global-seed-coalesce',
      expectedRosterRevision: 0,
      core: baseCore,
      characterEntries: [
        makeEntry('陆沉', { role: 'protagonist', background: '', personality: '' }),
        makeEntry('Alice', { role: 'supporting', aliases: ['Old Chen'] }),
      ],
    })
    const service = new CharacterProposalService(db, project.projectId, (source, forWrite) => {
      const proof = proveCharacterProposal(db, new GenerationRunRepository(() => db), project.projectId, source, forWrite, () => {})
      return {
        ...proof,
        provenance: {
          kind: 'generated',
          modelRevision: 'a'.repeat(64),
          source: { projectId: project.projectId, epoch: 'epoch-1', sourceId: source.kind === 'import' ? source.operationId : 'op', revision: 0, contentHash: proof.sourceHash },
        },
      }
    })
    const seedBatch = service.read(seedReceipt.characterProposal!.proposalBatchId)
    const seedApproved = service.approve({
      proposalBatchId: seedBatch.proposalBatchId,
      expectedRevision: seedBatch.revision,
      operationId: 'seed-coalesce-approve',
      selections: seedBatch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' })),
    })
    const luChenId = seedApproved.created.find(item => item.selectionKey === 'import:0')!.characterId
    const aliceId = seedApproved.created.find(item => item.selectionKey === 'import:1')!.characterId

    const doubleMapReceipt = ImportGlobalFactsRepository.commit({
      operationId: 'novel-import-global-double-map',
      expectedRosterRevision: CharacterRosterRepository.read().revision,
      core: baseCore,
      characterEntries: [
        makeEntry('墨客', { role: 'supporting', background: '三年前的笔名', aliases: ['旧港书生'] }),
        makeEntry('沉舟', { role: 'supporting', background: '后来的化名', personality: '沉稳', aliases: ['渡江客'] }),
        makeEntry('alice', { role: 'supporting', background: '', personality: '' }),
        makeEntry('陆沉', { role: 'protagonist', aliases: ['old chen'] }),
      ],
    })
    const doubleBatch = service.read(doubleMapReceipt.characterProposal!.proposalBatchId)
    expect(doubleBatch.items[2]?.resolution).toEqual({ status: 'unresolved', candidateIds: [aliceId] })
    expect(doubleBatch.items[3]?.resolution).toEqual({ status: 'ambiguous', candidateIds: [luChenId, aliceId].sort() })

    service.approve({
      proposalBatchId: doubleBatch.proposalBatchId,
      expectedRevision: doubleBatch.revision,
      operationId: 'approve-double-map',
      selections: [
        { selectionKey: 'import:0', action: 'map', characterId: luChenId },
        { selectionKey: 'import:1', action: 'map', characterId: luChenId },
        { selectionKey: 'import:2', action: 'map', characterId: aliceId },
        { selectionKey: 'import:3', action: 'keep-unresolved' },
      ],
    })

    const luAliases = (db.prepare('SELECT name FROM character_aliases WHERE character_id=? AND valid_through IS NULL ORDER BY name').pluck().all(luChenId) as string[])
    expect(luAliases).toEqual(['墨客', '旧港书生', '沉舟', '渡江客', '陆沉'].sort())
    const luRow = db.prepare('SELECT background, personality FROM characters WHERE character_id=?').get(luChenId) as { background: string; personality: string }
    expect(luRow).toEqual({ background: '三年前的笔名', personality: '沉稳' })
    const aliceAliases = (db.prepare('SELECT name FROM character_aliases WHERE character_id=? AND valid_through IS NULL').pluck().all(aliceId) as string[])
    expect(aliceAliases.sort()).toEqual(['Alice', 'Old Chen'])
    expect(verifyM02CharacterRows(db)).toBe(true)
  })

  it('captures full base_run_id manifest chapters for extension imports and verifies intermediate chapter fingerprints', () => {
    const db = getProjectDb()!
    const ch1 = makeChapter(1, '第一章陈九在当铺等候林岚。')
    const ch2 = makeChapter(2, '第二章林岚在报馆遇见沈砚。')
    const ch3 = makeChapter(3, '第三章陆沉携带账册返回码头。')
    const commitRefBlueprints = (runId: string, chapters: ImportRunChapterSnapshot[], blueprints: BlueprintData[]) => {
      const execution = ImportRunRepository.startOrResume(runId, `runner-${runId}`).execution
      for (const item of chapters) {
        const binding = ImportRunRepository.resolveReferenceImportAuthority(runId, execution, item.number)
        const documentId = sha256(`reference-import:${binding.stableKey}`)
        db.prepare(`INSERT INTO import_reference_documents(
          document_id,idempotency_key_hash,content_hash,chunk_set_hash,expected_chunk_count,corpus_kind,state
        ) VALUES(?,?,?,?,1,'reference','committed')`).run(documentId, sha256(binding.stableKey), binding.contentFingerprint, sha256(`chunk:${runId}:${item.number}`))
        ImportRunRepository.commitReferenceImportReceipt(runId, execution, item.number, documentId)
      }
      ImportRunRepository.completeBatch(runId, 'knowledge', createImportRunChapterBatchCheckpointId(chapters), execution)
      ImportRunRepository.advanceStage(runId, 'knowledge', 'style', execution)
      ImportRunRepository.prepareEffectReceipt({
        runId, stage: 'style', batchId: 'done', effectKey: 'writing-style',
        kind: 'project-writing-style', payload: { writingStyle: '冷峻白描' },
      }, execution)
      ImportRunRepository.commitEffectReceipt(runId, 'style', 'done', execution)
      ImportRunRepository.advanceStage(runId, 'style', 'blueprints', execution)
      const batchId = createImportRunChapterBatchCheckpointId(chapters)
      const startChapter = chapters[0]!.number
      const endChapter = chapters.at(-1)!.number
      ImportRunRepository.prepareEffectReceipt({
        runId, stage: 'blueprints', batchId, effectKey: `blueprints:${batchId}`,
        kind: 'chapter-blueprint-range',
        payload: {
          mode: 'replace-range',
          operationId: `import-blueprints-${runId}-${startChapter}-${endChapter}`,
          startChapter,
          endChapter,
          blueprints,
        },
      }, execution)
      ImportRunRepository.commitEffectReceipt(runId, 'blueprints', batchId, execution)
      ImportRunRepository.advanceStage(runId, 'blueprints', 'global', execution)
    }

    ImportRunRepository.prepare({
      runId: 'ext-base-run',
      purpose: 'reference',
      sourceFingerprint: '1'.repeat(64),
      sourceDisplay: [{ displayName: 'part1.txt', mediaType: 'text/plain', size: 100 }],
      locale: 'zh-CN',
      chapters: [ch1, ch2],
    })
    commitRefBlueprints('ext-base-run', [ch1, ch2], [
      makeBlueprint(1, ['陈九', '林岚'], '当铺会面'),
      makeBlueprint(2, ['林岚', '沈砚'], '报馆对峙'),
    ])
    db.prepare("UPDATE import_runs SET status='completed',stage='completed' WHERE id='ext-base-run'").run()
    ImportRunRepository.prepare({
      runId: 'ext-child-run',
      purpose: 'reference',
      sourceFingerprint: '2'.repeat(64),
      sourceDisplay: [{ displayName: 'part2.txt', mediaType: 'text/plain', size: 100 }],
      locale: 'zh-CN',
      chapters: [ch3],
    })
    commitRefBlueprints('ext-child-run', [ch3], [makeBlueprint(3, ['陆沉'], '码头归来')])
    db.prepare("UPDATE import_runs SET base_run_id='ext-base-run' WHERE id='ext-child-run'").run()

    const ctx = captureImportGenerationContext(db, { runId: 'ext-child-run', stage: 'global', batchId: 'done' })
    expect(ctx.castIndex?.candidates.map(item => item.rawName)).toEqual(expect.arrayContaining(['陈九', '林岚', '沈砚', '陆沉']))

    db.prepare("UPDATE import_run_chapters SET content_snapshot='被篡改的第二章正文' WHERE run_id='ext-base-run' AND chapter_number=2").run()
    expect(() => captureImportGenerationContext(db, { runId: 'ext-child-run', stage: 'global', batchId: 'done' }))
      .toThrow('GENERATION_IMPORT_CONTENT_CHANGED')
  })

  it('excludes pre-existing author blueprints retained by fill-empty from reference castIndex even when names match chapter text', () => {
    const db = getProjectDb()!
    const ch1 = makeChapter(1, '第一章陈九站在旧港码头望雨。')
    const ch2 = makeChapter(2, '第二章沈砚在灯塔下打开铜盒。')
    BlueprintRepository.upsert(makeBlueprint(1, ['陈九', '作者独占人物'], '作者原有蓝图'))

    ImportRunRepository.prepare({
      runId: 'ref-fill-empty-isolation',
      purpose: 'reference',
      sourceFingerprint: 'c'.repeat(64),
      sourceDisplay: [{ displayName: 'ref-isolation.txt', mediaType: 'text/plain', size: 120 }],
      locale: 'zh-CN',
      chapters: [ch1, ch2],
    })
    const execution = ImportRunRepository.startOrResume('ref-fill-empty-isolation', 'runner-isolation').execution
    for (const item of [ch1, ch2]) {
      const binding = ImportRunRepository.resolveReferenceImportAuthority('ref-fill-empty-isolation', execution, item.number)
      const documentId = sha256(`reference-import:${binding.stableKey}`)
      db.prepare(`INSERT INTO import_reference_documents(
        document_id,idempotency_key_hash,content_hash,chunk_set_hash,expected_chunk_count,corpus_kind,state
      ) VALUES(?,?,?,?,1,'reference','committed')`).run(documentId, sha256(binding.stableKey), binding.contentFingerprint, sha256(`chunk:iso:${item.number}`))
      ImportRunRepository.commitReferenceImportReceipt('ref-fill-empty-isolation', execution, item.number, documentId)
    }
    ImportRunRepository.completeBatch('ref-fill-empty-isolation', 'knowledge', createImportRunChapterBatchCheckpointId([ch1, ch2]), execution)
    ImportRunRepository.advanceStage('ref-fill-empty-isolation', 'knowledge', 'style', execution)
    ImportRunRepository.prepareEffectReceipt({
      runId: 'ref-fill-empty-isolation', stage: 'style', batchId: 'done', effectKey: 'writing-style',
      kind: 'project-writing-style', payload: { writingStyle: '冷峻白描' },
    }, execution)
    ImportRunRepository.commitEffectReceipt('ref-fill-empty-isolation', 'style', 'done', execution)
    ImportRunRepository.advanceStage('ref-fill-empty-isolation', 'style', 'blueprints', execution)

    const bpBatchId = createImportRunChapterBatchCheckpointId([ch1, ch2])
    ImportRunRepository.prepareEffectReceipt({
      runId: 'ref-fill-empty-isolation', stage: 'blueprints', batchId: bpBatchId, effectKey: `blueprints:${bpBatchId}`,
      kind: 'chapter-blueprint-range',
      payload: {
        mode: 'replace-range',
        operationId: 'import-blueprints-ref-fill-empty-isolation-1-2',
        startChapter: 1,
        endChapter: 2,
        blueprints: [
          makeBlueprint(1, ['陈九', '参考试图覆盖'], '参考第1章草稿'),
          makeBlueprint(2, ['沈砚'], '参考第2章蓝图'),
        ],
      },
    }, execution)
    const committed = ImportRunRepository.commitEffectReceipt('ref-fill-empty-isolation', 'blueprints', bpBatchId, execution)
    const receiptSyncInput = (committed.receipt.effectReceipt as { characterSyncInput: Array<{ chapterNumber: number; retainedByFillEmpty?: true }> }).characterSyncInput
    const ch1Receipt = receiptSyncInput.find(item => item.chapterNumber === 1)
    const ch2Receipt = receiptSyncInput.find(item => item.chapterNumber === 2)
    expect(ch1Receipt).toBeDefined()
    expect(ch1Receipt?.retainedByFillEmpty).toBe(true)
    expect(ch2Receipt).toBeDefined()
    expect(ch2Receipt?.retainedByFillEmpty).toBeUndefined()

    ImportRunRepository.advanceStage('ref-fill-empty-isolation', 'blueprints', 'global', execution)
    const ctx = captureImportGenerationContext(db, { runId: 'ref-fill-empty-isolation', stage: 'global', batchId: 'done' })
    const rawNames = ctx.castIndex?.candidates.map(item => item.rawName) ?? []
    expect(rawNames).toContain('沈砚')
    expect(rawNames).not.toContain('陈九')
    expect(rawNames).not.toContain('作者独占人物')
    expect(rawNames).not.toContain('参考试图覆盖')

    BlueprintRepository.upsert(makeBlueprint(2, ['作者替换人物'], '作者后续替换第2章蓝图'))
    const replacedCtx = captureImportGenerationContext(db, { runId: 'ref-fill-empty-isolation', stage: 'global', batchId: 'done' })
    const replacedNames = replacedCtx.castIndex?.candidates.map(item => item.rawName) ?? []
    expect(replacedNames).toContain('沈砚')
    expect(replacedNames).not.toContain('作者替换人物')

    db.prepare(
      "UPDATE import_run_receipts SET effect_receipt_json='{\"characterSyncInput\":[{\"chapterNumber\":2}]}' WHERE run_id='ref-fill-empty-isolation' AND stage='blueprints'",
    ).run()
    const malformedEntryCtx = captureImportGenerationContext(db, { runId: 'ref-fill-empty-isolation', stage: 'global', batchId: 'done' })
    expect(malformedEntryCtx.castIndex).toBeUndefined()

    db.prepare(
      "UPDATE import_run_receipts SET effect_receipt_json='{\"characterSyncInput\":[{\"chapterNumber\":2,\"title\":\"第2章蓝图\",\"keyEvents\":\"事件\",\"characters\":[\"沈砚\"],\"retainedByFillEmpty\":\"true\"}]}' WHERE run_id='ref-fill-empty-isolation' AND stage='blueprints'",
    ).run()
    const malformedMarkerCtx = captureImportGenerationContext(db, { runId: 'ref-fill-empty-isolation', stage: 'global', batchId: 'done' })
    expect(malformedMarkerCtx.castIndex).toBeUndefined()

    db.prepare(
      "UPDATE import_run_receipts SET effect_receipt_json='{}' WHERE run_id='ref-fill-empty-isolation' AND stage='blueprints'",
    ).run()
    const failClosedCtx = captureImportGenerationContext(db, { runId: 'ref-fill-empty-isolation', stage: 'global', batchId: 'done' })
    expect(failClosedCtx.castIndex).toBeUndefined()
  })
})
