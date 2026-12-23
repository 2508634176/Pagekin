import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initializeLegacyBaselineSchema } from '../../migrations/baseline-schema'
import { getDesktopMigrationRegistry, CURRENT_DESKTOP_SCHEMA_VERSION } from '../../migrations/desktop-registry'
import { SqliteSchemaAdapter } from '../../migrations/sqlite-schema-adapter'
import { migrateSchema } from '../../migrations/runner'
import { createMainGenerationOwner } from '../main-generation-owner'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { ReviewRepository } from '../../repositories/review-repository'
import { RevisionRepository } from '../../repositories/revision-repository'
import { admitGenerationLedger } from '../../repositories/generation-ledger-admission'
import { textHash } from '../../repositories/generation-run-repository'
import { getProjectDb } from '../../database'
import { generationOutputContract, type BeginGenerationRequest } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { GenerationRunServiceDependencies } from '../generation-run-service'
import type { PrepareReviewRevisionRequest } from '../../../src/shared/review-revision-generation'
import { createHumanConfirmedReviewSnapshot, renderHumanConfirmedReviewBrief, serializeHumanConfirmedReviewSnapshot } from '../../../src/shared/human-confirmed-review'
import { editorCanContinue } from '../../../src/shared/recovery-actions'
import { ReviewChapterCommand } from '../../../src/services/workflows/commands/review-chapter.command'
import { RefineFromReviewCommand } from '../../../src/services/workflows/commands/refine-from-review.command'
import { RefineDraftCommand } from '../../../src/services/workflows/commands/refine-draft.command'
import { useProjectStore } from '../../../src/stores/project-store'
import { useEditorStore } from '../../../src/stores/editor-store'
import type { WorkflowContext } from '../../../src/stores/workflow-store'
import { shown } from '../../../src/i18n/__tests__/shown-locale'

vi.mock('../../database', () => ({ getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn(() => null) }))

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanup: (() => void)[] = []

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
})

const prose = `林岚推开北塔铁门。${'石阶上的灯火照亮了积水。'.repeat(20)}`
const revisedProse = prose.replace('灯火', '月光')
const validReviewReport = JSON.stringify({
  summary: '检查完成',
  items: [{ category: '表达', severity: 'warning', description: '补充动作细节', quote: '林岚推开北塔铁门。' }],
})
const validPatchReply = JSON.stringify({
  edits: [{ p: 1, op: 'replace', text: revisedProse, for: [1] }],
})
const allSkippedPatchReply = JSON.stringify({
  edits: [],
  skipped: [{ id: 1, reason: '对照作者设定与前文后原句无需修改。' }],
})

const materialDecision = (prompt: string): NonNullable<BeginGenerationRequest['materialDecision']> => ({
  version: 1,
  verdict: 'admitted',
  promptHash: textHash(prompt),
  capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: 0 },
  coverage: { required: 0, included: 0, complete: true },
  included: [],
  omitted: [],
})

