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
import { admitGenerationLedger } from '../generation-ledger-admission'
import { runIndexOf } from '../generation-run-index'
import { GenerationRunRepository, textHash, type OpenGenerationRunRequest } from '../generation-run-repository'
import { FinalizationRepository } from '../finalization-repository'
import { BlueprintRepository } from '../blueprint-repository'
import { createMainGenerationOwner } from '../../services/main-generation-owner'
import { ModelExecutionLeaseRegistry } from '../../services/model-execution-lease'
import { readMainGenerationPolicy } from '../../services/main-generation-plan'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../../services/generation-source-binding'
import { readStateCheckRuns } from '../../services/graph-generation'
import { getBuiltinPromptTemplate } from '../../../src/services/builtin-prompt-templates'
import { readBuiltinWritingSkill } from '../../../src/shared/builtin-writing-skills'
import { generationOutputContract, type BeginGenerationRequest } from '../../../src/shared/generation-owner-contract'
import { continuityCheckChapter } from '../../../src/shared/blueprint-continuity-check'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { recordExecutions, type Execution } from '../../services/__tests__/statement-log'

vi.mock('../../database', () => ({ getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn(() => null) }))

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
type Db = import('better-sqlite3').Database

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const H = textHash('frozen-by-root')

function openReq(operation: string, uiActionNonce: string, parentRootActionId?: string, projectId = 'project'): OpenGenerationRunRequest {
  return {
    projectId,
    epoch: 'epoch-1',
    operation,
    uiActionNonce,
    frozenInputHash: H,
    parentRootActionId,
    fingerprint: {
      chapterBriefHash: H,
      authorGuidanceHash: H,
      dependencyHash: H,
      contextSnapshotHash: H,
      templateHash: H,
      skillSnapshotHash: H,
      modelLeaseRevision: H,
      policyHash: H,
      outputContractHash: H,
    },
    contextSnapshotId: 'context',
    sourceManifest: { operation },
    sourceRefs: [],
    budget: { maxPhysicalRequests: 16, maxTokenLiability: 100000, maxOutputPerRequest: 2048, maxActiveElapsedMs: 600000 },
  }
}

function tableAliases(sql: string, table: string): string[] {
  const aliases = new Set<string>([table])
  const pattern = new RegExp(`\\b(?:FROM|JOIN)\\s+${table}(?:\\s+(?:AS\\s+)?(?!(?:WHERE|ON|JOIN|LEFT|INNER|CROSS|ORDER|GROUP|LIMIT|SET|VALUES)\\b)([a-zA-Z_][a-zA-Z0-9_]*))?`, 'giu')
  for (const match of sql.matchAll(pattern)) {
    if (match[1]) aliases.add(match[1])
  }
  return [...aliases]
}

function scanHitsForTable(db: Db, executions: readonly Execution[], table: string): string[] {
  const hits: string[] = []
  const seen = new Set<string>()
  for (const execution of executions) {
    if (!new RegExp(`\\b${table}\\b`, 'iu').test(execution.source)) continue
    if (!/^\s*(?:SELECT|UPDATE|DELETE)\b/iu.test(execution.source)) continue
    const key = execution.source.replace(/\s+/gu, ' ').trim()
    if (seen.has(key)) continue
    seen.add(key)
    const aliases = tableAliases(execution.source, table)
    const scanRe = new RegExp(`\\bSCAN\\s+(?:${aliases.join('|')})\\b`, 'u')
    let rows: { detail: string }[]
    try {
      rows = db.prepare(`EXPLAIN QUERY PLAN ${execution.source}`).all(...execution.params) as { detail: string }[]
    } catch {
      continue
    }
    const matched = rows.filter(row => scanRe.test(row.detail))
    if (matched.length > 0) {
      hits.push(`${matched.map(row => row.detail).join(' | ')} <= ${key}`)
    }
  }
  return hits
}

function createLedgerFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-by-root-'))
  const projectStorageRoot = path.join(rootDir, 'project')
  const globalDataRoot = path.join(rootDir, 'global')
  fs.mkdirSync(projectStorageRoot)
  fs.mkdirSync(globalDataRoot)
  const dbPath = path.join(rootDir, 'project.db')
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  vi.mocked(getProjectDb).mockImplementation(() => db)
  initializeLegacyBaselineSchema(db)
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.exec(`INSERT INTO project_core(id,project_name,total_chapters,global_guidance,synopsis) VALUES('main','长篇测试',100,'保持一致','大纲');
    INSERT INTO blueprints(chapter_number,title,role,purpose,key_events,characters) VALUES
      (1,'第一章','起','开篇','林岚中箭','["林岚"]'),
      (2,'第二章','承','推进','林岚探水','["林岚"]'),
      (3,'第三章','转','冲突','对峙','["林岚"]');
    INSERT INTO contents(id,body) VALUES(1,'第一支箭正中林岚心口。');
    INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(1,1,1,'draft',1,11);`)
  const prose = '第一支箭正中林岚心口。'
  FinalizationRepository.commit({
    finalizationId: 'fin-1',
    draftId: 1,
    chapterNumber: 1,
    chapterTitle: '第一章',
    content: prose,
    contentHash: textHash(prose),
    contentRevision: 1,
    targetFileName: '第一章.txt',
  })
  const derived = JSON.stringify({ kind: 'derived', source: { draftId: 1, finalizationId: 'fin-1', chapterNumber: 1, contentHash: textHash(prose) } })
  db.prepare(`INSERT INTO character_continuity_events(event_id,subject_id,subject_name,target_id,target_name,aspect,value,effective_chapter,provenance_json,draft_id,evidence_json)
    VALUES(?,?,?,NULL,NULL,?,?,?,?,?,?)`)
    .run('ev-1', 'linlan', '林岚', 'physicalState', '已重伤昏迷', 1, derived, 1, JSON.stringify({ seq: 1, quote: { start: 0, end: 11, text: prose } }))

  const model: ModelProfile = {
    id: 'model',
    name: '合成模型',
    provider: 'openai',
    protocol: 'openai',
    modelName: 'gpt-4.1',
    apiKey: 'synthetic-key',
    baseUrl: 'https://example.test/v1',
    temperature: 0.7,
    maxTokens: 2048,
    purposes: ['generation'],
    capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: true, usage: true },
  }
  let replyText = JSON.stringify({ findings: [{ chapterNumber: 2, eventIds: ['e1'], issue: '最新有效矛盾', suggestion: '调整第2章' }] })
  const sourceDeps = {
    db,
    projectStorageRoot,
    globalDataRoot,
    readBuiltinPrompt: (key: string, language: 'zh-CN' | 'en-US') => JSON.stringify(getBuiltinPromptTemplate(key, language) ?? { key, systemRole: '合成角色', content: '合成模板' }),
    readBuiltinSkill: readBuiltinWritingSkill,
  }
  const owner = createMainGenerationOwner({
    database: db,
    projectId: 'project',
    epoch: 'epoch-1',
    assertCurrent: () => {},
    leases: new ModelExecutionLeaseRegistry({ loadModel: () => model }),
    loadModel: () => model,
    dispatch: async (_request, options) => {
      options.onVisible({ kind: 'delta', text: replyText })
      return { finishReason: 'stop', usage: null }
    },
    buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(sourceDeps, {
      ...selection,
      projectId: 'project',
      epoch: 'epoch-1',
      modelReceipt,
      policy,
      outputContract: generationOutputContract(selection),
    }).binding,
    rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(
      sourceDeps,
      previous,
      'epoch-1',
      modelReceipt,
      readMainGenerationPolicy(previous.sourceManifest.policy),
    ).binding,
  })
  cleanups.push(() => {
    try { owner.suspendForProjectClose() } catch (error) { void error }
    if (db.open) db.close()
    fs.rmSync(rootDir, { recursive: true, force: true })
  })
  return { db, dbPath, owner, model, setReply: (next: string) => { replyText = next } }
}

