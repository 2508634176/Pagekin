import { afterEach, expect, it, vi } from 'vitest'
import { fenceProjectSession } from '../../database'
import { ImportRunRepository } from '../../repositories/import-run-repository'
import { verifyM04ImportEffectLedger } from '../../migrations/m04-import-effect-ledger'
import type { BeginGenerationRequest } from '../../../src/shared/generation-owner-contract'
import type { ImportGenerationSlot } from '../../../src/shared/import-generation'
import type { ImportRunChapterSnapshot, ImportRunExecutionLease } from '../../../src/shared/import-run'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { blueprintEffect, blueprintSlot, commitSlot, generateSlot, globalEffect, importGenerationFixture, model, openSlot, rootBudget, runBlueprints, runGlobal, runStyle, stageSelection, stop, styleEffect, type ImportGenerationFixture } from './import-generation-fixture'

vi.mock('../../database', async importOriginal => ({ ...await importOriginal<typeof import('../../database')>(), getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn() }))
const cleanup: (() => void)[] = []
afterEach(() => { for (const dispose of cleanup.splice(0)) dispose(); vi.restoreAllMocks() })

type Owner = ImportGenerationFixture['owner']
type Handle = ReturnType<typeof openSlot>
type Stage = ImportGenerationSlot['stage']
type Progress = '没发过请求' | '开了运行没发请求' | '已请求未写入' | '已冻结未提交' | '被拒'

const RUN = '长篇导入'
const OTHER: ModelProfile = { ...model, id: 'other', name: '另一个模型', modelName: 'gpt-4.1-mini' }
const READDED: ModelProfile = { ...model, id: 'readded-new-id' }
const REPLACEMENTS = [['换成另一个模型', OTHER], ['同配置加回但编号不同', READDED]] as const

const taskOf = (stage: Stage) => ({ purpose: `import-${stage}`, output: stageSelection[stage].output, messages: [{ role: 'user' as const, content: '推演参考小说' }] })
const runRows = (f: ImportGenerationFixture) => f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()
const modelOfRoot = (f: ImportGenerationFixture, rootActionId: string) => f.db.prepare("SELECT DISTINCT json_extract(binding_json,'$.sourceManifest.modelReceipt.modelId') FROM generation_runs WHERE root_action_id=?").pluck().all(rootActionId)
const dispatchedModels = (f: ImportGenerationFixture) => f.spy.mock.calls.map(([request]) => (request as { model: ModelProfile }).model.id)

function only(...profiles: ModelProfile[]) {
  return (id: string) => profiles.find(profile => profile.id === id) ?? null
}

async function bringTo(f: ImportGenerationFixture, stage: Stage, progress: Progress, slot: ImportGenerationSlot, effect: (handle: unknown) => ReturnType<typeof styleEffect>) {
  if (stage !== 'global') await runGlobal(f)
  if (stage === 'blueprints') { await runStyle(f); await runBlueprints(f, f.chapters.slice(0, 5)) }
  if (progress === '没发过请求') return
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  if (progress === '开了运行没发请求') { openSlot(f, slot, execution); return }
  if (progress === '被拒') f.current.dispatch = async (_request, options) => { options.onVisible({ kind: 'delta', text: '半截' }); return { finishReason: 'length', usage: null } }
  const { handle, receipt } = generateSlot(f, slot, execution)
  expect((await receipt).outcome.finishReason).toBe(progress === '被拒' ? 'length' : 'stop')
  f.current.dispatch = stop
  if (progress === '已冻结未提交') ImportRunRepository.prepareEffectReceipt({ ...slot, ...effect(handle) }, execution, Date.now(), f.owner.assertImportGenerationSources)
}

function reopenWith(f: ImportGenerationFixture, loadModel: (id: string) => ModelProfile | null, epoch = 'epoch-2') {
  fenceProjectSession(f.db)
  const owner = f.openOwner(epoch, loadModel)
  f.spy.mockClear()
  return owner
}

