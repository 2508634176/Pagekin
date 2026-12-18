import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { latestNodesBefore } from '../../../src/shared/character-continuity'
import { CharacterRosterRepository, refreshCharacterIdentityProjection } from '../../repositories/character-roster-repository'
import { SummaryRepository, invalidateContinuityProjectionFrom } from '../../repositories/summary-repository'
import { readCharacterContinuityTimeline, writeCharacterStateField } from '../../repositories/character-continuity-repository'
import { textHash } from '../../repositories/generation-run-repository'
import { sanitizePortableDatabase } from '../project-archive-service'
import { currentCharacterProjection, currentDerivedCharacterFields } from '../current-character-projection'
import { createCharacterProposalStateFixture, importEntry, PROPOSAL_TEST_MODEL } from './helpers/character-proposal-state-fixture'

vi.mock('../../database', () => ({ getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn(() => null) }))

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  vi.restoreAllMocks()
})

describe('finalized-generation character proposal currentState preservation (#1371)', () => {
  it('writes derived currentState with trusted projection when summary_snapshots exist and falls back to adopted when absent', async () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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
      const f = createCharacterProposalStateFixture(cleanup, {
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
    const f = createCharacterProposalStateFixture(cleanup, {
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚在北塔现身，神色如常。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '第二章', prose: '林岚走进雾港，取出罗盘。', withSummarySnapshot: true },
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
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'keyItems',
        value: '旧版传家罗盘',
        origin: { kind: 'author', operationId: 'seed-legacy-item', effectiveChapter: 0 },
      })
      f.db.prepare("DELETE FROM character_continuity_events WHERE subject_id=? AND aspect='keyItems'").run(linId)
      f.db.prepare('UPDATE characters SET cs_provenance=?,cs_updated_at_chapter=2 WHERE character_id=?')
        .run(JSON.stringify({
          location: { kind: 'author', chapterNumber: 2, revision: 1 },
          physicalState: { kind: 'author', chapterNumber: 1, revision: 1 },
          keyItems: { kind: 'legacy' },
        }), linId)
      refreshCharacterIdentityProjection(f.db)
    })()

    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{
        name: '林岚',
        currentState: { location: '雾港', physicalState: '行动自如', keyItems: '新罗盘', recentEvents: '走进雾港' },
        evidence: { text: '林岚走进雾港，取出罗盘。' },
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

    const rosterEntry = CharacterRosterRepository.read(f.db).entries.find(entry => entry.characterId === linId)!
    expect(rosterEntry.currentState).toMatchObject({
      location: '作者锁定地点',
      physicalState: '左肋中刀，失血身亡',
      keyItems: '旧版传家罗盘',
      recentEvents: '走进雾港',
    })
    expect(SummaryRepository.listPendingFinalizedCharacterStateCandidates(f.db)).toEqual([])
  })

  it('merges multiple finalized-generation items mapped to the same character in item order without revision collisions', async () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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
      selections: [...batch.items].reverse().map(item => ({ selectionKey: item.selectionKey, action: 'map' as const, characterId: zhouId })),
    })
    expect(approved.batch.status).toBe('approved')

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === zhouId)!
    expect(projected.cs_location).toBe('码头仓房')
    expect(projected.cs_mental_state).toBe('沉着')
    expect(projected.cs_key_items).toBe('怀表')
    expect(JSON.parse(String(projected.cs_provenance)).location.revision).toBe(1)
  })

  it('upgrades baseline chapter-0 import state and preserves reverse-order convergence on repeated values', async () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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
        recentEvents: '准备启程',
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

    const r3 = await f.runFinalizedExtraction(f.chapters[2]!, {
      updates: [{ name: '林岚', currentState: { location: '北塔', recentEvents: '守在北塔' }, evidence: { text: '林岚最终守在北塔。' } }],
    })
    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{ name: '林岚', currentState: { location: '南门' }, evidence: { text: '林岚退回南门。' } }],
    })

    const b3 = f.owner.characterProposals.read(r3.proposalBatchId!)
    expect(b3.items[0]!.resolution).toEqual({ status: 'unresolved', candidateIds: [linId] })
    f.owner.characterProposals.approve({
      proposalBatchId: b3.proposalBatchId,
      expectedRevision: b3.revision,
      operationId: 'approve-ch3-repeat',
      selections: [{ selectionKey: b3.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })
    const b2 = f.owner.characterProposals.read(r2.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: b2.proposalBatchId,
      expectedRevision: b2.revision,
      operationId: 'approve-ch2-after-ch3-repeat',
      selections: [{ selectionKey: b2.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('北塔')
    expect(projected.cs_recent_events).toBe('守在北塔')
    expect(JSON.parse(String(projected.cs_provenance)).location).toMatchObject({ kind: 'derived', source: { chapterNumber: 3 } })
    expect(currentDerivedCharacterFields(f.db, 'project')[linId]).toEqual(expect.arrayContaining(['location', 'recentEvents']))
  })

  it('keeps pre-PR author chapter-0 rows without continuity nodes unchanged on same-value finalization instead of emitting candidates', async () => {
    const f = createCharacterProposalStateFixture(cleanup, {
      chapters: [{ chapterNumber: 1, title: '第一章', prose: '林岚守在北塔。', withSummarySnapshot: true }],
      initialCharacters: [{ name: '林岚', role: 'protagonist' }],
    })
    const linId = f.seededIds.get('林岚')!
    f.db.transaction(() => {
      writeCharacterStateField(f.db, {
        characterId: linId,
        characterName: '林岚',
        field: 'location',
        value: '北塔',
        origin: { kind: 'author', operationId: 'seed-pre-pr-author-ch0', effectiveChapter: 0 },
      })
      f.db.prepare('DELETE FROM character_continuity_events WHERE subject_id=?').run(linId)
      f.db.prepare('UPDATE characters SET cs_provenance=?,cs_updated_at_chapter=0 WHERE character_id=?')
        .run(JSON.stringify({ location: { kind: 'author', chapterNumber: 0, revision: 1 } }), linId)
      refreshCharacterIdentityProjection(f.db)
    })()

    const receipt = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [{ name: '林岚', currentState: { location: '北塔' }, evidence: { text: '林岚守在北塔。' } }],
    })
    expect(receipt.applied).toBe(0)
    expect(receipt.candidates).toEqual([])
    expect(SummaryRepository.listPendingFinalizedCharacterStateCandidates(f.db)).toEqual([])
    const projected = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(projected.cs_location).toBe('北塔')
    expect(JSON.parse(String(projected.cs_provenance)).location).toEqual({ kind: 'author', chapterNumber: 0, revision: 1 })
  })

  it('preserves genuine legacy-protected fields and stages a portable-safe candidate when fcs snapshot contains the mapped character', async () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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

  it('rejects stale finalized-generation approval, hides stale pending proposals, and allows same-slot retry while preserving completed and current replays', async () => {
    const f = createCharacterProposalStateFixture(cleanup, {
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚抵达旧港。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '第二章', prose: '林岚登上北塔。', withSummarySnapshot: true },
        { chapterNumber: 3, title: '第三章', prose: '沈砚来到南码头。', withSummarySnapshot: true },
      ],
    })

    const r1 = await f.runFinalizedExtraction(f.chapters[0]!, {
      updates: [{ name: '林岚', currentState: { location: '旧港' }, evidence: { text: '林岚抵达旧港。' } }],
    })
    const ch1Slot = { source: f.owner.readFinalizedCharacterContext(f.chapters[0]!.draftId).context.source, stepKey: 'character_cards' as const }
    const replayCurrent = f.owner.beginFinalizationGeneration({ slot: ch1Slot, modelId: PROPOSAL_TEST_MODEL.id })
    expect(replayCurrent.effect).toMatchObject({ stepKey: 'character_cards', proposalBatchId: r1.proposalBatchId })

    const b1 = f.owner.characterProposals.read(r1.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: b1.proposalBatchId,
      expectedRevision: b1.revision,
      operationId: 'approve-ch1-completed',
      selections: [{ selectionKey: b1.items[0]!.selectionKey, action: 'create' }],
    })

    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{ name: '周明', currentState: { location: '北塔' }, evidence: { text: '林岚登上北塔。' } }],
    })
    const staleBatch = f.owner.characterProposals.read(r2.proposalBatchId!)
    expect(f.owner.characterProposals.listPendingFinalized().some(item => item.proposalBatchId === staleBatch.proposalBatchId)).toBe(true)

    invalidateContinuityProjectionFrom(f.db, 1)

    expect(f.owner.characterProposals.listPendingFinalized().some(item => item.proposalBatchId === staleBatch.proposalBatchId)).toBe(false)
    expect(() => f.owner.characterProposals.readPendingFinalized(staleBatch.proposalBatchId)).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
    expect(() => f.owner.characterProposals.cancel({
      proposalBatchId: staleBatch.proposalBatchId,
      expectedRevision: staleBatch.revision,
    })).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
    expect(f.owner.characterProposals.read(staleBatch.proposalBatchId).status).toBe('pending-approval')
    expect(() => f.owner.characterProposals.approve({
      proposalBatchId: staleBatch.proposalBatchId,
      expectedRevision: staleBatch.revision,
      operationId: 'approve-stale-before-regen',
      selections: [{ selectionKey: staleBatch.items[0]!.selectionKey, action: 'create' }],
    })).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')

    const replayCompleted = f.owner.beginFinalizationGeneration({ slot: ch1Slot, modelId: PROPOSAL_TEST_MODEL.id })
    expect(replayCompleted.effect).toMatchObject({ stepKey: 'character_cards', proposalBatchId: r1.proposalBatchId })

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

    expect(f.owner.characterProposals.listPendingFinalized().some(item => item.proposalBatchId === staleBatch.proposalBatchId)).toBe(false)
    expect(() => f.owner.characterProposals.approve({
      proposalBatchId: staleBatch.proposalBatchId,
      expectedRevision: staleBatch.revision,
      operationId: 'approve-stale-after-notes-regen',
      selections: [{ selectionKey: staleBatch.items[0]!.selectionKey, action: 'create' }],
    })).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')

    const freshReceipt = await f.runFinalizedExtraction(ch2, {
      updates: [{ name: '周明', currentState: { location: '北塔顶层' }, evidence: { text: '林岚登上北塔。' } }],
    })
    expect(freshReceipt.proposalBatchId).toBeTruthy()
    expect(freshReceipt.proposalBatchId).not.toBe(staleBatch.proposalBatchId)
    expect(f.owner.characterProposals.listPendingFinalized().some(item => item.proposalBatchId === freshReceipt.proposalBatchId)).toBe(true)

    const freshBatch = f.owner.characterProposals.read(freshReceipt.proposalBatchId!)
    const freshApproved = f.owner.characterProposals.approve({
      proposalBatchId: freshBatch.proposalBatchId,
      expectedRevision: freshBatch.revision,
      operationId: 'approve-fresh-ch2',
      selections: [{ selectionKey: freshBatch.items[0]!.selectionKey, action: 'create' }],
    })
    const zhouId = freshApproved.created[0]!.characterId
    expect(currentCharacterProjection(f.db, 'project').find(row => row.character_id === zhouId)?.cs_location).toBe('北塔顶层')
  })

  it('never resurrects pre-invalidation derived nodes on notes-only regeneration and lets fresh ch2 approval replace invalidated ch3 at chapter 2', async () => {
    const f = createCharacterProposalStateFixture(cleanup, {
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚离开旧港。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '第二章', prose: '林岚抵达北岸灯塔。', withSummarySnapshot: true },
        { chapterNumber: 3, title: '第三章', prose: '林岚乘船前往雾岛。', withSummarySnapshot: true },
      ],
    })
    const { service, batch: importBatch } = f.stageImportProposal('import-baseline-invalidation', [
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
      operationId: 'approve-import-baseline-invalidation',
      selections: [{ selectionKey: importBatch.items[0]!.selectionKey, action: 'create' }],
    })
    const linId = created.created[0]!.characterId

    await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{ name: '林岚', currentState: { location: '旧二章灯塔' }, evidence: { text: '林岚抵达北岸灯塔。' } }],
    })
    const oldCh3 = await f.runFinalizedExtraction(f.chapters[2]!, {
      updates: [{ name: '林岚', currentState: { location: '旧三章雾岛' }, evidence: { text: '林岚乘船前往雾岛。' } }],
    })
    const oldCh3Batch = f.owner.characterProposals.read(oldCh3.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: oldCh3Batch.proposalBatchId,
      expectedRevision: oldCh3Batch.revision,
      operationId: 'approve-old-ch3',
      selections: [{ selectionKey: oldCh3Batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })
    expect(currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)?.cs_location).toBe('旧三章雾岛')

    invalidateContinuityProjectionFrom(f.db, 2)
    const ch2 = f.chapters[1]!
    const generation = f.db.prepare("SELECT generation FROM continuity_projection_meta WHERE id='main'").pluck().get() as number
    SummaryRepository.saveFinalizedContinuity({
      draftId: ch2.draftId,
      chapterNumber: 2,
      chapterNotes: '仅重跑第二章摘要',
      facts: [],
      projectionGeneration: generation,
      source: { draftId: ch2.draftId, finalizationId: ch2.finalizationId, chapterNumber: 2, contentHash: textHash(ch2.prose) },
    }, f.db)

    const afterNotesOnly = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(afterNotesOnly.cs_location).toBe('旧港石桥')
    expect(JSON.parse(String(afterNotesOnly.cs_provenance)).location).toEqual({ kind: 'adopted', chapterNumber: 0 })

    const writingAfterNotesOnly = SummaryRepository.readContinuityNodesForWriting([linId], f.db)
    const preflightAfterNotesOnly = SummaryRepository.readContinuityNodesForPreflight(f.db)
    expect(writingAfterNotesOnly.some(node => node.value === '旧二章灯塔' || node.value === '旧三章雾岛')).toBe(false)
    expect(preflightAfterNotesOnly.some(node => node.value === '旧二章灯塔' || node.value === '旧三章雾岛')).toBe(false)

    const freshCh2 = await f.runFinalizedExtraction(ch2, {
      updates: [{ name: '林岚', currentState: { location: '新二章北岸灯塔' }, evidence: { text: '林岚抵达北岸灯塔。' } }],
    })
    const freshCh2Batch = f.owner.characterProposals.read(freshCh2.proposalBatchId!)
    f.owner.characterProposals.approve({
      proposalBatchId: freshCh2Batch.proposalBatchId,
      expectedRevision: freshCh2Batch.revision,
      operationId: 'approve-fresh-ch2-over-invalidated-ch3',
      selections: [{ selectionKey: freshCh2Batch.items[0]!.selectionKey, action: 'map', characterId: linId }],
    })

    const afterFreshCh2 = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(afterFreshCh2.cs_location).toBe('新二章北岸灯塔')
    const freshNode = SummaryRepository.readContinuityNodesForWriting([linId], f.db)
      .find(node => node.aspect === 'location' && node.value === '新二章北岸灯塔')
    expect(freshNode?.effectiveChapter).toBe(2)
    const ch3Visible = latestNodesBefore(SummaryRepository.readContinuityNodesForWriting([linId], f.db), 3).states
      .find(node => node.aspect === 'location')
    expect(ch3Visible?.value).toBe('新二章北岸灯塔')
  })

  it('reapplies identical derived state and relation values in the new generation after continuity invalidation', () => {
    const f = createCharacterProposalStateFixture(cleanup, {
      chapters: [
        { chapterNumber: 1, title: '第一章', prose: '林岚离开旧港。', withSummarySnapshot: true },
        { chapterNumber: 2, title: '第二章', prose: '林岚与沈砚在北塔结盟。', withSummarySnapshot: true },
      ],
      initialCharacters: [
        { name: '林岚', role: 'protagonist' },
        { name: '沈砚', role: 'supporting' },
      ],
    })
    const linId = f.seededIds.get('林岚')!
    const shenId = f.seededIds.get('沈砚')!
    const ch2 = f.chapters[1]!
    const evidence = { start: 0, end: ch2.prose.length, text: ch2.prose }
    const ctx0 = SummaryRepository.readFinalizedCharacterContext(ch2.draftId, { projectId: 'project', epoch: 'epoch' }, f.db)
    SummaryRepository.commitFinalizedCharacterStates(ctx0, {
      updates: [{ characterId: linId, currentState: { location: '北塔' }, evidence }],
      relations: [{ sourceId: linId, targetId: shenId, relation: '盟友', evidence }],
      unresolved: [],
    }, f.db)

    invalidateContinuityProjectionFrom(f.db, 2)
    const generation = f.db.prepare("SELECT generation FROM continuity_projection_meta WHERE id='main'").pluck().get() as number
    SummaryRepository.saveFinalizedContinuity({
      draftId: ch2.draftId,
      chapterNumber: 2,
      chapterNotes: '重跑第二章摘要',
      facts: [],
      projectionGeneration: generation,
      source: { draftId: ch2.draftId, finalizationId: ch2.finalizationId, chapterNumber: 2, contentHash: textHash(ch2.prose) },
    }, f.db)

    expect(currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)?.cs_location).toBeUndefined()
    expect(SummaryRepository.readContinuityNodesForWriting([linId, shenId], f.db)).toEqual([])
    expect(SummaryRepository.readContinuityNodesForPreflight(f.db)).toEqual([])

    const ctx1 = SummaryRepository.readFinalizedCharacterContext(ch2.draftId, { projectId: 'project', epoch: 'epoch' }, f.db)
    const recommit = SummaryRepository.commitFinalizedCharacterStates(ctx1, {
      updates: [{ characterId: linId, currentState: { location: '北塔' }, evidence }],
      relations: [{ sourceId: linId, targetId: shenId, relation: '盟友', evidence }],
      unresolved: [],
    }, f.db)
    expect(recommit.applied).toBe(1)

    const restored = currentCharacterProjection(f.db, 'project').find(row => row.character_id === linId)!
    expect(restored.cs_location).toBe('北塔')
    const writingNodes = SummaryRepository.readContinuityNodesForWriting([linId, shenId], f.db)
    expect(writingNodes.some(node => node.aspect === 'location' && node.value === '北塔')).toBe(true)
    expect(writingNodes.some(node => node.aspect === 'relation' && node.value === '盟友')).toBe(true)
    expect(SummaryRepository.readContinuityNodesForPreflight(f.db).some(node => node.aspect === 'relation' && node.value === '盟友')).toBe(true)
  })

  it('ignores blank fields, rejects all-keep-unresolved approval, and advances no-notes fallback repeat ownership', async () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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
    const b1 = f.owner.characterProposals.read(r1.proposalBatchId!)
    expect(() => f.owner.characterProposals.approve({
      proposalBatchId: b1.proposalBatchId,
      expectedRevision: b1.revision,
      operationId: 'approve-all-deferred',
      selections: b1.items.map(item => ({ selectionKey: item.selectionKey, action: 'keep-unresolved' as const })),
    })).toThrow('CHARACTER_APPROVAL_SELECTION_REQUIRED')
    expect(f.owner.characterProposals.listPendingFinalized()).toHaveLength(1)

    const r2 = await f.runFinalizedExtraction(f.chapters[1]!, {
      updates: [{ name: '林岚', currentState: { location: '南码头' }, evidence: { text: '林岚暂避南码头。' } }],
    })
    const r3 = await f.runFinalizedExtraction(f.chapters[2]!, {
      updates: [{ name: '林岚', currentState: { location: '北塔', recentEvents: '   ' }, evidence: { text: '林岚再度守在北塔。' } }],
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
    expect(readCharacterContinuityTimeline(f.db, linId).nodes.some(node => node.aspect === 'recentEvents')).toBe(false)
  })
})
