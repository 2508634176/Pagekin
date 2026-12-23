import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initializeLegacyBaselineSchema } from '../../migrations/baseline-schema'
import { getDesktopMigrationRegistry, CURRENT_DESKTOP_SCHEMA_VERSION } from '../../migrations/desktop-registry'
import { SqliteSchemaAdapter } from '../../migrations/sqlite-schema-adapter'
import { migrateSchema, verifySchema } from '../../migrations/runner'
import { createMainGenerationOwner } from '../main-generation-owner'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { ReviewRepository } from '../../repositories/review-repository'
import { RevisionRepository } from '../../repositories/revision-repository'
import { readRevisionSkippedNotes } from '../revision-skipped-notes'
import { ReviewCycleRepository } from '../../repositories/review-cycle-repository'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import { createHumanConfirmedReviewSnapshot, renderHumanConfirmedReviewBrief, serializeHumanConfirmedReviewSnapshot } from '../../../src/shared/human-confirmed-review'
import { getProjectDb } from '../../database'
import { admitGenerationLedger } from '../../repositories/generation-ledger-admission'
import { textHash } from '../../repositories/generation-run-repository'
import { generationOutputContract, type BeginGenerationRequest } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { GenerationRunServiceDependencies } from '../generation-run-service'
import type { PrepareReviewRevisionRequest } from '../../../src/shared/review-revision-generation'
import { verifyM03ReviewCycle } from '../../migrations/m03-review-cycle'
import { countDraftUnits } from '../../../src/shared/draft-units'
import { selectFrozenReviewRevisionMaterials } from '../../../src/services/workflows/commands/review-revision-materials'
import { RefineDraftCommand } from '../../../src/services/workflows/commands/refine-draft.command'
import { RefineFromReviewCommand } from '../../../src/services/workflows/commands/refine-from-review.command'
import { ReviewChapterCommand } from '../../../src/services/workflows/commands/review-chapter.command'
import { displayedErrorMessage, errorCodeOf } from '../../../src/i18n/app-errors'
import { reviewCanResume } from '../../../src/shared/recovery-actions'
import { useProjectStore } from '../../../src/stores/project-store'
import { useEditorStore } from '../../../src/stores/editor-store'
import type { WorkflowContext } from '../../../src/stores/workflow-store'
import * as reviewRevisionMaterials from '../../../src/shared/review-revision-generation'
import { buildRecoveryEntries, EMPTY_RECOVERY_SOURCES, type ReviewEntry } from '../../../src/components/run/run-recovery'
import { buildReviewCycleRecheckReport } from '../../../src/shared/review-cycle'
import rewrites from '../../../src/shared/__tests__/fixtures/revision-final-start.json'
import { shown } from '../../../src/i18n/__tests__/shown-locale'