const resume = (owner: Owner) => ImportRunRepository.startOrResume(RUN, '继续导入', Date.now(), undefined, (handle, slot) => owner.assertImportGenerationSources(handle, slot, true)).execution

function beginSlot(owner: Owner, slot: ImportGenerationSlot, execution: ImportRunExecutionLease, modelId: string, parent?: Handle): Handle {
  const recovery = owner.readImportGeneration(slot)
  if (recovery) return recovery.view.handle
  return owner.begin({ ...stageSelection[slot.stage], uiActionNonce: `继续:${slot.batchId}`, modelId, selectedDraftIds: [], selectedFinalizedDraftIds: [],
    importSlot: slot, importExecution: { owner: execution.owner, epoch: execution.epoch }, ...(parent ? { parentRootActionId: parent.rootActionId } : {}) } as BeginGenerationRequest).handle
}

async function finishSlot(f: ImportGenerationFixture, owner: Owner, slot: ImportGenerationSlot, execution: ImportRunExecutionLease, modelId: string,
  effect: (handle: unknown) => ReturnType<typeof styleEffect>, parent?: Handle): Promise<Handle | undefined> {
  if (ImportRunRepository.getEffectReceipt(slot.runId, slot.stage, slot.batchId)) {
    const committed = ImportRunRepository.commitEffectReceipt(slot.runId, slot.stage, slot.batchId, execution, Date.now(), (handle, at) => owner.assertImportGenerationSources(handle, at, true))
    expect(committed.receipt.state).toBe('committed')
    return undefined
  }
  const opened = beginSlot(owner, slot, execution, modelId, parent)
  const handle = (await owner.executeImportGeneration({ execution, handle: opened, ordinal: 0, task: taskOf(slot.stage) })).run.handle
  commitSlot(f, slot, execution, effect(handle), owner)
  return handle
}

const effectOf = (f: ImportGenerationFixture, stage: Stage, batch: readonly ImportRunChapterSnapshot[]) =>
  stage === 'global' ? globalEffect(f, RUN) : stage === 'style' ? styleEffect : blueprintEffect(RUN, batch)

for (const [label, next] of REPLACEMENTS) {
  it.each([
    ['没发过请求', 1], ['开了运行没发请求', 1], ['已请求未写入', 0], ['已冻结未提交', 0], ['被拒', 1],
  ] as const)(`模型被删、${label}：停在第二批蓝图「%s」时继续导入，这一批发 %i 次请求，后一批用新模型做完`, async (progress, requests) => {
    const f = importGenerationFixture(cleanup, 15)
    const stuck = f.chapters.slice(5, 10), last = f.chapters.slice(10)
    await bringTo(f, 'blueprints', progress, blueprintSlot(RUN, stuck), blueprintEffect(RUN, stuck))
    const owner = reopenWith(f, only(next))
    const execution = resume(owner)

    const handle = await finishSlot(f, owner, blueprintSlot(RUN, stuck), execution, next.id, blueprintEffect(RUN, stuck))
    expect(f.spy).toHaveBeenCalledTimes(requests)
    const lastHandle = await finishSlot(f, owner, blueprintSlot(RUN, last), execution, next.id, blueprintEffect(RUN, last), handle)

    expect(f.spy).toHaveBeenCalledTimes(requests + 1)
    expect(new Set(dispatchedModels(f))).toEqual(new Set([next.id]))
    expect(f.db.prepare('SELECT chapter_number FROM blueprints ORDER BY chapter_number').pluck().all()).toEqual(f.chapters.map(chapter => chapter.number))
    expect(modelOfRoot(f, lastHandle!.rootActionId)).toEqual([next.id])
    expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
  }, 60_000)
}

