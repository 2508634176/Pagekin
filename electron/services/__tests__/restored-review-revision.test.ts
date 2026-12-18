import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { closeProjectDatabase, getProjectDb, initProjectDatabase } from '../../database'
import { openCanonicalProjectFixture } from '../../../test/helpers/canonical-project-fixture'
import { CANONICAL_PROJECT_DIRECTORY } from '../../../src/shared/project-format'
import { createMainGenerationOwner } from '../main-generation-owner'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { readPortableCurrentAuthority } from '../portable-current-authority'
import { exportPortableProject } from '../project-archive-service'
import { restorePortableProject } from '../project-restore-service'
import { ReviewRepository } from '../../repositories/review-repository'
import { RevisionRepository } from '../../repositories/revision-repository'
import { ReviewCycleRepository } from '../../repositories/review-cycle-repository'
import { textHash } from '../../repositories/generation-run-repository'
import { createHumanConfirmedReviewSnapshot, renderHumanConfirmedReviewBrief, serializeHumanConfirmedReviewSnapshot } from '../../../src/shared/human-confirmed-review'
import { generationOutputContract, type BeginGenerationRequest } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { PreparedReviewRevisionContext } from '../../../src/shared/review-revision-generation'
import { countDraftUnits } from '../../../src/shared/draft-units'
import { readReviewProof } from '../../../src/shared/review-proof'
import { inspectM03ReviewCycles } from '../../migrations/m03-review-cycle'
import { verifyCanonicalProjectData } from '../project-data-locator'
import type { ProjectSqliteWorkerOptions } from '../project-sqlite-host'
import { projectSqliteWorkerForTest } from '../../../test/helpers/portable-export-worker'
import { buildRecoveryEntries, EMPTY_RECOVERY_SOURCES, type ReviewEntry } from '../../../src/components/run/run-recovery'

let freezeAsV1 = false
vi.mock('../review-revision-context', async importOriginal => {
  const actual = await importOriginal<typeof import('../review-revision-context')>()
  return { ...actual, captureReviewRevisionContext: (...args: Parameters<typeof actual.captureReviewRevisionContext>) => {
    const captured = actual.captureReviewRevisionContext(...args)
    return freezeAsV1 ? { frozen: { version: 1 as const, ...captured.materials }, materials: captured.materials } : captured
  } }
})

const opening = '林岚走进北塔，灯火照亮了石阶。'.repeat(20)
const source = opening + '门闩上的裂纹仍在。'
const revised = opening + '门闩上的裂纹已用石蜡封住。'
const reinforced = opening + '门闩上的裂纹已用铁箍加固。'
interface DraftState { status: 'draft' | 'revised'; content: string; quote: string }
const unrevised: DraftState = { status: 'draft', content: source, quote: '门闩上的裂纹仍在' }
const waxed: DraftState = { status: 'revised', content: revised, quote: '门闩上的裂纹已用石蜡封住' }
const reportQuoting = (quote: string) => JSON.stringify({ summary: '发现门闩事实需要修复。',
  items: [{ category: '表达', severity: 'pass', description: '其余表达可接受。' }],
  goalReviews: [{ id: 'ch1:keyEvents:1', evidence: [{ quote }], description: '门闩裂纹尚未处理。', status: 'unmet' }] })
const report = reportQuoting(unrevised.quote)
const model: ModelProfile = { id: 'synthetic', name: '合成模型', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1', apiKey: 'synthetic-key',
  baseUrl: 'https://api.openai.com/v1', temperature: 0.7, maxTokens: 2048, purposes: ['generation'],
  capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: true, usage: true } }
const materialDecision = (prompt: string, included: NonNullable<BeginGenerationRequest['materialDecision']>['included'] = []) => ({
  version: 1 as const, verdict: 'admitted' as const, promptHash: textHash(prompt),
  capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1' as const, admittedUnits: included.reduce((sum, item) => sum + item.units, 0) },
  coverage: { required: included.length, included: included.length, complete: true }, included, omitted: [] })

let base = ''
let projectRoot = ''
const owners: Array<{ suspendForProjectClose(): void }> = []
let outputs: string[] = []

beforeEach(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'restored-review-'))
  projectRoot = path.join(base, 'book')
  fs.mkdirSync(projectRoot)
  openCanonicalProjectFixture(projectRoot)
  outputs = [report, revised]
})

afterEach(() => {
  freezeAsV1 = false
  for (const owner of owners.splice(0)) owner.suspendForProjectClose()
  closeProjectDatabase()
  fs.rmSync(base, { recursive: true, force: true })
})

const projectIdOf = (root: string) =>
  JSON.parse(fs.readFileSync(path.join(root, CANONICAL_PROJECT_DIRECTORY, 'project.json'), 'utf8')).projectId as string

function ownerFor(root: string, epoch: string) {
  const db = getProjectDb()!, projectId = projectIdOf(root)
  const storage = path.join(root, CANONICAL_PROJECT_DIRECTORY)
  const deps = { db, projectStorageRoot: storage, globalDataRoot: base, readBuiltinPrompt: () => '冻结的合成提示词' }
  const owner = createMainGenerationOwner({ database: db, projectId, epoch, assertCurrent: () => {},
    leases: new ModelExecutionLeaseRegistry({ loadModel: id => id === model.id ? model : null }),
    loadModel: id => id === model.id ? model : null,
    dispatch: async (request, options) => {
      const next = outputs.shift()!
      const purpose = (request as { task?: { purpose?: string } })?.task?.purpose
      const text = purpose === 'refine-from-review' && !next.trimStart().startsWith('{')
        ? JSON.stringify({ edits: [{ p: 1, op: 'replace', text: next, for: [1] }] })
        : next
      options.onVisible({ kind: 'delta', text })
      return { finishReason: 'stop', usage: null }
    },
    transferOrigin: () => readPortableCurrentAuthority({ database: db, projectStorageRoot: storage, projectId })?.originProjectId,
    buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(deps, { ...selection, projectId, epoch, modelReceipt, policy,
      outputContract: generationOutputContract(selection) }).binding,
    rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(deps, previous, epoch, modelReceipt,
      readMainGenerationPolicy(previous.sourceManifest.policy)).binding })
  owners.push(owner)
  return { db, owner }
}
type Owner = ReturnType<typeof ownerFor>['owner']