function createFixture(dispatch: GenerationRunServiceDependencies['dispatch']) {
  const base = path.resolve('.runtime/.cache/b17-pr08/finished-review-recovery')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'owner-'))
  let db = new Database(path.join(root, 'project.db'))
  vi.mocked(getProjectDb).mockReturnValue(db)
  db.transaction(() => initializeLegacyBaselineSchema(db))()
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.exec("INSERT INTO project_core(id,project_name,words_per_chapter) VALUES('main','合成作品',100); INSERT INTO blueprints(chapter_number,title) VALUES(1,'北塔');")
  db.prepare('INSERT INTO contents(id,body) VALUES(1,?)').run(prose)
  db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(1,1,1,'draft',1,280)")

  let activeModel: ModelProfile | null = {
    id: 'synthetic',
    name: '合成模型',
    provider: 'openai',
    protocol: 'openai',
    modelName: 'gpt-4.1',
    apiKey: 'synthetic-key',
    baseUrl: 'https://api.openai.com/v1',
    temperature: 0.7,
    maxTokens: 2048,
    purposes: ['generation'],
    capabilities: { contextWindowTokens: 32_768, maxOutputTokens: 2048, reasoning: false, structuredOutput: true, usage: true },
  }
  const loadModel = (id: string) => (activeModel && id === activeModel.id ? activeModel : null)
  const dispatchSpy = vi.fn(dispatch)
  const deps = {
    db,
    projectStorageRoot: root,
    globalDataRoot: root,
    readBuiltinPrompt: (key: string) => JSON.stringify({ key, content: '模板 {{edit_instruction}} {{selected_text}}', systemRole: '助手' }),
  }
  const makeOwner = (epoch: string) => createMainGenerationOwner({
    database: db,
    projectId: 'project',
    epoch,
    assertCurrent: () => {},
    leases: new ModelExecutionLeaseRegistry({ loadModel }),
    loadModel,
    dispatch: dispatchSpy,
    buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(deps, {
      ...selection,
      projectId: 'project',
      epoch,
      modelReceipt,
      policy,
      outputContract: generationOutputContract(selection),
    }).binding,
    rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(
      deps,
      previous,
      epoch,
      modelReceipt,
      readMainGenerationPolicy(previous.sourceManifest.policy),
    ).binding,
  })
  const owners: ReturnType<typeof makeOwner>[] = []
  const open = (epoch: string) => {
    const next = makeOwner(epoch)
    owners.push(next)
    return next
  }
  const owner = open('epoch-1')
  cleanup.push(() => {
    for (const item of owners) item.suspendForProjectClose()
    if (db.open) db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const reopen = (epoch = 'epoch-2') => {
    owners.at(-1)?.suspendForProjectClose()
    db.close()
    db = new Database(path.join(root, 'project.db'))
    admitGenerationLedger(db)
    deps.db = db
    vi.mocked(getProjectDb).mockReturnValue(db)
    return open(epoch)
  }

  const prepare = (operation: PrepareReviewRevisionRequest['operation'], extra: Partial<PrepareReviewRevisionRequest> = {}) =>
    owners.at(-1)!.prepareReviewRevision({
      operation,
      draftId: 1,
      expectedDraft: {
        chapterNumber: 1,
        version: 1,
        status: 'draft',
        contentHash: textHash(db.prepare('SELECT body FROM contents WHERE id=1').pluck().get() as string),
      },
      authorInputs: [],
      uiLocale: 'zh-CN',
      ...extra,
    })

  const selectionOf = (prepared: ReturnType<typeof prepare>, nonce = 'action'): BeginGenerationRequest => ({
    operation: prepared.context.operation,
    uiActionNonce: nonce,
    modelId: 'synthetic',
    chapterNumber: 1,
    selectedDraftIds: [1],
    selectedFinalizedDraftIds: [],
    promptKeys: [prepared.context.operation === 'review-chapter' ? 'consistency_check' : prepared.context.operation === 'refine-draft' ? 'refine_chapter' : 'refine_from_review'],
    skillStages: [prepared.context.operation === 'review-chapter' ? 'review' : 'refinement'],
    output: prepared.context.operation === 'refine-draft' ? 'visible-text' : 'structured-data',
    reviewRevisionContextId: prepared.contextId,
    authorInputs: [{ id: 'review-revision-context', text: JSON.stringify(prepared.context) }],
    ...(prepared.parentRootActionId ? { parentRootActionId: prepared.parentRootActionId } : {}),
  })

  const seedConfirmedReview = async () => {
    const currentOwner = owners.at(-1)!
    const reviewPrepared = prepare('review-chapter')
    const reviewView = currentOwner.begin(selectionOf(reviewPrepared, 'seed-review'))
    const prompt = '种子审稿'
    currentOwner.bindMaterialDecision(reviewView.handle, materialDecision(prompt))
    dispatchSpy.mockImplementationOnce(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: validReviewReport })
      return { finishReason: 'stop', usage: null }
    })
    const result = await currentOwner.execute({
      handle: reviewView.handle,
      invocationNonce: 'seed-review-attempt',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: prompt }] },
    })
    const artifact = result.run.artifacts.at(-1)!
    const saved = currentOwner.commitReview({
      contextId: reviewPrepared.contextId,
      handle: reviewView.handle,
      artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash },
    })
    const confirmedContent = serializeHumanConfirmedReviewSnapshot(createHumanConfirmedReviewSnapshot({
      sourceReviewId: saved.id,
      sourceDraft: saved.source,
      summary: '确认修稿',
      authorGuidance: '',
      items: [{ category: '表达', severity: 'warning', description: '补充动作细节', quote: '林岚走进北塔', decision: 'apply', origin: 'ai' }],
    })!)
    const confirmation = ReviewRepository.create({ baseDraftId: 1, content: confirmedContent, expectedSource: saved.source }, db)
    return { confirmationId: confirmation.id, confirmedContent }
  }

  return {
    get db() { return db },
    root,
    owner,
    dispatchSpy,
    reopen,
    prepare,
    selectionOf,
    seedConfirmedReview,
    removeModel: () => { activeModel = null },
    editModel: () => { activeModel = activeModel ? { ...activeModel, temperature: 0.2, maxTokens: 4096 } : null },
  }
}

