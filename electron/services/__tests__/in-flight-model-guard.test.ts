import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>
type ReadResult = { status: 'ok'; value: unknown } | { status: 'missing' } | { status: 'error'; error: Error }

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  files: new Map<string, unknown>(),
  writeJsonFile: vi.fn(),
  getProjectDb: vi.fn(),
  getCurrentProjectPath: vi.fn(() => null),
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn(), getAllWindows: vi.fn(() => []) },
  ipcMain: { handle: vi.fn((channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) }) },
}))

vi.mock('../../utils/config-utils', () => ({
  MODELS_CONFIG_PATH: 'models.json',
  GLOBAL_CONFIG_PATH: 'config.json',
  DEFAULT_GLOBAL_CONFIG: { theme: 'dark', defaultModelId: null, editorFontSize: 16, editorFontFamily: 'serif', autoSaveInterval: 30 },
  readJsonFile: vi.fn((filePath: string, fallback: unknown) => structuredClone(mocks.files.get(filePath) ?? fallback)),
  tryReadJsonFile: vi.fn((filePath: string): ReadResult => (
    mocks.files.has(filePath) ? { status: 'ok', value: structuredClone(mocks.files.get(filePath)) } : { status: 'missing' }
  )),
  writeJsonFile: mocks.writeJsonFile,
}))

vi.mock('../../database', () => ({
  getProjectDb: mocks.getProjectDb,
  getCurrentProjectPath: mocks.getCurrentProjectPath,
}))

vi.mock('../../llm/llm-factory', () => ({ LLMFactory: { getProvider: vi.fn() } }))

import { initializeLegacyBaselineSchema } from '../../migrations/baseline-schema'
import { CURRENT_DESKTOP_SCHEMA_VERSION, getDesktopMigrationRegistry } from '../../migrations/desktop-registry'
import { migrateSchema } from '../../migrations/runner'
import { SqliteSchemaAdapter } from '../../migrations/sqlite-schema-adapter'
import { getBuiltinPromptTemplate } from '../../../src/services/builtin-prompt-templates'
import { readBuiltinWritingSkill } from '../../../src/shared/builtin-writing-skills'
import { generationOutputContract, type BeginGenerationRequest } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { GenerationRunRepository, textHash } from '../../repositories/generation-run-repository'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { createMainGenerationOwner } from '../main-generation-owner'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import type { GenerationRunServiceDependencies } from '../generation-run-service'
import { registerLLMController } from '../../controllers/llm-controller'
import type { DraftStatus } from '../../../src/shared/draft-status'
import { DraftRepository } from '../../repositories/draft-repository'

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanups: (() => void)[] = []
const writes: Array<{ path: string; value: unknown }> = []

const MODEL_A: ModelProfile = {
  id: 'model-a',
  name: 'Model A',
  provider: 'openai',
  protocol: 'openai',
  modelName: 'gpt-4.1',
  apiKey: 'synthetic-key',
  baseUrl: 'https://api.openai.com/v1',
  temperature: 0.7,
  maxTokens: 2048,
  purposes: ['generation'],
  capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: false, usage: true },
}

const MODEL_B: ModelProfile = {
  ...MODEL_A,
  id: 'model-b',
  name: 'Model B',
  modelName: 'gpt-4.1-mini',
}