function selection(prepared: PreparedReviewRevisionContext, nonce: string): BeginGenerationRequest {
  const review = prepared.context.operation === 'review-chapter'
  return { operation: prepared.context.operation, uiActionNonce: nonce, modelId: model.id, chapterNumber: 1,
    selectedDraftIds: [1], selectedFinalizedDraftIds: [], promptKeys: [review ? 'consistency_check' : 'refine_from_review'],
    skillStages: [review ? 'review' : 'refinement'], output: 'structured-data',
    reviewRevisionContextId: prepared.contextId, authorInputs: [{ id: 'review-revision-context', text: JSON.stringify(prepared.context) }],
    ...(prepared.parentRootActionId ? { parentRootActionId: prepared.parentRootActionId } : {}) }
}

function seedChapter(db: Database.Database) {
  db.exec("INSERT INTO project_core(id,project_name,words_per_chapter) VALUES('main','合成审稿',100);"
    + " INSERT INTO blueprints(chapter_number,title,key_events) VALUES(1,'北塔','修复门闩上的裂纹');")
  db.prepare('INSERT INTO contents(id,body) VALUES(1,?)').run(source)
  db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(1,1,1,'draft',1,280)")
}

const expectedDraft = (draft: DraftState) => ({ chapterNumber: 1, version: 1, status: draft.status, contentHash: textHash(draft.content) })

async function reviewAndConfirm(owner: Owner, db: Database.Database, draft: DraftState = unrevised, nonce = 'review') {
  const prepared = owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
    expectedDraft: expectedDraft(draft), authorInputs: [], uiLocale: 'zh-CN' })
  const view = owner.begin(selection(prepared, nonce))
  owner.bindMaterialDecision(view.handle, materialDecision('检查门闩'))
  const run = await owner.execute({ handle: view.handle, invocationNonce: 'review-run',
    task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '检查门闩' }] } })
  const artifact = run.run.artifacts.at(-1)!
  const saved = owner.commitReview({ contextId: prepared.contextId, handle: view.handle,
    artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } })
  const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: saved.id, sourceDraft: saved.source,
    summary: '作者确认修复门闩', authorGuidance: '', items: [{ category: '本章目标', severity: 'error',
      description: '修复门闩上的裂纹\n门闩裂纹尚未处理。', quote: draft.quote, goalId: 'ch1:keyEvents:1', decision: 'apply', origin: 'ai' }] })!
  const content = serializeHumanConfirmedReviewSnapshot(snapshot)
  const confirmation = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: saved.source }, db)
  return { reviewRoot: view.handle.rootActionId, snapshot, content, confirmationId: confirmation.id, draft }
}
type Confirmed = Awaited<ReturnType<typeof reviewAndConfirm>>

async function startRevision(owner: Owner, confirmed: Confirmed, _output = revised) {
  const prepared = owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1,
    expectedDraft: expectedDraft(confirmed.draft),
    reviewSourceId: confirmed.confirmationId, confirmedReviewContent: confirmed.content, authorInputs: [], uiLocale: 'zh-CN' })
  const view = owner.begin(selection(prepared, 'revision'))
  const brief = renderHumanConfirmedReviewBrief(confirmed.snapshot, 'zh-CN')
  owner.bindMaterialDecision(view.handle, materialDecision('只修复门闩', [{ sourceId: `review:confirmed:${confirmed.confirmationId}`,
    revision: confirmed.confirmationId, contentHash: textHash(brief), category: 'author', required: true, units: Buffer.byteLength(brief) }]))
  await owner.execute({ handle: view.handle, invocationNonce: 'revision-run',
    task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: '只修复门闩' }] } })
  const candidate = owner.read(view.handle).candidates![0]!
  return { contextId: prepared.contextId, handle: view.handle,
    artifact: { artifactId: candidate.artifactId, revision: candidate.revision, textHash: candidate.textHash } }
}

async function reviseFromConfirmation(owner: Owner, confirmed: Confirmed, output = revised) {
  return owner.commitRevision(await startRevision(owner, confirmed, output))
}

function merge(db: Database.Database, revisionId: number, from: string, to: string) {
  RevisionRepository.mergeIntoDraft({ revisionId, targetDraftId: 1, expectedDraftContent: from,
    mergedContent: to, wordCount: countDraftUnits(to) }, db)
}

async function recheck(owner: Owner, db: Database.Database, merged: string, evidenceQuote: string) {
  const cycle = db.prepare("SELECT cycle_id,merged_hash FROM review_cycles WHERE revision_status='merge-committed' ORDER BY rowid DESC LIMIT 1")
    .get() as { cycle_id: string; merged_hash: string }
  const prepared = owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
    expectedDraft: { chapterNumber: 1, version: 1, status: 'revised', contentHash: textHash(merged) },
    reviewCycleId: cycle.cycle_id, expectedMergedHash: cycle.merged_hash, authorInputs: [], uiLocale: 'zh-CN' })
  const view = owner.begin(selection(prepared, 'recheck'))
  const finding = db.prepare('SELECT finding_id,target_id FROM review_findings WHERE cycle_id=? AND target_id IS NOT NULL')
    .get(cycle.cycle_id) as { finding_id: string; target_id: string }
  outputs = [JSON.stringify({ summary: '门闩已修复。', items: [{ findingId: finding.finding_id, targetId: finding.target_id,
    resolved: true, evidenceQuote, reason: '正文出现新证据。' }] })]
  owner.bindMaterialDecision(view.handle, materialDecision('复核门闩'))
  const run = await owner.execute({ handle: view.handle, invocationNonce: 'recheck-run',
    task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '复核门闩' }] } })
  const artifact = run.run.artifacts.at(-1)!
  return { cycleId: cycle.cycle_id, receipt: owner.commitReview({ contextId: prepared.contextId, handle: view.handle,
    artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } }) }
}

