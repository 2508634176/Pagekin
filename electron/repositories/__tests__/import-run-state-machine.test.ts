import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { closeProjectDatabase, getProjectDb } from '../../database'
import { openCanonicalProjectFixture as initProjectDatabase } from '../../../test/helpers/canonical-project-fixture'
import { ImportRunRepository } from '../import-run-repository'
import {
  createImportRunChapterBatchCheckpointId,
  type ImportRunExecutionLease,
} from '../../../src/shared/import-run'

let root = ''
let execution: ImportRunExecutionLease

function chapter(number: number) {
  const content = `reference-${number}`
  return {
    number,
    title: `Chapter ${number}`,
    content,
    contentFingerprint: createHash('sha256').update(content).digest('hex'),
    contentSize: Buffer.byteLength(content),
  }
}

function commitKnowledge(chapters: ReturnType<typeof chapter>[]): string {
  for (const item of chapters) {
    const binding = ImportRunRepository.resolveReferenceImportAuthority(
      'state-run', execution, item.number,
    )
    const documentId = createHash('sha256')
      .update(`reference-import:${binding.stableKey}`)
      .digest('hex')
    getProjectDb()!.prepare(`
      INSERT INTO import_reference_documents (
        document_id, idempotency_key_hash, content_hash, chunk_set_hash,
        expected_chunk_count, corpus_kind, state
      ) VALUES (?, ?, ?, ?, 1, 'reference', 'committed')
    `).run(
      documentId,
      createHash('sha256').update(binding.stableKey).digest('hex'),
      binding.contentFingerprint,
      createHash('sha256').update(`chunks:${item.number}`).digest('hex'),
    )
    ImportRunRepository.commitReferenceImportReceipt(
      'state-run', execution, item.number, documentId,
    )
  }
  return createImportRunChapterBatchCheckpointId(chapters)
}

function expectRejectedWithoutMutation(action: () => unknown, message: RegExp): void {
  const beforeBytes = getProjectDb()!.serialize()
  const beforeRun = ImportRunRepository.get('state-run')

  expect(action).toThrow(message)

  expect(getProjectDb()!.serialize().equals(beforeBytes)).toBe(true)
  expect(ImportRunRepository.get('state-run')).toEqual(beforeRun)
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-import-state-'))
  initProjectDatabase(root)
  ImportRunRepository.prepare({
    runId: 'state-run',
    purpose: 'reference',
    sourceFingerprint: 'a'.repeat(64),
    sourceDisplay: [{ displayName: 'reference.txt', mediaType: 'text/plain', size: 22 }],
    locale: 'en-US',
    chapters: [chapter(1), chapter(2)],
  })
  execution = ImportRunRepository.startOrResume('state-run', 'state-test').execution
})