describe('generation-run-index runsOfRoot 与 714-attempt 零全表扫描（#1402）', () => {
  it('runsOfRoot 保留 sealed 与 unidentified、防 rowid 回绕并在事务回滚时 copy-on-write 隔离', () => {
    const { db } = createLedgerFixture()
    const runs = new GenerationRunRepository(() => db)
    const rootRun = runs.open(openReq('review-chapter', 'root-1'))
    const childRun = runs.open(openReq('refine-from-review', 'child-1', rootRun.rootActionId))
    db.prepare(`INSERT INTO generation_runs(run_id,root_action_id,binding_json,status,created_at_ms,open_key) VALUES(?,?,'{}','running',0,'{坏')`)
      .run('run-unidentified', rootRun.rootActionId)

    const sealedRoot = runs.open(openReq('chapter-draft', 'sealed-1'))
    db.prepare("UPDATE generation_roots SET action_json='{坏' WHERE root_action_id=?").run(sealedRoot.rootActionId)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    admitGenerationLedger(db)

    const index = runIndexOf(db)
    const beforeRootRuns = index.runsOfRoot(rootRun.rootActionId)
    expect(beforeRootRuns.map(entry => entry.runId)).toEqual([rootRun.runId, childRun.runId, 'run-unidentified'])
    expect(index.runsOfRoot(sealedRoot.rootActionId).map(entry => [entry.runId, entry.sealed])).toEqual([[sealedRoot.runId, true]])
    expect(index.runsOfRoot('no-such-root')).toEqual([])

    let insideRunIds: string[] = []
    expect(() => db.transaction(() => {
      const ghost = runs.open(openReq('refine-from-review', 'ghost-tx', rootRun.rootActionId))
      insideRunIds = runIndexOf(db).runsOfRoot(rootRun.rootActionId).map(entry => entry.runId)
      expect(insideRunIds).toEqual([rootRun.runId, childRun.runId, 'run-unidentified', ghost.runId])
      throw new Error('rollback-tx')
    }).immediate()).toThrow('rollback-tx')

    expect(beforeRootRuns.map(entry => entry.runId)).toEqual([rootRun.runId, childRun.runId, 'run-unidentified'])
    expect(runIndexOf(db).runsOfRoot(rootRun.rootActionId).map(entry => entry.runId)).toEqual([rootRun.runId, childRun.runId, 'run-unidentified'])

    const openKey = (nonce: string) => JSON.stringify([JSON.stringify(['project', 'refine-from-review', nonce, H]), rootRun.rootActionId])
    db.prepare(`INSERT INTO generation_runs(rowid,run_id,root_action_id,binding_json,status,created_at_ms,open_key) VALUES(?,?,?,'{}','running',0,?)`)
      .run(2n ** 63n - 1n, 'run-max-rowid', rootRun.rootActionId, openKey('max'))
    expect(runIndexOf(db).runsOfRoot(rootRun.rootActionId).map(entry => entry.runId)).toContain('run-max-rowid')
    db.prepare(`INSERT INTO generation_runs(run_id,root_action_id,binding_json,status,created_at_ms,open_key) VALUES(?,?,'{}','running',0,?)`)
      .run('run-wrapped', rootRun.rootActionId, openKey('wrapped'))
    expect(runIndexOf(db).runsOfRoot(rootRun.rootActionId).map(entry => entry.runId)).toContain('run-wrapped')
  })

  it('714-attempt 夹具上目标热路径零 SCAN generation_attempts/artifacts 与零重复 SCAN generation_runs，且保留 readStateCheckRuns 语义与零 schema 迁移', async () => {
    const { db, owner, model, setReply } = createLedgerFixture()
    const repo = new GenerationRunRepository(() => db)
    const schemaVersionBefore = db.pragma('user_version', { simple: true })
    expect(schemaVersionBefore).toBe(CURRENT_DESKTOP_SCHEMA_VERSION)

    const draftSelection: BeginGenerationRequest = {
      operation: 'chapter-draft',
      uiActionNonce: 'draft-recover',
      modelId: model.id,
      chapterNumber: 2,
      selectedDraftIds: [],
      selectedFinalizedDraftIds: [],
      promptKeys: ['first_chapter_draft'],
      skillStages: [],
      output: 'visible-text',
    }
    const recoverableDraft = owner.begin(draftSelection)
    const draftAttempt = repo.reserve(recoverableDraft.handle.runId, 'draft-0', textHash('draft-req'), 200, 100)
    repo.markDispatched(draftAttempt.attempt.attemptId)
    repo.snapshot(draftAttempt.attempt.attemptId, 0, '这是一段尚未提交的草稿恢复正文。')
    repo.settle(draftAttempt.attempt.attemptId, null, 'stop')

    const blueprintRun = owner.begin({
      operation: 'chapter-blueprint-directory',
      uiActionNonce: 'bp-recover',
      modelId: model.id,
      selectedDraftIds: [],
      selectedFinalizedDraftIds: [],
      selectedBlueprintChapterNumbers: [1, 2, 3],
      promptKeys: ['generate_directory'],
      skillStages: [],
      output: 'structured-data',
      authorInputs: [
        { id: 'directory:requested-range', text: JSON.stringify({ mode: 'append', startChapter: 1, endChapter: 3 }) },
        { id: 'directory:author-config', text: JSON.stringify({ totalChapters: 100 }) },
      ],
    })
    const bpAttempt = repo.reserve(blueprintRun.handle.runId, 'bp-0', textHash('bp-req'), 200, 100)
    repo.markDispatched(bpAttempt.attempt.attemptId)
    repo.snapshot(bpAttempt.attempt.attemptId, 0, JSON.stringify([{ chapterNumber: 2, title: '第二章' }]))
    repo.settle(bpAttempt.attempt.attemptId, null, 'stop')

    const batch = owner.beginBatch({
      mode: 'draft_review',
      range: { startChapter: 2, endChapter: 3 },
      targetUnits: 2000,
      modelId: model.id,
      uiActionNonce: 'batch-recover',
      promptKeys: ['first_chapter_draft'],
      skillStages: [],
      authorInputs: [],
    })

    setReply(JSON.stringify({ findings: [] }))
    const continuityRun = owner.beginGraphGeneration({
      input: { kind: 'continuity' },
      modelId: model.id,
      uiActionNonce: 'continuity-1',
    })
    await owner.executeGraphGeneration({ handle: continuityRun.view.handle })

    setReply(JSON.stringify({ findings: [{ chapterNumber: 2, eventIds: ['e1'], issue: '最新有效矛盾', suggestion: '调整第2章' }] }))
    const stateCheckRun = owner.beginGraphGeneration({
      input: { kind: 'state-check', finalizationId: 'fin-1' },
      modelId: model.id,
      uiActionNonce: 'state-check-1',
    })
    await owner.executeGraphGeneration({ handle: stateCheckRun.view.handle })

    const ch2 = continuityCheckChapter(BlueprintRepository.getAll(db).find(item => item.chapterNumber === 2)!)

    const fillerPayload = '填充正文'.repeat(512)
    const insertRoot = db.prepare('INSERT INTO generation_roots(root_action_id,idempotency_key,action_json,budget_json) VALUES(?,?,?,?)')
    const insertRun = db.prepare('INSERT INTO generation_runs(run_id,root_action_id,binding_json,status,created_at_ms,open_key) VALUES(?,?,?,?,?,?)')
    const insertAttempt = db.prepare('INSERT INTO generation_attempts(attempt_id,reservation_id,run_id,root_action_id,attempt_json,usage_receipt_json,invocation_nonce) VALUES(?,?,?,?,?,?,?)')
    const insertArtifact = db.prepare('INSERT INTO generation_artifacts(artifact_id,attempt_id,run_id,artifact_json,revision,status) VALUES(?,?,?,?,?,?)')

    const existingAttempts = db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get() as number
    const needed = 714 - existingAttempts
    db.transaction(() => {
      for (let i = 0; i < needed; i++) {
        const rootId = `filler-root-${i}`
        const runId = `filler-run-${i}`
        const attemptId = `filler-attempt-${i}`
        const artifactId = `filler-artifact-${i}`
        const idempotencyKey = JSON.stringify(['project', 'review-chapter', `filler-${i}`, H])
        const openKey = JSON.stringify([idempotencyKey, null])
        insertRoot.run(
          rootId,
          idempotencyKey,
          JSON.stringify({ projectId: 'project', epoch: 'epoch-0', operation: 'review-chapter', uiActionNonce: `filler-${i}`, frozenInputHash: H, rootActionId: rootId, status: 'paused' }),
          JSON.stringify({ maxPhysicalRequests: 4, maxTokenLiability: 10000, maxOutputPerRequest: 2048, maxActiveElapsedMs: 60000 }),
        )
        insertRun.run(
          runId,
          rootId,
          JSON.stringify({ projectId: 'project', epoch: 'epoch-0', fingerprint: openReq('review-chapter', `filler-${i}`).fingerprint, contextSnapshotId: 'ctx', sourceManifest: { operation: 'review-chapter', filler: fillerPayload }, sourceRefs: [] }),
          'paused',
          1000 + i,
          openKey,
        )
        insertAttempt.run(
          attemptId,
          `res-${i}`,
          runId,
          rootId,
          JSON.stringify({ attemptId, reservationId: `res-${i}`, rootActionId: rootId, status: 'settled', reservedTokens: 100, requestedOutputTokens: 100 }),
          JSON.stringify({ purpose: 'review-chapter', reviewRevisionEffect: { kind: 'review', id: i + 1 }, filler: fillerPayload }),
          `nonce-${i}`,
        )
        insertArtifact.run(
          artifactId,
          attemptId,
          runId,
          JSON.stringify({ artifactId, attemptId, rootActionId: rootId, projectId: 'project', epoch: 'epoch-0', fingerprint: openReq('review-chapter', `filler-${i}`).fingerprint, revision: 1, text: fillerPayload, textHash: textHash(fillerPayload) }),
          1,
          'settled',
        )
      }
    }).immediate()

    expect(db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()).toBe(714)

    runIndexOf(db).lookup(() => false)

    const recorded = recordExecutions(db, () => {
      const recovery = owner.listRecovery()
      const blueprint = owner.findBlueprintRecovery()
      const batches = owner.listBatches()
      const latestContinuity = owner.readLatestContinuityCheck()
      const stateRuns = readStateCheckRuns(db, 'project', { matchingChapters: new Map([[2, ch2]]) })
      owner.setRecoveryAbandoned({ handle: recoverableDraft.handle, abandoned: true })
      const afterAbandon = owner.listRecovery()
      return { recovery, blueprint, batches, latestContinuity, stateRuns, afterAbandon }
    })

    expect(recorded.result.recovery.batches.map(item => item.batchId)).toContain(batch.batchId)
    expect(recorded.result.recovery.drafts.map(item => item.recovery.handle.runId)).toContain(recoverableDraft.handle.runId)
    expect(recorded.result.blueprint?.handle.runId).toBe(blueprintRun.handle.runId)
    expect(recorded.result.batches.map(item => item.batchId)).toContain(batch.batchId)
    expect(recorded.result.latestContinuity?.view.handle.runId).toBe(continuityRun.view.handle.runId)
    expect(recorded.result.afterAbandon.drafts.map(item => item.recovery.handle.runId)).not.toContain(recoverableDraft.handle.runId)
    expect(recorded.result.stateRuns).toHaveLength(1)
    expect(recorded.result.stateRuns[0]!.result.findings[0]!.points[0]!.issue).toBe('最新有效矛盾')

    expect(scanHitsForTable(db, recorded.executions, 'generation_attempts')).toEqual([])
    expect(scanHitsForTable(db, recorded.executions, 'generation_artifacts')).toEqual([])
    expect(scanHitsForTable(db, recorded.executions, 'generation_runs')).toEqual([])

    const hotIndex = recordExecutions(db, () => {
      runIndexOf(db).runsOfRoot(blueprintRun.handle.rootActionId)
      runIndexOf(db).runsOfRoots([blueprintRun.handle.rootActionId, recoverableDraft.handle.rootActionId])
      runIndexOf(db).lookup(click => click.operation === 'chapter-draft')
    })
    expect(hotIndex.executions.filter(e => /\bgeneration_runs\b/iu.test(e.source))).toEqual([])

    const discardedArtifactId = db.prepare('SELECT artifact_id FROM generation_artifacts WHERE run_id=?').pluck().get(stateCheckRun.view.handle.runId) as string
    repo.discardCandidate(discardedArtifactId)
    const afterDiscard = readStateCheckRuns(db, 'project', { matchingChapters: new Map([[2, ch2]]), runIds: [stateCheckRun.view.handle.runId] })
    expect(afterDiscard).toEqual([])
    expect(db.pragma('user_version', { simple: true })).toBe(schemaVersionBefore)
  })

  it('暂停或取消的根仍留存 dispatch-marked 尝试且内存 pending 为空时，projectGenerationInFlight 仍判定为在途且零全表扫描', () => {
    const { db, owner, model } = createLedgerFixture()
    const repo = new GenerationRunRepository(() => db)

    const blueprintRun = owner.begin({
      operation: 'chapter-blueprint-directory',
      uiActionNonce: 'bp-inflight-check',
      modelId: model.id,
      selectedDraftIds: [],
      selectedFinalizedDraftIds: [],
      selectedBlueprintChapterNumbers: [1, 2, 3],
      promptKeys: ['generate_directory'],
      skillStages: [],
      output: 'structured-data',
      authorInputs: [
        { id: 'directory:requested-range', text: JSON.stringify({ mode: 'append', startChapter: 1, endChapter: 3 }) },
        { id: 'directory:author-config', text: JSON.stringify({ totalChapters: 100 }) },
      ],
    })
    const bpAttempt = repo.reserve(blueprintRun.handle.runId, 'bp-0', textHash('bp-req'), 200, 100)
    repo.markDispatched(bpAttempt.attempt.attemptId)
    repo.snapshot(bpAttempt.attempt.attemptId, 0, JSON.stringify([{ chapterNumber: 2, title: '第二章' }]))
    repo.settle(bpAttempt.attempt.attemptId, null, 'stop')

    expect(owner.findBlueprintRecovery()?.planningContinuation?.state).toBe('ready')

    const pausedDraft = owner.begin({
      operation: 'chapter-draft',
      uiActionNonce: 'paused-dispatched-draft',
      modelId: model.id,
      chapterNumber: 2,
      selectedDraftIds: [],
      selectedFinalizedDraftIds: [],
      promptKeys: ['first_chapter_draft'],
      skillStages: [],
      output: 'visible-text',
    })
    const pausedAttempt = repo.reserve(pausedDraft.handle.runId, 'call-0', textHash('paused-req'), 200, 100)
    repo.markDispatched(pausedAttempt.attempt.attemptId)
    repo.pause(pausedDraft.handle.rootActionId, false)

    const pausedRootRow = db.prepare("SELECT json_extract(action_json,'$.status') AS status, active_since_ms FROM generation_roots WHERE root_action_id=?")
      .get(pausedDraft.handle.rootActionId) as { status: string; active_since_ms: number | null }
    expect(pausedRootRow).toEqual({ status: 'paused', active_since_ms: null })

    const recordedPaused = recordExecutions(db, () => owner.findBlueprintRecovery())
    expect(recordedPaused.result?.planningContinuation?.state).toBe('in-flight')
    expect(scanHitsForTable(db, recordedPaused.executions, 'generation_attempts')).toEqual([])

    repo.settle(pausedAttempt.attempt.attemptId, null, 'error', 'GENERATION_CANCELLED')
    expect(owner.findBlueprintRecovery()?.planningContinuation?.state).toBe('ready')

    const cancelledDraft = owner.begin({
      operation: 'chapter-draft',
      uiActionNonce: 'cancelled-dispatched-draft',
      modelId: model.id,
      chapterNumber: 2,
      selectedDraftIds: [],
      selectedFinalizedDraftIds: [],
      promptKeys: ['first_chapter_draft'],
      skillStages: [],
      output: 'visible-text',
    })
    const cancelledAttempt = repo.reserve(cancelledDraft.handle.runId, 'call-0', textHash('cancelled-req'), 200, 100)
    repo.markDispatched(cancelledAttempt.attempt.attemptId)
    repo.pause(cancelledDraft.handle.rootActionId, true)

    const cancelledRootRow = db.prepare("SELECT json_extract(action_json,'$.status') AS status, active_since_ms FROM generation_roots WHERE root_action_id=?")
      .get(cancelledDraft.handle.rootActionId) as { status: string; active_since_ms: number | null }
    expect(cancelledRootRow).toEqual({ status: 'cancelled', active_since_ms: null })

    const recordedCancelled = recordExecutions(db, () => owner.findBlueprintRecovery())
    expect(recordedCancelled.result?.planningContinuation?.state).toBe('in-flight')
    expect(scanHitsForTable(db, recordedCancelled.executions, 'generation_attempts')).toEqual([])

    repo.settle(cancelledAttempt.attempt.attemptId, null, 'error', 'GENERATION_CANCELLED')
    expect(owner.findBlueprintRecovery()?.planningContinuation?.state).toBe('ready')
  })

  it('bindDirectoryContinuation 跨根调用抛出 GENERATION_DIRECTORY_PROGRESS_INVALID 且同根绑定零全表扫描', () => {
    const { db, owner, model } = createLedgerFixture()
    const repo = new GenerationRunRepository(() => db)
    const range = { startChapter: 1, endChapter: 3 }
    const directorySelection: BeginGenerationRequest = {
      operation: 'chapter-blueprint-directory',
      uiActionNonce: 'bp-bind-root',
      modelId: model.id,
      selectedDraftIds: [],
      selectedFinalizedDraftIds: [],
      selectedBlueprintChapterNumbers: [1, 2, 3],
      promptKeys: ['generate_directory'],
      skillStages: [],
      output: 'structured-data',
      authorInputs: [
        { id: 'directory:requested-range', text: JSON.stringify({ mode: 'full', startChapter: 1, endChapter: 3 }) },
        { id: 'directory:author-config', text: JSON.stringify({ totalChapters: 100 }) },
      ],
    }
    const sourceRun = owner.begin(directorySelection)
    const sourceAttempt = repo.reserve(sourceRun.handle.runId, 'dir-0', textHash('dir-req'), 200, 100)
    repo.markDispatched(sourceAttempt.attempt.attemptId)
    repo.snapshot(sourceAttempt.attempt.attemptId, 0, JSON.stringify([{ chapterNumber: 1, title: '第一章' }]))
    repo.settle(sourceAttempt.attempt.attemptId, null, 'stop')

    const operationId = 'op-dir-cross-root'
    db.transaction(() => {
      const receipt = BlueprintRepository.commitRange({
        operationId,
        mode: 'replace-range',
        startChapter: 1,
        endChapter: 2,
        blueprints: [
          { chapterNumber: 1, title: '第一章', role: '起', purpose: '开篇', keyEvents: '林岚中箭', characters: ['林岚'], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '' },
          { chapterNumber: 2, title: '第二章', role: '承', purpose: '推进', keyEvents: '林岚探水', characters: ['林岚'], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '' },
        ],
      }, () => owner.assertSourcesCurrent(sourceRun.handle, range))
      owner.recordDirectoryCommit(sourceRun.handle, range, receipt)
    }).immediate()

    const unrelatedRun = owner.begin({
      ...directorySelection,
      uiActionNonce: 'bp-unrelated-root',
    })

    expect(() => db.transaction(() => {
      repo.bindDirectoryContinuation(operationId, unrelatedRun.handle)
    }).immediate()).toThrow('GENERATION_DIRECTORY_PROGRESS_INVALID')
    expect(repo.readDirectoryProgress(operationId)?.continuationHandle).toBeUndefined()

    const sameRootChild = repo.open(openReq('chapter-blueprint-directory', 'bp-bind-child', sourceRun.handle.rootActionId))
    const childHandle = {
      projectId: sameRootChild.binding.projectId,
      epoch: sameRootChild.binding.epoch,
      rootActionId: sameRootChild.rootActionId,
      runId: sameRootChild.runId,
    }
    const recorded = recordExecutions(db, () => db.transaction(() => {
      repo.bindDirectoryContinuation(operationId, childHandle)
    }).immediate())
    expect(scanHitsForTable(db, recorded.executions, 'generation_attempts')).toEqual([])
    expect(repo.readDirectoryProgress(operationId)?.continuationHandle?.runId).toBe(childHandle.runId)
  })

  it('热缓存命中期零查表，原地改写 open_key（含等长与事务回滚）、事务首调与只读连接跨连接修改均可即时失效', () => {
    const { db, dbPath } = createLedgerFixture()
    const runs = new GenerationRunRepository(() => db)
    const first = runs.open(openReq('chapter-draft', 'same-len-001'))
    const second = runs.open(openReq('chapter-draft', 'same-len-002'))

    const warm = runIndexOf(db).lookup(click => click.operation === 'chapter-draft')
    expect(warm.hits.map(entry => entry.runId)).toEqual([first.runId, second.runId])
    expect(warm.unidentified).toEqual([])

    const hitRun = recordExecutions(db, () => runIndexOf(db).runsOfRoot(first.rootActionId))
    expect(hitRun.executions.filter(e => /\bgeneration_runs\b/iu.test(e.source))).toEqual([])

    db.prepare("UPDATE generation_runs SET open_key='{坏' WHERE run_id=?").run(first.runId)
    const afterCorrupt = runIndexOf(db).lookup(click => click.operation === 'chapter-draft')
    expect(afterCorrupt.hits.map(entry => entry.runId)).toEqual([second.runId])
    expect(afterCorrupt.unidentified.map(entry => entry.runId)).toEqual([first.runId])

    const originalSecondKey = db.prepare('SELECT open_key FROM generation_runs WHERE run_id=?').pluck().get(second.runId) as string
    const equalLenKey = originalSecondKey.replace('same-len-002', 'same-len-999')
    expect(equalLenKey.length).toBe(originalSecondKey.length)
    db.prepare('UPDATE generation_runs SET open_key=? WHERE run_id=?').run(equalLenKey, second.runId)
    expect(runIndexOf(db).lookup(click => click.uiActionNonce === 'same-len-999').hits.map(entry => entry.runId)).toEqual([second.runId])
    expect(runIndexOf(db).lookup(click => click.uiActionNonce === 'same-len-002').hits).toEqual([])

    expect(() => db.transaction(() => {
      db.prepare("UPDATE generation_runs SET open_key='{坏2' WHERE run_id=?").run(second.runId)
      expect(runIndexOf(db).lookup(click => click.uiActionNonce === 'same-len-999').hits).toEqual([])
      expect(runIndexOf(db).lookup(click => click.uiActionNonce === 'same-len-999').unidentified.map(entry => entry.runId)).toContain(second.runId)
      throw new Error('rollback-update')
    }).immediate()).toThrow('rollback-update')
    expect(runIndexOf(db).lookup(click => click.uiActionNonce === 'same-len-999').hits.map(entry => entry.runId)).toEqual([second.runId])

    const freshConn = new Database(dbPath)
    const readonlyConn = new Database(dbPath, { readonly: true })
    try {
      expect(() => freshConn.transaction(() => {
        expect(runIndexOf(freshConn).lookup(click => click.uiActionNonce === 'same-len-999').hits.map(entry => entry.runId)).toEqual([second.runId])
        throw new Error('rollback-first-call')
      }).immediate()).toThrow('rollback-first-call')
      expect(runIndexOf(freshConn).lookup(click => click.uiActionNonce === 'same-len-999').hits.map(entry => entry.runId)).toEqual([second.runId])
      expect(runIndexOf(readonlyConn).lookup(click => click.uiActionNonce === 'same-len-999').hits.map(entry => entry.runId)).toEqual([second.runId])

      freshConn.prepare("UPDATE generation_runs SET open_key='{坏3' WHERE run_id=?").run(second.runId)
      expect(runIndexOf(freshConn).lookup(click => click.uiActionNonce === 'same-len-999').hits).toEqual([])
      expect(runIndexOf(readonlyConn).lookup(click => click.uiActionNonce === 'same-len-999').hits).toEqual([])
      expect(runIndexOf(db).lookup(click => click.uiActionNonce === 'same-len-999').hits).toEqual([])
      expect(db.prepare("SELECT name FROM main.sqlite_master WHERE type='trigger' AND tbl_name='generation_runs'").all()).toEqual([])
    } finally {
      if (readonlyConn.open) readonlyConn.close()
      if (freshConn.open) freshConn.close()
    }
  })
})