async function completeFreshCycle(owner: Owner, db: Database.Database, from: DraftState, to: string, evidenceQuote: string) {
  outputs = [reportQuoting(from.quote), to]
  const fresh = await reviewAndConfirm(owner, db, from, 'fresh-review')
  const saved = await reviseFromConfirmation(owner, fresh, to)
  expect(saved).toMatchObject({ kind: 'revision', revisionStatus: 'pending', content: to })
  merge(db, saved.id, from.content, to)
  const done = await recheck(owner, db, to, evidenceQuote)
  expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
}

async function exportAndRestore(from = projectRoot, label = 'restored'): Promise<string> {
  for (const owner of owners.splice(0)) owner.suspendForProjectClose()
  const archivePath = path.join(base, `${randomUUID()}.ainovel`)
  await exportPortableProject({ sourceProjectRoot: from,
    projectSession: { projectId: projectIdOf(from), projectPath: from, leaseId: 'lease' },
    targetArchivePath: archivePath, attemptParentPath: base, assertCurrentContext: () => undefined,
    assets: { snapshot: () => ({ files: [], semanticCounts: { 'provided-assets': 0 }, omittedItems: [],
      transferReceiptIds: [], historyProjectionIds: [], verifyUnchanged: () => undefined }) } })
  const restoredRoot = path.join(base, label)
  await restorePortableProject({ archivePath, targetProjectRoot: restoredRoot })
  closeProjectDatabase()
  initProjectDatabase(restoredRoot)
  return restoredRoot
}

describe('从存档恢复的书在老章节上审修（#702）', () => {
  it('恢复前作者确认过的审稿：恢复后按它修稿报恢复前的审稿；重新审稿后修稿、合并、复核能走完', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    await expect(reviseFromConfirmation(restored.owner, confirmed)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
    await completeFreshCycle(restored.owner, restored.db, unrevised, revised, waxed.quote)
  })

  it('恢复前合并过、待复核的章：恢复后复核报恢复前的审稿；重新审稿后修稿、合并、复核能走完', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    merge(original.db, saved.id, source, revised)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    await expect(recheck(restored.owner, restored.db, revised, waxed.quote)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
    await completeFreshCycle(restored.owner, restored.db, waxed, reinforced, '门闩上的裂纹已用铁箍加固')
  })

  it('恢复前留着待合并的修稿：恢复后合并，合并后的复核报恢复前的审稿', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    merge(restored.db, saved.id, source, revised)
    await expect(recheck(restored.owner, restored.db, revised, waxed.quote)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
  })

  it('连续恢复两次：最早那本书里的审稿同样报恢复前的审稿', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const once = await exportAndRestore()
    const twice = await exportAndRestore(once, 'restored-twice')

    const restored = ownerFor(twice, 'epoch-restored-twice')
    await expect(reviseFromConfirmation(restored.owner, confirmed)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
  })

  it('没导出过的书：审稿、修稿、合并、复核照常走完', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    await completeFreshCycle(original.owner, original.db, unrevised, revised, waxed.quote)
  })

  it('恢复前留着没保存的审稿和修稿：恢复后的可恢复列表不抛错，也不标读坏', async () => {
    outputs = [report, revised, report]
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const unsavedRevision = await startRevision(original.owner, confirmed)
    const prepared = original.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: expectedDraft(unrevised), authorInputs: [], uiLocale: 'zh-CN' })
    const unsavedReview = original.owner.begin(selection(prepared, 'second-review'))
    original.owner.bindMaterialDecision(unsavedReview.handle, materialDecision('再审一次'))
    await original.owner.execute({ handle: unsavedReview.handle, invocationNonce: 'second-review-run',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '再审一次' }] } })
    expect(original.owner.listRecovery()).toMatchObject({ partial: false })
    expect(original.owner.listRecovery().reviews.map(item => item.view.handle.runId).sort())
      .toEqual([unsavedRevision.handle.runId, unsavedReview.handle.runId].sort())
    const restoredRoot = await exportAndRestore()

    expect(ownerFor(restoredRoot, 'epoch-restored').owner.listRecovery()).toMatchObject({ partial: false })
  })
})

describe('升级前写下的审修循环导出时封存（#702 PR 3）', () => {
  const proofKinds = (db: Database.Database) => (db.prepare('SELECT binding_json FROM generation_runs ORDER BY rowid').pluck().all() as string[])
    .map(json => readReviewProof(JSON.parse(json).sourceManifest, textHash))
    .flatMap(proof => proof.kind === 'absent' ? [] : [proof.kind === 'recomputable' ? `v${proof.context.version}` : proof.kind])

  it('老章节走完一轮 v1 审修：恢复后证明是封存形、从严校验通过；在老章节重新审稿、修稿、合并、复核能走完', async () => {
    freezeAsV1 = true
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    await completeFreshCycle(original.owner, original.db, unrevised, revised, waxed.quote)
    freezeAsV1 = false
    expect(proofKinds(original.db)).toEqual(['v1', 'v1', 'v1'])
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    expect(proofKinds(restored.db)).toEqual(['sealed', 'sealed', 'sealed'])
    expect(inspectM03ReviewCycles(restored.db)).toEqual({ structureOk: true, unprovable: [] })
    expect(restored.owner.listRecovery()).toMatchObject({ partial: false })
    await completeFreshCycle(restored.owner, restored.db, waxed, reinforced, '门闩上的裂纹已用铁箍加固')
    expect(proofKinds(restored.db)).toEqual(['sealed', 'sealed', 'sealed', 'v2', 'v2', 'v2'])
  })
})

