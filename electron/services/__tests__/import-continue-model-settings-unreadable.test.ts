import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { generationIpcErrorCode } from '../../controllers/generation-controller'
import { registerLLMController } from '../../controllers/llm-controller'
import { fenceProjectSession } from '../../database'
import { ImportRunRepository } from '../../repositories/import-run-repository'
import { prepareGlobalDataFixture } from './global-data-fixture'
import { blueprintEffect, blueprintSlot, commitSlot, importGenerationFixture, model, openSlot, runBlueprints, runGlobal, runStyle, stageSelection } from './import-generation-fixture'

vi.mock('electron', () => ({ app: { getLocale: () => 'zh-CN' }, BrowserWindow: { fromWebContents: vi.fn() }, ipcMain: { handle: vi.fn(), on: vi.fn() } }))
vi.mock('../../database', async importOriginal => ({ ...await importOriginal<typeof import('../../database')>(), getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn() }))

const cleanup: (() => void)[] = []
let root = '', modelsPath = ''
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-import-models-'))
  modelsPath = path.join(await prepareGlobalDataFixture(root), 'models.json')
})
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  delete process.env.AI_NOVEL_VELA_HOME
  delete process.env.AI_NOVEL_APP_DATA_HOME
  fs.rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('还差一次请求时 models.json 读不出：继续导入报模型设置坏了，已完成的结果不丢；恢复后用原模型接着做', async () => {
  const run = '长篇导入'
  fs.writeFileSync(modelsPath, JSON.stringify([model]))
  const { loadModel } = registerLLMController()
  const f = importGenerationFixture(cleanup, 10)
  await runGlobal(f); await runStyle(f); await runBlueprints(f, f.chapters.slice(0, 5))
  const batch = f.chapters.slice(5), slot = blueprintSlot(run, batch)
  const request = (ordinal: number) => ({ ordinal, task: { purpose: `import-blueprints:${ordinal}`, output: stageSelection.blueprints.output, messages: [{ role: 'user' as const, content: '推演参考小说' }] } })
  const reopen = (epoch: string) => { fenceProjectSession(f.db); return f.openOwner(epoch, loadModel) }
  const first = reopen('epoch-2')
  let execution = ImportRunRepository.startOrResume(run, '继续导入').execution
  const handle = openSlot(f, slot, execution, first)
  await first.executeImportGeneration({ execution, handle, ...request(0) })
  const ledger = () => ({ runs: f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get(), artifacts: f.db.prepare('SELECT artifact_id,status FROM generation_artifacts WHERE run_id=?').all(handle.runId) })
  const before = ledger()
  f.spy.mockClear()

  fs.writeFileSync(modelsPath, '{坏了')
  const broken = reopen('epoch-3')
  execution = ImportRunRepository.startOrResume(run, '继续导入').execution
  for (const attempt of [() => broken.readImportGeneration(slot), () => openSlot(f, slot, execution, broken), () => broken.executeImportGeneration({ execution, handle, ...request(1) })]) {
    const failure = await Promise.resolve().then<unknown>(attempt).then(() => undefined, (error: unknown) => error)
    expect(generationIpcErrorCode('import-generation:read', failure)).toBe('LLM_MODEL_CONFIG_CORRUPT')
  }
  expect(ledger()).toEqual(before)

  fs.writeFileSync(modelsPath, JSON.stringify([model]))
  const restored = reopen('epoch-4')
  execution = ImportRunRepository.startOrResume(run, '继续导入').execution
  const recovered = restored.readImportGeneration(slot)!.view.handle
  expect(recovered.runId).toBe(handle.runId)
  await restored.executeImportGeneration({ execution, handle: recovered, ...request(0) })
  expect(f.spy).not.toHaveBeenCalled()
  const done = await restored.executeImportGeneration({ execution, handle: recovered, ...request(1) })
  expect(f.spy).toHaveBeenCalledTimes(1)
  commitSlot(f, slot, execution, blueprintEffect(run, batch)(done.run.handle), restored)
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
}, 60_000)