vi.mock('../../database', () => ({ getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn(() => null) }))
let legacyApp = false
vi.mock('../review-revision-context', async importOriginal => {
  const actual = await importOriginal<typeof import('../review-revision-context')>()
  return { ...actual, captureReviewRevisionContext: (...args: Parameters<typeof actual.captureReviewRevisionContext>) => {
    const captured = actual.captureReviewRevisionContext(...args)
    if (!legacyApp) return captured
    const { recheck } = captured.materials
    const materials = recheck ? { ...captured.materials, recheck: { ...recheck, version: 1 as const } } : captured.materials
    return { frozen: { version: 1 as const, ...materials }, materials }
  } }
})
let legacyThreadCoverage = false
vi.mock('../../../src/shared/chapter-goal-review', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/shared/chapter-goal-review')>()
  return { ...actual, withChapterThreadGoals: (...args: Parameters<typeof actual.withChapterThreadGoals>) => {
    const goals = actual.withChapterThreadGoals(...args)
    return legacyThreadCoverage ? { ...goals, coverage: args[0].coverage } : goals
  } }
})
const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanup: (() => void)[] = []
afterEach(() => { legacyApp = false; legacyThreadCoverage = false; for (const dispose of cleanup.splice(0)) dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useProjectStore.setState({ currentProject: null }) })
const prose = '林岚走进北塔，灯火照亮了石阶。'.repeat(20)
const revisedProse = prose.replace('灯火', '月光')
const report = JSON.stringify({ summary: '检查完成', items: [{ category: '表达', severity: 'warning', description: '补充动作细节', quote: '林岚走进北塔' }] })
const materialDecision = (prompt: string): NonNullable<BeginGenerationRequest['materialDecision']> => ({
  version: 1, verdict: 'admitted', promptHash: textHash(prompt),
  capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: 0 },
  coverage: { required: 0, included: 0, complete: true }, included: [], omitted: [],
})
function fixture(dispatch?: GenerationRunServiceDependencies['dispatch'] | 'provider') {
  const base = path.resolve('.runtime/.cache/novel-quality-modernization/review-revision-tests')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'owner-'))
  let db = new Database(path.join(root, 'project.db'))
  vi.mocked(getProjectDb).mockReturnValue(db)
  db.transaction(() => initializeLegacyBaselineSchema(db))()
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.exec("INSERT INTO project_core(id,project_name,words_per_chapter) VALUES('main','合成审稿',100); INSERT INTO blueprints(chapter_number,title) VALUES(1,'北塔');")
  db.prepare('INSERT INTO contents(id,body) VALUES(1,?)').run(prose)
  db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(1,1,1,'draft',1,280)")
  const model: ModelProfile = { id: 'synthetic', name: '合成模型', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1', apiKey: 'synthetic-key', baseUrl: 'https://api.openai.com/v1', temperature: 0.7, maxTokens: 2048, purposes: ['generation'], capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: true, usage: true } }
  let removed = false
  const loadModel = (id: string) => id === model.id ? removed ? null : model : id === 'revision-model'
    ? { ...model, id, modelName: 'gpt-4.1-mini', maxTokens: 1024 } : null
  const spy = vi.fn<GenerationRunServiceDependencies['dispatch']>(typeof dispatch === 'function' ? dispatch : (async (_request, options) => { options.onVisible({ kind: 'delta', text: report }); return { finishReason: 'stop', usage: null } }))
  const deps = { db, projectStorageRoot: root, globalDataRoot: root, readBuiltinPrompt: () => '冻结的合成提示词' }
  const live: { listener?: (payload: unknown) => void } = {}
  const makeOwner = (epoch: string) => createMainGenerationOwner({ database: db, projectId: 'project', epoch, assertCurrent: () => {}, leases: new ModelExecutionLeaseRegistry({ loadModel }), loadModel, ...(dispatch === 'provider' ? {} : { dispatch: spy }), onSnapshot: snapshot => live.listener?.(snapshot),
    buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(deps, { ...selection, projectId: 'project', epoch, modelReceipt, policy, outputContract: generationOutputContract(selection) }).binding,
    rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(deps, previous, epoch, modelReceipt, readMainGenerationPolicy(previous.sourceManifest.policy)).binding })
  const owner = makeOwner('epoch-1')
  cleanup.push(() => { owner.suspendForProjectClose(); db.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const prepare = (operation: PrepareReviewRevisionRequest['operation'] = 'review-chapter') => owner.prepareReviewRevision({ operation, draftId: 1, expectedDraft: { chapterNumber: 1, version: 1, status: 'draft', contentHash: textHash(db.prepare('SELECT body FROM contents WHERE id=1').pluck().get() as string) }, authorInputs: [], uiLocale: 'zh-CN' })
  const selection = (prepared: ReturnType<typeof prepare>): BeginGenerationRequest => ({ operation: prepared.context.operation, uiActionNonce: 'action', modelId: model.id, chapterNumber: 1, selectedDraftIds: [1], selectedFinalizedDraftIds: [], promptKeys: [prepared.context.operation === 'review-chapter' ? 'consistency_check' : prepared.context.operation === 'refine-draft' ? 'refine_chapter' : 'refine_from_review'], skillStages: [prepared.context.operation === 'review-chapter' ? 'review' : 'refinement'], output: prepared.context.operation === 'refine-draft' ? 'visible-text' : 'structured-data', reviewRevisionContextId: prepared.contextId, authorInputs: [{ id: 'review-revision-context', text: JSON.stringify(prepared.context) }], ...(prepared.parentRootActionId ? { parentRootActionId: prepared.parentRootActionId } : {}) })
  const run = async (operation: PrepareReviewRevisionRequest['operation'] = 'review-chapter') => {
    const prepared = prepare(operation), begin = selection(prepared), view = owner.begin(begin)
    const prompt = '检查冻结正文'
    owner.bindMaterialDecision(view.handle, materialDecision(prompt))
    const result = await owner.execute({ handle: view.handle, invocationNonce: 'request', task: { purpose: operation, output: begin.output, messages: [{ role: 'user', content: prompt }] } })
    const artifact = result.run.artifacts.at(-1)!
    return { contextId: prepared.contextId, handle: view.handle, artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } }
  }
  const reopenStorage = () => { db.close(); db = new Database(path.join(root, 'project.db')); admitGenerationLedger(db); deps.db = db; vi.mocked(getProjectDb).mockReturnValue(db); return makeOwner('epoch-2') }
  return { get db() { return db }, owner, live, makeOwner, reopenStorage, prepare, selection, run, spy, deps, removeModel: () => { removed = true } }
}
describe('review and revision generation through the actual owner and SQLite', () => {
  it.each(['review-chapter', 'refine-draft'] as const)('运行侧页的可恢复列表把中断的 %s 列为审修，不当作单章候选', async operation => {
    const f = fixture(operation === 'review-chapter' ? undefined : async (_request, options) => {
      options.onVisible({ kind: 'delta', text: revisedProse }); return { finishReason: 'stop', usage: null }
    })
    const request = await f.run(operation)
    const list = f.owner.listRecovery()
    expect(list.reviews.map(item => [item.view.handle.runId, item.recovery.context.operation])).toContainEqual([request.handle.runId, operation])
    expect(list).toMatchObject({ drafts: [], planning: [], editors: [], partial: false })
  })
  it.each(['review-chapter', 'refine-draft'] as const)('%s 保存后不再列为可恢复，正式结果照常读得到（#686）', async operation => {
    const f = fixture(operation === 'review-chapter' ? undefined : async (_request, options) => {
      options.onVisible({ kind: 'delta', text: revisedProse }); return { finishReason: 'stop', usage: null }
    })
    const request = await f.run(operation)
    expect(f.owner.listRecovery().reviews.map(item => item.view.handle.runId)).toEqual([request.handle.runId])
    const saved = operation === 'review-chapter' ? f.owner.commitReview(request) : f.owner.commitRevision({ contextId: request.contextId, handle: request.handle,
      expectedCompositionHash: f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(revisedProse), 'visible-append-v1').textHash })
    expect(f.owner.listRecovery()).toMatchObject({ reviews: [], partial: false })
    expect(f.owner.readReviewRevisionRecovery(request.handle).saved).toEqual(saved)
  })
  it.each(['review-chapter', 'refine-draft'] as const)('升级前开跑的只配线索 %s（覆盖记为未配置），升级后读恢复信息仍能续跑', async operation => {
    const f = fixture(operation === 'review-chapter' ? undefined : async (_request, options) => {
      options.onVisible({ kind: 'delta', text: revisedProse }); return { finishReason: 'stop', usage: null }
    })
    const chapterInfo = { chapterNumber: 1, title: '北塔', threadTasks: [{ planId: 4, title: '青铜钥匙', authorIntent: '交代钥匙来历。', schedule: { kind: 'due' } }] }
    f.db.prepare('INSERT INTO generation_roots(root_action_id,idempotency_key,action_json,budget_json) VALUES(?,?,?,?)').run('写稿根', '写稿幂等', '{}', '{}')
    f.db.prepare('INSERT INTO generation_runs(run_id,root_action_id,binding_json,status,created_at_ms,open_key) VALUES(?,?,?,?,?,?)')
      .run('写稿运行', '写稿根', JSON.stringify({ projectId: 'project', epoch: '租约', sourceManifest: { operation: 'chapter-draft',
        authorInputs: [{ id: 'draft:chapter-info', text: JSON.stringify(chapterInfo) }, { id: 'draft:target-units', text: '900' }] } }), 'completed', 1, '写稿开启')
    f.db.prepare('INSERT INTO generation_attempts(attempt_id,reservation_id,run_id,root_action_id,attempt_json,usage_receipt_json,invocation_nonce) VALUES(?,?,?,?,?,?,?)')
      .run('写稿请求', '写稿预留', '写稿运行', '写稿根', '{}',
        JSON.stringify({ purpose: 'chapter-draft', draftCommit: { success: true, id: 1, version: 1, content: prose, contentHash: textHash(prose), chapterNumber: 1 } }), '写稿随机')
    legacyThreadCoverage = true
    const request = await f.run(operation)
    expect(f.owner.readReviewRevisionRecovery(request.handle).materials?.frozenGoals).toMatchObject({ coverage: 'not_configured', items: [{ id: 'ch1:thread:4' }] })
    legacyThreadCoverage = false
    expect(f.prepare(operation).context.frozenGoals.coverage).toBe('complete')
    expect(f.owner.readReviewRevisionRecovery(request.handle)).toMatchObject({ sourceStatus: 'current', canResume: true })
    f.owner.suspendForProjectClose()
    const reopened = f.reopenStorage()
    try {
      const resumed = await reopened.resume(request.handle)
      const recovery = reopened.readReviewRevisionRecovery(resumed.handle)
      expect(recovery).toMatchObject({ sourceStatus: 'current', canResume: true })
      const saved = operation === 'review-chapter'
        ? reopened.commitReview({ contextId: recovery.contextId!, handle: resumed.handle, artifact: request.artifact })
        : reopened.commitRevision({ contextId: recovery.contextId!, handle: resumed.handle,
          expectedCompositionHash: reopened.composeVisible(resumed.handle, [request.artifact.artifactId], textHash(revisedProse), 'visible-append-v1').textHash })
      expect(reopened.readReviewRevisionRecovery(resumed.handle).saved).toEqual(saved)
    } finally { reopened.suspendForProjectClose() }
  })
  it.each([
    ['上下文哈希', '$.sourceManifest.reviewRevisionContextHash', textHash('别的上下文')],
    ['作者输入副本', '$.sourceManifest.authorInputs[0].text', '{}'],
    ['操作', '$.sourceManifest.operation', 'refine-draft'],
  ])('冻结证明的%s对不上：审修恢复稿读不出，报证明无效（#702 PR 1a）', async (_label, field, value) => {
    const f = fixture()
    const request = await f.run()
    expect(f.owner.readReviewRevisionRecovery(request.handle).canResume).toBe(true)
    f.db.prepare('UPDATE generation_runs SET binding_json=json_set(binding_json,?,?) WHERE run_id=?').run(field, value, request.handle.runId)

    expect(() => f.owner.readReviewRevisionRecovery(request.handle)).toThrow('GENERATION_REVIEW_CONTEXT_UNPROVEN')
  })
  it('没保存、不能续跑、也没写出任何字的审修不列；写出过字的仍列出供复制（#686）', async () => {
    const f = fixture()
    const empty = f.owner.begin({ ...f.selection(f.prepare()), uiActionNonce: 'empty' })
    f.owner.cancel(empty.handle)
    const written = await f.run()
    f.owner.cancel(written.handle)
    expect(f.owner.readReviewRevisionRecovery(empty.handle).saved).toBeUndefined()
    expect(f.owner.listRecovery().reviews.map(item => item.view.handle.runId)).toEqual([written.handle.runId])
  })
  it.each([
    'Here is the truth: I never left the island. Everyone who said otherwise was lying.',
    '以下是我从父亲遗物中找到的最后一份内容。它改变了我们所有人的命运。',
  ].flatMap(opening => ['commit', 'recovery'].map(path => ({ opening, path }))))(
    'accepts narrative prose unchanged on $path: $opening', async ({ opening, path }) => {
      const content = `${opening}\n\n${revisedProse}`
      const f = fixture(async (_request, options) => {
        options.onVisible({ kind: 'delta', text: content }); return { finishReason: 'stop', usage: null }
      })
      const request = await f.run('refine-draft')
      const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(content), 'visible-append-v1')
      if (path === 'commit') {
        const saved = f.owner.commitRevision({ contextId: request.contextId, handle: request.handle,
          expectedCompositionHash: composition.textHash })
        expect(RevisionRepository.getFull(saved.id, f.db)?.content).toBe(content)
        return
      }
      f.owner.suspendForProjectClose()
      const reopened = f.reopenStorage()
      try {
        const resumed = await reopened.resume(request.handle)
        const recovery = reopened.readReviewRevisionRecovery(resumed.handle)
        expect(recovery).toMatchObject({ canResume: true, sourceStatus: 'current', lastCompositionFinishReason: 'stop' })
        const saved = reopened.commitRevision({ contextId: recovery.contextId!, handle: resumed.handle,
          expectedCompositionHash: composition.textHash })
        expect(saved.content).toBe(content)
        expect(RevisionRepository.getFull(saved.id, f.db)?.content).toBe(content)
        expect(reopened.readReviewRevisionRecovery(resumed.handle).saved?.content).toBe(content)
        expect(f.spy).toHaveBeenCalledTimes(1)
      } finally { reopened.suspendForProjectClose() }
    },
  )

  it.each(['以下是修订后的完整正文：', '以下是修订后的完整章节正文：', 'Here is the revised chapter:'])(
    'rejects explicit output introductions on commit and recovery: %s', async opening => {
      const content = `${opening}\n\n${revisedProse}`
      const f = fixture(async (_request, options) => {
        options.onVisible({ kind: 'delta', text: content }); return { finishReason: 'stop', usage: null }
      })
      const request = await f.run('refine-draft')
      const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(content), 'visible-append-v1')
      expect(() => f.owner.commitRevision({ contextId: request.contextId, handle: request.handle,
        expectedCompositionHash: composition.textHash })).toThrow('首段元话术')
      expect(f.owner.readReviewRevisionRecovery(request.handle).canResume).toBe(false)
      expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
      expect(f.owner.read(request.handle).candidates?.[0]?.text).toBe(content)
    },
  )

  it.each([1, 2, 3] as const)('reopens long saved reports with report version %i and refuses a changed version', async version => {
    const output = { summary: '🌙'.repeat(121) + '保留结论', items: [{ category: '表达', severity: 'pass',
      description: '已经核对的原文。'.repeat(30) + '但这只是猜测，不应修改。', quote: prose }],
      goalReviews: [{ id: 'ch1:keyEvents:1', status: 'completed', description: '进入北塔。', evidence: [{ quote: prose }, { quote: '正文没有的话' }] }] }
    const f = fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: JSON.stringify(output) }); return { finishReason: 'stop', usage: null }
    })
    f.db.prepare('UPDATE blueprints SET key_events=? WHERE chapter_number=1').run('林岚走进北塔')
    const request = await f.run(), saved = f.owner.commitReview(request)
    const parsed = JSON.parse(saved.content)
    expect(parsed.summary).toBe(output.summary)
    expect(parsed.items[0]).toEqual(output.items[0])
    expect(parsed.goalReview.items[0].status).toBe('completed')
    const row = f.db.prepare('SELECT attempt_id,usage_receipt_json FROM generation_attempts').get() as {
      attempt_id: string; usage_receipt_json: string }
    const usage = JSON.parse(row.usage_receipt_json)
    expect(usage.reviewRevisionEffect.reportVersion).toBe(3)
    let expected = saved
    if (version !== 3) {
      const legacy = JSON.parse(saved.content)
      const unproven = '该目标缺少有效的逐项判断或正文证据，请人工核实。'
      legacy.summary = '审稿包含待核实项目，不能视为全部通过。'
      legacy.goalReview.coverage = 'unknown'
      legacy.goalReview.items[0] = { ...legacy.goalReview.items[0], status: 'unknown', description: unproven, evidence: [] }
      legacy.items = [legacy.items[0], { category: '本章目标', goalId: 'ch1:keyEvents:1', severity: 'unknown', description: `林岚走进北塔\n${unproven}` },
        { category: '本章目标', severity: 'unknown', description: '本章目标来源或逐项核对不完整，请人工核实。' }]
      if (version === 1) {
        legacy.items[0].description = Array.from(output.items[0]!.description).slice(0, 200).join('')
        legacy.items[0].quote = Array.from(prose).slice(0, 160).join('')
      }
      const content = JSON.stringify(legacy, null, 2), contentHash = textHash(content)
      if (version === 1) delete usage.reviewRevisionEffect.reportVersion
      else usage.reviewRevisionEffect.reportVersion = version
      usage.reviewRevisionEffect.contentHash = contentHash
      f.db.prepare('UPDATE contents SET body=? WHERE id=(SELECT content_id FROM reviews WHERE id=?)').run(content, saved.id)
      f.db.prepare('UPDATE review_cycles SET review_content_hash=? WHERE review_id=?').run(contentHash, saved.id)
      f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify(usage), row.attempt_id)
      expected = { ...saved, content, contentHash }
    }
    f.owner.suspendForProjectClose()
    const reopened = f.reopenStorage()
    try {
      expect(reopened.readReviewRevisionRecovery(request.handle).saved).toEqual(expected)
      expect(reopened.commitReview(request)).toEqual(expected)
      expect(verifyM03ReviewCycle(f.db)).toBe(true)
      expect(f.spy).toHaveBeenCalledTimes(1)
      for (const changedVersion of [version === 1 ? 2 : undefined, version === 3 ? 2 : 3, 4]) {
        const changed = structuredClone(usage)
        if (changedVersion === undefined) delete changed.reviewRevisionEffect.reportVersion
        else changed.reviewRevisionEffect.reportVersion = changedVersion
        f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify(changed), row.attempt_id)
        expect(() => reopened.readReviewRevisionRecovery(request.handle)).toThrow('GENERATION_REVIEW_RECEIPT_INVALID')
        expect(verifyM03ReviewCycle(f.db)).toBe(false)
      }
    } finally { reopened.suspendForProjectClose() }
  })

  describe('引自上一章的意见', () => {
    const previous = '钟停了。“你怕不怕？”她问。'
    const stray = { category: '时间', severity: 'error', description: '和开头的时间对不上。', quote: '"你怕不怕？"她问。' }
    const own = { category: '表达', severity: 'warning', description: '补充动作细节', quote: '林岚走进北塔' }
    async function reviewed(origin: 'finalized' | 'candidate') {
      const f = fixture(async (_request, options) => {
        options.onVisible({ kind: 'delta', text: JSON.stringify({ summary: '有两处问题。', items: [own, stray] }) }); return { finishReason: 'stop', usage: null }
      })
      f.db.exec("UPDATE blueprints SET chapter_number=2 WHERE chapter_number=1; UPDATE drafts_all SET chapter_number=2 WHERE id=1")
      f.db.prepare('INSERT INTO contents(id,body) VALUES(2,?)').run(previous)
      f.db.prepare("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(2,1,1,?,2,10)").run(origin === 'finalized' ? 'finalized' : 'draft')
      if (origin === 'candidate') f.db.prepare('UPDATE drafts_all SET source_dependencies=? WHERE id=1')
        .run(JSON.stringify([{ kind: 'candidate', draftId: 2, contentHash: textHash(previous) }]))
      const prepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
        expectedDraft: { chapterNumber: 2, version: 1, status: 'draft', contentHash: textHash(prose) }, authorInputs: [], uiLocale: 'zh-CN' })
      const view = f.owner.begin({ ...f.selection(prepared), chapterNumber: 2 })
      f.owner.bindMaterialDecision(view.handle, materialDecision('检查冻结正文'))
      const result = await f.owner.execute({ handle: view.handle, invocationNonce: 'request', task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '检查冻结正文' }] } })
      const artifact = result.run.artifacts.at(-1)!
      return { f, handle: view.handle, request: { contextId: prepared.contextId, handle: view.handle,
        artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } } }
    }

    it.each(['finalized', 'candidate'] as const)('保存时不算问题也不进待处理清单，原句和来源章留着：上一章是 %s', async origin => {
      const { f, request } = await reviewed(origin)
      const saved = f.owner.commitReview(request)
      expect(JSON.parse(saved.content).items.slice(0, 2)).toEqual([own, { ...stray, severity: 'pass', sourceChapter: 1 }])
      expect(f.db.prepare('SELECT problem_text FROM review_findings').pluck().all()).not.toContain(stray.description)
      expect(f.db.prepare('SELECT problem_text FROM review_findings').pluck().all()).toContain(own.description)
      expect(verifyM03ReviewCycle(f.db)).toBe(true)
    })

    it('中断后续跑再保存，也照样认出来', async () => {
      const { f, request } = await reviewed('finalized')
      f.owner.suspendForProjectClose()
      const reopened = f.reopenStorage()
      try {
        const resumed = await reopened.resume(request.handle)
        const saved = reopened.commitReview({ contextId: reopened.readReviewRevisionRecovery(resumed.handle).contextId!, handle: resumed.handle, artifact: request.artifact })
        expect(JSON.parse(saved.content).items[1]).toMatchObject({ severity: 'pass', sourceChapter: 1 })
      } finally { reopened.suspendForProjectClose() }
    })

    it('上一章后来改了，已存的报告照旧读得出；收据里的记录被改就不认', async () => {
      const { f, request } = await reviewed('finalized')
      const saved = f.owner.commitReview(request)
      f.db.prepare('UPDATE contents SET body=? WHERE id=2').run('上一章整章重写了。')
      expect(f.owner.readReviewRevisionRecovery(request.handle).saved).toEqual(saved)
      const row = f.db.prepare('SELECT attempt_id,usage_receipt_json FROM generation_attempts').get() as { attempt_id: string; usage_receipt_json: string }
      for (const change of [undefined, [], [0], [0, 1], [1, 1], ['1'], 1]) {
        const usage = JSON.parse(row.usage_receipt_json)
        usage.reviewRevisionEffect.previousChapterItems = change
        f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify(usage), row.attempt_id)
        expect(() => f.owner.readReviewRevisionRecovery(request.handle)).toThrow('GENERATION_REVIEW_RECEIPT_INVALID')
        expect(verifyM03ReviewCycle(f.db)).toBe(false)
      }
    })
  })

  it('explicitly refuses recovery of the old combined blueprint material hash while retaining its artifact', async () => {
    const current = reviewRevisionMaterials.reviewRevisionAuthorMaterial
    const legacy = vi.spyOn(reviewRevisionMaterials, 'reviewRevisionAuthorMaterial').mockImplementation(context => current(context).replace([
      '【本章作者指导｜约束】', JSON.stringify(context.blueprints.filter(item => item.chapterNumber === context.source.chapterNumber), null, 2),
      '【后续蓝图/计划｜非既定历史】', JSON.stringify(context.blueprints.filter(item => item.chapterNumber !== context.source.chapterNumber), null, 2),
    ].join('\n\n'), ['【当前及未来蓝图/计划｜非既定历史】', JSON.stringify(context.blueprints, null, 2)].join('\n\n')))
    const f = fixture(), prepared = f.prepare(), selection = f.selection(prepared)
    const view = f.owner.begin(selection)
    const admission = await selectFrozenReviewRevisionMaterials(prepared.materials, { projectId: 'project', epoch: 'epoch-1' }, f.owner.readContext(view.handle).materialAdmission!, 0)
    const prompt = admission.admitted.map(item => item.text).join('\n\n')
    expect(prompt).toContain('【当前及未来蓝图/计划｜非既定历史】')
    f.owner.bindMaterialDecision(view.handle, { ...admission.decision, promptHash: textHash(prompt) })
    await f.owner.execute({ handle: view.handle, invocationNonce: 'old-material', task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: prompt }] } })
    const artifact = f.owner.read(view.handle).artifacts[0]!
    legacy.mockRestore()
    f.owner.suspendForProjectClose()
    const reopened = f.reopenStorage()
    expect(reopened.readReviewRevisionRecovery(view.handle)).toMatchObject({ sourceStatus: 'conflict', canResume: false })
    await expect(reopened.resume(view.handle)).rejects.toThrow('GENERATION_MATERIAL_DECISION_INVALID')
    expect(reopened.read(view.handle).candidates?.[0]?.text).toBe(artifact.text)
    expect(f.spy).toHaveBeenCalledTimes(1)
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(0)
  })
  it.each(['revision-model', 'synthetic', undefined])('uses the selected revision model %s through the real command and retains it on recovery', async selectedModelId => {
    let invocation = 0
    const f = fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: ++invocation === 1 ? report : JSON.stringify({ edits: [{ p: 1, op: 'replace', text: revisedProse, for: [1] }] }) })
      return { finishReason: 'stop', usage: { promptTokens: 60, completionTokens: 40, totalTokens: 100,
        reasoningTokens: 0, accounting: 'included-in-completion', totalIncludesReasoning: true, trusted: true } }
    })
    const original = await f.run(), saved = f.owner.commitReview(original)
    const content = serializeHumanConfirmedReviewSnapshot(createHumanConfirmedReviewSnapshot({ sourceReviewId: saved.id,
      sourceDraft: saved.source, summary: '确认修稿', authorGuidance: '保留原文', items: [{ category: '表达',
        severity: 'warning', description: '补充动作细节', decision: 'apply', origin: 'ai' }] })!)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: saved.source }, f.db)
    const projectPath = f.deps.projectStorageRoot
    const projectSession = { projectId: 'project', projectPath, leaseId: 'epoch-1' }
    useProjectStore.setState({ currentProject: { id: 'project', path: projectPath, name: '合成', sessionLease: 'epoch-1' } as never })
    useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
    let failSave = true
    let failDispatch = true
    const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
      const input = args[0]
      switch (channel) {
        case 'review-revision:prepare': return f.owner.prepareReviewRevision(input as PrepareReviewRevisionRequest)
        case 'review-revision:read-recovery': return f.owner.readReviewRevisionRecovery((input as { handle: typeof original.handle }).handle)
        case 'review-revision:commit-revision':
          if (failSave) { failSave = false; throw new Error('SYNTHETIC_SAVE_ACK_FAILURE') }
          return f.owner.commitRevision(input as Parameters<typeof f.owner.commitRevision>[0])
        case 'generation:begin': return f.owner.begin(input as BeginGenerationRequest)
        case 'generation:read': return f.owner.read(input as typeof original.handle)
        case 'generation:read-context': return f.owner.readContext((input as { handle: typeof original.handle }).handle)
        case 'generation:resume': return f.owner.resume(input as typeof original.handle)
        case 'generation:execute':
          if (failDispatch) { failDispatch = false; throw new Error('SYNTHETIC_BEFORE_DISPATCH') }
          return f.owner.execute(input as Parameters<typeof f.owner.execute>[0])
        case 'generation:bind-material-decision': {
          const request = input as { handle: typeof original.handle; materialDecision: Parameters<typeof f.owner.bindMaterialDecision>[1] }
          return f.owner.bindMaterialDecision(request.handle, request.materialDecision)
        }
        case 'generation:read-visible-composition': return f.owner.readVisibleComposition(input as typeof original.handle)
        case 'generation:compose-visible': return f.owner.composeVisible(input as typeof original.handle, args[1] as string[], args[2] as string)
        case 'prompt:load-global': return { templates: [], diagnostics: [] }
        case 'fs:check-exists': return false
        default: throw new Error(`Unexpected test IPC: ${channel}`)
      }
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke, on: () => () => {} } })
    const context: WorkflowContext = { runId: 'selected-revision', projectPath, projectSession,
      generationModelId: selectedModelId, writingLanguage: 'zh-CN', uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), writingSkills: {}, data: {}, cancelled: false }
    const callbacks = { log: vi.fn(), appendText: vi.fn(), replaceText: vi.fn(), setProgress: vi.fn() }
    const command = new RefineFromReviewCommand({ draftPath: 'ai-novel://draft/1', draftContent: prose,
      chapterNumber: 1, sourceDraft: { ...saved.source, contentRevision: 1 }, reviewSourceId: confirmation.id,
      confirmedReviewContent: content, userRefinePrompt: '' })
    const expectedModel = selectedModelId ?? 'synthetic'
    await expect(command.execute({ context, callbacks, step: {} })).rejects.toThrow('SYNTHETIC_BEFORE_DISPATCH')
    const handle = context.mainGenerationRunHandle!
    expect(f.owner.readReviewRevisionRecovery(handle).modelId).toBe(expectedModel)
    context.generationModelId = expectedModel === 'synthetic' ? 'revision-model' : 'synthetic'
    await expect(command.execute({ context, callbacks, step: {} })).rejects.toThrow('SYNTHETIC_SAVE_ACK_FAILURE')
    expect(f.spy.mock.calls.map(([request]) => (request as { model: ModelProfile }).model.id)).toEqual(['synthetic', expectedModel])
    const revisionRequest = f.spy.mock.calls[1]![0] as { model: ModelProfile }
    expect(revisionRequest.model.maxTokens).toBe(expectedModel === 'revision-model' ? 1024 : 2048)
    expect(handle.rootActionId).toBe(original.handle.rootActionId)
    expect(f.owner.read(handle).ledger).toMatchObject({ physicalRequests: 2, tokenLiability: 200 })
    expect(f.owner.readReviewRevisionRecovery(handle).modelId).toBe(expectedModel)
    context.generationModelId = expectedModel === 'synthetic' ? 'revision-model' : 'synthetic'
    await expect(command.execute({ context, callbacks, step: {} })).resolves.toBe(revisedProse)
    expect(context.generationModelId).toBe(expectedModel)
    expect(f.spy).toHaveBeenCalledTimes(2)
    expect(f.owner.readReviewRevisionRecovery(handle).saved?.content).toBe(revisedProse)
    expect(f.db.prepare('SELECT review_source_id FROM revisions').pluck().get()).toBe(confirmation.id)
  })
  it('captures only the saved predecessor bound by the source draft and rejects changed predecessor bytes', () => {
    const f = fixture()
    f.db.exec('UPDATE drafts_all SET chapter_number=2 WHERE id=1')
    f.db.prepare('INSERT INTO contents(id,body) VALUES(2,?)').run('已选前驱：钥匙已经交出。')
    f.db.prepare('INSERT INTO contents(id,body) VALUES(3,?)').run('未选版本：钥匙仍在手中。')
    f.db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(2,1,1,'draft',2,10),(3,1,2,'draft',3,10)")
    f.db.prepare('UPDATE drafts_all SET source_dependencies=? WHERE id=1').run(JSON.stringify([{ kind: 'candidate', draftId: 2, contentHash: textHash('已选前驱：钥匙已经交出。') }]))
    const request: PrepareReviewRevisionRequest = { operation: 'review-chapter', draftId: 1,
      expectedDraft: { chapterNumber: 2, version: 1, status: 'draft', contentHash: textHash(prose) }, authorInputs: [], uiLocale: 'zh-CN' }
    const { materials } = f.owner.prepareReviewRevision(request)
    expect(materials.predecessor).toMatchObject({ draftId: 2, content: '已选前驱：钥匙已经交出。',
      identity: { sourceId: 'candidate:2', revision: 1, provenance: 'generated' } })
    expect(JSON.stringify(materials)).not.toContain('未选版本：钥匙仍在手中。')
    f.db.exec("UPDATE contents SET body='前驱已被改动' WHERE id=2")
    expect(() => f.owner.prepareReviewRevision(request)).toThrow('GENERATION_REVIEW_HISTORY_CHANGED')
  })
  it('前一章候选就地改稿并定稿后，三种审修准备均采用最新定稿（#1394）', async () => {
    const f = fixture()
    f.db.exec('UPDATE drafts_all SET chapter_number=2 WHERE id=1')
    f.db.prepare('INSERT INTO contents(id,body) VALUES(2,?)').run('第一章旧候选。')
    f.db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(2,1,1,'draft',2,8)")
    f.db.prepare('UPDATE drafts_all SET source_dependencies=? WHERE id=1')
      .run(JSON.stringify([{ kind: 'candidate', draftId: 2, contentHash: textHash('第一章旧候选。') }]))
    f.db.prepare('UPDATE contents SET body=? WHERE id=2').run('第一章定稿新正文。')
    FinalizationRepository.commit({ finalizationId: 'ch1-final-e2e', draftId: 2, chapterNumber: 1,
      chapterTitle: '北塔', content: '第一章定稿新正文。', contentHash: textHash('第一章定稿新正文。'),
      contentRevision: 1, targetFileName: '1.txt' })
    const expectedDraft = { chapterNumber: 2, version: 1, status: 'draft' as const, contentHash: textHash(prose) }
    const reviewPrepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1, expectedDraft, authorInputs: [], uiLocale: 'zh-CN' })
    expect(reviewPrepared.materials.history).toEqual([expect.objectContaining({ draftId: 2, chapterNumber: 1, content: '第一章定稿新正文。' })])
    expect(reviewPrepared.materials.predecessor).toBeUndefined()
    const refinePrepared = f.owner.prepareReviewRevision({ operation: 'refine-draft', draftId: 1, expectedDraft,
      authorInputs: [{ id: 'user-prompt', text: '润色节奏' }], uiLocale: 'zh-CN' })
    expect(refinePrepared.materials.history).toEqual([expect.objectContaining({ draftId: 2, chapterNumber: 1, content: '第一章定稿新正文。' })])
    expect(refinePrepared.materials.predecessor).toBeUndefined()
    const reviewView = f.owner.begin({ ...f.selection(reviewPrepared), chapterNumber: 2 })
    f.owner.bindMaterialDecision(reviewView.handle, materialDecision('检查冻结正文'))
    const executed = await f.owner.execute({ handle: reviewView.handle, invocationNonce: 'review-after-final',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '检查冻结正文' }] } })
    const artifact = executed.run.artifacts.at(-1)!
    const saved = f.owner.commitReview({ contextId: reviewPrepared.contextId, handle: reviewView.handle,
      artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } })
    const confirmedContent = serializeHumanConfirmedReviewSnapshot(createHumanConfirmedReviewSnapshot({
      sourceReviewId: saved.id, sourceDraft: saved.source, summary: '确认修改', authorGuidance: '',
      items: [{ category: '表达', severity: 'warning', description: '补充动作细节', decision: 'apply', origin: 'ai' }],
    })!)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content: confirmedContent, expectedSource: saved.source }, f.db)
    const fromReviewPrepared = f.owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1, expectedDraft,
      authorInputs: [], uiLocale: 'zh-CN', reviewSourceId: confirmation.id, confirmedReviewContent: confirmedContent })
    expect(fromReviewPrepared.materials.history).toEqual([expect.objectContaining({ draftId: 2, chapterNumber: 1, content: '第一章定稿新正文。' })])
    expect(fromReviewPrepared.materials.predecessor).toBeUndefined()
  })
  it('审修准备后、开跑前前一章改稿并定稿，仍在准入重捕时被拒绝（#1394）', () => {
    const f = fixture()
    f.db.exec('UPDATE drafts_all SET chapter_number=2 WHERE id=1')
    f.db.prepare('INSERT INTO contents(id,body) VALUES(2,?)').run('第一章旧候选。')
    f.db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(2,1,1,'draft',2,8)")
    f.db.prepare('UPDATE drafts_all SET source_dependencies=? WHERE id=1')
      .run(JSON.stringify([{ kind: 'candidate', draftId: 2, contentHash: textHash('第一章旧候选。') }]))
    const prepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: { chapterNumber: 2, version: 1, status: 'draft', contentHash: textHash(prose) }, authorInputs: [], uiLocale: 'zh-CN' })
    expect(prepared.materials.predecessor?.content).toBe('第一章旧候选。')
    f.db.prepare('UPDATE contents SET body=? WHERE id=2').run('第一章定稿新正文。')
    FinalizationRepository.commit({ finalizationId: 'ch1-final-midrun', draftId: 2, chapterNumber: 1,
      chapterTitle: '北塔', content: '第一章定稿新正文。', contentHash: textHash('第一章定稿新正文。'),
      contentRevision: 1, targetFileName: '1.txt' })
    expect(() => f.owner.begin({ ...f.selection(prepared), chapterNumber: 2 })).toThrow('GENERATION_REVIEW_CONTEXT_CHANGED')
  })
  it('审修开跑后、提交前前一章改稿并定稿，提交仍抛 GENERATION_REVIEW_CONTEXT_CHANGED 且不落库（#1394）', async () => {
    const f = fixture()
    f.db.exec('UPDATE drafts_all SET chapter_number=2 WHERE id=1')
    f.db.prepare('INSERT INTO contents(id,body) VALUES(2,?)').run('第一章旧候选。')
    f.db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(2,1,1,'draft',2,8)")
    f.db.prepare('UPDATE drafts_all SET source_dependencies=? WHERE id=1')
      .run(JSON.stringify([{ kind: 'candidate', draftId: 2, contentHash: textHash('第一章旧候选。') }]))
    const prepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: { chapterNumber: 2, version: 1, status: 'draft', contentHash: textHash(prose) }, authorInputs: [], uiLocale: 'zh-CN' })
    const view = f.owner.begin({ ...f.selection(prepared), chapterNumber: 2 })
    f.owner.bindMaterialDecision(view.handle, materialDecision('检查冻结正文'))
    const executed = await f.owner.execute({ handle: view.handle, invocationNonce: 'commit-after-final',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '检查冻结正文' }] } })
    const artifact = executed.run.artifacts.at(-1)!
    f.db.prepare('UPDATE contents SET body=? WHERE id=2').run('第一章定稿新正文。')
    FinalizationRepository.commit({ finalizationId: 'ch1-final-before-commit', draftId: 2, chapterNumber: 1,
      chapterTitle: '北塔', content: '第一章定稿新正文。', contentHash: textHash('第一章定稿新正文。'),
      contentRevision: 1, targetFileName: '1.txt' })
    expect(() => f.owner.commitReview({ contextId: prepared.contextId, handle: view.handle,
      artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } }))
      .toThrow('GENERATION_REVIEW_CONTEXT_CHANGED')
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(0)
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
  })
  it('admits the renderer author-material receipt through main and retains the frozen recovery context', async () => {
    const f = fixture(), prepared = f.prepare(), selection = f.selection(prepared)
    const view = f.owner.begin(selection)
    const frozenAdmission = f.owner.readContext(view.handle).materialAdmission!
    expect(frozenAdmission).toMatchObject({ kind: 'fresh', budget: { reservedOutputTokens: expect.any(Number) } })
    const admission = await selectFrozenReviewRevisionMaterials(prepared.materials, { projectId: 'project', epoch: 'epoch-1' }, frozenAdmission, 0)
    const prompt = admission.admitted.map(material => material.text).join('\n\n')
    f.owner.bindMaterialDecision(view.handle, { ...admission.decision, promptHash: textHash(prompt) })
    await f.owner.execute({ handle: view.handle, invocationNonce: 'materials', task: { purpose: 'review-chapter',
      output: 'structured-data', messages: [{ role: 'user', content: prompt }] } })
    expect(f.spy).toHaveBeenCalledTimes(1)
    expect(f.owner.readReviewRevisionRecovery(view.handle).context).toEqual(prepared.context)
  })
  it('requires main context and rejects forged context and hashes before dispatch', () => {
    const f = fixture(), selection = f.selection(f.prepare())
    expect(() => f.owner.begin({ ...selection, reviewRevisionContextId: undefined })).toThrow('GENERATION_REVIEW_CONTEXT_REQUIRED')
    expect(() => f.owner.begin({ ...selection, authorInputs: [{ id: 'review-revision-context', text: '{}' }] })).toThrow('GENERATION_REVIEW_CONTEXT_MISMATCH')
    expect(() => f.owner.begin({ ...selection, reviewRevisionContextHash: 'a'.repeat(64) } as BeginGenerationRequest)).toThrow()
    expect(f.spy).not.toHaveBeenCalled()
  })
  it.each([['bad-json', 'stop'], [report, 'length']] as const)('does not save an invalid or incomplete review (%s)', async (text, finishReason) => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text }); return { finishReason, usage: null } }), request = await f.run()
    expect(() => f.owner.commitReview(request)).toThrow()
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(0)
    expect(f.owner.read(request.handle).candidates).toHaveLength(1)
  })
  it.each([['length', report], ['stop', report], ['stop', 'bad-json']] as const)(
    'limits exhausted review recovery without blocking STOP save or rebuild (%s, %s)', async (finishReason, text) => {
      let calls = 0
      const f = fixture(async (_request, options) => {
        options.onVisible({ kind: 'delta', text }); return { finishReason: calls++ === 0 ? 'length' : finishReason, usage: null }
      })
      const request = await f.run()
      expect(f.owner.readReviewRevisionRecovery(request.handle)).toMatchObject({ canResume: true, sourceStatus: 'current' })
      const execute = (purpose: 'review-chapter' | 'review-chapter-rebuild') => f.owner.execute({ handle: request.handle,
        invocationNonce: purpose, task: { purpose, output: 'structured-data', messages: [{ role: 'user', content: '检查冻结正文' }] } })
      await execute('review-chapter')
      const recovery = f.owner.readReviewRevisionRecovery(request.handle)
      expect(recovery.attemptedPurposes).toEqual(['review-chapter', 'review-chapter'])
      expect(recovery.latestArtifactFinishReason).toBe(finishReason)
      expect(recovery.saved).toBeUndefined()
      expect.soft(recovery.canResume).toBe(finishReason === 'stop')
      if (finishReason === 'length') {
        expect.soft(recovery.contextId).toBeUndefined()
        expect(f.db.prepare('SELECT body FROM contents WHERE id=1').pluck().get()).toBe(prose)
        expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(0)
        expect(f.spy).toHaveBeenCalledTimes(2)
        return
      }
      expect(recovery.contextId).toEqual(expect.any(String))
      const artifact = recovery.latestArtifact!
      const commit = { contextId: recovery.contextId!, handle: request.handle,
        artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } }
      if (text === report) {
        expect(f.owner.commitReview(commit)).toMatchObject({ success: true, kind: 'review' })
        expect(f.spy).toHaveBeenCalledTimes(2)
      } else {
        expect(() => f.owner.commitReview(commit)).toThrow()
        await execute('review-chapter-rebuild')
        expect(f.owner.readReviewRevisionRecovery(request.handle)).toMatchObject({ canResume: true,
          attemptedPurposes: ['review-chapter', 'review-chapter', 'review-chapter-rebuild'] })
        expect(f.spy).toHaveBeenCalledTimes(3)
      }
    },
  )
  it('源稿进回收站后审修恢复稿既不列出也读不出，不算读坏；放回后照常（#564）', async () => {
    const f = fixture(), request = await f.run()
    const status = (deleted: boolean) => f.db.prepare(deleted
      ? "UPDATE drafts_all SET status='deleted',deletion_id='trash-1',deleted_from_status='finalized',deleted_at='now' WHERE id=1"
      : "UPDATE drafts_all SET status='draft',deletion_id='',deleted_from_status='',deleted_at='' WHERE id=1").run()
    expect(f.owner.listRecovery().reviews).toHaveLength(1)
    status(true)
    expect(() => f.owner.readReviewRevisionRecovery(request.handle)).toThrow('GENERATION_REVIEW_SOURCE_DELETED')
    expect(f.owner.listRecovery()).toMatchObject({ reviews: [], partial: false })
    status(false)
    expect(f.owner.listRecovery().reviews).toHaveLength(1)
    const saved = f.owner.commitReview(request)
    expect(f.owner.readReviewRevisionRecovery(request.handle).saved).toEqual(saved)
  })
  it('源稿彻底删除后（收据留作删除证明）照样不列出；没有删除收据的工作稿被删，仍保留冲突恢复（#564）', async () => {
    const purged = fixture(), purgedRun = await purged.run()
    purged.db.prepare("INSERT INTO chapter_deletion_operations(operation_id,draft_id,chapter_number,finalization_id,status) VALUES('trash-1',1,1,'fin-1','completed')").run()
    purged.db.pragma('foreign_keys = OFF')
    purged.db.prepare('DELETE FROM drafts_all WHERE id=1').run()
    expect(() => purged.owner.readReviewRevisionRecovery(purgedRun.handle)).toThrow('GENERATION_REVIEW_SOURCE_DELETED')
    expect(purged.owner.listRecovery()).toMatchObject({ reviews: [], partial: false })

    const removed = fixture(), removedRun = await removed.run()
    removed.db.pragma('foreign_keys = OFF')
    removed.db.prepare('DELETE FROM drafts_all WHERE id=1').run()
    expect(removed.owner.readReviewRevisionRecovery(removedRun.handle)).toMatchObject({ sourceStatus: 'conflict' })
    expect(removed.owner.listRecovery().reviews).toHaveLength(1)
  })
  it('saves a review once and replays its saved ACK', async () => {
    const f = fixture(), request = await f.run(), saved = f.owner.commitReview(request)
    expect(saved).toMatchObject({ success: true, kind: 'review' })
    expect(f.owner.commitReview(request)).toEqual(saved)
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(1)
    expect(f.db.prepare('SELECT COUNT(*) FROM review_cycles').pluck().get()).toBe(1)
    expect(f.db.prepare('SELECT COUNT(*) FROM review_findings').pluck().get()).toBe(2)
    expect(verifyM03ReviewCycle(f.db)).toBe(true)
    expect(f.owner.readReviewRevisionRecovery(request.handle).saved).toEqual(saved)
    expect(f.spy).toHaveBeenCalledTimes(1)
  })
  it('rolls back the review and durable effect when cycle persistence fails, then retries the same artifact', async () => {
    const f = fixture(), request = await f.run()
    f.db.exec("CREATE TRIGGER fail_review_cycle BEFORE INSERT ON review_cycles BEGIN SELECT RAISE(ABORT,'SYNTHETIC_CYCLE_FAILURE'); END")
    expect(() => f.owner.commitReview(request)).toThrow('SYNTHETIC_CYCLE_FAILURE')
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(0)
    expect(f.db.prepare('SELECT COUNT(*) FROM review_cycles').pluck().get()).toBe(0)
    expect(f.db.prepare("SELECT COUNT(*) FROM generation_attempts WHERE json_extract(usage_receipt_json,'$.reviewRevisionEffect') IS NOT NULL").pluck().get()).toBe(0)
    expect(f.owner.readReviewRevisionRecovery(request.handle).saved).toBeUndefined()
    f.db.exec('DROP TRIGGER fail_review_cycle')
    expect(f.owner.commitReview(request)).toMatchObject({ success: true, kind: 'review' })
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(1)
    expect(f.db.prepare('SELECT COUNT(*) FROM review_cycles').pluck().get()).toBe(1)
    expect(verifyM03ReviewCycle(f.db)).toBe(true)
  })
  it.each(['source', 'config'] as const)('rejects changed %s while preserving the candidate', async change => {
    const f = fixture(), request = await f.run()
    f.db.exec(change === 'source' ? "UPDATE contents SET body='作者新正文' WHERE id=1" : "UPDATE project_core SET global_guidance='作者新指导' WHERE id='main'")
    expect(() => f.owner.commitReview(request)).toThrow()
    expect(f.owner.read(request.handle).candidates).toHaveLength(1)
    expect(f.owner.readReviewRevisionRecovery(request.handle).sourceStatus).toBe('conflict')
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(0)
  })
  it('rolls back the formal row and effect together, then retries the same revision candidate', async () => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: revisedProse }); return { finishReason: 'stop', usage: null } })
    const request = await f.run('refine-draft')
    const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(revisedProse), 'visible-append-v1')
    const commit = { contextId: request.contextId, handle: request.handle, expectedCompositionHash: composition.textHash }
    const before = f.db.prepare('SELECT COUNT(*) FROM contents').pluck().get()
    f.db.exec("CREATE TRIGGER fail_effect BEFORE UPDATE OF usage_receipt_json ON generation_attempts BEGIN SELECT RAISE(ABORT,'SYNTHETIC_EFFECT_FAILURE'); END")
    expect(() => f.owner.commitRevision(commit)).toThrow('SYNTHETIC_EFFECT_FAILURE')
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
    expect(f.db.prepare('SELECT COUNT(*) FROM contents').pluck().get()).toBe(before)
    expect(f.owner.readReviewRevisionRecovery(request.handle).saved).toBeUndefined()
    f.db.exec('DROP TRIGGER fail_effect')
    const saved = f.owner.commitRevision(commit)
    expect(saved).toMatchObject({ kind: 'revision', revisionStatus: 'pending', content: revisedProse })
    expect(f.owner.commitRevision(commit)).toEqual(saved)
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(1)
  })
  it('rejects a short revision despite a stop and a valid visible composition', async () => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: '太短' }); return { finishReason: 'stop', usage: null } }), request = await f.run('refine-draft')
    const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash('太短'), 'visible-append-v1')
    expect(() => f.owner.commitRevision({ contextId: request.contextId, handle: request.handle, expectedCompositionHash: composition.textHash })).toThrow()
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
    expect(f.owner.read(request.handle).candidates).toHaveLength(1)
    const recovery = f.owner.readReviewRevisionRecovery(request.handle)
    expect(recovery.canResume).toBe(false)
    expect(recovery).not.toHaveProperty('contextId')
  })
  it('refuses to resume or commit a stop revision with an obviously duplicated paragraph', async () => {
    const paragraph = '\u6797\u5c9a\u8d70\u8fdb\u5317\u5854\uff0c\u6708\u5149\u7167\u4eae\u4e86\u77f3\u9636\u3002'.repeat(10)
    const duplicated = `${paragraph}\n\n${paragraph}`
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: duplicated }); return { finishReason: 'stop', usage: null } })
    const request = await f.run('refine-draft')
    const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(duplicated), 'visible-append-v1')
    const recovery = f.owner.readReviewRevisionRecovery(request.handle)
    expect(recovery.lastCompositionFinishReason).toBe('stop')
    expect(recovery.canResume).toBe(false)
    expect(recovery).not.toHaveProperty('contextId')
    expect(() => f.owner.commitRevision({ contextId: request.contextId, handle: request.handle,
      expectedCompositionHash: composition.textHash })).toThrow('\u660e\u663e\u91cd\u590d\u6bb5\u843d')
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
    expect(f.db.prepare("SELECT COUNT(*) FROM generation_attempts WHERE json_extract(usage_receipt_json,'$.reviewRevisionEffect') IS NOT NULL")
      .pluck().get()).toBe(0)
    expect(f.owner.read(request.handle).candidates).toHaveLength(1)
    expect(f.spy).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['identical', prose],
    ['format-only', `${prose}\n\u200b`],
  ])('rejects a %s revision before persisting a row or formal effect', async (_label, output) => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: output }); return { finishReason: 'stop', usage: null } })
    const request = await f.run('refine-draft')
    const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(output.trim()), 'visible-append-v1')
    const beforeContents = f.db.prepare('SELECT COUNT(*) FROM contents').pluck().get()
    expect(() => f.owner.commitRevision({ contextId: request.contextId, handle: request.handle,
      expectedCompositionHash: composition.textHash })).toThrow('GENERATION_REVIEW_REVISION_NOOP')
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
    expect(f.db.prepare('SELECT COUNT(*) FROM contents').pluck().get()).toBe(beforeContents)
    expect(f.db.prepare("SELECT COUNT(*) FROM generation_attempts WHERE json_extract(usage_receipt_json,'$.reviewRevisionEffect') IS NOT NULL")
      .pluck().get()).toBe(0)
    expect(f.owner.read(request.handle).candidates).toHaveLength(1)
    const recovery = f.owner.readReviewRevisionRecovery(request.handle)
    expect(recovery.canResume).toBe(false)
    expect(recovery).not.toHaveProperty('contextId')
    expect(f.spy).toHaveBeenCalledTimes(1)
  })
  it('retains the saved review and frozen manifest after closing the owner and reopening a new epoch', async () => {
    const f = fixture(), request = await f.run(), saved = f.owner.commitReview(request)
    const before = f.owner.readReviewRevisionRecovery(request.handle).context
    f.owner.suspendForProjectClose()
    const reopened = f.reopenStorage()
    try {
      const recovery = reopened.readReviewRevisionRecovery(request.handle)
      expect(recovery.context).toEqual(before)
      expect(recovery.saved).toEqual(saved)
      expect(reopened.commitReview(request)).toEqual(saved)
      expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(1)
      expect(f.spy).toHaveBeenCalledTimes(1)
    } finally { reopened.suspendForProjectClose() }
  })
  it('derives review-fix lineage with portable NULL history and rejects malformed history', async () => {
    const f = fixture(), history = await f.run('refine-draft')
    const original = await f.run(), saved = f.owner.commitReview(original)
    const intact = f.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE run_id=?').pluck().get(history.handle.runId)
    f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=NULL WHERE run_id=?').run(history.handle.runId)
    const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: saved.id, sourceDraft: saved.source,
      summary: '作者确认', authorGuidance: '', items: [{ category: '表达', severity: 'warning',
        description: '补充动作', decision: 'apply', origin: 'author' }] })!
    const content = serializeHumanConfirmedReviewSnapshot(snapshot)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: saved.source }, f.db)
    const request: PrepareReviewRevisionRequest = { operation: 'refine-from-review', draftId: 1,
      expectedDraft: { chapterNumber: 1, version: 1, status: 'draft', contentHash: textHash(prose) },
      authorInputs: [], uiLocale: 'zh-CN', reviewSourceId: confirmation.id, confirmedReviewContent: content }
    const prepared = f.owner.prepareReviewRevision(request)
    expect(prepared.parentRootActionId).toBe(original.handle.rootActionId)
    expect(prepared.modelId).toBe('synthetic')
    expect(f.spy).toHaveBeenCalledTimes(2)
    expect(f.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE run_id=?')
      .pluck().get(history.handle.runId)).toBeNull()
    f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE run_id=?').run('{', history.handle.runId)
    expect(() => f.owner.prepareReviewRevision(request)).toThrow('malformed JSON')
    f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE run_id=?').run(intact, history.handle.runId)
    expect(f.owner.prepareReviewRevision(request).parentRootActionId).toBe(original.handle.rootActionId)
  })
  it('ADR-0030 原审稿的收据读不出：确认后修稿认不出出处，拒绝派生', async () => {
    const f = fixture(), original = await f.run(), saved = f.owner.commitReview(original)
    const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: saved.id, sourceDraft: saved.source, summary: '作者确认', authorGuidance: '', items: [{ category: '表达', severity: 'warning', description: '补充动作', decision: 'apply', origin: 'ai' }] })
    const content = serializeHumanConfirmedReviewSnapshot(snapshot!)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: saved.source }, f.db)
    const request: PrepareReviewRevisionRequest = { operation: 'refine-from-review', draftId: 1, expectedDraft: { chapterNumber: 1, version: 1, status: 'draft', contentHash: textHash(prose) }, authorInputs: [], uiLocale: 'zh-CN', reviewSourceId: confirmation.id, confirmedReviewContent: content }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    f.owner.suspendForProjectClose()
    f.db.prepare("UPDATE generation_attempts SET usage_receipt_json='{坏' WHERE run_id=?").run(original.handle.runId)
    expect(() => f.reopenStorage().prepareReviewRevision(request)).toThrow('GENERATION_REVIEW_LINEAGE_UNPROVEN')
  })
  it('ADR-0030 已提交审稿的尝试读不出：封存后审修循环与封存前一样过不了 M03', async () => {
    const f = fixture(), request = await f.run(), saved = f.owner.commitReview(request)
    const verify = () => verifySchema(new SqliteSchemaAdapter(f.db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
    f.db.pragma('foreign_keys = ON')
    verify()
    expect(ReviewCycleRepository.getByReviewId(saved.id, f.db)).toMatchObject({ reviewId: saved.id })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    f.owner.suspendForProjectClose()
    f.db.prepare("UPDATE generation_attempts SET attempt_json='{坏' WHERE run_id=?").run(request.handle.runId)
    expect(verify).toThrow('MIGRATION_VERIFICATION_FAILED')
    expect(() => ReviewCycleRepository.getByReviewId(saved.id, f.db)).toThrow('REVIEW_CYCLE_CONFLICT')
    f.reopenStorage()
    f.db.pragma('foreign_keys = ON')
    expect(f.db.prepare('SELECT blocked_code FROM generation_roots WHERE root_action_id=?').pluck().get(request.handle.rootActionId))
      .toBe('GENERATION_LEDGER_UNREADABLE')
    expect.soft(verify).toThrow('MIGRATION_VERIFICATION_FAILED')
    expect.soft(() => ReviewCycleRepository.getByReviewId(saved.id, f.db)).toThrow('REVIEW_CYCLE_CONFLICT')
  })
  it('derives review-fix lineage from the saved original review and refuses confirmation changes', async () => {
    const f = fixture(), original = await f.run(), saved = f.owner.commitReview(original)
    const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: saved.id, sourceDraft: saved.source, summary: '作者确认', authorGuidance: '保持克制', items: [{ category: '表达', severity: 'warning', description: '补充动作', decision: 'apply', origin: 'ai' }] })
    const content = serializeHumanConfirmedReviewSnapshot(snapshot!)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: saved.source }, f.db)
    const request: PrepareReviewRevisionRequest = { operation: 'refine-from-review', draftId: 1, expectedDraft: { chapterNumber: 1, version: 1, status: 'draft', contentHash: textHash(prose) }, authorInputs: [], uiLocale: 'zh-CN', reviewSourceId: confirmation.id, confirmedReviewContent: content }
    const prepared = f.owner.prepareReviewRevision(request)
    expect(prepared.parentRootActionId).toBe(original.handle.rootActionId)
    expect(prepared.modelId).toBe('synthetic')
    const selection = { ...f.selection(prepared), uiActionNonce: 'confirmed-fix' }
    expect(() => f.owner.begin({ ...selection, parentRootActionId: undefined })).toThrow('GENERATION_BEGIN_INVALID')
    expect(() => f.owner.begin({ ...selection, modelId: 'other' })).toThrow()
    const view = f.owner.begin(selection)
    expect(view.handle.rootActionId).toBe(original.handle.rootActionId)
    const recovered = f.owner.readReviewRevisionRecovery(view.handle)
    expect(() => f.owner.begin({ ...selection, reviewRevisionContextId: recovered.contextId })).not.toThrow()
    const prompt = '按确认修改'
    const brief = renderHumanConfirmedReviewBrief(prepared.context.confirmation!.snapshot, prepared.context.writingLanguage)
    f.owner.bindMaterialDecision(view.handle, { ...materialDecision(prompt),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: Buffer.byteLength(brief) },
      coverage: { required: 1, included: 1, complete: true },
      included: [{ sourceId: `review:confirmed:${confirmation.id}`, revision: confirmation.id, contentHash: textHash(brief),
        category: 'author', required: true, units: Buffer.byteLength(brief) }] })
    await f.owner.execute({ handle: view.handle, invocationNonce: 'fix-1', task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: prompt }] } })
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()).toBe(2)
    expect(f.db.prepare('SELECT COUNT(DISTINCT root_action_id) FROM generation_runs').pluck().get()).toBe(1)
    const candidate = f.owner.read(view.handle).candidates![0]
    f.db.prepare('UPDATE contents SET body=? WHERE id=(SELECT content_id FROM reviews WHERE id=?)').run('作者改了确认', confirmation.id)
    expect(f.owner.readReviewRevisionRecovery(view.handle).sourceStatus).toBe('conflict')
    expect(() => f.owner.commitRevision({ contextId: prepared.contextId, handle: view.handle, artifact: { artifactId: candidate.artifactId, revision: candidate.revision, textHash: candidate.textHash } })).toThrow()
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
    expect(f.owner.read(view.handle).candidates).toHaveLength(1)
    expect(() => f.owner.prepareReviewRevision(request)).toThrow('GENERATION_REVIEW_CONFIRMATION_CHANGED')
  })
  it('binds a confirmed revision to its cycle atomically and retries after an attach failure', async () => {
    let invocation = 0
    const patchReply = JSON.stringify({ edits: [{ p: 1, op: 'replace', text: revisedProse, for: [1] }] })
    const f = fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: ++invocation === 1 ? report : patchReply })
      return { finishReason: 'stop', usage: null }
    })
    const original = await f.run(), savedReview = f.owner.commitReview(original)
    const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: savedReview.id, sourceDraft: savedReview.source,
      summary: '作者确认', authorGuidance: '保持克制', items: [{ category: '表达', severity: 'warning',
        description: '补充动作', decision: 'apply', origin: 'ai' }] })!
    const confirmationContent = serializeHumanConfirmedReviewSnapshot(snapshot)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content: confirmationContent,
      expectedSource: savedReview.source }, f.db)
    const prepared = f.owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1,
      expectedDraft: { chapterNumber: 1, version: 1, status: 'draft', contentHash: textHash(prose) },
      authorInputs: [], uiLocale: 'zh-CN', reviewSourceId: confirmation.id, confirmedReviewContent: confirmationContent })
    const view = f.owner.begin({ ...f.selection(prepared), uiActionNonce: 'confirmed-cycle' })
    const prompt = '按确认修改', brief = renderHumanConfirmedReviewBrief(snapshot, prepared.context.writingLanguage)
    f.owner.bindMaterialDecision(view.handle, { ...materialDecision(prompt),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: Buffer.byteLength(brief) },
      coverage: { required: 1, included: 1, complete: true }, included: [{ sourceId: `review:confirmed:${confirmation.id}`,
        revision: confirmation.id, contentHash: textHash(brief), category: 'author', required: true,
        units: Buffer.byteLength(brief) }] })
    await f.owner.execute({ handle: view.handle, invocationNonce: 'confirmed-cycle-run',
      task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: prompt }] } })
    const candidate = f.owner.read(view.handle).candidates![0]
    const commit = { contextId: prepared.contextId, handle: view.handle,
      artifact: { artifactId: candidate.artifactId, revision: candidate.revision, textHash: candidate.textHash } }
    const contentsBefore = f.db.prepare('SELECT COUNT(*) FROM contents').pluck().get()
    f.db.exec(`CREATE TRIGGER fail_cycle_attach BEFORE UPDATE OF revision_status ON review_cycles
      WHEN NEW.revision_status='generated' BEGIN SELECT RAISE(ABORT,'SYNTHETIC_CYCLE_ATTACH_FAILURE'); END`)
    expect(() => f.owner.commitRevision(commit)).toThrow('SYNTHETIC_CYCLE_ATTACH_FAILURE')
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
    expect(f.db.prepare('SELECT COUNT(*) FROM contents').pluck().get()).toBe(contentsBefore)
    expect(f.db.prepare("SELECT COUNT(*) FROM generation_attempts WHERE json_extract(usage_receipt_json,'$.reviewRevisionEffect.kind')='revision'")
      .pluck().get()).toBe(0)
    expect(f.db.prepare('SELECT revision_status,revision_id FROM review_cycles').get())
      .toEqual({ revision_status: 'not-generated', revision_id: null })
    expect(verifyM03ReviewCycle(f.db)).toBe(true)
    f.db.exec('DROP TRIGGER fail_cycle_attach')

    const savedRevision = f.owner.commitRevision(commit)
    expect(savedRevision).toMatchObject({ kind: 'revision', revisionStatus: 'pending', content: revisedProse })
    expect(f.db.prepare('SELECT review_id,confirmation_review_id,revision_id,revision_status FROM review_cycles').get())
      .toEqual({ review_id: savedReview.id, confirmation_review_id: confirmation.id,
        revision_id: savedRevision.id, revision_status: 'generated' })
    expect(verifyM03ReviewCycle(f.db)).toBe(true)
    expect(f.owner.commitRevision(commit)).toEqual(savedRevision)
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(1)
    const cycle = f.db.prepare('SELECT cycle_id,root_action_id FROM review_cycles').get() as {
      cycle_id: string; root_action_id: string
    }
    const attemptsBeforeNoOpMerge = f.db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()
    const dispatchesBeforeNoOpMerge = f.spy.mock.calls.length
    const merged = RevisionRepository.mergeIntoDraft({ revisionId: savedRevision.id, targetDraftId: 1,
      expectedDraftContent: prose, mergedContent: prose, wordCount: countDraftUnits(prose) }, f.db)
    expect(merged.reviewCycle).toMatchObject({ cycleId: cycle.cycle_id,
      mergedHash: textHash(prose), disposition: 'not-required' })
    expect(ReviewCycleRepository.planRecheck(cycle.cycle_id, f.db)).toEqual({ disposition: 'not-required',
      context: null, rootActionId: cycle.root_action_id, reviewId: savedReview.id })
    expect(() => f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: { chapterNumber: 1, version: 1, status: 'revised', contentHash: textHash(prose) },
      reviewCycleId: cycle.cycle_id, expectedMergedHash: textHash(prose), authorInputs: [], uiLocale: 'zh-CN' }))
      .toThrow('GENERATION_REVIEW_RECHECK_NOT_REQUIRED')
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()).toBe(attemptsBeforeNoOpMerge)
    expect(f.spy).toHaveBeenCalledTimes(dispatchesBeforeNoOpMerge)
  })
  it.each([false, true])('删段后「本章不要写」判已解决不附引文：保存成功，这一条待核实，另一条照常判定（#1192 第 3 项；升级前冻结为第 2 版、升级后续跑：%s）', async preUpgrade => {
    const violation = '守塔人开口说出沉船叫海燕号。'
    const source = prose + violation + '门闩上的裂纹仍在。'
    const revised = prose + '门闩上的裂纹还在渗水。'
    const revisedPatch = JSON.stringify({ edits: [{ p: 1, op: 'replace', text: revised, for: [1, 2] }] })
    const targetedReport = JSON.stringify({ summary: '发现两处需要修改。',
      items: [{ category: '表达', severity: 'pass', description: '其余表达可接受。' }],
      goalReviews: [
        { id: 'ch1:keyEvents:1', evidence: [{ quote: '门闩上的裂纹仍在' }], description: '门闩裂纹尚未处理。', status: 'unmet' },
        { id: 'ch1:avoid:1', evidence: [{ quote: violation }], description: '写出了沉船的船名。', status: 'unmet' },
      ] })
    let invocation = 0, recheckOutput = ''
    const f = fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: [targetedReport, revisedPatch, recheckOutput][invocation++]! })
      return { finishReason: 'stop', usage: null }
    })
    f.db.prepare('UPDATE contents SET body=? WHERE id=1').run(source)
    f.db.prepare('UPDATE blueprints SET key_events=?,must_avoid=? WHERE chapter_number=1').run('修复门闩上的裂纹', '不要写出沉船的船名')
    const expected = { chapterNumber: 1, version: 1, status: 'draft' as const, contentHash: textHash(source) }
    const reviewPrepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: expected, authorInputs: [], uiLocale: 'zh-CN' })
    const reviewView = f.owner.begin(f.selection(reviewPrepared))
    f.owner.bindMaterialDecision(reviewView.handle, materialDecision('审稿'))
    const reviewRun = await f.owner.execute({ handle: reviewView.handle, invocationNonce: 'review-root',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '审稿' }] } })
    const reviewArtifact = reviewRun.run.artifacts.at(-1)!
    const savedReview = f.owner.commitReview({ contextId: reviewPrepared.contextId, handle: reviewView.handle,
      artifact: { artifactId: reviewArtifact.artifactId, revision: reviewArtifact.revision, textHash: reviewArtifact.textHash } })
    const goalItems = (JSON.parse(savedReview.content).items as { goalId?: string; category: string; description: string; quote?: string }[])
      .filter(item => item.goalId)
    expect(goalItems.map(item => item.goalId)).toEqual(['ch1:keyEvents:1', 'ch1:avoid:1'])
    const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: savedReview.id, sourceDraft: savedReview.source,
      summary: '作者确认两处都改', authorGuidance: '', items: goalItems.map(item => ({ category: item.category, severity: 'error',
        description: item.description, quote: item.quote, goalId: item.goalId, decision: 'apply', origin: 'ai' })) })!
    const confirmationContent = serializeHumanConfirmedReviewSnapshot(snapshot)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content: confirmationContent,
      expectedSource: savedReview.source }, f.db)
    const revisionPrepared = f.owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1,
      expectedDraft: expected, reviewSourceId: confirmation.id, confirmedReviewContent: confirmationContent,
      authorInputs: [], uiLocale: 'zh-CN' })
    const revisionView = f.owner.begin({ ...f.selection(revisionPrepared), uiActionNonce: 'revision-root' })
    const brief = renderHumanConfirmedReviewBrief(snapshot, 'zh-CN')
    f.owner.bindMaterialDecision(revisionView.handle, { ...materialDecision('修稿'),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: Buffer.byteLength(brief) },
      coverage: { required: 1, included: 1, complete: true }, included: [{ sourceId: `review:confirmed:${confirmation.id}`,
        revision: confirmation.id, contentHash: textHash(brief), category: 'author', required: true,
        units: Buffer.byteLength(brief) }] })
    await f.owner.execute({ handle: revisionView.handle, invocationNonce: 'revision-run',
      task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: '修稿' }] } })
    const revisionArtifact = f.owner.read(revisionView.handle).candidates![0]!
    const savedRevision = f.owner.commitRevision({ contextId: revisionPrepared.contextId, handle: revisionView.handle,
      artifact: { artifactId: revisionArtifact.artifactId, revision: revisionArtifact.revision, textHash: revisionArtifact.textHash } })
    RevisionRepository.mergeIntoDraft({ revisionId: savedRevision.id, targetDraftId: 1, expectedDraftContent: source,
      mergedContent: revised, wordCount: countDraftUnits(revised) }, f.db)
    const cycle = f.db.prepare('SELECT cycle_id,merged_hash FROM review_cycles').get() as { cycle_id: string; merged_hash: string }
    const recheckRequest: PrepareReviewRevisionRequest = { operation: 'review-chapter', draftId: 1,
      expectedDraft: { chapterNumber: 1, version: 1, status: 'revised', contentHash: textHash(revised) },
      reviewCycleId: cycle.cycle_id, expectedMergedHash: cycle.merged_hash, authorInputs: [], uiLocale: 'zh-CN' }
    const plan = ReviewCycleRepository.planRecheck.bind(ReviewCycleRepository)
    const oldPlan = preUpgrade && vi.spyOn(ReviewCycleRepository, 'planRecheck').mockImplementation((cycleId, db) => {
      const planned = plan(cycleId, db)
      return planned.context ? { ...planned, context: { ...planned.context, version: 2 } } : planned
    })
    const recheckPrepared = f.owner.prepareReviewRevision(recheckRequest)
    expect(recheckPrepared.materials.recheck!.version).toBe(preUpgrade ? 2 : 3)
    const findings = recheckPrepared.materials.recheck!.findings
    expect(findings.map(finding => finding.targetId).sort()).toEqual(['ch1:avoid:1', 'ch1:keyEvents:1'])
    const recheckView = f.owner.begin({ ...f.selection(recheckPrepared), uiActionNonce: 'recheck-root' })
    f.owner.bindMaterialDecision(recheckView.handle, materialDecision('复核'))
    recheckOutput = JSON.stringify({ summary: '复核完成。', items: findings.map(finding => finding.targetId === 'ch1:avoid:1'
      ? { findingId: finding.findingId, targetId: finding.targetId, resolved: true, evidenceQuote: '', reason: '船名那句已删去。' }
      : { findingId: finding.findingId, targetId: finding.targetId, resolved: false, evidenceQuote: '门闩上的裂纹还在渗水',
        reason: '裂纹仍未修复。' }) })
    const recheckRun = await f.owner.execute({ handle: recheckView.handle, invocationNonce: 'recheck-run',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '复核' }] } })
    const recheckArtifact = recheckRun.run.artifacts.at(-1)!
    const artifact = { artifactId: recheckArtifact.artifactId, revision: recheckArtifact.revision, textHash: recheckArtifact.textHash }
    if (oldPlan) oldPlan.mockRestore()
    f.owner.suspendForProjectClose()
    const reopened = f.reopenStorage()
    cleanup.unshift(() => reopened.suspendForProjectClose())
    expect(reopened.prepareReviewRevision(recheckRequest).materials.recheck!.version).toBe(3)
    const resumed = await reopened.resume(recheckView.handle)
    const recovery = reopened.readReviewRevisionRecovery(resumed.handle)
    expect(recovery).toMatchObject({ sourceStatus: 'current', canResume: true, context: { recheck: { version: preUpgrade ? 2 : 3 } } })
    const savedRecheck = reopened.commitReview({ contextId: recovery.contextId!, handle: resumed.handle, artifact })
    expect(savedRecheck.reviewCycle).toMatchObject({ cycleId: cycle.cycle_id, recheckCount: 1, disposition: 'completed' })
    expect(JSON.parse(savedRecheck.content).summary).toBe('复核完成。')
    expect(Object.fromEntries(f.db.prepare('SELECT target_id,status FROM review_findings WHERE cycle_id=? AND target_id IS NOT NULL')
      .all(cycle.cycle_id).map(row => [(row as { target_id: string }).target_id, (row as { status: string }).status])))
      .toEqual({ 'ch1:avoid:1': 'unknown', 'ch1:keyEvents:1': 'unresolved' })
    expect(f.db.prepare("SELECT json_extract(usage_receipt_json,'$.reviewCycleRecheck.version') FROM generation_attempts WHERE attempt_id=?")
      .pluck().get(recheckArtifact.attemptId)).toBe(3)
    expect(verifyM03ReviewCycle(f.db)).toBe(true)
  })

  it.each([1, 2] as const)('replays a semantic v1 recheck saved before the upgrade with wrapped report derivation v%i', async reportVersion => {
    const source = prose + '门闩上的裂纹仍在。'
    const revised = prose + '门闩上的裂纹已用石蜡封住。'
    const revisedPatch = JSON.stringify({ edits: [{ p: 1, op: 'replace', text: revised, for: [1] }] })
    const targetedReport = JSON.stringify({ summary: '发现门闩事实需要修复。',
      items: [{ category: '表达', severity: 'pass', description: '其余表达可接受。' }],
      goalReviews: [{ id: 'ch1:keyEvents:1', evidence: [{ quote: '门闩上的裂纹仍在' }],
        description: '门闩裂纹尚未处理。', status: 'unmet' }] })
    let invocation = 0, recheckOutput = 'not-json'
    const f = fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: [targetedReport, revisedPatch, recheckOutput][invocation++]! })
      return { finishReason: 'stop', usage: null }
    })
    f.db.prepare('UPDATE contents SET body=? WHERE id=1').run(source)
    f.db.prepare('UPDATE blueprints SET key_events=? WHERE chapter_number=1').run('修复门闩上的裂纹')
    const expected = { chapterNumber: 1, version: 1, status: 'draft' as const, contentHash: textHash(source) }
    const reviewPrepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: expected, authorInputs: [], uiLocale: 'zh-CN' })
    const reviewView = f.owner.begin(f.selection(reviewPrepared))
    const reviewPrompt = '检查唯一门闩事实'
    f.owner.bindMaterialDecision(reviewView.handle, materialDecision(reviewPrompt))
    const reviewRun = await f.owner.execute({ handle: reviewView.handle, invocationNonce: 'review-root',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: reviewPrompt }] } })
    const reviewArtifact = reviewRun.run.artifacts.at(-1)!
    const savedReview = f.owner.commitReview({ contextId: reviewPrepared.contextId, handle: reviewView.handle,
      artifact: { artifactId: reviewArtifact.artifactId, revision: reviewArtifact.revision, textHash: reviewArtifact.textHash } })
    const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: savedReview.id, sourceDraft: savedReview.source,
      summary: '作者确认修复门闩', authorGuidance: '', items: [{ category: '本章目标', severity: 'error',
        description: '修复门闩上的裂纹\n门闩裂纹尚未处理。', quote: '门闩上的裂纹仍在',
        goalId: 'ch1:keyEvents:1', decision: 'apply', origin: 'ai' }] })!
    const confirmationContent = serializeHumanConfirmedReviewSnapshot(snapshot)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content: confirmationContent,
      expectedSource: savedReview.source }, f.db)
    const revisionPrepared = f.owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1,
      expectedDraft: expected, reviewSourceId: confirmation.id, confirmedReviewContent: confirmationContent,
      authorInputs: [], uiLocale: 'zh-CN' })
    const revisionView = f.owner.begin({ ...f.selection(revisionPrepared), uiActionNonce: 'revision-root' })
    const revisionPrompt = '只修复门闩事实', brief = renderHumanConfirmedReviewBrief(snapshot, 'zh-CN')
    f.owner.bindMaterialDecision(revisionView.handle, { ...materialDecision(revisionPrompt),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: Buffer.byteLength(brief) },
      coverage: { required: 1, included: 1, complete: true }, included: [{ sourceId: `review:confirmed:${confirmation.id}`,
        revision: confirmation.id, contentHash: textHash(brief), category: 'author', required: true,
        units: Buffer.byteLength(brief) }] })
    await f.owner.execute({ handle: revisionView.handle, invocationNonce: 'revision-run',
      task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: revisionPrompt }] } })
    const revisionArtifact = f.owner.read(revisionView.handle).candidates![0]!
    const savedRevision = f.owner.commitRevision({ contextId: revisionPrepared.contextId, handle: revisionView.handle,
      artifact: { artifactId: revisionArtifact.artifactId, revision: revisionArtifact.revision, textHash: revisionArtifact.textHash } })
    RevisionRepository.mergeIntoDraft({ revisionId: savedRevision.id, targetDraftId: 1, expectedDraftContent: source,
      mergedContent: revised, wordCount: countDraftUnits(revised) }, f.db)
    const cycle = f.db.prepare('SELECT cycle_id,merged_hash FROM review_cycles').get() as { cycle_id: string; merged_hash: string }
    const recheckPrepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: { chapterNumber: 1, version: 1, status: 'revised', contentHash: textHash(revised) },
      reviewCycleId: cycle.cycle_id, expectedMergedHash: cycle.merged_hash, authorInputs: [], uiLocale: 'zh-CN' })
    expect(recheckPrepared.parentRootActionId).toBe(reviewView.handle.rootActionId)
    expect(recheckPrepared.modelId).toBe('synthetic')
    const forged = { ...f.selection(recheckPrepared), uiActionNonce: 'forged-recheck', parentRootActionId: undefined }
    expect(() => f.owner.begin(forged)).toThrow('GENERATION_BEGIN_INVALID')
    const recheckView = f.owner.begin({ ...f.selection(recheckPrepared), uiActionNonce: 'recheck-root' })
    const recheckPrompt = '复核门闩 finding'
    f.owner.bindMaterialDecision(recheckView.handle, materialDecision(recheckPrompt))
    const finding = f.db.prepare('SELECT finding_id,target_id FROM review_findings WHERE cycle_id=? AND target_id IS NOT NULL')
      .get(cycle.cycle_id) as { finding_id: string; target_id: string }
    recheckOutput = `复核说明\n\`\`\`json\n${JSON.stringify({ summary: '模型认为已经修复。', items: [{ findingId: finding.finding_id,
      targetId: finding.target_id, resolved: true, evidenceQuote: '门闩上的裂纹已用石蜡封住', reason: '正文出现新证据。' }] })}\n\`\`\`\n说明结束`
    const storedBinding = JSON.parse(f.db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?')
      .pluck().get(recheckView.handle.runId) as string)
    legacyApp = true
    storedBinding.sourceManifest.reviewRevisionContext = { version: 1, ...recheckPrepared.materials,
      recheck: { ...recheckPrepared.materials.recheck!, version: 1 } }
    const frozenContext = JSON.stringify(storedBinding.sourceManifest.reviewRevisionContext)
    storedBinding.sourceManifest.reviewRevisionContextHash = textHash(frozenContext)
    storedBinding.sourceManifest.authorInputs = [{ id: 'review-revision-context', text: frozenContext }]
    const legacyBinding = rebuildGenerationSourceBinding(f.deps, storedBinding, 'epoch-1').binding
    f.db.prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=?')
      .run(JSON.stringify(legacyBinding), recheckView.handle.runId)
    const recheckRun = await f.owner.execute({ handle: recheckView.handle, invocationNonce: 'recheck-run',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: recheckPrompt }] } })
    const recheckArtifact = recheckRun.run.artifacts.at(-1)!
    f.owner.suspendForProjectClose()
    const reopened = f.reopenStorage()
    try {
      const resumed = await reopened.resume(recheckView.handle)
      const recovery = reopened.readReviewRevisionRecovery(resumed.handle)
      expect(recovery).toMatchObject({ sourceStatus: 'current', canResume: true,
        context: { version: 1, recheck: { version: 1, cycleId: cycle.cycle_id } } })
      const commit = { contextId: recovery.contextId!, handle: resumed.handle,
        artifact: { artifactId: recheckArtifact.artifactId, revision: recheckArtifact.revision, textHash: recheckArtifact.textHash } }
      const digest = (owner: typeof reopened, current = owner.readReviewRevisionRecovery(resumed.handle)) => (buildRecoveryEntries({
        ...EMPTY_RECOVERY_SOURCES, reviews: [{ view: owner.read(resumed.handle), recovery: current }] }, 'zh-CN')[0] as ReviewEntry)
        .artifacts.find(item => item.id === recheckArtifact.artifactId)!.display
      const expectDigestOf = (shown: string, savedContent: string) => {
        const severities = (JSON.parse(savedContent).items as { severity: string }[]).map(item => item.severity)
        const label = { warning: '未解决', unknown: '待核实', pass: '已解决' } as Record<string, string>
        expect(shown.split('\n')[0]).toBe(severities.every(severity => severity === 'pass')
          ? `复核确认全部意见已解决（${severities.length} 条意见）` : `复核未能确认全部意见已解决（${severities.length} 条意见）`)
        expect(shown.split('\n').slice(1).map(line => line.split(' · ')[0])).toEqual(severities.map(severity => label[severity]))
      }
      const beforeCommit = digest(reopened, recovery)
      const savedRecheck = reopened.commitReview(commit)
      expect(savedRecheck.reviewCycle).toMatchObject({ cycleId: cycle.cycle_id, recheckCount: 1, disposition: 'completed' })
      expectDigestOf(beforeCommit, savedRecheck.content)
      const parsed = JSON.parse(savedRecheck.content)
      expect(parsed.summary).toBe('模型认为已经修复。')
      expect(parsed.items[0]).toMatchObject({ severity: 'unknown', resolved: false,
        quote: '门闩上的裂纹已用石蜡封住', description: expect.stringContaining('正文出现新证据。') })
      expect(reopened.commitReview(commit)).toEqual(savedRecheck)
      expect(f.db.prepare('SELECT status FROM review_findings').pluck().get()).toBe('unknown')
      expect(f.db.prepare("SELECT json_extract(usage_receipt_json,'$.reviewCycleRecheck.version') FROM generation_attempts WHERE attempt_id=?")
        .pluck().get(recheckArtifact.attemptId)).toBe(3)
      expect(f.db.prepare('SELECT COUNT(DISTINCT root_action_id) FROM generation_runs').pluck().get()).toBe(1)
      expect(f.db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()).toBe(3)
      expect(verifyM03ReviewCycle(f.db)).toBe(true)
      expect(f.spy).toHaveBeenCalledTimes(3)
      expect(() => reopened.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
        expectedDraft: { chapterNumber: 1, version: 1, status: 'revised', contentHash: textHash(revised) },
        reviewCycleId: cycle.cycle_id, expectedMergedHash: cycle.merged_hash, authorInputs: [], uiLocale: 'zh-CN' }))
        .toThrow('GENERATION_REVIEW_RECHECK_NOT_REQUIRED')
      const usage = JSON.parse(f.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE attempt_id=?')
        .pluck().get(recheckArtifact.attemptId) as string)
      expect(usage.reviewRevisionEffect.reportVersion).toBe(3)
      let expectedSaved = savedRecheck
      if (reportVersion === 1) {
        const content = JSON.stringify({ summary: '复核输出无效；受影响项目保持待核实。', items: [{
          category: parsed.items[0].category, severity: 'unknown', findingId: finding.finding_id,
          targetId: finding.target_id, description: '复核未提供唯一且可验证的新证据。',
        }] }, null, 2)
        delete usage.reviewRevisionEffect.reportVersion
        usage.reviewRevisionEffect.contentHash = textHash(content)
        f.db.prepare('UPDATE contents SET body=? WHERE id=(SELECT content_id FROM reviews WHERE id=?)').run(content, savedRecheck.id)
        f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?')
          .run(JSON.stringify(usage), recheckArtifact.attemptId)
        expectedSaved = { ...savedRecheck, content, contentHash: textHash(content) }
      }
      reopened.suspendForProjectClose()
      legacyApp = false
      const again = f.reopenStorage()
      try {
        expect(again.readReviewRevisionRecovery(resumed.handle).saved).toEqual(expectedSaved)
        expect(again.commitReview(commit)).toEqual(expectedSaved)
        expect(verifyM03ReviewCycle(f.db)).toBe(true)
        expect(JSON.parse(f.db.prepare('SELECT artifact_json FROM generation_artifacts WHERE artifact_id=?')
          .pluck().get(recheckArtifact.artifactId) as string).text).toBe(recheckOutput)
        for (const version of [4, reportVersion === 1 ? 2 : undefined]) {
          const changed = structuredClone(usage)
          if (version === undefined) delete changed.reviewRevisionEffect.reportVersion
          else changed.reviewRevisionEffect.reportVersion = version
          f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?')
            .run(JSON.stringify(changed), recheckArtifact.attemptId)
          expect(() => again.commitReview(commit)).toThrow('GENERATION_REVIEW_RECEIPT_INVALID')
          f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?')
            .run(JSON.stringify(usage), recheckArtifact.attemptId)
        }
        expectDigestOf(digest(again), expectedSaved.content)
        if (reportVersion === 2) {
          const frozen = recovery.context.recheck!
          const legacyReport = buildReviewCycleRecheckReport(recheckOutput, recovery.context.source.content, frozen, 'zh-CN')
          const legacyContent = JSON.stringify({ summary: legacyReport.summary, items: legacyReport.items }, null, 2)
          expect(legacyReport.items.map(item => item.severity)).toEqual(['pass'])
          const legacy = structuredClone(usage)
          legacy.reviewCycleRecheck.version = 1
          legacy.reviewRevisionEffect.contentHash = textHash(legacyContent)
          f.db.prepare('UPDATE contents SET body=? WHERE id=(SELECT content_id FROM reviews WHERE id=?)').run(legacyContent, savedRecheck.id)
          f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?')
            .run(JSON.stringify(legacy), recheckArtifact.attemptId)
          expect(again.readReviewRevisionRecovery(resumed.handle).saved?.content).toBe(legacyContent)
          expectDigestOf(digest(again), legacyContent)
        }
        expect(f.spy).toHaveBeenCalledTimes(3)
      } finally { again.suspendForProjectClose() }
    } finally { reopened.suspendForProjectClose() }
  })
  it('an unsaved v1 recheck from before the upgrade cannot resume after it', async () => {
    const source = prose + '门闩上的裂纹仍在。'
    const revised = prose + '门闩上的裂纹已用石蜡封住。'
    const revisedPatch = JSON.stringify({ edits: [{ p: 1, op: 'replace', text: revised, for: [1] }] })
    const targetedReport = JSON.stringify({ summary: '发现门闩事实需要修复。',
      items: [{ category: '表达', severity: 'pass', description: '其余表达可接受。' }],
      goalReviews: [{ id: 'ch1:keyEvents:1', evidence: [{ quote: '门闩上的裂纹仍在' }],
        description: '门闩裂纹尚未处理。', status: 'unmet' }] })
    let invocation = 0, recheckOutput = 'not-json'
    const f = fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: [targetedReport, revisedPatch, recheckOutput][invocation++]! })
      return { finishReason: 'stop', usage: null }
    })
    f.db.prepare('UPDATE contents SET body=? WHERE id=1').run(source)
    f.db.prepare('UPDATE blueprints SET key_events=? WHERE chapter_number=1').run('修复门闩上的裂纹')
    const expected = { chapterNumber: 1, version: 1, status: 'draft' as const, contentHash: textHash(source) }
    const reviewPrepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: expected, authorInputs: [], uiLocale: 'zh-CN' })
    const reviewView = f.owner.begin(f.selection(reviewPrepared))
    const reviewPrompt = '检查唯一门闩事实'
    f.owner.bindMaterialDecision(reviewView.handle, materialDecision(reviewPrompt))
    const reviewRun = await f.owner.execute({ handle: reviewView.handle, invocationNonce: 'review-root',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: reviewPrompt }] } })
    const reviewArtifact = reviewRun.run.artifacts.at(-1)!
    const savedReview = f.owner.commitReview({ contextId: reviewPrepared.contextId, handle: reviewView.handle,
      artifact: { artifactId: reviewArtifact.artifactId, revision: reviewArtifact.revision, textHash: reviewArtifact.textHash } })
    const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: savedReview.id, sourceDraft: savedReview.source,
      summary: '作者确认修复门闩', authorGuidance: '', items: [{ category: '本章目标', severity: 'error',
        description: '修复门闩上的裂纹\n门闩裂纹尚未处理。', quote: '门闩上的裂纹仍在',
        goalId: 'ch1:keyEvents:1', decision: 'apply', origin: 'ai' }] })!
    const confirmationContent = serializeHumanConfirmedReviewSnapshot(snapshot)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content: confirmationContent,
      expectedSource: savedReview.source }, f.db)
    const revisionPrepared = f.owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1,
      expectedDraft: expected, reviewSourceId: confirmation.id, confirmedReviewContent: confirmationContent,
      authorInputs: [], uiLocale: 'zh-CN' })
    const revisionView = f.owner.begin({ ...f.selection(revisionPrepared), uiActionNonce: 'revision-root' })
    const revisionPrompt = '只修复门闩事实', brief = renderHumanConfirmedReviewBrief(snapshot, 'zh-CN')
    f.owner.bindMaterialDecision(revisionView.handle, { ...materialDecision(revisionPrompt),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: Buffer.byteLength(brief) },
      coverage: { required: 1, included: 1, complete: true }, included: [{ sourceId: `review:confirmed:${confirmation.id}`,
        revision: confirmation.id, contentHash: textHash(brief), category: 'author', required: true,
        units: Buffer.byteLength(brief) }] })
    await f.owner.execute({ handle: revisionView.handle, invocationNonce: 'revision-run',
      task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: revisionPrompt }] } })
    const revisionArtifact = f.owner.read(revisionView.handle).candidates![0]!
    const savedRevision = f.owner.commitRevision({ contextId: revisionPrepared.contextId, handle: revisionView.handle,
      artifact: { artifactId: revisionArtifact.artifactId, revision: revisionArtifact.revision, textHash: revisionArtifact.textHash } })
    RevisionRepository.mergeIntoDraft({ revisionId: savedRevision.id, targetDraftId: 1, expectedDraftContent: source,
      mergedContent: revised, wordCount: countDraftUnits(revised) }, f.db)
    const cycle = f.db.prepare('SELECT cycle_id,merged_hash FROM review_cycles').get() as { cycle_id: string; merged_hash: string }
    const recheckPrepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: { chapterNumber: 1, version: 1, status: 'revised', contentHash: textHash(revised) },
      reviewCycleId: cycle.cycle_id, expectedMergedHash: cycle.merged_hash, authorInputs: [], uiLocale: 'zh-CN' })
    expect(recheckPrepared.parentRootActionId).toBe(reviewView.handle.rootActionId)
    expect(recheckPrepared.modelId).toBe('synthetic')
    const forged = { ...f.selection(recheckPrepared), uiActionNonce: 'forged-recheck', parentRootActionId: undefined }
    expect(() => f.owner.begin(forged)).toThrow('GENERATION_BEGIN_INVALID')
    const recheckView = f.owner.begin({ ...f.selection(recheckPrepared), uiActionNonce: 'recheck-root' })
    const recheckPrompt = '复核门闩 finding'
    f.owner.bindMaterialDecision(recheckView.handle, materialDecision(recheckPrompt))
    const finding = f.db.prepare('SELECT finding_id,target_id FROM review_findings WHERE cycle_id=? AND target_id IS NOT NULL')
      .get(cycle.cycle_id) as { finding_id: string; target_id: string }
    recheckOutput = `复核说明\n\`\`\`json\n${JSON.stringify({ summary: '模型认为已经修复。', items: [{ findingId: finding.finding_id,
      targetId: finding.target_id, resolved: true, evidenceQuote: '门闩上的裂纹已用石蜡封住', reason: '正文出现新证据。' }] })}\n\`\`\`\n说明结束`
    const storedBinding = JSON.parse(f.db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?')
      .pluck().get(recheckView.handle.runId) as string)
    legacyApp = true
    storedBinding.sourceManifest.reviewRevisionContext = { version: 1, ...recheckPrepared.materials,
      recheck: { ...recheckPrepared.materials.recheck!, version: 1 } }
    const frozenContext = JSON.stringify(storedBinding.sourceManifest.reviewRevisionContext)
    storedBinding.sourceManifest.reviewRevisionContextHash = textHash(frozenContext)
    storedBinding.sourceManifest.authorInputs = [{ id: 'review-revision-context', text: frozenContext }]
    const legacyBinding = rebuildGenerationSourceBinding(f.deps, storedBinding, 'epoch-1').binding
    f.db.prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=?')
      .run(JSON.stringify(legacyBinding), recheckView.handle.runId)
    await f.owner.execute({ handle: recheckView.handle, invocationNonce: 'recheck-run',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: recheckPrompt }] } })
    f.owner.suspendForProjectClose()
    legacyApp = false
    const upgraded = f.reopenStorage()
    await expect(upgraded.resume(recheckView.handle)).rejects.toThrow('GENERATION_REVIEW_CONTEXT_CHANGED')
  })
  it('refuses a legacy AI review without an owner effect instead of opening a new budget root', () => {
    const f = fixture(), source = f.prepare().context.source
    const legacy = ReviewRepository.create({ baseDraftId: 1, content: report, expectedSource: source }, f.db)
    const content = serializeHumanConfirmedReviewSnapshot(createHumanConfirmedReviewSnapshot({ sourceReviewId: legacy.id, sourceDraft: source, summary: '确认旧稿', authorGuidance: '', items: [{ category: '表达', severity: 'warning', description: '修改', decision: 'apply', origin: 'ai' }] })!)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: source }, f.db)
    expect(() => f.owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1, expectedDraft: { chapterNumber: 1, version: 1, status: 'draft', contentHash: textHash(prose) }, authorInputs: [], uiLocale: 'zh-CN', reviewSourceId: confirmation.id, confirmedReviewContent: content })).toThrow('GENERATION_REVIEW_LINEAGE_UNPROVEN')
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()).toBe(0)
    expect(f.spy).not.toHaveBeenCalled()
  })
  it('replays an old revision ACK without discarding a later pending revision', async () => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: revisedProse }); return { finishReason: 'stop', usage: null } }), request = await f.run('refine-draft')
    const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(revisedProse), 'visible-append-v1')
    const commit = { contextId: request.contextId, handle: request.handle, expectedCompositionHash: composition.textHash }
    const saved = f.owner.commitRevision(commit)
    const later = RevisionRepository.replacePending({ baseDraftId: 1, revisionType: 'refine', userPrompt: '后来的作者指导', content: prose + '后来候选', wordCount: 284, expectedSource: saved.source }, f.db)
    expect(f.owner.commitRevision(commit)).toMatchObject({ id: saved.id, revisionStatus: 'discarded' })
    expect(RevisionRepository.getFull(later.id, f.db)).toMatchObject({ status: 'pending', content: prose + '后来候选' })
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(2)
  })
  it('does not write a review when a cancelled provider returns late', async () => {
    let finish!: () => void
    let started!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const f = fixture(async (_request, options) => {
      started()
      await new Promise<void>(resolve => { finish = resolve })
      options.onVisible({ kind: 'delta', text: report })
      return { finishReason: 'stop', usage: null }
    })
    const prepared = f.prepare(), view = f.owner.begin(f.selection(prepared))
    const prompt = '审稿'
    f.owner.bindMaterialDecision(view.handle, materialDecision(prompt))
    const pending = f.owner.execute({ handle: view.handle, invocationNonce: 'late', task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: prompt }] } })
    await entered
    f.owner.cancel(view.handle)
    finish()
    await pending
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(0)
    expect(f.owner.readReviewRevisionRecovery(view.handle).saved).toBeUndefined()
    expect(f.owner.read(view.handle).artifacts.every(artifact => artifact.text === '')).toBe(true)
    expect(f.spy).toHaveBeenCalledTimes(1)
  })
  it('keeps the draft and rejects an empty review after an unknown stream failure', async () => {
    const f = fixture(async () => { throw new Error('NETWORK_ERROR') }), request = await f.run()
    expect(() => f.owner.commitReview(request)).toThrow('GENERATION_REVIEW_ARTIFACT_INVALID')
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(0)
    expect(f.db.prepare('SELECT body FROM contents WHERE id=(SELECT content_id FROM drafts WHERE id=1)').pluck().get()).toBe(prose)
    expect(f.owner.readReviewRevisionRecovery(request.handle).saved).toBeUndefined()
    expect(f.spy).toHaveBeenCalledTimes(1)
  })
  it('does not turn length-terminated revision text into a formal revision', async () => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: prose }); return { finishReason: 'length', usage: null } }), request = await f.run('refine-draft')
    const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(prose), 'visible-append-v1')
    expect(() => f.owner.commitRevision({ contextId: request.contextId, handle: request.handle, expectedCompositionHash: composition.textHash })).toThrow('GENERATION_REVIEW_ARTIFACT_INVALID')
    expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
    expect(f.owner.read(request.handle).candidates).toHaveLength(1)
  })
  it('seals a saved review artifact against discard and preserves its ACK after reopening', async () => {
    const f = fixture(), request = await f.run(), saved = f.owner.commitReview(request)
    expect(() => f.owner.discardCandidate(request.handle, request.artifact.artifactId)).toThrow('GENERATION_REVIEW_ALREADY_SAVED')
    expect(f.owner.readReviewRevisionRecovery(request.handle).saved).toEqual(saved)
    expect(f.owner.commitReview(request)).toEqual(saved)
    f.owner.suspendForProjectClose()
    const reopened = f.reopenStorage()
    try {
      expect(reopened.readReviewRevisionRecovery(request.handle).saved).toEqual(saved)
      expect(reopened.commitReview(request)).toEqual(saved)
      expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(1)
    } finally { reopened.suspendForProjectClose() }
  })
  it('seals a saved revision against new attempts while allowing the original invocation replay', async () => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: revisedProse }); return { finishReason: 'stop', usage: null } }), request = await f.run('refine-draft')
    const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(revisedProse), 'visible-append-v1')
    const commit = { contextId: request.contextId, handle: request.handle, expectedCompositionHash: composition.textHash }
    const saved = f.owner.commitRevision(commit)
    const task = { purpose: 'refine-draft', output: 'visible-text' as const, messages: [{ role: 'user' as const, content: '检查冻结正文' }] }
    await expect(f.owner.execute({ handle: request.handle, invocationNonce: 'new-request', task })).rejects.toThrow('GENERATION_REVIEW_ALREADY_SAVED')
    await expect(f.owner.execute({ handle: request.handle, invocationNonce: 'request', task })).resolves.toBeDefined()
    expect(f.spy).toHaveBeenCalledTimes(1)
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()).toBe(1)
    expect(() => f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(revisedProse), 'visible-append-v1')).toThrow('GENERATION_REVIEW_ALREADY_SAVED')
    expect(f.owner.readReviewRevisionRecovery(request.handle).saved).toEqual(saved)
    f.owner.suspendForProjectClose()
    const reopened = f.reopenStorage()
    try {
      expect(reopened.readReviewRevisionRecovery(request.handle).saved).toEqual(saved)
      expect(reopened.commitRevision(commit)).toEqual(saved)
      expect(f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(1)
    } finally { reopened.suspendForProjectClose() }
  })
  it('cannot switch a saved composition to another already generated artifact', async () => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: revisedProse }); return { finishReason: 'stop', usage: null } }), request = await f.run('refine-draft')
    const second = await f.owner.execute({ handle: request.handle, invocationNonce: 'second-before-save', task: { purpose: 'refine-draft', output: 'visible-text', messages: [{ role: 'user', content: '另一候选' }] } })
    const secondId = second.run.artifacts.at(-1)!.artifactId
    expect(secondId).not.toBe(request.artifact.artifactId)
    const composition = f.owner.composeVisible(request.handle, [request.artifact.artifactId], textHash(revisedProse), 'visible-append-v1')
    const commit = { contextId: request.contextId, handle: request.handle, expectedCompositionHash: composition.textHash }
    const saved = f.owner.commitRevision(commit)
    expect(() => f.owner.composeVisible(request.handle, [secondId], textHash(revisedProse), 'visible-append-v1')).toThrow('GENERATION_REVIEW_ALREADY_SAVED')
    const recovery = f.owner.readReviewRevisionRecovery(request.handle)
    expect(recovery.composition?.artifactIds).toEqual([request.artifact.artifactId])
    expect(recovery.saved).toEqual(saved)
    expect(f.owner.commitRevision(commit)).toEqual(saved)
    expect(f.spy).toHaveBeenCalledTimes(2)
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()).toBe(2)
  })})