describe('打开老书整理源库后，升级前开始的审修循环在源库里接着走完（#702 PR 4）', () => {
  let worker: ProjectSqliteWorkerOptions
  beforeAll(async () => { worker = await projectSqliteWorkerForTest() }, 60_000)
  const proofKinds = (db: Database.Database) => (db.prepare('SELECT binding_json FROM generation_runs ORDER BY rowid').pluck().all() as string[])
    .map(json => readReviewProof(JSON.parse(json).sourceManifest, textHash))
    .flatMap(proof => proof.kind === 'absent' ? [] : [proof.kind === 'recomputable' ? `v${proof.context.version}` : proof.kind])

  function oldBook() {
    freezeAsV1 = true
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    original.db.prepare("UPDATE project_core SET world_setting=? WHERE id='main'").run('北塔的规矩：夜里不点灯，门闩只许守塔人碰。'.repeat(1200))
    return original
  }

  async function reopen() {
    freezeAsV1 = false
    for (const owner of owners.splice(0)) owner.suspendForProjectClose()
    closeProjectDatabase()
    initProjectDatabase(projectRoot, await verifyCanonicalProjectData(projectRoot, worker))
    return ownerFor(projectRoot, 'epoch-1')
  }

  it('确认了审稿还没修：整理后按它修稿、合并、复核能走完', async () => {
    const original = oldBook()
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const reopened = await reopen()
    expect(proofKinds(reopened.db)).toEqual(['sealed'])

    const saved = await reviseFromConfirmation(reopened.owner, confirmed)
    merge(reopened.db, saved.id, source, revised)
    const done = await recheck(reopened.owner, reopened.db, revised, waxed.quote)
    expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
    expect(proofKinds(reopened.db)).toEqual(['sealed', 'v2', 'v2'])
  })

  it('修稿保存了待合并：整理后合并、复核能走完', async () => {
    const original = oldBook()
    const saved = await reviseFromConfirmation(original.owner, await reviewAndConfirm(original.owner, original.db))
    const reopened = await reopen()
    expect(proofKinds(reopened.db)).toEqual(['sealed', 'sealed'])

    merge(reopened.db, saved.id, source, revised)
    const done = await recheck(reopened.owner, reopened.db, revised, waxed.quote)
    expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
  })

  it('合并了待复核：整理后复核能走完；导出恢复后从严校验通过，在这章重新审稿、修稿、合并、复核能走完', async () => {
    const original = oldBook()
    const saved = await reviseFromConfirmation(original.owner, await reviewAndConfirm(original.owner, original.db))
    merge(original.db, saved.id, source, revised)
    const reopened = await reopen()
    expect(proofKinds(reopened.db)).toEqual(['sealed', 'sealed'])

    const done = await recheck(reopened.owner, reopened.db, revised, waxed.quote)
    expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
    const restoredRoot = await exportAndRestore()
    const restored = ownerFor(restoredRoot, 'epoch-restored')
    expect(inspectM03ReviewCycles(restored.db)).toEqual({ structureOk: true, unprovable: [] })
    await completeFreshCycle(restored.owner, restored.db, waxed, reinforced, '门闩上的裂纹已用铁箍加固')
  })
})

describe('升级前写下的 v1 审修证明，升级后只读不写（#870）', () => {
  const proofKinds = (db: Database.Database) => (db.prepare('SELECT binding_json FROM generation_runs ORDER BY rowid').pluck().all() as string[])
    .map(json => readReviewProof(JSON.parse(json).sourceManifest, textHash))
    .flatMap(proof => proof.kind === 'absent' ? [] : [proof.kind === 'recomputable' ? `v${proof.context.version}` : proof.kind])
  const stored = (db: Database.Database) => ({
    rows: db.prepare('SELECT (SELECT COUNT(*) FROM reviews),(SELECT COUNT(*) FROM revisions),(SELECT COUNT(*) FROM review_cycles)').raw().get(),
    runs: db.prepare('SELECT run_id,binding_json FROM generation_runs ORDER BY run_id').all(),
    attempts: db.prepare('SELECT attempt_id,usage_receipt_json FROM generation_attempts ORDER BY attempt_id').all(),
    artifacts: db.prepare('SELECT artifact_id,status,artifact_json FROM generation_artifacts ORDER BY artifact_id').all(),
  })

  function upgrade() {
    freezeAsV1 = false
    for (const owner of owners.splice(0)) owner.suspendForProjectClose()
    closeProjectDatabase()
    initProjectDatabase(projectRoot)
    return ownerFor(projectRoot, 'epoch-upgraded')
  }

  it('没保存的审稿和修稿：升级后仍列在可恢复区，不能续跑，生成的文字逐字可复制，读恢复不写库', async () => {
    outputs = [report, revised, report]
    freezeAsV1 = true
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const revision = await startRevision(original.owner, confirmed)
    const prepared = original.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: expectedDraft(unrevised), authorInputs: [], uiLocale: 'zh-CN' })
    const review = original.owner.begin(selection(prepared, 'second-review'))
    original.owner.bindMaterialDecision(review.handle, materialDecision('再审一次'))
    await original.owner.execute({ handle: review.handle, invocationNonce: 'second-review-run',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '再审一次' }] } })
    const upgraded = upgrade()
    expect(proofKinds(upgraded.db)).toEqual(['v1', 'v1', 'v1'])
    const before = stored(upgraded.db)

    const list = upgraded.owner.listRecovery()
    expect(list.partial).toBe(false)
    const entries = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, reviews: list.reviews }, 'zh-CN') as ReviewEntry[]
    for (const [runId, text] of [[review.handle.runId, report], [revision.handle.runId, revised]] as const) {
      const recovery = list.reviews.find(item => item.view.handle.runId === runId)?.recovery
      expect(recovery, `${runId} 列在可恢复区`).toMatchObject({ canResume: false, sourceStatus: 'conflict', context: { version: 1 } })
      expect(recovery!.contextId).toBeUndefined()
      expect(entries.find(entry => entry.key === runId)).toMatchObject({ canAct: false, saved: false,
        notes: ['这次运行来自旧版本；候选仍可复制，不能直接保存。'], artifacts: [expect.objectContaining({ text })] })
    }
    for (const handle of [review.handle, revision.handle])
      await expect(upgraded.owner.resume(handle)).rejects.toThrow('GENERATION_REVIEW_CONTEXT_CHANGED')
    const fresh = upgraded.owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1, expectedDraft: expectedDraft(unrevised),
      reviewSourceId: confirmed.confirmationId, confirmedReviewContent: confirmed.content, authorInputs: [], uiLocale: 'zh-CN' })
    expect(() => upgraded.owner.commitRevision({ ...revision, contextId: fresh.contextId })).toThrow('GENERATION_REVIEW_CONTEXT_REQUIRED')
    expect(stored(upgraded.db)).toEqual(before)
  })

  it('已保存、没封存的 v1 审稿：升级后按它修稿、合并、复核能走完', async () => {
    freezeAsV1 = true
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const upgraded = upgrade()
    expect(proofKinds(upgraded.db)).toEqual(['v1'])
    expect(upgraded.owner.listRecovery()).toMatchObject({ reviews: [], partial: false })

    const saved = await reviseFromConfirmation(upgraded.owner, confirmed)
    merge(upgraded.db, saved.id, source, revised)
    const done = await recheck(upgraded.owner, upgraded.db, revised, waxed.quote)
    expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
    expect(proofKinds(upgraded.db)).toEqual(['v1', 'v2', 'v2'])
    expect(inspectM03ReviewCycles(upgraded.db)).toEqual({ structureOk: true, unprovable: [] })
  })
})

