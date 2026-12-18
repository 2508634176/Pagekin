import { afterEach, describe, expect, it, vi } from 'vitest'
import { CharacterRosterRepository, refreshCharacterIdentityProjection } from '../../repositories/character-roster-repository'
import { SummaryRepository, invalidateContinuityProjectionFrom } from '../../repositories/summary-repository'
import { readCharacterContinuityTimeline, writeCharacterStateField } from '../../repositories/character-continuity-repository'
import { textHash } from '../../repositories/generation-run-repository'
import { currentCharacterProjection, currentDerivedCharacterFields } from '../current-character-projection'
import { createCharacterProposalStateFixture, importEntry } from './helpers/character-proposal-state-fixture'

vi.mock('../../database', () => ({ getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn(() => null) }))

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  vi.restoreAllMocks()
})

describe('import character proposal currentState preservation (#1371)', () => {
  it('writes import currentState on create at baseline chapter 0, filters placeholders, and keeps roster ready and trusted', () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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

    const roster = CharacterRosterRepository.read(f.db)
    expect(roster.status).toBe('ready')
    expect(roster.entries.find(entry => entry.characterId === linId)?.currentState).toEqual({
      location: '北塔阁楼',
      powerLevel: '',
      physicalState: '左肩微伤',
      mentalState: '',
      keyItems: '青铜罗盘',
      recentEvents: '',
      updatedAtChapter: 0,
      provenance: {
        location: { kind: 'author', chapterNumber: 0, revision: 1 },
        physicalState: { kind: 'author', chapterNumber: 0, revision: 1 },
        keyItems: { kind: 'author', chapterNumber: 0, revision: 1 },
      },
    })
    expect(roster.entries.find(entry => entry.characterId === shenId)?.currentState).toEqual({
      location: '旧港码头',
      powerLevel: '',
      physicalState: '',
      mentalState: '警觉',
      keyItems: '',
      recentEvents: '收到密信',
      updatedAtChapter: 0,
      provenance: {
        location: { kind: 'author', chapterNumber: 0, revision: 1 },
        mentalState: { kind: 'author', chapterNumber: 0, revision: 1 },
        recentEvents: { kind: 'author', chapterNumber: 0, revision: 1 },
      },
    })

    const projection = currentCharacterProjection(f.db, 'project')
    const linProjected = projection.find(row => row.character_id === linId)!
    expect(linProjected.cs_location).toBe('北塔阁楼')
    expect(linProjected.cs_physical_state).toBe('左肩微伤')
    expect(linProjected.cs_key_items).toBe('青铜罗盘')
    expect(linProjected.cs_updated_at_chapter).toBe(0)
    expect(JSON.parse(String(linProjected.cs_provenance))).toEqual({
      location: { kind: 'author', chapterNumber: 0, revision: 1 },
      physicalState: { kind: 'author', chapterNumber: 0, revision: 1 },
      keyItems: { kind: 'author', chapterNumber: 0, revision: 1 },
    })
    const shenProjected = projection.find(row => row.character_id === shenId)!
    expect(shenProjected.cs_updated_at_chapter).toBe(0)
    expect(JSON.parse(String(shenProjected.cs_provenance))).toEqual({
      location: { kind: 'author', chapterNumber: 0, revision: 1 },
      mentalState: { kind: 'author', chapterNumber: 0, revision: 1 },
      recentEvents: { kind: 'author', chapterNumber: 0, revision: 1 },
    })

    const linTimeline = readCharacterContinuityTimeline(f.db, linId)
    expect(linTimeline.nodes).toHaveLength(3)
    expect(linTimeline.nodes.every(node => node.effectiveChapter === 0 && node.provenance.kind === 'adopted' && node.draftId === null)).toBe(true)
  })

  it('fills only genuinely empty or stale-derived fields on import map while keeping author-set and author-cleared fields', () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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

  it('keeps legacy-protected fields untouched on import map and preserves exact pre-change sourceHash', () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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
    const payloadHash = f.db.prepare('SELECT payload_hash FROM import_global_fact_operations WHERE operation_id=?')
      .pluck().get('import-legacy-preserve') as string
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

  it('preserves valid derived field clears during import mapping', () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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
        origin: { kind: 'derived', source: ch1Source, quote: { start: 0, end: 12, text: '林岚把铜钥匙丢进了海里。' }, fieldRevision: 1, projectionGeneration: 0 },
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

  it('preserves chapter-zero continuity placement when import replaces a stale later-chapter derived field', async () => {
    const f = createCharacterProposalStateFixture(cleanup, {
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
        origin: { kind: 'derived', source: ch3Source, quote: { start: 0, end: 9, text: '林岚登上雾岛灯塔。' }, fieldRevision: 1, projectionGeneration: 0 },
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
})