function wireCommandIpc(owner: ReturnType<typeof createMainGenerationOwner>, projectPath: string, epoch: string) {
  const session = { projectId: 'project', projectPath, leaseId: epoch }
  const resumeSpy = vi.fn(() => { throw new Error('UNEXPECTED_RESUME_CALL') })
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    const input = args[0]
    switch (channel) {
      case 'review-revision:read-recovery':
        return owner.readReviewRevisionRecovery((input as { handle: Parameters<typeof owner.readReviewRevisionRecovery>[0] }).handle)
      case 'review-revision:commit-review':
        return owner.commitReview(input as Parameters<typeof owner.commitReview>[0])
      case 'review-revision:commit-revision':
        return owner.commitRevision(input as Parameters<typeof owner.commitRevision>[0])
      case 'review-revision:acknowledge-noop':
        return owner.acknowledgeReviewRevisionNoop((input as { handle: Parameters<typeof owner.acknowledgeReviewRevisionNoop>[0] }).handle)
      case 'generation:resume':
        return resumeSpy()
      case 'generation:read':
        return owner.read(input as Parameters<typeof owner.read>[0])
      case 'generation:read-context':
        return owner.readContext((input as { handle: Parameters<typeof owner.readContext>[0] }).handle)
      default:
        throw new Error(`Unexpected IPC channel: ${channel}`)
    }
  })
  vi.stubGlobal('window', { aiNovelAPI: { invoke, on: () => () => {} } })
  useProjectStore.setState({
    currentProject: {
      id: session.projectId,
      path: projectPath,
      name: '合成作品',
      sessionLease: epoch,
      novelConfig: { writingLanguage: 'zh-CN', wordsPerChapter: 100 },
    } as never,
  })
  const context: WorkflowContext = {
    runId: 'recover-finished',
    projectPath,
    projectSession: session,
    writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN',
    interfaceLocale: shown('zh-CN'),
    writingSkills: {},
    cancelled: false,
    data: {},
  }
  const callbacks = { log: vi.fn(), appendText: vi.fn(), replaceText: vi.fn(), setProgress: vi.fn() }
  return { session, resumeSpy, invoke, context, callbacks }
}