describe('审稿数据随审稿一并标出恢复前的审修循环（#702）', () => {
  const cycleOf = (db: Database.Database, reviewId: number, root: string) => ReviewCycleRepository.getByReviewId(reviewId, db, projectIdOf(root))
  const latestReviewId = (db: Database.Database) =>
    (db.prepare('SELECT review_id FROM review_cycles ORDER BY rowid DESC LIMIT 1').get() as { review_id: number }).review_id

  it('恢复前的审稿标恢复前，与按它修稿报的错一致；同章重新审稿后新的审稿数据不再标', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    expect(cycleOf(restored.db, confirmed.snapshot.sourceReviewId, restoredRoot)).toMatchObject({ restoredHistory: true })
    await expect(reviseFromConfirmation(restored.owner, confirmed)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
    await completeFreshCycle(restored.owner, restored.db, unrevised, revised, waxed.quote)
    expect(cycleOf(restored.db, latestReviewId(restored.db), restoredRoot)).not.toHaveProperty('restoredHistory')
  })

  it('没导出过的书：审稿数据不带恢复前的字段', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    expect(cycleOf(original.db, confirmed.snapshot.sourceReviewId, projectRoot)).not.toHaveProperty('restoredHistory')
  })

  it('恢复前留着待合并的修稿：恢复后合并照常，回执不带复验，不会自动发起必然失败的复验', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    const receipt = RevisionRepository.mergeIntoDraft({ revisionId: saved.id, targetDraftId: 1, expectedDraftContent: source,
      mergedContent: revised, wordCount: countDraftUnits(revised) }, restored.db, projectIdOf(restoredRoot))
    expect(receipt).toMatchObject({ status: 'revised', idempotent: false })
    expect(receipt).not.toHaveProperty('reviewCycle')
    expect(cycleOf(restored.db, confirmed.snapshot.sourceReviewId, restoredRoot))
      .toMatchObject({ revisionStatus: 'merge-committed', recheckDisposition: 'required', restoredHistory: true })
  })

  it('恢复前留着待合并的修稿：待合并列表不说合并后会复验；没有循环的直接修稿也不说', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const restoredRoot = await exportAndRestore()

    const { db } = ownerFor(restoredRoot, 'epoch-restored')
    const contentId = db.prepare('INSERT INTO contents (body) VALUES (?)').run(revised).lastInsertRowid
    const direct = { id: Number(db.prepare(`INSERT INTO revisions (base_draft_id, revision_index, revision_type, source_draft_chapter_number,
      source_draft_version, source_draft_status, source_content, content_id, word_count) SELECT 1, MAX(revision_index) + 1, 'refine', 1, 1, 'draft', ?, ?, ? FROM revisions WHERE base_draft_id = 1`)
      .run(source, contentId, countDraftUnits(revised)).lastInsertRowid) }
    const pending = RevisionRepository.getPending(1, projectIdOf(restoredRoot))
    expect(pending.map(revision => revision.id)).toEqual([saved.id, direct.id])
    expect(pending.map(revision => revision.recheckOnMerge)).toEqual([undefined, undefined])
  })

  it('恢复后重新审稿修出的稿：待合并列表说合并后会复验', async () => {
    ownerFor(projectRoot, 'epoch-1')
    seedChapter(getProjectDb()!)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    const fresh = await reviewAndConfirm(restored.owner, restored.db, unrevised, 'fresh-review')
    const saved = await reviseFromConfirmation(restored.owner, fresh)
    const [pending] = RevisionRepository.getPending(1, projectIdOf(restoredRoot))
    expect(pending).toMatchObject({ id: saved.id, recheckOnMerge: true })
  })

  it('没导出过的书：按审稿修出的待合并修稿说合并后会复验', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const [pending] = RevisionRepository.getPending(1, projectIdOf(projectRoot))
    expect(pending).toMatchObject({ id: saved.id, recheckOnMerge: true })
  })

  it('没导出过的书：合并按审稿修出的稿，回执照常带复验', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const receipt = RevisionRepository.mergeIntoDraft({ revisionId: saved.id, targetDraftId: 1, expectedDraftContent: source,
      mergedContent: revised, wordCount: countDraftUnits(revised) }, original.db, projectIdOf(projectRoot))
    expect(receipt.reviewCycle).toMatchObject({ disposition: 'required' })
  })
})

vi.setConfig({ testTimeout: 60_000 })