afterEach(() => {
  closeProjectDatabase()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('ImportRunRepository state machine', () => {
  it('rejects wrong-stage and malformed direct batch checkpoints without changing the database', () => {
    expectRejectedWithoutMutation(
      () => ImportRunRepository.completeBatch('state-run', 'global', 'done', execution),
      /STAGE_MISMATCH/,
    )
    expectRejectedWithoutMutation(
      () => ImportRunRepository.completeBatch('state-run', 'knowledge', '1', execution),
      /IMPORT_RUN_BATCH_ID_INVALID/,
    )
    expectRejectedWithoutMutation(
      () => ImportRunRepository.completeBatch('state-run', 'knowledge', '1-3', execution),
      /IMPORT_RUN_BATCH_ID_INVALID/,
    )
  })

  it('advances only to the next stage after every current-stage checkpoint is complete', () => {
    expectRejectedWithoutMutation(
      () => ImportRunRepository.advanceStage('state-run', 'knowledge', 'style', execution),
      /IMPORT_RUN_STAGE_INCOMPLETE/,
    )

    const checkpoint = commitKnowledge([chapter(1), chapter(2)])
    ImportRunRepository.completeBatch('state-run', 'knowledge', checkpoint, execution)
    expectRejectedWithoutMutation(
      () => ImportRunRepository.advanceStage('state-run', 'knowledge', 'global', execution),
      /IMPORT_RUN_STAGE_MISMATCH/,
    )

    expect(ImportRunRepository.advanceStage('state-run', 'knowledge', 'style', execution))
      .toMatchObject({ stage: 'style', status: 'running' })
    expectRejectedWithoutMutation(
      () => ImportRunRepository.completeBatch('state-run', 'style', 'done', execution),
      /receipt|收据/i,
    )
    expectRejectedWithoutMutation(
      () => ImportRunRepository.advanceStage('state-run', 'style', 'blueprints', execution),
      /IMPORT_RUN_STAGE_INCOMPLETE/,
    )
  })

  it('keeps legacy runs without the blueprints-before-global option row on knowledge -> global -> style -> blueprints', () => {
    getProjectDb()!.exec("INSERT OR IGNORE INTO project_core(id,project_name,words_per_chapter) VALUES('main','测试作品',1000)")
    getProjectDb()!.prepare(
      "DELETE FROM import_effect_ledger WHERE run_id='state-run' AND stage='prepared' AND batch_id='blueprints-before-global'",
    ).run()
    const checkpoint = commitKnowledge([chapter(1), chapter(2)])
    ImportRunRepository.completeBatch('state-run', 'knowledge', checkpoint, execution)
    expectRejectedWithoutMutation(
      () => ImportRunRepository.advanceStage('state-run', 'knowledge', 'style', execution),
      /IMPORT_RUN_STAGE_MISMATCH/,
    )
    expect(ImportRunRepository.advanceStage('state-run', 'knowledge', 'global', execution))
      .toMatchObject({ stage: 'global', status: 'running' })
    expectRejectedWithoutMutation(
      () => ImportRunRepository.advanceStage('state-run', 'global', 'style', execution),
      /IMPORT_RUN_STAGE_INCOMPLETE/,
    )
    ImportRunRepository.prepareEffectReceipt({
      runId: 'state-run',
      stage: 'global',
      batchId: 'done',
      effectKey: 'global-facts',
      kind: 'project-global-facts',
      payload: {
        operationId: 'novel-import-global-state-run',
        expectedRosterRevision: 0,
        core: {
          genre: '奇幻',
          subGenre: '冒险',
          targetAudience: '通用',
          totalChapters: 2,
          wordsPerChapter: 1000,
          plotStructure: 'three_act',
          narrativePov: 'third_limited',
          goldenFinger: '无',
          globalGuidance: '克制',
          coreOutline: '旧顺序大纲',
          worldSetting: '旧港',
          protagonistProfile: '主角',
          premise: '旧前提',
          worldbuilding: '旧世界观',
          synopsis: '旧梗概',
        },
        characterEntries: [{
          name: '主角',
          role: 'protagonist',
          gender: '男',
          age: '25',
          appearance: '清瘦',
          personality: '沉稳',
          background: '旧港调查员',
          abilities: '推理',
          motivation: '追查真相',
          relationships: [],
          arc: '成长',
          notes: '测试角色',
        }],
      },
    }, execution)
    ImportRunRepository.commitEffectReceipt('state-run', 'global', 'done', execution)
    expect(ImportRunRepository.advanceStage('state-run', 'global', 'style', execution))
      .toMatchObject({ stage: 'style', status: 'running' })
    ImportRunRepository.prepareEffectReceipt({
      runId: 'state-run',
      stage: 'style',
      batchId: 'done',
      effectKey: 'writing-style',
      kind: 'project-writing-style',
      payload: { writingStyle: '冷峻白描' },
    }, execution)
    ImportRunRepository.commitEffectReceipt('state-run', 'style', 'done', execution)
    expect(ImportRunRepository.advanceStage('state-run', 'style', 'blueprints', execution))
      .toMatchObject({ stage: 'blueprints', status: 'running' })
  })

  it('fails only the active stage and fences all later writes from that execution', () => {
    expectRejectedWithoutMutation(
      () => ImportRunRepository.fail('state-run', 'global', { code: 'IMPORT_RUN_FAILED' }, execution),
      /STAGE_MISMATCH/,
    )

    expect(ImportRunRepository.fail('state-run', 'knowledge', { code: 'IMPORT_RUN_FAILED' }, execution))
      .toMatchObject({ stage: 'knowledge', status: 'failed', lastFailure: { code: 'IMPORT_RUN_FAILED' } })
    expect(() => ImportRunRepository.completeBatch('state-run', 'knowledge', '1-2', execution))
      .toThrow('IMPORT_RUN_EXECUTION_STALE')
  })

  it('rejects malformed or mismatched blueprint receipt keys before writing receipt state', () => {
    getProjectDb()!.prepare(`
      UPDATE import_runs SET stage = 'blueprints' WHERE id = 'state-run'
    `).run()
    const payload = {
      mode: 'replace-range',
      operationId: 'state-blueprint-operation',
      startChapter: 1,
      endChapter: 2,
      blueprints: [
        { chapterNumber: 1, title: 'One' },
        { chapterNumber: 2, title: 'Two' },
      ],
    }
    expectRejectedWithoutMutation(() => ImportRunRepository.prepareEffectReceipt({
      runId: 'state-run',
      stage: 'blueprints',
      batchId: '1-2',
      effectKey: 'blueprints:1-2',
      kind: 'chapter-blueprint-range',
      payload,
    }, execution), /IMPORT_RUN_BATCH_ID_INVALID/)

    const checkpoint = createImportRunChapterBatchCheckpointId(
      ImportRunRepository.listChapterBatch('state-run', { afterChapterNumber: 0, limit: 10 }),
    )
    expectRejectedWithoutMutation(() => ImportRunRepository.prepareEffectReceipt({
      runId: 'state-run',
      stage: 'blueprints',
      batchId: checkpoint,
      effectKey: 'blueprints:mismatched',
      kind: 'chapter-blueprint-range',
      payload,
    }, execution), /IMPORT_RUN_RECEIPT_CORRUPT/)

    expectRejectedWithoutMutation(() => ImportRunRepository.prepareEffectReceipt({
      runId: 'state-run',
      stage: 'blueprints',
      batchId: checkpoint,
      effectKey: `blueprints:${checkpoint}`,
      kind: 'chapter-blueprint-range',
      payload: { ...payload, startChapter: 2, endChapter: 3 },
    }, execution), /IMPORT_RUN_RECEIPT_CORRUPT/)
  })

  it('completes only a running refresh stage with its durable refresh checkpoint', () => {
    expectRejectedWithoutMutation(
      () => ImportRunRepository.complete('state-run', execution),
      /IMPORT_RUN_STAGE_MISMATCH/,
    )

    getProjectDb()!.prepare(`
      UPDATE import_runs SET stage = 'refresh', completed_batches_json = '{}'
      WHERE id = 'state-run'
    `).run()
    expectRejectedWithoutMutation(
      () => ImportRunRepository.complete('state-run', execution),
      /IMPORT_RUN_STAGE_INCOMPLETE/,
    )

    ImportRunRepository.completeBatch('state-run', 'refresh', 'done', execution)
    expect(ImportRunRepository.complete('state-run', execution)).toMatchObject({
      stage: 'completed',
      status: 'completed',
      resumable: false,
    })
    expect(() => ImportRunRepository.fail('state-run', 'refresh', { code: 'IMPORT_RUN_FAILED' }, execution))
      .toThrow('IMPORT_RUN_EXECUTION_STALE')
  })
})