describe('已完成审修与选区候选的跨会话零请求直提（#1406）', () => {
  it.each(['remove', 'edit'] as const)('review-chapter 完整 stop 候选在模型 %s 后跨 epoch 仍可零请求直提且跳过 transport.resume', async mode => {
    const f = createFixture(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: validReviewReport })
      return { finishReason: 'stop', usage: null }
    })
    const prepared = f.prepare('review-chapter')
    const view = f.owner.begin(f.selectionOf(prepared))
    f.owner.bindMaterialDecision(view.handle, materialDecision('审稿提示词'))
    await f.owner.execute({
      handle: view.handle,
      invocationNonce: 'review-1',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '审稿提示词' }] },
    })
    expect(f.dispatchSpy).toHaveBeenCalledTimes(1)

    if (mode === 'remove') f.removeModel()
    else f.editModel()
    const reopened = f.reopen('epoch-2')

    const recovery = reopened.readReviewRevisionRecovery(view.handle)
    expect(recovery).toMatchObject({ sourceStatus: 'current', canResume: true })
    expect(recovery.contextId).toBeTruthy()

    const ipcWire = wireCommandIpc(reopened, f.root, 'epoch-2')
    const command = new ReviewChapterCommand({
      draftPath: 'ai-novel://draft/1',
      draftContent: prose,
      chapterNumber: 1,
      recoveryHandle: view.handle,
    })
    const output = await command.execute({ step: {}, context: ipcWire.context, callbacks: ipcWire.callbacks })
    expect(JSON.parse(output).items).toEqual(expect.arrayContaining([expect.objectContaining({ description: '补充动作细节' })]))
    expect(ipcWire.resumeSpy).not.toHaveBeenCalled()
    expect(f.dispatchSpy).toHaveBeenCalledTimes(1)
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(1)
  })

  it('refine-from-review 完整按段修稿候选在模型删除后跨 epoch 直接提交且跳过 transport.resume', async () => {
    const f = createFixture(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: validPatchReply })
      return { finishReason: 'stop', usage: null }
    })
    const { confirmationId, confirmedContent } = await f.seedConfirmedReview()
    const prepared = f.prepare('refine-from-review', { reviewSourceId: confirmationId, confirmedReviewContent: confirmedContent })
    const view = f.owner.begin(f.selectionOf(prepared, 'patch-run'))
    const brief = renderHumanConfirmedReviewBrief(prepared.context.confirmation!.snapshot, 'zh-CN')
    f.owner.bindMaterialDecision(view.handle, {
      ...materialDecision('修稿提示词'),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: Buffer.byteLength(brief) },
      coverage: { required: 1, included: 1, complete: true },
      included: [{ sourceId: `review:confirmed:${confirmationId}`, revision: confirmationId, contentHash: textHash(brief), category: 'author', required: true, units: Buffer.byteLength(brief) }],
    })
    await f.owner.execute({
      handle: view.handle,
      invocationNonce: 'patch-1',
      task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: '修稿提示词' }] },
    })

    f.removeModel()
    const reopened = f.reopen('epoch-2')
    expect(reopened.readReviewRevisionRecovery(view.handle)).toMatchObject({ sourceStatus: 'current', canResume: true })

    const ipcWire = wireCommandIpc(reopened, f.root, 'epoch-2')
    const command = new RefineFromReviewCommand({
      draftPath: 'ai-novel://draft/1',
      draftContent: prose,
      chapterNumber: 1,
      recoveryHandle: view.handle,
    })
    await expect(command.execute({ step: {}, context: ipcWire.context, callbacks: ipcWire.callbacks })).resolves.toBe(revisedProse)
    expect(ipcWire.resumeSpy).not.toHaveBeenCalled()
    expect(f.dispatchSpy).toHaveBeenCalledTimes(2)
    expect(RevisionRepository.getFull(1, f.db)?.content).toBe(revisedProse)
  })

  it('refine-from-review all-skipped 候选在模型删除后跨 epoch 允许 acknowledgeReviewRevisionNoop', async () => {
    const f = createFixture(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: allSkippedPatchReply })
      return { finishReason: 'stop', usage: null }
    })
    const { confirmationId, confirmedContent } = await f.seedConfirmedReview()
    const prepared = f.prepare('refine-from-review', { reviewSourceId: confirmationId, confirmedReviewContent: confirmedContent })
    const view = f.owner.begin(f.selectionOf(prepared, 'noop-run'))
    const brief = renderHumanConfirmedReviewBrief(prepared.context.confirmation!.snapshot, 'zh-CN')
    f.owner.bindMaterialDecision(view.handle, {
      ...materialDecision('全跳过修稿'),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: Buffer.byteLength(brief) },
      coverage: { required: 1, included: 1, complete: true },
      included: [{ sourceId: `review:confirmed:${confirmationId}`, revision: confirmationId, contentHash: textHash(brief), category: 'author', required: true, units: Buffer.byteLength(brief) }],
    })
    await f.owner.execute({
      handle: view.handle,
      invocationNonce: 'noop-1',
      task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: '全跳过修稿' }] },
    })

    f.removeModel()
    const reopened = f.reopen('epoch-2')
    expect(reopened.readReviewRevisionRecovery(view.handle)).toMatchObject({ sourceStatus: 'current', canResume: false, allSkipped: true })
    expect(() => reopened.acknowledgeReviewRevisionNoop(view.handle)).not.toThrow()
    expect(reopened.listRecovery().reviews).toEqual([])
  })

  it('refine-draft 完整 stop 合成候选在模型删除后跨 epoch 直接提交且跳过 transport.resume', async () => {
    const f = createFixture(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: revisedProse })
      return { finishReason: 'stop', usage: null }
    })
    const prepared = f.prepare('refine-draft')
    const view = f.owner.begin(f.selectionOf(prepared, 'refine-run'))
    f.owner.bindMaterialDecision(view.handle, materialDecision('精修提示词'))
    const result = await f.owner.execute({
      handle: view.handle,
      invocationNonce: 'refine-1',
      task: { purpose: 'refine-draft', output: 'visible-text', messages: [{ role: 'user', content: '精修提示词' }] },
    })
    const artifact = result.run.artifacts.at(-1)!
    f.owner.composeVisible(view.handle, [artifact.artifactId], textHash(revisedProse), 'visible-append-v1')

    f.removeModel()
    const reopened = f.reopen('epoch-2')
    expect(reopened.readReviewRevisionRecovery(view.handle)).toMatchObject({ sourceStatus: 'current', canResume: true })

    const ipcWire = wireCommandIpc(reopened, f.root, 'epoch-2')
    const command = new RefineDraftCommand({
      draftPath: 'ai-novel://draft/1',
      draftContent: prose,
      chapterNumber: 1,
      recoveryHandle: view.handle,
    })
    await expect(command.execute({ step: {}, context: ipcWire.context, callbacks: ipcWire.callbacks })).resolves.toBe(revisedProse)
    expect(ipcWire.resumeSpy).not.toHaveBeenCalled()
    expect(f.dispatchSpy).toHaveBeenCalledTimes(1)
    expect(RevisionRepository.getFull(1, f.db)?.content).toBe(revisedProse)
  })

  it('草稿在已完成候选提交前被修改时仍严格阻断，绝不跨 epoch 误提交', async () => {
    const f = createFixture(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: validReviewReport })
      return { finishReason: 'stop', usage: null }
    })
    const prepared = f.prepare('review-chapter')
    const view = f.owner.begin(f.selectionOf(prepared))
    f.owner.bindMaterialDecision(view.handle, materialDecision('审稿提示词'))
    const executed = await f.owner.execute({
      handle: view.handle,
      invocationNonce: 'review-1',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '审稿提示词' }] },
    })
    const artifact = executed.run.artifacts.at(-1)!
    f.removeModel()
    const reopened = f.reopen('epoch-2')
    const recovery = reopened.readReviewRevisionRecovery(view.handle)
    expect(recovery.contextId).toBeTruthy()

    f.db.prepare('UPDATE contents SET body=? WHERE id=1').run(`${prose}作者刚改了一句。`)
    expect(reopened.readReviewRevisionRecovery(view.handle)).toMatchObject({ sourceStatus: 'conflict', canResume: false })
    expect(() => reopened.commitReview({
      contextId: recovery.contextId!,
      handle: view.handle,
      artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash },
    })).toThrow(/GENERATION_(?:REVIEW_)?SOURCE_CHANGED/)
    expect(f.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get()).toBe(0)
  })

  it.each([
    ['zero-attempt', 'none'],
    ['length-truncated', 'length'],
    ['broken-json-needs-rebuild', 'broken-json'],
  ] as const)('未完成审稿运行（%s）在模型删除后严格维持 conflict 且绝不误开 canResume', async (_label, kind) => {
    const f = createFixture(async (_req, opts) => {
      if (kind === 'length') {
        opts.onVisible({ kind: 'delta', text: '{"summary":"截断' })
        return { finishReason: 'length', usage: null }
      }
      opts.onVisible({ kind: 'delta', text: '{"summary": broken' })
      return { finishReason: 'stop', usage: null }
    })
    const prepared = f.prepare('review-chapter')
    const view = f.owner.begin(f.selectionOf(prepared, `unfinished-${kind}`))
    if (kind !== 'none') {
      f.owner.bindMaterialDecision(view.handle, materialDecision('审稿提示词'))
      await f.owner.execute({
        handle: view.handle,
        invocationNonce: `attempt-${kind}`,
        task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '审稿提示词' }] },
      })
    }

    f.removeModel()
    const reopened = f.reopen('epoch-2')
    expect(reopened.readReviewRevisionRecovery(view.handle)).toMatchObject({ sourceStatus: 'conflict', canResume: false })
  })

  it('未完成按段修稿（损坏 JSON 需 rebuild）在模型删除后严格维持 conflict 且 canResume=false', async () => {
    const f = createFixture(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: '{"edits": [{"p": 999' })
      return { finishReason: 'stop', usage: null }
    })
    const { confirmationId, confirmedContent } = await f.seedConfirmedReview()
    const prepared = f.prepare('refine-from-review', { reviewSourceId: confirmationId, confirmedReviewContent: confirmedContent })
    const view = f.owner.begin(f.selectionOf(prepared, 'broken-patch'))
    const brief = renderHumanConfirmedReviewBrief(prepared.context.confirmation!.snapshot, 'zh-CN')
    f.owner.bindMaterialDecision(view.handle, {
      ...materialDecision('坏修稿'),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: Buffer.byteLength(brief) },
      coverage: { required: 1, included: 1, complete: true },
      included: [{ sourceId: `review:confirmed:${confirmationId}`, revision: confirmationId, contentHash: textHash(brief), category: 'author', required: true, units: Buffer.byteLength(brief) }],
    })
    await f.owner.execute({
      handle: view.handle,
      invocationNonce: 'broken-patch-1',
      task: { purpose: 'refine-from-review', output: 'structured-data', messages: [{ role: 'user', content: '坏修稿' }] },
    })

    f.removeModel()
    const reopened = f.reopen('epoch-2')
    expect(reopened.readReviewRevisionRecovery(view.handle)).toMatchObject({ sourceStatus: 'conflict', canResume: false })
  })

  it('editor-inline 严格二分：完整 stop 候选在模型删除后维持 current，未完成运行（0 尝试/length 截断）维持 conflict', async () => {
    let finishMode: 'stop' | 'length' = 'stop'
    const f = createFixture(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: '林岚轻声推开门扉。' })
      return { finishReason: finishMode, usage: null }
    })
    const baseInput = {
      action: 'refine' as const,
      documentText: '林岚停在石阶前。',
      from: 0,
      to: 8,
      selectedText: '林岚停在石阶前。',
    }
    const finishedHandle = f.owner.beginEditorInline({ input: baseInput, modelId: 'synthetic', uiActionNonce: 'inline-finished' }).view.handle
    await f.owner.executeEditorInline(finishedHandle)

    finishMode = 'length'
    const truncatedHandle = f.owner.beginEditorInline({ input: baseInput, modelId: 'synthetic', uiActionNonce: 'inline-truncated' }).view.handle
    await f.owner.executeEditorInline(truncatedHandle)

    const zeroAttemptHandle = f.owner.beginEditorInline({ input: baseInput, modelId: 'synthetic', uiActionNonce: 'inline-zero' }).view.handle

    f.removeModel()
    const reopened = f.reopen('epoch-2')

    const finishedRecovery = reopened.readEditorInlineRecovery(finishedHandle)
    expect(finishedRecovery.sourceStatus).toBe('current')
    expect(editorCanContinue(finishedRecovery)).toBe(false)

    const truncatedRecovery = reopened.readEditorInlineRecovery(truncatedHandle)
    expect(truncatedRecovery.sourceStatus).toBe('conflict')
    expect(editorCanContinue(truncatedRecovery)).toBe(false)

    const zeroRecovery = reopened.readEditorInlineRecovery(zeroAttemptHandle)
    expect(zeroRecovery.sourceStatus).toBe('conflict')
    expect(editorCanContinue(zeroRecovery)).toBe(false)
  })
})