describe('合并后的复查（#1351）', () => {
  const firstReport = JSON.stringify({ summary: '发现两处。',
    items: [{ category: '节奏', severity: 'warning', description: '开头重复太多。', quote: '门闩上的裂纹仍在' }, { category: '表达', severity: 'pass', description: '其余表达可接受。' }],
    goalReviews: [{ id: 'ch1:keyEvents:1', evidence: [{ quote: '门闩上的裂纹仍在' }], description: '门闩裂纹尚未处理。', status: 'unmet' }] })
  const reply = (previous: unknown[], items: unknown[] = []) => JSON.stringify({ previous, checks: [{ change: 1, facts: '门闩', against: '', ok: true }], items, summary: '已核对。' })
  const fixedReply = reply([{ id: 1, status: 'fixed', quote: '门闩上的裂纹已用石蜡封住', removed: false, description: '裂纹封住了。' }],
    [{ change: 1, category: '设定', quote: '门闩上的裂纹已用石蜡封住', description: '石蜡从哪来没交代。', severity: 'warning' }])
  const latestCycle = (db: Database.Database) => db.prepare('SELECT cycle_id FROM review_cycles ORDER BY review_id DESC LIMIT 1').pluck().get() as string
  const effects = (db: Database.Database) => db.prepare("SELECT COUNT(*) FROM generation_attempts WHERE json_extract(usage_receipt_json,'$.reviewRevisionEffect') IS NOT NULL").pluck().get()

  async function confirmReport(db: Database.Database, saved: { id: number; content: string; source: DraftState & { id: number; chapterNumber: number; version: number } },
    ticked: (item: Record<string, unknown>) => boolean, mark: (item: Record<string, unknown>) => Record<string, unknown> = item => item): Promise<Confirmed> {
    const cycle = ReviewCycleRepository.getByReviewId(saved.id, db)!
    const items = (JSON.parse(saved.content) as { items: Array<Record<string, unknown>> }).items.map(mark).map((item, index) => ({
      category: String(item.category), severity: String(item.severity), description: String(item.description),
      ...(item.quote ? { quote: String(item.quote) } : {}), ...(item.goalId ? { goalId: String(item.goalId) } : {}),
      ...(item.follows ? { follows: item.follows as { item: number; severity: 'error' } } : {}),
      ...(item.verdict ? { verdict: item.verdict as 'open' } : {}), ...(item.change ? { change: Number(item.change) } : {}),
      findingId: cycle.findings.find(finding => finding.reviewItemIndex === index)?.findingId,
      decision: ticked(item) ? 'apply' as const : 'ignore' as const, origin: 'ai' as const }))
    const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: saved.id, sourceDraft: saved.source, cycleId: cycle.cycleId, summary: '作者确认', authorGuidance: '', items })!
    const content = serializeHumanConfirmedReviewSnapshot(snapshot)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: saved.source }, db)
    return { reviewRoot: '', snapshot, content, confirmationId: confirmation.id, draft: { status: saved.source.status, content: saved.source.content, quote: '' } }
  }
  const savedReview = (db: Database.Database, id: number) => {
    const row = ReviewRepository.getFull(id, db)!
    return { id, content: row.content, source: row.sourceDraft as DraftState & { id: number; chapterNumber: number; version: number } }
  }
  async function mergedBook(owner: Owner, db: Database.Database, mergedText = revised) {
    outputs = [firstReport, revised]
    seedChapter(db)
    await reviewAndConfirm(owner, db)
    const confirmed = await confirmReport(db, savedReview(db, 1), item => item.goalId !== undefined)
    const saved = await reviseFromConfirmation(owner, confirmed)
    merge(db, saved.id, source, mergedText)
    return latestCycle(db)
  }
  const prepareFollowUp = (owner: Owner, followUpCycleId: string, content: string) => owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
    expectedDraft: { chapterNumber: 1, version: 1, status: 'revised', contentHash: textHash(content) }, followUpCycleId, authorInputs: [], uiLocale: 'zh-CN' })
  async function runFollowUp(owner: Owner, cycleId: string, content: string, output: string, nonce = 'follow-up') {
    outputs = [output]
    const prepared = prepareFollowUp(owner, cycleId, content), view = owner.begin(selection(prepared, nonce))
    owner.bindMaterialDecision(view.handle, materialDecision('复查改动'))
    const run = await owner.execute({ handle: view.handle, invocationNonce: nonce,
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '复查改动' }] } })
    const artifact = run.run.artifacts.at(-1)!
    return { prepared, commit: { contextId: prepared.contextId, handle: view.handle,
      artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } } }
  }

  it('存成自己开根的普通审稿：逐条结果、目标写回、新问题都在；接着勾选、修稿、合并、再复查能走完', async () => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1'), cycleId = await mergedBook(owner, db)
    const first = await runFollowUp(owner, cycleId, revised, fixedReply)
    expect(first.prepared).not.toHaveProperty('parentRootActionId')
    expect(first.prepared.context.followUp).toMatchObject({ version: 1, cycleId, asked: [{ kind: 'applied', goalId: 'ch1:keyEvents:1', severity: 'error' }],
      skipped: [{ category: '节奏', severity: 'warning' }], changes: [{ after: expect.stringContaining('石蜡') }] })
    const saved = owner.commitReview(first.commit), report = JSON.parse(saved.content)
    expect(saved).not.toHaveProperty('reviewCycle')
    expect(report).toMatchObject({ followUp: { cycleId, changes: 1 }, goalReview: { coverage: 'complete', items: [{ status: 'completed', evidence: [{ quote: '门闩上的裂纹已用石蜡封住' }] }] } })
    expect(report.items.map((item: Record<string, unknown>) => [item.severity, item.verdict, item.change])).toEqual([
      ['warning', undefined, 1], ['warning', 'skipped', undefined], ['pass', 'fixed', undefined]])
    expect(owner.commitReview(first.commit)).toEqual(saved)
    const roots = db.prepare('SELECT DISTINCT root_action_id FROM review_cycles').pluck().all()
    expect(roots).toHaveLength(2)
    expect(roots).toContain(first.commit.handle.rootActionId)
    expect(db.prepare("SELECT DISTINCT root_action_id FROM generation_runs WHERE binding_json LIKE '%\"followUp\"%'").pluck().all()).toEqual([first.commit.handle.rootActionId])
    expect(inspectM03ReviewCycles(db)).toEqual({ structureOk: true, unprovable: [] })

    outputs = [reinforced]
    const next = await confirmReport(db, savedReview(db, saved.id), item => item.change !== undefined)
    const revision = await reviseFromConfirmation(owner, next, reinforced)
    merge(db, revision.id, revised, reinforced)
    expect(() => prepareFollowUp(owner, cycleId, reinforced)).toThrow('GENERATION_REVIEW_FOLLOW_UP_UNAVAILABLE')
    const second = await runFollowUp(owner, latestCycle(db), reinforced, reply([{ id: 1, status: 'open', quote: '门闩上的裂纹已用铁箍加固', description: '还是没交代。' },
      { id: 2, status: 'fixed', quote: '门闩上的裂纹已用铁箍加固', description: '加固了。' }]), 'follow-up-2')
    expect(second.prepared.context.followUp!.asked.map(ask => ask.kind)).toEqual(['applied', 'goal-evidence-changed'])
    expect(JSON.parse(owner.commitReview(second.commit).content)).toMatchObject({ goalReview: { items: [{ status: 'completed' }] },
      items: [{ verdict: 'open', severity: 'warning', description: '石蜡从哪来没交代。' }, { verdict: 'skipped' }, { goalId: 'ch1:keyEvents:1', severity: 'pass' }] })
    expect(inspectM03ReviewCycles(db)).toEqual({ structureOk: true, unprovable: [] })
  })

  it('作者把判成已改好的一条标为没改好再修稿合并：快照记着对应关系，下一轮复查按原来的严重度再问它', async () => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1'), cycleId = await mergedBook(owner, db)
    const saved = owner.commitReview((await runFollowUp(owner, cycleId, revised, fixedReply)).commit)
    outputs = [reinforced]
    const markOpen = (item: Record<string, unknown>) => item.verdict === 'fixed'
      ? { ...item, severity: (item.follows as { severity: string }).severity, verdict: 'open' } : item
    const next = await confirmReport(db, savedReview(db, saved.id), item => item.verdict === 'open' || item.change !== undefined, markOpen)
    expect(next.snapshot.items.map(item => [item.severity, item.verdict, item.follows?.item, item.change, item.decision])).toEqual([
      ['warning', undefined, undefined, 1, 'apply'], ['warning', 'skipped', 0, undefined, 'ignore'], ['error', 'open', 2, undefined, 'apply']])
    const revision = await reviseFromConfirmation(owner, next, reinforced)
    merge(db, revision.id, revised, reinforced)
    const second = await runFollowUp(owner, latestCycle(db), reinforced, reply([{ id: 1, status: 'fixed', quote: '门闩上的裂纹已用铁箍加固', description: '交代了。' },
      { id: 2, status: 'open', quote: '门闩上的裂纹已用铁箍加固', description: '还是没交代。' }]), 'follow-up-2')
    expect(second.prepared.context.followUp!.asked.map(ask => [ask.kind, ask.item, ask.severity, ask.goalId])).toEqual([
      ['applied', 0, 'warning', undefined], ['applied', 2, 'error', 'ch1:keyEvents:1']])
    const report = JSON.parse(owner.commitReview(second.commit).content)
    expect(report.items.filter((item: Record<string, unknown>) => item.follows).map((item: Record<string, unknown>) => [item.verdict, item.follows]))
      .toEqual(expect.arrayContaining([['open', { item: 2, severity: 'error' }]]))
    expect(inspectM03ReviewCycles(db)).toEqual({ structureOk: true, unprovable: [] })
  })

  it('审稿数据标出合并后的循环有没有复查过：没合并不标，合并后是还没复查，复查存下后是已复查', async () => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1')
    outputs = [firstReport, revised]
    seedChapter(db)
    await reviewAndConfirm(owner, db)
    expect(ReviewCycleRepository.getByReviewId(1, db)).not.toHaveProperty('followUp')
    const confirmed = await confirmReport(db, savedReview(db, 1), item => item.goalId !== undefined)
    const saved = await reviseFromConfirmation(owner, confirmed)
    merge(db, saved.id, source, revised)
    expect(ReviewCycleRepository.getByReviewId(1, db)).toMatchObject({ revisionStatus: 'merge-committed', followUp: 'none' })
    await runFollowUp(owner, latestCycle(db), revised, fixedReply, 'unsaved')
    expect(ReviewCycleRepository.getByReviewId(1, db)!.followUp).toBe('none')
    const followUp = owner.commitReview((await runFollowUp(owner, latestCycle(db), revised, fixedReply)).commit)
    expect(ReviewCycleRepository.getByReviewId(1, db)!.followUp).toBe('done')
    expect(ReviewCycleRepository.getByReviewId(followUp.id, db)).not.toHaveProperty('followUp')
  })

  it('导出再恢复后，复查的报告和证明都在、仍验得过；恢复来的旧循环不能再发起复查', async () => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1'), cycleId = await mergedBook(owner, db)
    const saved = owner.commitReview((await runFollowUp(owner, cycleId, revised, fixedReply)).commit)
    await runFollowUp(owner, cycleId, revised, fixedReply, 'unsaved')
    const restoredRoot = await exportAndRestore(), restored = ownerFor(restoredRoot, 'epoch-restored')
    expect(ReviewRepository.getFull(saved.id, restored.db)!.content).toBe(saved.content)
    expect(restored.db.prepare('SELECT COUNT(*) FROM review_cycles').pluck().get()).toBe(2)
    expect(inspectM03ReviewCycles(restored.db)).toEqual({ structureOk: true, unprovable: [] })
    expect(() => prepareFollowUp(restored.owner, cycleId, revised)).toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
  })

  it('本章没配目标、上次全部通过，复查没有要核对的意见也没发现问题：照样存得下，导出再恢复仍验得过', async () => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1')
    outputs = [JSON.stringify({ summary: '都好。', items: [{ category: '表达', severity: 'pass', description: '没有问题。' }], goalReviews: [] }), revised]
    seedChapter(db)
    db.exec("UPDATE blueprints SET key_events=''")
    await reviewAndConfirm(owner, db)
    const confirmed = await confirmReport(db, savedReview(db, 1), item => item.severity === 'unknown')
    expect(confirmed.snapshot.items.map(item => [item.severity, item.decision])).toEqual([['pass', 'ignore'], ['unknown', 'apply']])
    const revision = await reviseFromConfirmation(owner, confirmed)
    merge(db, revision.id, source, revised)
    const followUp = await runFollowUp(owner, latestCycle(db), revised, reply([]))
    expect(followUp.prepared.context.followUp).toMatchObject({ asked: [], skipped: [], goals: [] })
    const saved = owner.commitReview(followUp.commit)
    expect(JSON.parse(saved.content).items).toEqual([expect.objectContaining({ description: '本章未配置可核对的关键事件，未完成目标验收。' })])
    const restored = ownerFor(await exportAndRestore(), 'epoch-restored')
    expect(ReviewRepository.getFull(saved.id, restored.db)!.content).toBe(saved.content)
    expect(inspectM03ReviewCycles(restored.db)).toEqual({ structureOk: true, unprovable: [] })
  })

  it('跑完没来得及保存，重开后能接着存；正文或上一轮确认清单变了就报来源已变，不落库', async () => {
    const original = ownerFor(projectRoot, 'epoch-1'), cycleId = await mergedBook(original.owner, original.db)
    const pending = await runFollowUp(original.owner, cycleId, revised, fixedReply)
    original.owner.suspendForProjectClose()
    const { owner, db } = ownerFor(projectRoot, 'epoch-2')
    const before = effects(db)
    const change = (sql: string) => { const undo = db.prepare('SELECT id,body FROM contents').all() as { id: number; body: string }[]; db.exec(sql)
      return () => { for (const row of undo) db.prepare('UPDATE contents SET body=? WHERE id=?').run(row.body, row.id) } }
    const handle = { ...pending.commit.handle }
    for (const sql of ["UPDATE contents SET body=body||'又起雾了。' WHERE id=(SELECT content_id FROM drafts WHERE id=1)",
      "UPDATE contents SET body=replace(body,'作者确认','改过的确认') WHERE id=(SELECT content_id FROM reviews WHERE id=(SELECT confirmation_review_id FROM review_cycles LIMIT 1))"]) {
      const undo = change(sql)
      expect(owner.readReviewRevisionRecovery(handle)).toMatchObject({ sourceStatus: 'conflict', canResume: false })
      undo()
    }
    const recovery = owner.readReviewRevisionRecovery(handle)
    expect(recovery).toMatchObject({ sourceStatus: 'current', canResume: true, context: pending.prepared.context })
    expect(effects(db)).toBe(before)
    const resumed = await owner.resume(handle), contextId = owner.readReviewRevisionRecovery(resumed.handle).contextId!
    expect(JSON.parse(owner.commitReview({ ...pending.commit, handle: resumed.handle, contextId }).content).followUp).toEqual({ cycleId, changes: 1 })
  })

  it('合并后又手改过：照样能复查，手改的也算改动', async () => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1'), cycleId = await mergedBook(owner, db), edited = `${revised}又起雾了。`
    db.prepare('UPDATE contents SET body=? WHERE id=(SELECT content_id FROM drafts WHERE id=1)').run(edited)
    expect(prepareFollowUp(owner, cycleId, edited).context.followUp!.changes.map(change => change.after).join('')).toContain('又起雾了。')
  })

  it('准备之后这次合并不再有效：不开始，说明不能复查', async () => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1'), prepared = prepareFollowUp(owner, await mergedBook(owner, db), revised)
    db.exec("UPDATE revisions SET status='discarded'")
    expect(() => owner.begin(selection(prepared, 'stale'))).toThrow('GENERATION_REVIEW_FOLLOW_UP_UNAVAILABLE')
  })

  it('合并没有改动正文、没合并、循环不存在：都不开始，不调用模型', async () => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1'), cycleId = await mergedBook(owner, db, source)
    const runs = db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()
    expect(() => prepareFollowUp(owner, cycleId, source)).toThrow('GENERATION_REVIEW_FOLLOW_UP_UNCHANGED')
    expect(() => prepareFollowUp(owner, 'cycle:missing', source)).toThrow('GENERATION_REVIEW_FOLLOW_UP_UNAVAILABLE')
    outputs = [reportQuoting('门闩上的裂纹仍在')]
    await reviewAndConfirm(owner, db, { ...unrevised, status: 'revised' }, 'unmerged')
    expect(() => prepareFollowUp(owner, latestCycle(db), source)).toThrow('GENERATION_REVIEW_FOLLOW_UP_UNAVAILABLE')
    expect(db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()).toBe(Number(runs) + 1)
  })

  it('整份回包不合格：不保存，库里不多出审稿和循环', async () => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1'), cycleId = await mergedBook(owner, db)
    const pending = await runFollowUp(owner, cycleId, revised, report)
    const rows = () => db.prepare('SELECT (SELECT COUNT(*) FROM reviews),(SELECT COUNT(*) FROM review_cycles)').raw().get()
    const before = rows()
    expect(() => owner.commitReview(pending.commit)).toThrow()
    expect(rows()).toEqual(before)
  })

  it.each([['问过的意见改了级别', { asked: [{ item: 0, kind: 'applied', category: '本章目标', severity: 'warning', description: '门闩', goalId: 'ch1:keyEvents:1' }] }],
    ['多出不认识的字段', { extra: 1 }]])('证明里的复查范围被改过（%s）：这条循环验不过', async (_name, patch) => {
    const { owner, db } = ownerFor(projectRoot, 'epoch-1'), cycleId = await mergedBook(owner, db)
    const { commit } = await runFollowUp(owner, cycleId, revised, fixedReply)
    owner.commitReview(commit)
    const binding = JSON.parse(db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(commit.handle.runId) as string)
    const context = binding.sourceManifest.reviewRevisionContext
    Object.assign(context.followUp, patch)
    const text = JSON.stringify(context)
    Object.assign(binding.sourceManifest, { reviewRevisionContextHash: textHash(text), authorInputs: [{ id: 'review-revision-context', text }] })
    db.prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=?').run(JSON.stringify(binding), commit.handle.runId)
    db.prepare("UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.reviewRevisionEffect.contextHash',?) WHERE run_id=?").run(textHash(text), commit.handle.runId)
    expect(inspectM03ReviewCycles(db).unprovable).toHaveLength(1)
  })
})