function createOwnerFixture(dispatch?: GenerationRunServiceDependencies['dispatch']) {
  const base = path.resolve('.runtime/.cache/in-flight-model-guard')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'guard-'))
  const projectStorageRoot = path.join(root, 'project')
  const globalDataRoot = path.join(root, 'global')
  fs.mkdirSync(projectStorageRoot)
  fs.mkdirSync(globalDataRoot)
  const db = new Database(path.join(root, 'project.db'))
  db.pragma('journal_mode = WAL')
  mocks.getProjectDb.mockImplementation(() => db)
  initializeLegacyBaselineSchema(db)
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.exec("INSERT INTO project_core(id,project_name,global_guidance) VALUES('main','测试作品','保持原文'); INSERT INTO blueprints(chapter_number,title) VALUES(1,'第一章')")
  const modelMap = new Map<string, ModelProfile>([[MODEL_A.id, MODEL_A], [MODEL_B.id, MODEL_B]])
  const sourceDeps = {
    db,
    projectStorageRoot,
    globalDataRoot,
    readBuiltinPrompt: (key: string, language: 'zh-CN' | 'en-US') => JSON.stringify(getBuiltinPromptTemplate(key, language)),
    readBuiltinSkill: readBuiltinWritingSkill,
  }
  const owner = createMainGenerationOwner({
    database: db,
    projectId: 'project',
    epoch: 'epoch-1',
    assertCurrent: () => undefined,
    leases: new ModelExecutionLeaseRegistry({ loadModel: id => modelMap.get(id) ?? null }),
    loadModel: id => modelMap.get(id) ?? null,
    dispatch,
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
    try { owner.suspendForProjectClose() } catch { void 0 }
    if (db.open) db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { db, owner, modelMap }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handlers.clear()
  writes.length = 0
  mocks.files.set('models.json', [MODEL_A, MODEL_B])
  mocks.files.set('config.json', { theme: 'dark', defaultModelId: MODEL_A.id, stageModelIds: {} })
  mocks.writeJsonFile.mockImplementation((filePath: string, value: unknown) => {
    writes.push({ path: filePath, value: structuredClone(value) })
    mocks.files.set(filePath, structuredClone(value))
  })
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

describe('精确在途模型删除门禁 (#1425)', () => {
  it('流式在途 pending 期间必拦截 llm:delete-model 并返回 LLM_MODEL_IN_ACTIVE_GENERATION 且零写盘，排空后允许删除', async () => {
    let releaseDispatch!: () => void
    const dispatched = new Promise<void>(resolve => { releaseDispatch = resolve })
    let markStarted!: () => void
    const started = new Promise<void>(resolve => { markStarted = resolve })
    const { owner } = createOwnerFixture(async (_request, options) => {
      markStarted()
      await dispatched
      options.onVisible({ kind: 'delta', text: '正文片段' })
      return { usage: null, finishReason: 'stop' }
    })

    const hasInFlight = (owner as unknown as { hasInFlightRunForModel?: (modelId: string) => boolean }).hasInFlightRunForModel
    expect(typeof hasInFlight).toBe('function')

    registerLLMController({ isModelInFlight: modelId => hasInFlight!(modelId) })
    const deleteHandler = mocks.handlers.get('llm:delete-model')!

    const beginRequest: BeginGenerationRequest = {
      operation: 'chapter-draft',
      uiActionNonce: 'in-flight-1',
      modelId: MODEL_A.id,
      chapterNumber: 1,
      selectedDraftIds: [],
      selectedFinalizedDraftIds: [],
      promptKeys: ['first_chapter_draft'],
      skillStages: [],
      output: 'visible-text',
    }
    const view = owner.begin(beginRequest)
    const execution = owner.execute({
      handle: view.handle,
      invocationNonce: 'attempt-1',
      task: { purpose: 'chapter-draft', output: 'visible-text', messages: [{ role: 'user', content: '写一段。' }] },
    })
    await started

    expect(hasInFlight!(MODEL_A.id)).toBe(true)
    expect(hasInFlight!(MODEL_B.id)).toBe(false)
    await expect(deleteHandler({}, MODEL_A.id)).resolves.toEqual({
      success: false,
      failure: { code: 'LLM_MODEL_IN_ACTIVE_GENERATION' },
    })
    expect(writes).toEqual([])

    releaseDispatch()
    await execution

    expect(hasInFlight!(MODEL_A.id)).toBe(false)
    await expect(deleteHandler({}, MODEL_A.id)).resolves.toMatchObject({ success: true, defaultModelId: null })
    expect((mocks.files.get('models.json') as ModelProfile[]).map(item => item.id)).toEqual([MODEL_B.id])
  })

  it('editor-inline 正常跑完后（即使根仍 active/running）立即允许 llm:delete-model 删除', async () => {
    const { owner } = createOwnerFixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: '润色后的段落' })
      return { usage: null, finishReason: 'stop' }
    })

    const hasInFlight = (owner as unknown as { hasInFlightRunForModel?: (modelId: string) => boolean }).hasInFlightRunForModel
    expect(typeof hasInFlight).toBe('function')

    registerLLMController({ isModelInFlight: modelId => hasInFlight!(modelId) })
    const deleteHandler = mocks.handlers.get('llm:delete-model')!

    const recovery = owner.beginEditorInline({
      modelId: MODEL_A.id,
      uiActionNonce: 'inline-done-1',
      input: {
        action: 'refine',
        documentText: '原段落文字。',
        selectedText: '原段落文字。',
        from: 0,
        to: 6,
      },
    })
    await owner.executeEditorInline(recovery.view.handle)

    expect(owner.hasActiveRunForModel(MODEL_A.id)).toBe(true)
    expect(hasInFlight!(MODEL_A.id)).toBe(false)
    await expect(deleteHandler({}, MODEL_A.id)).resolves.toMatchObject({ success: true, defaultModelId: null })
  })

  it('commitReview 正常跑完后（即使根仍 active/running）立即允许 llm:delete-model 删除', async () => {
    const reviewBody = JSON.stringify({
      summary: '结构清晰。',
      items: [{ category: '节奏', severity: 'pass', description: '开篇切入干脆。' }],
    })
    const { db, owner } = createOwnerFixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: reviewBody })
      return { usage: null, finishReason: 'stop' }
    })

    const hasInFlight = (owner as unknown as { hasInFlightRunForModel?: (modelId: string) => boolean }).hasInFlightRunForModel
    expect(typeof hasInFlight).toBe('function')

    registerLLMController({ isModelInFlight: modelId => hasInFlight!(modelId) })
    const deleteHandler = mocks.handlers.get('llm:delete-model')!

    const content = '林岚推开木门，门外风雪正紧。'
    const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content, wordCount: content.length }, db)
    const draftRow = db.prepare('SELECT version, status FROM drafts WHERE id = ?').get(draftId) as { version: number; status: DraftStatus }
    const prepared = owner.prepareReviewRevision({
      operation: 'review-chapter',
      draftId,
      expectedDraft: {
        chapterNumber: 1,
        version: draftRow.version,
        status: draftRow.status,
        contentHash: textHash(content),
      },
      authorInputs: [],
      uiLocale: 'zh-CN',
    })
    const view = owner.begin({
      operation: 'review-chapter',
      uiActionNonce: 'review-done-1',
      modelId: MODEL_A.id,
      chapterNumber: 1,
      selectedDraftIds: [draftId],
      selectedFinalizedDraftIds: [],
      promptKeys: ['consistency_check'],
      skillStages: ['review'],
      output: 'structured-data',
      authorInputs: [{ id: 'review-revision-context', text: JSON.stringify(prepared.context) }],
      reviewRevisionContextId: prepared.contextId,
    })
    const prompt = '请审稿第一章。'
    owner.bindMaterialDecision(view.handle, {
      version: 1,
      verdict: 'admitted',
      promptHash: textHash(prompt),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: 0 },
      coverage: { required: 0, included: 0, complete: true },
      included: [],
      omitted: [],
    })
    const receipt = await owner.execute({
      handle: view.handle,
      invocationNonce: 'review-0',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: prompt }] },
    })
    const artifact = receipt.run.artifacts.at(-1)
    expect(artifact).toBeTruthy()
    owner.commitReview({
      contextId: prepared.contextId,
      handle: view.handle,
      artifact: { artifactId: artifact!.artifactId, revision: artifact!.revision, textHash: artifact!.textHash },
    })

    expect(owner.hasActiveRunForModel(MODEL_A.id)).toBe(true)
    expect(hasInFlight!(MODEL_A.id)).toBe(false)
    await expect(deleteHandler({}, MODEL_A.id)).resolves.toMatchObject({ success: true, defaultModelId: null })
  })

  it('数据库存在 reserved 或 dispatch-marked 尝试时命中该模型，settled 后放行且走索引查询', () => {
    const { db, owner } = createOwnerFixture()
    const repo = new GenerationRunRepository(() => db)
    const hasInFlight = (repo as unknown as { hasInFlightRunForModel?: (modelId: string, inFlightRunIds?: readonly string[]) => boolean }).hasInFlightRunForModel
    expect(typeof hasInFlight).toBe('function')

    const view = owner.begin({
      operation: 'chapter-draft',
      uiActionNonce: 'reserved-1',
      modelId: MODEL_A.id,
      chapterNumber: 1,
      selectedDraftIds: [],
      selectedFinalizedDraftIds: [],
      promptKeys: ['first_chapter_draft'],
      skillStages: [],
      output: 'visible-text',
    })
    const reserved = repo.reserve(view.handle.runId, 'n-1', textHash('req'), 100, 50)
    expect(hasInFlight!.call(repo, MODEL_A.id)).toBe(true)
    expect(hasInFlight!.call(repo, MODEL_B.id)).toBe(false)

    db.prepare("UPDATE generation_attempts SET attempt_json=json_set(attempt_json,'$.status','dispatch-marked') WHERE attempt_id=?")
      .run(reserved.attempt.attemptId)
    expect(hasInFlight!.call(repo, MODEL_A.id)).toBe(true)

    db.prepare("UPDATE generation_attempts SET attempt_json=json_set(attempt_json,'$.status','settled') WHERE attempt_id=?")
      .run(reserved.attempt.attemptId)
    expect(hasInFlight!.call(repo, MODEL_A.id)).toBe(false)

    const plan = db.prepare(
      "EXPLAIN QUERY PLAN SELECT DISTINCT run_id FROM generation_attempts WHERE run_id IN (SELECT value FROM json_each(?)) AND json_extract(attempt_json,'$.status') IN ('reserved','dispatch-marked')",
    ).all(JSON.stringify([view.handle.runId])) as Array<{ detail: string }>
    expect(plan.some(row => /SCAN generation_attempts\b/u.test(row.detail))).toBe(false)
  })
})