it.each([
  ['global', '没发过请求', 1], ['global', '已请求未写入', 0], ['global', '已冻结未提交', 0], ['global', '被拒', 1],
  ['style', '没发过请求', 1], ['style', '已请求未写入', 0], ['style', '已冻结未提交', 0], ['style', '被拒', 1],
] as const)('模型被删后停在 %s 阶段「%s」：换模型继续导入，发 %i 次请求并写入', async (stage, progress, requests) => {
  const f = importGenerationFixture(cleanup, 5)
  const slot: ImportGenerationSlot = { runId: RUN, stage, batchId: 'done' }
  await bringTo(f, stage, progress, slot, effectOf(f, stage, []))
  const owner = reopenWith(f, only(OTHER))

  await finishSlot(f, owner, slot, resume(owner), OTHER.id, effectOf(f, stage, []))

  expect(f.spy).toHaveBeenCalledTimes(requests)
  expect(ImportRunRepository.getEffectReceipt(RUN, stage, 'done')?.state).toBe('committed')
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
}, 60_000)

it('没有任何模型时：已请求的一批照样写入，不发请求', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const batch = f.chapters.slice(5)
  await bringTo(f, 'blueprints', '已请求未写入', blueprintSlot(RUN, batch), blueprintEffect(RUN, batch))
  const owner = reopenWith(f, () => null)

  await finishSlot(f, owner, blueprintSlot(RUN, batch), resume(owner), '', blueprintEffect(RUN, batch))

  expect(f.spy).not.toHaveBeenCalled()
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
}, 60_000)

it.each(['已请求未写入', '已冻结未提交'] as const)('模型被删且作品设定也改过：「%s」的结果按来源变化处理，用新模型重跑这一批', async progress => {
  const f = importGenerationFixture(cleanup, 10)
  const batch = f.chapters.slice(5)
  await bringTo(f, 'blueprints', progress, blueprintSlot(RUN, batch), blueprintEffect(RUN, batch))
  f.db.prepare("UPDATE project_core SET global_guidance='改过' WHERE id='main'").run()
  const owner = reopenWith(f, only(OTHER))

  await finishSlot(f, owner, blueprintSlot(RUN, batch), resume(owner), OTHER.id, blueprintEffect(RUN, batch))

  expect(dispatchedModels(f)).toEqual([OTHER.id])
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
}, 60_000)

it('这一批还差请求时模型被删：先报模型缺失，再次打开这一批就用新模型重跑，不卡死', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const batch = f.chapters.slice(5), slot = blueprintSlot(RUN, batch)
  await bringTo(f, 'blueprints', '已请求未写入', slot, blueprintEffect(RUN, batch))
  const owner = reopenWith(f, only(OTHER))
  const execution = resume(owner)
  const old = beginSlot(owner, slot, execution, OTHER.id)

  await expect(owner.executeImportGeneration({ execution, handle: old, ordinal: 1, task: { ...taskOf('blueprints'), purpose: 'import-blueprints:more' } })).rejects.toThrow('GENERATION_MODEL_MISSING')
  expect(f.spy).not.toHaveBeenCalled()
  expect(owner.readImportGeneration(slot)).toBeNull()

  await finishSlot(f, owner, slot, execution, OTHER.id, blueprintEffect(RUN, batch), old)
  expect(dispatchedModels(f)).toEqual([OTHER.id])
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
}, 60_000)

it('这一批正在跑、还差请求时模型被删：不重开软件，再打开这一批就用新模型做完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const batch = f.chapters.slice(5), slot = blueprintSlot(RUN, batch)
  await runGlobal(f); await runStyle(f); await runBlueprints(f, f.chapters.slice(0, 5))
  let available = only(model, OTHER)
  const owner = reopenWith(f, id => available(id))
  const execution = resume(owner)
  const handle = beginSlot(owner, slot, execution, model.id)
  await owner.executeImportGeneration({ execution, handle, ordinal: 0, task: taskOf('blueprints') })
  available = only(OTHER)

  await expect(owner.executeImportGeneration({ execution, handle, ordinal: 1, task: { ...taskOf('blueprints'), purpose: 'import-blueprints:more' } })).rejects.toThrow('GENERATION_MODEL_MISSING')
  await finishSlot(f, owner, slot, execution, OTHER.id, blueprintEffect(RUN, batch), handle)
  expect(dispatchedModels(f)).toEqual([model.id, OTHER.id])
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
}, 60_000)