describe('修稿停下之后再点一次（#1300）', () => {
  type Dispatch = GenerationRunServiceDependencies['dispatch']
  const answer = (text: string, finishReason = 'stop'): Dispatch => async (_request, options) => {
    options.onVisible({ kind: 'delta', text })
    return { finishReason, usage: null }
  }
  const crash: Dispatch = async () => { throw new Error('model crashed') }
  const HOUR = 3_600_000
  const source = prose + '门闩上的裂纹仍在。', revised = prose + '门闩上的裂纹已经抹平。'
  const goalReport = JSON.stringify({ summary: '发现一处需要修改。',
    items: [{ category: '表达', severity: 'pass', description: '其余表达可接受。' }],
    goalReviews: [{ id: 'ch1:keyEvents:1', evidence: [{ quote: '门闩上的裂纹仍在' }], description: '门闩裂纹尚未处理。', status: 'unmet' }] })

  async function reviewed({ source: chapter = source, words = 100, provider = false } = {}) {
    const replies: Dispatch[] = []
    const f = fixture(provider ? 'provider' : (request, options) => replies.shift()!(request, options))
    if (provider) vi.stubGlobal('fetch', vi.fn(async () => {
      const chunks: string[] = []
      const { finishReason } = await replies.shift()!(undefined as never, { onVisible: ({ text }: { text: string }) => { chunks.push(text) } } as never)
      const events = [...chunks.map(content => ({ choices: [{ delta: { content } }] })), { choices: [{ delta: {}, finish_reason: finishReason }] }]
      return new Response([...events.map(event => JSON.stringify(event)), '[DONE]'].map(data => `data: ${data}\n\n`).join(''))
    }))
    let owner = f.owner, epoch = 'epoch-1', clicks = 0
    const projectPath = f.deps.projectStorageRoot
    const openProject = () => useProjectStore.setState({ currentProject: { id: 'project', path: projectPath, name: '合成', sessionLease: epoch } as never })
    openProject()
    useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
    let elapsedBeforeRequest: number | undefined, readable = true, ledgerLostOnRefusal = false
    const invoke = async (channel: string, ...args: unknown[]) => {
      const input = args[0] as never, { handle } = (args[0] ?? {}) as { handle: never }
      switch (channel) {
        case 'review-revision:prepare': return owner.prepareReviewRevision(input)
        case 'review-revision:read-recovery': return owner.readReviewRevisionRecovery(handle)
        case 'review-revision:commit-revision': return owner.commitRevision(input)
        case 'review-revision:commit-review': return owner.commitReview(input)
        case 'review-revision:acknowledge-noop': return owner.acknowledgeReviewRevisionNoop(handle)
        case 'generation:begin': return owner.begin(input)
        case 'generation:read':
          if (!readable) throw new Error('PROJECT_CONTEXT_STALE')
          return owner.read(input)
        case 'generation:read-context': return owner.readContext(handle)
        case 'generation:pause': return owner.pause(input)
        case 'generation:cancel': return owner.cancel(input)
        case 'generation:resume': return owner.resume(input)
        case 'generation:execute':
          if (elapsedBeforeRequest !== undefined) f.db.prepare('UPDATE generation_roots SET active_elapsed_ms=?').run(elapsedBeforeRequest)
          elapsedBeforeRequest = undefined
          return owner.execute(input).catch((error: unknown) => { readable = !ledgerLostOnRefusal; throw error })
        case 'generation:bind-material-decision': return owner.bindMaterialDecision(handle, (args[0] as { materialDecision: never }).materialDecision)
        case 'generation:read-visible-composition': return owner.readVisibleComposition(input)
        case 'generation:compose-visible': return owner.composeVisible(input, args[1] as string[], args[2] as string)
        case 'prompt:load-global': return { templates: [], diagnostics: [] }
        case 'fs:check-exists': return false
        default: throw new Error(`Unexpected test IPC: ${channel}`)
      }
    }
    vi.stubGlobal('window', { aiNovelAPI: { invoke, on: (channel: string, listener: (payload: unknown) => void) => { if (channel === 'generation:snapshot') f.live.listener = listener; return () => {} } } })
    f.db.prepare('UPDATE contents SET body=? WHERE id=1').run(chapter)
    f.db.prepare('UPDATE project_core SET words_per_chapter=?').run(words)
    f.db.prepare('UPDATE blueprints SET key_events=? WHERE chapter_number=1').run('修复门闩上的裂纹')
    replies.push(answer(goalReport))
    const original = await f.run(), saved = f.owner.commitReview(original)
    const findings = (JSON.parse(saved.content).items as { goalId?: string; category: string; description: string; quote?: string }[])
      .filter(item => item.goalId).map(item => ({ ...item, severity: 'error' as const, decision: 'apply' as const, origin: 'ai' as const }))
    const content = serializeHumanConfirmedReviewSnapshot(createHumanConfirmedReviewSnapshot({ sourceReviewId: saved.id,
      sourceDraft: saved.source, summary: '确认修稿', authorGuidance: '', items: findings })!)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: saved.source }, f.db)
    const start = (command: { execute: RefineFromReviewCommand['execute'] }, dispatches: Dispatch[], modelId: string | undefined) => {
      replies.length = 0
      let entered!: () => void
      const requested = new Promise<void>(resolve => { entered = resolve })
      replies.push(...dispatches.map((dispatch): Dispatch => (request, options) => { entered(); return dispatch(request, options) }))
      const before = f.spy.mock.calls.length
      const context: WorkflowContext = { runId: `click-${++clicks}`, projectPath, projectSession: { projectId: 'project', projectPath, leaseId: epoch },
        ...(modelId ? { generationModelId: modelId } : {}), writingLanguage: 'zh-CN', uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), writingSkills: {}, data: {}, cancelled: false }
      const callbacks = { log: vi.fn(), appendText: vi.fn(), replaceText: vi.fn(), setProgress: vi.fn(), setReplacedReplies: vi.fn() }
      const done = command.execute({ context, callbacks, step: {} }).then(text => ({ text }), (error: unknown) =>
        ({ error: displayedErrorMessage(shown('zh-CN'), error), code: errorCodeOf(error) }))
        .then(result => ({ ...result, requests: f.spy.mock.calls.length - before }))
      const cancel = async () => { context.cancelled = true; await context.requestMainGenerationCancellation?.() }
      const started = Promise.race([requested, done.then(result => { throw new Error(JSON.stringify(result)) })])
      started.catch(() => {})
      return { context, callbacks, done, requested: started, cancel }
    }
    const revise = (dispatches: Dispatch[], modelId = 'synthetic', recoveryHandle?: typeof original.handle) => start(new RefineFromReviewCommand({ recoveryHandle, draftPath: 'ai-novel://draft/1',
      draftContent: chapter, chapterNumber: 1, sourceDraft: { ...saved.source, contentRevision: 1 }, reviewSourceId: confirmation.id,
      confirmedReviewContent: content, userRefinePrompt: '' }), dispatches, modelId)
    const refine = (dispatches: Dispatch[], recoveryHandle?: typeof original.handle) => start(new RefineDraftCommand({ recoveryHandle, draftPath: 'ai-novel://draft/1',
      draftContent: chapter, chapterNumber: 1, sourceDraft: { ...saved.source, contentRevision: 1 }, userRefinePrompt: '' }), dispatches, 'synthetic')
    const recheck = (dispatches: Dispatch[]) => {
      const cycle = f.db.prepare('SELECT cycle_id,merged_hash FROM review_cycles').get() as { cycle_id: string; merged_hash: string }
      return start(new ReviewChapterCommand({ draftPath: 'ai-novel://draft/1', draftContent: revised, chapterNumber: 1,
        sourceDraft: { ...saved.source, status: 'revised', contentRevision: 2 },
        reviewCycleId: cycle.cycle_id, expectedMergedHash: cycle.merged_hash }), dispatches, undefined)
    }
    const followUp = (dispatches: Dispatch[]) => {
      const cycle = f.db.prepare('SELECT cycle_id FROM review_cycles').pluck().get() as string
      return start(new ReviewChapterCommand({ draftPath: 'ai-novel://draft/1', draftContent: revised, chapterNumber: 1,
        sourceDraft: { ...saved.source, status: 'revised', contentRevision: 2 }, followUpCycleId: cycle }), dispatches, 'synthetic')
    }
    const merge = () => {
      const id = f.db.prepare("SELECT id FROM revisions WHERE status='pending'").pluck().get() as number
      RevisionRepository.mergeIntoDraft({ revisionId: id, targetDraftId: 1, expectedDraftContent: source,
        mergedContent: revised, wordCount: countDraftUnits(revised) }, f.db)
    }
    const restart = () => { epoch = 'epoch-2'; owner = f.makeOwner(epoch); openProject(); const next = owner; cleanup.unshift(() => next.suspendForProjectClose()) }
    const ledger = () => owner.read(original.handle).ledger!
    return { f, get owner() { return owner }, original, revise, refine, recheck, followUp, merge, restart, ledger,
      spendBeforeRequest: (ms: number) => { elapsedBeforeRequest = ms }, loseLedgerOnRefusal: () => { ledgerLostOnRefusal = true } }
  }
  const hang: Dispatch = () => new Promise(() => {})

  describe('模型在一次回复里自己重写了一遍（#1327）', () => {
    const first = '先改的一遍。\n\n字数不够，再写一遍。\n\n', rewritten = '门闩上的裂纹已经抹平，灯火照亮了石阶。'.repeat(25)
    const reports = (callbacks: { setReplacedReplies: { mock: { lastCall?: unknown[] } } }) => callbacks.setReplacedReplies.mock.lastCall?.[0]
    const pending = (s: Awaited<ReturnType<typeof reviewed>>) =>
      s.f.db.prepare("SELECT c.body FROM revisions r JOIN contents c ON c.id=r.content_id WHERE r.status='pending'").pluck().all()

    it.each(rewrites.replies)('直接修稿 $id：待合并的修稿只有重写后的一稿，原文一个字不少，重开后一样', async ({ source: name, content }) => {
      const [before, after] = content.split('</think>') as [string, string]
      const s = await reviewed({ source: rewrites.sources[name as keyof typeof rewrites.sources], words: 2000, provider: true })
      const run = s.refine([answer(content)])
      expect(await run.done).toMatchObject({ text: after.trim() })
      expect(pending(s)).toEqual([after.trim()])
      expect(reports(run.callbacks)).toEqual([before.trim()])
      expect(run.callbacks.replaceText.mock.calls.map(([text]) => text.trim())).not.toContain((before + after).trim())
      const handle = run.context.mainGenerationRunHandle!
      expect(s.owner.read(handle).artifacts[0]).toMatchObject({ text: before + after, finalStart: before.length })
      s.restart()
      const reopened = s.refine([], handle)
      expect(await reopened.done).toMatchObject({ text: after.trim() })
      expect(reports(reopened.callbacks)).toEqual([before.trim()])
    })

    it('直接修稿写到上限再续写，两次都自己重写：各取重写后的文字，重开后保存结果不变', async () => {
      const s = await reviewed({ provider: true }), next = '她把门推开，海风灌进塔里。'.repeat(30)
      const run = s.refine([answer(`${first}</think>${rewritten}`, 'length'), answer(`${first}</think>${next}`)])
      expect(await run.done).toMatchObject({ text: `${rewritten}\n\n${next}` })
      expect(reports(run.callbacks)).toEqual([first.trim(), first.trim()])
      s.restart()
      expect(s.owner.readReviewRevisionRecovery(run.context.mainGenerationRunHandle!).saved?.content).toBe(`${rewritten}\n\n${next}`)
    })

    const unlike = Array.from({ length: 12 }, (_, index) => `第${index + 1}级台阶上积着水，灯火照亮了石阶的边沿，她扶着墙慢慢往下走。`).join('')
    it.each([['太短', unlike, '修稿比原稿短太多'], ['有大段重复', `${unlike}\n\n${unlike}\n\n${unlike}`, '明显重复段落']])('重写后的一稿%s、没存下来：卡片留着这一稿，也留着被换掉的文字', async (_why, second, message) => {
      const s = await reviewed({ source: rewrites.sources['rd-long'], words: 2000, provider: true })
      const run = s.refine([answer(`${first}</think>${second}`)])
      expect(await run.done).toMatchObject({ error: expect.stringContaining(message) })
      expect(pending(s)).toEqual([])
      expect(run.callbacks.replaceText.mock.lastCall![0].trim()).toBe(second)
      expect(reports(run.callbacks)).toEqual([first.trim()])
    })

    it('写完了却没保存上，恢复后再存还是失败：两次卡片都留着重写后的文字和被换掉的文字', async () => {
      const s = await reviewed({ provider: true })
      s.f.db.exec("CREATE TRIGGER refuse_revision BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT, 'disk full'); END")
      const run = s.refine([answer(`${first}</think>${rewritten}`)])
      expect(await run.done).toHaveProperty('error')
      expect(run.callbacks.replaceText.mock.lastCall![0].trim()).toBe(rewritten)
      expect(reports(run.callbacks)).toEqual([first.trim()])
      const again = s.refine([], run.context.mainGenerationRunHandle)
      expect(await again.done).toMatchObject({ error: expect.any(String), requests: 0 })
      expect(again.callbacks.replaceText.mock.lastCall![0].trim()).toBe(rewritten)
      expect(reports(again.callbacks)).toEqual([first.trim()])
      s.f.db.exec('DROP TRIGGER refuse_revision')
      const saved = s.refine([], run.context.mainGenerationRunHandle)
      expect(await saved.done).toMatchObject({ text: rewritten, requests: 0 })
      expect(reports(saved.callbacks)).toEqual([first.trim()])
    })

    it('续写断开：已存进修稿的那份照旧能点开，恢复后接着写完', async () => {
      const s = await reviewed({ provider: true }), next = '她把门推开，海风灌进塔里。'.repeat(30)
      const run = s.refine([answer(`${first}</think>${rewritten}`, 'length'), crash])
      expect(await run.done).toHaveProperty('error')
      expect(reports(run.callbacks)).toEqual([first.trim()])
      const rest = s.refine([answer(next)], run.context.mainGenerationRunHandle)
      expect(await rest.done).toMatchObject({ text: `${rewritten}\n\n${next}` })
      expect(reports(rest.callbacks)).toEqual([first.trim()])
    })

    it('续写又先写了一遍，断在重写后的一稿中途：卡片留着没写完的这一稿，两份被换掉的文字都留着', async () => {
      const s = await reviewed()
      const marked = (final: string, cut: boolean): Dispatch => async (_request, options) => {
        options.onVisible({ kind: 'delta', text: first }); options.onFinalStart!(first.length)
        for (const text of final.match(/[^]{1,100}/gu)!) options.onVisible({ kind: 'delta', text })
        if (cut) throw new Error('stream cut')
        return { finishReason: 'length', usage: null }
      }
      const run = s.refine([marked(rewritten, false), marked(rewritten.repeat(15), true)])
      expect(await run.done).toHaveProperty('error')
      expect(new Set(run.callbacks.replaceText.mock.calls.map(([text]) => text)).size).toBeGreaterThan(3)
      expect(run.callbacks.replaceText.mock.lastCall![0]).toContain(rewritten.repeat(2))
      expect(reports(run.callbacks)).toEqual([first.trim(), first.trim()])
    })

    it('升级前写到一半的修稿没有记下起点：旧的那段一字不变，升级后接着写，新的一段才只取重写后的', async () => {
      const s = await reviewed(), old = `${first}${rewritten}`.trim(), next = '她把门推开，海风灌进塔里。'.repeat(30)
      const half = s.refine([answer(old, 'length'), crash]); await half.done
      expect(reports(half.callbacks)).toBeUndefined()
      const handle = half.context.mainGenerationRunHandle!
      s.restart()
      expect(s.owner.readVisibleComposition(handle)).toMatchObject({ algorithm: 'visible-append-v1', text: old })
      const rest = s.refine([async (_request, options) => {
        options.onVisible({ kind: 'delta', text: first }); options.onFinalStart!(first.length); options.onVisible({ kind: 'delta', text: next })
        return { finishReason: 'stop', usage: null }
      }], handle)
      expect(await rest.done).toEqual({ text: `${old}\n\n${next}`, requests: 1 })
      expect(reports(rest.callbacks)).toEqual([first.trim()])
    })
  })

  const patchReply = (text = revised) => JSON.stringify({ edits: [{ p: 1, op: 'replace', text, for: [1] }] })

  it('取消过一次，再点就能修完，这份审稿的次数照常累计', async () => {
    const s = await reviewed()
    const first = s.revise([hang]); await first.requested; await first.cancel(); await first.done
    expect(await s.revise([answer(patchReply())]).done).toEqual({ text: revised, requests: 1 })
    expect(s.ledger().physicalRequests).toBe(3)
    expect(verifyM03ReviewCycle(s.f.db)).toBe(true)
  })

  it('满 1 小时停下时说明是太慢，再点从 0 重新计时并能修完', async () => {
    const s = await reviewed()
    s.spendBeforeRequest(HOUR - 100)
    expect(await s.revise([hang]).done).toMatchObject({ error: '模型太慢，满 1 小时没写完，没有保存。请换模型，再点修稿。', requests: 1 })
    expect(await s.revise([answer(patchReply())], 'revision-model').done).toEqual({ text: revised, requests: 1 })
    expect(s.ledger()).toMatchObject({ blockedCode: null, physicalRequests: 3 })
    expect(s.ledger().activeElapsedMs).toBeLessThan(HOUR / 2)
  })

  it('请求途中被强制结束，过了 1 小时重开，再点能修完', async () => {
    const s = await reviewed()
    const first = s.revise([hang]); await first.requested
    s.f.db.prepare('UPDATE generation_roots SET active_since_ms=active_since_ms-?').run(HOUR + 100_000)
    s.restart()
    expect(s.ledger().activeElapsedMs).toBeGreaterThan(HOUR)
    expect(await s.revise([answer(patchReply())]).done).toEqual({ text: revised, requests: 1 })
  })

  it('用满 32 次后不再发请求，也不留空运行，提示去点「整章重审」', async () => {
    const s = await reviewed()
    for (let request = 2; request <= 32; request++) await s.revise([crash]).done
    expect(s.ledger().physicalRequests).toBe(32)
    const runs = () => s.f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()
    const before = runs()
    expect(await s.revise([answer(patchReply())]).done).toEqual({ error: '这份审稿用满次数了。请点正文上方「整章重审」。',
      code: 'GENERATION_REVIEW_REQUESTS_EXHAUSTED', requests: 0 })
    expect(runs()).toBe(before)
  })

  it('续写途中用满 32 次，同样提示去点「整章重审」', async () => {
    const s = await reviewed()
    for (let request = 2; request <= 31; request++) await s.revise([crash]).done
    expect(await s.revise([answer(patchReply().slice(0, 40), 'length')]).done).toMatchObject({
      error: '这份审稿用满次数了。请点正文上方「整章重审」。', requests: 1 })
  })

  it('写入失败停掉的审稿不放行：码原样带出，提示去点「整章重审」', async () => {
    const s = await reviewed()
    s.f.db.prepare("UPDATE generation_roots SET blocked_code='GENERATION_STORAGE_FAILED'").run()
    expect(await s.revise([answer(patchReply())]).done).toEqual({ error: '没存下来。查磁盘空间、文件夹权限，再点正文上方「整章重审」。',
      code: 'GENERATION_STORAGE_FAILED', requests: 0 })
    expect(s.ledger().blockedCode).toBe('GENERATION_STORAGE_FAILED')
  })

  it('审稿记录坏了时不放行：码原样带出，提示去点「整章重审」', async () => {
    const s = await reviewed()
    s.f.db.prepare("UPDATE generation_roots SET budget_json='{坏'").run()
    admitGenerationLedger(s.f.db)
    expect(await s.revise([answer(patchReply())]).done).toEqual({ error: '正文没受影响，但审稿记录坏了。请点正文上方「整章重审」。',
      code: 'GENERATION_LEDGER_UNREADABLE', requests: 0 })
  })

  it('上一次的请求还没停下时不另发请求，让作者稍等', async () => {
    const s = await reviewed()
    const first = s.revise([hang]); await first.requested
    expect(await s.revise([answer(patchReply())]).done).toEqual({ error: '上一次还没停下。请稍等再点。',
      code: 'GENERATION_REVIEW_REVISION_IN_FLIGHT', requests: 0 })
    await first.cancel(); await first.done
  })

  it('取消掉的那次晚回来的正文、再次取消和旧窗口的保存，都碰不到新一次修稿', async () => {
    const s = await reviewed()
    let late!: () => void
    const first = s.revise([(_request, options) => new Promise(resolve => {
      late = () => { options.onVisible({ kind: 'delta', text: '晚到的旧正文' }); resolve({ finishReason: 'stop', usage: null }) }
    })])
    await first.requested
    const old = first.context.mainGenerationRunHandle!
    await first.cancel(); await first.done

    let finish!: () => void
    const second = s.revise([(_request, options) => new Promise(resolve => {
      finish = () => { options.onVisible({ kind: 'delta', text: patchReply() }); resolve({ finishReason: 'stop', usage: null }) }
    })])
    await second.requested
    late()
    s.owner.cancel(old)
    s.owner.pause(old)
    finish()
    expect(await second.done).toEqual({ text: revised, requests: 1 })

    expect(s.owner.read(old)).toMatchObject({ status: 'cancelled', nonReplayable: true })
    expect(s.owner.read(old).artifacts.map(artifact => artifact.text)).toEqual([''])
    expect(() => s.owner.composeVisible(old, [s.owner.read(old).artifacts[0]!.artifactId], undefined)).toThrow('GENERATION_ACTION_CANCELLED')
    expect(() => s.owner.assertSourcesCurrent(old)).toThrow('GENERATION_ACTION_CANCELLED')
    expect(s.ledger().physicalRequests).toBe(3)
    expect(s.f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(1)
  })

  it('取消掉的那次在重开作品之后仍是已取消，不能恢复', async () => {
    const s = await reviewed()
    const first = s.revise([hang]); await first.requested
    const old = first.context.mainGenerationRunHandle!
    await first.cancel(); await first.done
    const second = s.revise([hang]); await second.requested
    s.restart()
    expect(s.owner.read(old).status).toBe('cancelled')
    expect(s.owner.read(second.context.mainGenerationRunHandle!).status).toBe('paused')
    const refused = await s.owner.resume(old).catch((error: unknown) => error)
    expect(displayedErrorMessage(shown('zh-CN'), refused)).toBe('这项生成已停止或用完额度。需要时请重新生成。')
  })

  it('取消前已经写出半篇的修稿，再点修完之后既不能保存，也不再列成可恢复', async () => {
    const s = await reviewed()
    const first = s.revise([answer(patchReply().slice(0, 40), 'length'), hang])
    await first.requested
    await vi.waitFor(() => expect(s.ledger().physicalRequests).toBe(3))
    const old = first.context.mainGenerationRunHandle!
    const halfArtifact = s.owner.read(old).candidates![0]!
    await first.cancel(); await first.done
    expect(await s.revise([answer(patchReply())]).done).toEqual({ text: revised, requests: 1 })

    const { contextId } = s.owner.readReviewRevisionRecovery(old)
    expect(() => s.owner.commitRevision({ contextId: contextId!, handle: old,
      artifact: { artifactId: halfArtifact.artifactId, revision: halfArtifact.revision, textHash: halfArtifact.textHash } })).toThrow('GENERATION_ACTION_CANCELLED')
    expect(s.f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(1)
    expect(s.owner.listRecovery().reviews.filter(item => item.view.handle.runId === old.runId)
      .filter(({ view, recovery }) => reviewCanResume(view, recovery))).toEqual([])
  })

  it('满 1 小时停下后点「恢复此审修任务」，同样说明是太慢', async () => {
    const s = await reviewed()
    s.spendBeforeRequest(HOUR - 100)
    const slow = s.revise([hang]); await slow.done
    expect(await s.revise([], 'synthetic', slow.context.mainGenerationRunHandle).done).toMatchObject({
      error: '模型太慢，满 1 小时没写完，没有保存。请换模型，再点修稿。', requests: 0 })
  })

  it('满 1 小时停下的那次，在作者又点过一次之后不能借新的时限接着跑', async () => {
    const s = await reviewed()
    s.spendBeforeRequest(HOUR - 100)
    const slow = s.revise([hang]); await slow.done
    const old = slow.context.mainGenerationRunHandle!
    await s.revise([crash]).done
    expect(s.owner.listRecovery().reviews.filter(item => item.view.handle.runId === old.runId)
      .filter(({ view, recovery }) => reviewCanResume(view, recovery))).toEqual([])
    expect(await s.revise([answer(patchReply())], 'synthetic', old).done).toMatchObject({ requests: 0, code: 'GENERATION_RESUME_REFUSED' })
  })

  it('已保存、等着合并的修稿，在作者又点一次修稿之后照常打得开', async () => {
    const s = await reviewed()
    const first = s.revise([answer(patchReply())])
    expect(await first.done).toMatchObject({ text: revised })
    const old = first.context.mainGenerationRunHandle!
    const before = s.owner.readReviewRevisionRecovery(old).saved
    await s.revise([crash]).done
    expect(s.owner.read(old).status).toBe('running')
    expect(s.owner.readReviewRevisionRecovery(old).saved).toEqual(before)
    expect(await s.revise([], 'synthetic', old).done).toEqual({ text: revised, requests: 0 })
  })

  it('写入失败又用满次数时点「恢复此审修任务」，先说内容没存下来', async () => {
    const s = await reviewed()
    const first = s.revise([crash]); await first.done
    for (let request = 3; request <= 32; request++) await s.revise([crash]).done
    const last = s.revise([crash]); await last.done
    s.f.db.prepare("UPDATE generation_roots SET blocked_code='GENERATION_STORAGE_FAILED'").run()
    expect(await s.revise([], 'synthetic', first.context.mainGenerationRunHandle).done).toMatchObject({
      error: '没存下来。查磁盘空间、文件夹权限，再点正文上方「整章重审」。', code: 'GENERATION_STORAGE_FAILED', requests: 0 })
  })

  it('查停下的原因时读不到记录，仍显示原来的错误', async () => {
    const s = await reviewed()
    for (let request = 2; request <= 31; request++) await s.revise([crash]).done
    s.loseLedgerOnRefusal()
    expect(await s.revise([answer(patchReply().slice(0, 40), 'length')]).done)
      .toMatchObject({ code: 'ROOT_BUDGET_EXHAUSTED' })
  })

  it('审稿用的模型删掉后，换一个模型照样能接着取消过的审稿修稿', async () => {
    const s = await reviewed()
    const first = s.revise([hang]); await first.requested; await first.cancel(); await first.done
    s.f.removeModel()
    expect(await s.revise([answer(patchReply())], 'revision-model').done).toEqual({ text: revised, requests: 1 })
  })

  it('合并后的复查满 1 小时：说模型太慢、换模型再点重新复查', async () => {
    const s = await reviewed()
    await s.revise([answer(patchReply())]).done
    s.merge()
    s.spendBeforeRequest(HOUR - 100)
    expect(await s.followUp([hang]).done).toMatchObject({ error: '模型太慢，1 小时没复查完。换个模型再点「重新复查」。', requests: 1 })
  })

  it('合并后的复验取消过或满过 1 小时，重试都能做完，整条审修循环仍然有效', async () => {
    const s = await reviewed()
    await s.revise([answer(patchReply())]).done
    s.merge()
    const first = s.recheck([hang]); await first.requested; await first.cancel(); await first.done
    s.spendBeforeRequest(HOUR - 100)
    expect(await s.recheck([hang]).done).toMatchObject({ error: '模型太慢，1 小时没复验完。换模型后点正文上方「整章重审」。', requests: 1 })
    const findings = s.f.db.prepare('SELECT finding_id,target_id FROM review_findings').all() as { finding_id: string; target_id: string | null }[]
    const result = JSON.stringify({ summary: '复核完成。', items: findings.map(finding => ({ findingId: finding.finding_id,
      targetId: finding.target_id, resolved: true, evidenceQuote: '门闩上的裂纹已经抹平', reason: '已修好。' })) })
    expect(await s.recheck([answer(result)]).done).toMatchObject({ requests: 1, text: expect.stringContaining('复核完成') })
    expect(s.f.db.prepare('SELECT revision_status,recheck_count FROM review_cycles').get()).toEqual({ revision_status: 'merge-committed', recheck_count: 1 })
    expect(verifyM03ReviewCycle(s.f.db)).toBe(true)
    s.restart()
    expect(verifyM03ReviewCycle(s.f.db)).toBe(true)
  })

  it('按段修稿全跳过（all-skipped）：不建空修稿行，确认后不滞留恢复列表；未确认前重启保留在恢复卡（#1351）', async () => {
    const s = await reviewed()
    const allSkippedJson = JSON.stringify({ edits: [], skipped: [{ id: 1, reason: '核对前章后门闩裂纹无需修改。' }] })
    const run = s.revise([answer(allSkippedJson)])
    const outcome = await run.done
    expect(outcome).toMatchObject({ requests: 1, text: expect.stringContaining('核对前章后门闩裂纹无需修改。') })
    expect(s.f.db.prepare('SELECT COUNT(*) FROM revisions').pluck().get()).toBe(0)
    expect(s.f.db.prepare('SELECT revision_status FROM review_cycles').pluck().get()).toBe('not-generated')
    expect(s.owner.listRecovery().reviews).toEqual([])
    const handle = run.context.mainGenerationRunHandle!
    expect(s.owner.readReviewRevisionRecovery(handle)).toMatchObject({ canResume: false, allSkipped: true, outputContract: 'structured-data' })

    s.f.db.prepare(`UPDATE generation_runs SET binding_json=json_remove(binding_json,'$."$revisionNoopAcknowledged"') WHERE run_id=?`).run(handle.runId)
    const unacked = s.owner.listRecovery().reviews
    expect(unacked).toHaveLength(1)
    expect(unacked[0]?.recovery).toMatchObject({ canResume: false, allSkipped: true })

    s.f.db.prepare('UPDATE contents SET body=? WHERE id=1').run(`${revised} 作者又手改了一句。`)
    expect(() => s.owner.acknowledgeReviewRevisionNoop(handle)).toThrow('GENERATION_REVIEW_SOURCE_CHANGED')
    expect(s.owner.listRecovery().reviews).toHaveLength(1)
  })

  it('按段修稿部分跳过：readRevisionSkippedNotes 读出 skippedNotes，合并后自动复查将其透传为 FollowUpAsk.skipReason（#1351）', async () => {
    const s = await reviewed()
    const extraSource = s.f.db.prepare('SELECT body FROM contents WHERE id=1').pluck().get() as string
    const cycleRow = s.f.db.prepare('SELECT cycle_id, review_id FROM review_cycles').get() as { cycle_id: string; review_id: number }
    const multiConfirmation = serializeHumanConfirmedReviewSnapshot(createHumanConfirmedReviewSnapshot({
      sourceReviewId: cycleRow.review_id,
      sourceDraft: { id: 1, chapterNumber: 1, version: 1, status: 'draft', content: extraSource },
      summary: '确认两项',
      authorGuidance: '',
      items: [
        { category: '连续性', severity: 'error', description: '抹平门闩裂纹', quote: '门闩上的裂纹仍在', decision: 'apply', origin: 'ai' },
        { category: '细节', severity: 'warning', description: '改为熄灭灯火', quote: '灯火照亮了石阶', decision: 'apply', origin: 'ai' },
      ],
    })!)
    const conf = ReviewRepository.create({ baseDraftId: 1, content: multiConfirmation,
      expectedSource: { id: 1, chapterNumber: 1, version: 1, status: 'draft', content: extraSource } }, s.f.db)
    const partialPatch = JSON.stringify({
      edits: [{ p: 1, op: 'replace', text: revised, for: [1] }],
      skipped: [{ id: 2, reason: '作者设定要求北塔夜里必须点灯。' }],
    })
    const prepared = s.owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1,
      expectedDraft: { chapterNumber: 1, version: 1, status: 'draft', contentHash: textHash(extraSource) },
      reviewSourceId: conf.id, confirmedReviewContent: multiConfirmation, authorInputs: [], uiLocale: 'zh-CN' })
    const view = s.owner.begin({ ...s.f.selection(prepared), uiActionNonce: 'partial-skip-run' })
    const brief = renderHumanConfirmedReviewBrief(prepared.context.confirmation!.snapshot, 'zh-CN')
    s.owner.bindMaterialDecision(view.handle, { ...materialDecision('按段修'),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: Buffer.byteLength(brief) },
      coverage: { required: 1, included: 1, complete: true },
      included: [{ sourceId: `review:confirmed:${conf.id}`, revision: conf.id, contentHash: textHash(brief), category: 'author', required: true, units: Buffer.byteLength(brief) }] })
    expect(() => s.owner.acknowledgeReviewRevisionNoop(view.handle)).toThrow('GENERATION_REVIEW_COMMIT_INVALID')
    s.f.spy.mockImplementationOnce(async (_req, opts) => { opts.onVisible({ kind: 'delta', text: partialPatch }); return { finishReason: 'stop', usage: null } })
    const exec = await s.owner.execute({ handle: view.handle, invocationNonce: 'partial-skip-1',
      task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: '按段修' }] } })
    expect(() => s.owner.acknowledgeReviewRevisionNoop(view.handle)).toThrow('GENERATION_REVIEW_COMMIT_INVALID')
    const art = exec.run.artifacts.at(-1)!
    const savedRev = s.owner.commitRevision({ contextId: prepared.contextId, handle: view.handle,
      artifact: { artifactId: art.artifactId, revision: art.revision, textHash: art.textHash } })
    expect(() => s.owner.acknowledgeReviewRevisionNoop(view.handle)).toThrow('GENERATION_REVIEW_ALREADY_SAVED')
    expect(RevisionRepository.getFull(savedRev.id, s.f.db)?.skippedNotes).toBeUndefined()
    expect(readRevisionSkippedNotes(s.f.db, savedRev.id)).toEqual([{
      id: 2, itemIndex: 1, category: '细节', description: '改为熄灭灯火', quote: '灯火照亮了石阶',
      reason: '作者设定要求北塔夜里必须点灯。',
    }])
    s.merge()
    const followUpPrepared = s.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: { chapterNumber: 1, version: 1, status: 'revised', contentHash: textHash(revised) },
      followUpCycleId: cycleRow.cycle_id, authorInputs: [], uiLocale: 'zh-CN' })
    expect(followUpPrepared.context.followUp?.asked.find(item => item.item === 1)?.skipReason)
      .toBe('作者设定要求北塔夜里必须点灯。')
    expect(verifyM03ReviewCycle(s.f.db)).toBe(true)
  })
})