it.each([
  ['更大', 8192, 131072], ['更小', 1024, 16384],
] as const)('新模型的输出上限和窗口%s：另开一份预算，和直接用它导入时一样，旧模型的预算与用量不变', async (_label, maxOutputTokens, contextWindowTokens) => {
  const next: ModelProfile = { ...OTHER, maxTokens: maxOutputTokens, capabilities: { ...model.capabilities!, maxOutputTokens, contextWindowTokens } }
  const f = importGenerationFixture(cleanup, 15)
  const stuck = f.chapters.slice(5, 10), last = f.chapters.slice(10)
  await bringTo(f, 'blueprints', '已请求未写入', blueprintSlot(RUN, stuck), blueprintEffect(RUN, stuck))
  const ledgerOf = (rootActionId: string) => f.db.prepare('SELECT a.* FROM generation_attempts a JOIN generation_runs r ON r.run_id=a.run_id WHERE r.root_action_id=? ORDER BY a.rowid').all(rootActionId)
  const owner = reopenWith(f, only(next))
  const execution = resume(owner)
  const old = await finishSlot(f, owner, blueprintSlot(RUN, stuck), execution, next.id, blueprintEffect(RUN, stuck))
  const oldBudget = rootBudget(f, old!.rootActionId), oldLedger = ledgerOf(old!.rootActionId)

  const handle = await finishSlot(f, owner, blueprintSlot(RUN, last), execution, next.id, blueprintEffect(RUN, last), old)

  expect(handle!.rootActionId).not.toBe(old!.rootActionId)
  expect(rootBudget(f, old!.rootActionId)).toEqual(oldBudget)
  expect(ledgerOf(old!.rootActionId)).toEqual(oldLedger)
  const fresh = importGenerationFixture(cleanup, 15)
  const direct = fresh.openOwner('epoch-direct', only(next))
  const directHandle = beginSlot(direct, { runId: RUN, stage: 'global', batchId: 'done' }, ImportRunRepository.startOrResume(RUN, '直接导入').execution, next.id)
  expect(rootBudget(f, handle!.rootActionId)).toEqual(rootBudget(fresh, directHandle.rootActionId))
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
}, 60_000)

it.each(['没发过请求', '被拒'] as const)('旧模型没删、只换了默认模型：停在「%s」时继续导入仍用原来的模型和预算', async progress => {
  const f = importGenerationFixture(cleanup, 10)
  const batch = f.chapters.slice(5)
  await bringTo(f, 'blueprints', progress, blueprintSlot(RUN, batch), blueprintEffect(RUN, batch))
  const roots = f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()
  const owner = reopenWith(f, only(model, OTHER))

  await finishSlot(f, owner, blueprintSlot(RUN, batch), resume(owner), OTHER.id, blueprintEffect(RUN, batch))

  expect(dispatchedModels(f)).toEqual([model.id])
  expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(roots)
}, 60_000)

it('模型被删、还没选新模型就点继续：报缺模型，不留下新运行；选好模型后能做完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const batch = f.chapters.slice(5), slot = blueprintSlot(RUN, batch)
  await bringTo(f, 'blueprints', '没发过请求', slot, blueprintEffect(RUN, batch))
  const missing = reopenWith(f, () => null)
  const runs = runRows(f)
  const execution = resume(missing)
  expect(() => beginSlot(missing, slot, execution, model.id)).toThrow('MODEL_NOT_FOUND')
  expect(runRows(f)).toBe(runs)
  ImportRunRepository.fail(RUN, 'blueprints', { code: 'MODEL_NOT_FOUND' }, execution)

  const owner = reopenWith(f, only(OTHER), 'epoch-3')
  await finishSlot(f, owner, slot, resume(owner), OTHER.id, blueprintEffect(RUN, batch))
  expect(dispatchedModels(f)).toEqual([OTHER.id])
}, 60_000)
