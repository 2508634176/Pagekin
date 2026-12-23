import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { prepareCanonicalStorageFixture } from '../../../test/helpers/canonical-project-fixture'
import { getBuiltinPromptTemplate } from '../../../src/services/builtin-prompt-templates'
import { AnalyzeWritingStyleCommand } from '../../../src/services/workflows/commands/analyze-style.command'
import { GenerateCoreSeedCommand, GeneratePlotArchitectureCommand, GenerateWorldBuildingCommand } from '../../../src/services/workflows/commands/architecture.command'
import { GenerateFieldCommand, type GeneratableField } from '../../../src/services/workflows/commands/generate-field.command'
import { shown } from '../../../src/i18n/__tests__/shown-locale'
import { readBuiltinWritingSkill } from '../../../src/shared/builtin-writing-skills'
import { generationOutputContract } from '../../../src/shared/generation-owner-contract'
import { plotOutlineRecoveryDraft } from '../../../src/shared/plot-outline-contract'
import type { ModelProfile, NovelConfig } from '../../../src/shared/ipc-channels'
import { useLLMStore } from '../../../src/stores/llm-store'
import { useProjectStore } from '../../../src/stores/project-store'
import type { WorkflowContext } from '../../../src/stores/workflow-store'
import replies from '../../../src/shared/__tests__/fixtures/planning-final-start.json'
import { getCurrentProjectPath, getProjectDb } from '../../database'
import { ProjectCoreRepository } from '../../repositories/project-core-repository'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { createMainGenerationOwner } from '../main-generation-owner'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { projectAccess } from '../project-access'

vi.mock('../../database', async importOriginal => ({ ...await importOriginal<typeof import('../../database')>(), getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn(() => null) }))
const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanups: (() => void)[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
  useLLMStore.setState({ models: [], defaultModelId: null })
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const model: ModelProfile = { id: 'synthetic', name: '合成模型', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1', apiKey: 'synthetic-key', baseUrl: 'https://api.openai.com/v1',
  temperature: 0.7, maxTokens: 8192, purposes: ['generation'], capabilities: { contextWindowTokens: 131072, maxOutputTokens: 8192, reasoning: false, structuredOutput: true, usage: true } }
const PREMISE = '档案员林岚来雾港查父亲失踪的真相，却发现全镇靠一口提前敲响的钟守着同一个谎。'.repeat(3)
const CONFIG = { writingLanguage: 'zh-CN', genre: '悬疑', subGenre: '海港旧案', targetAudience: '成年读者', totalChapters: 1, wordsPerChapter: 2000, plotStructure: 'three_act', narrativePOV: 'third_limited',
  coreOutline: '', worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '', writingStyle: '', referenceWorks: '' } as unknown as NovelConfig

type Reply = string | { text: string; finishReason: 'stop' | 'length' | 'cut' }
const split = (content: string) => content.split('</think>') as [string, string]

function project(core: Partial<Parameters<typeof ProjectCoreRepository.update>[0]> = {}, config: Partial<NovelConfig> = {}) {
  const base = path.resolve('.runtime/.cache/novel-quality-modernization/planning-rewrite-tests')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'p-'))
  prepareCanonicalStorageFixture(root)
  const identity = projectAccess.probeExistingProject(root)
  if (identity.kind !== 'manifest') throw new Error('fixture project identity missing')
  const { projectId } = identity
  const db = new Database(path.join(root, '.ai-novel', 'project.db'))
  vi.mocked(getProjectDb).mockReturnValue(db)
  vi.mocked(getCurrentProjectPath).mockReturnValue(root)
  db.exec("INSERT INTO project_core(id,project_name,characters_arch) VALUES('main','雾港','林岚：档案员。')")
  const novelConfig = { ...CONFIG, ...config }
  const { narrativePOV, ...fields } = novelConfig
  ProjectCoreRepository.update({ ...fields, narrativePov: narrativePOV, ...core } as never, db)
  const deps = { db, projectStorageRoot: root, globalDataRoot: root, readBuiltinPrompt: (key: string, language: 'zh-CN' | 'en-US') => JSON.stringify(getBuiltinPromptTemplate(key, language)), readBuiltinSkill: readBuiltinWritingSkill }
  let epoch = 'epoch-1'
  const listeners = new Map<string, (payload: unknown) => void>()
  const open = () => {
    const opened = epoch
    return createMainGenerationOwner({ database: db, projectId, epoch: opened, assertCurrent: () => {}, leases: new ModelExecutionLeaseRegistry({ loadModel: () => model }), loadModel: () => model,
      buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(deps, { ...selection, projectId, epoch: opened, modelReceipt, policy, outputContract: generationOutputContract(selection) }).binding,
      onSnapshot: snapshot => listeners.get('generation:snapshot')?.(snapshot),
      rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(deps, previous, opened, modelReceipt, readMainGenerationPolicy(previous.sourceManifest.policy)).binding })
  }
  let owner = open()
  cleanups.push(() => { owner.suspendForProjectClose(); db.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const answers: Reply[] = []
  vi.stubGlobal('fetch', vi.fn(async () => {
    const answer = answers.shift()!, { text, finishReason } = typeof answer === 'string' ? { text: answer, finishReason: 'stop' } : answer
    const deltas = (text.match(/[^]{1,150}/gu) ?? ['']).map(content => ({ choices: [{ delta: { content } }] }))
    if (finishReason === 'cut') return new Response(new ReadableStream({ pull(controller) {
      const delta = deltas.shift()
      if (delta) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta)}\n\n`))
      else controller.error(new TypeError('terminated'))
    } }, { highWaterMark: 0 }))
    const events = [...deltas, { choices: [{ delta: {}, finish_reason: finishReason }] }]
    return new Response([...events.map(event => JSON.stringify(event)), '[DONE]'].map(data => `data: ${data}\n\n`).join(''))
  }))
  let partial: unknown = {}, synopsisSaveFails = false, configSaveFails = false, executeThrows = false
  let shownText = (): unknown => undefined
  const invoke = async (channel: string, ...args: unknown[]): Promise<unknown> => {
    const input = args[0] as never
    switch (channel) {
      case 'prompt:load-global': return { templates: [], diagnostics: [] }
      case 'fs:check-exists': return false
      case 'fs:read-json': return { success: true, data: structuredClone(partial) }
      case 'fs:write-json': partial = structuredClone(args[1]); return { success: true }
      case 'fs:write-file': return { success: true }
      case 'db:project-core-get': return ProjectCoreRepository.get(db)
      case 'db:project-core-commit-generated': if (configSaveFails) return { success: false, error: '磁盘写不进去' }
        ProjectCoreRepository.update((args[0] as { data: object }).data, db); return { success: true }
      case 'db:project-core-synopsis-commit': {
        const request = args[0] as never as { synopsis: string; expected: never; generationRunHandle: never }
        if (synopsisSaveFails) return { success: false, error: '磁盘写不进去' }
        owner.assertSynopsisCommit(request.generationRunHandle, request.synopsis, request.expected)
        ProjectCoreRepository.commitSynopsis(request, db)
        return { success: true }
      }
      case 'generation:begin': return owner.begin(input)
      case 'generation:read': return owner.read(input)
      case 'generation:read-context': return owner.readContext((args[0] as { handle: never }).handle)
      case 'generation:resume': return owner.resume(input)
      case 'generation:cancel': return owner.cancel(input)
      case 'generation:pause': return owner.pause(input)
      case 'generation:execute': {
        const receipt = await owner.execute(input)
        if (executeThrows) {
          await vi.waitFor(() => expect(shownText()).toBe(STREAMED), { timeout: 10_000 })
          throw new Error('GENERATION_STORAGE_FAILED')
        }
        return receipt
      }
      case 'generation:read-visible-composition': return owner.readVisibleComposition(input)
      case 'generation:compose-visible': return owner.composeVisible(input, args[1] as string[], args[2] as string, typeof args[3] === 'string' ? args[3] as never : undefined)
      default: throw new Error(`Unexpected test IPC: ${channel}`)
    }
  }
  vi.stubGlobal('window', { aiNovelAPI: { invoke, on: (channel: string, listener: (payload: unknown) => void) => { listeners.set(channel, listener); return () => listeners.delete(channel) } } })
  useLLMStore.setState({ models: [model], defaultModelId: model.id } as never)
  const openProject = () => useProjectStore.setState({ currentProject: { id: projectId, path: root, name: '雾港', sessionLease: epoch, novelConfig } as never })
  openProject()
  const run = async (command: { execute: GenerateFieldCommand['execute'] }, ...next: Reply[]) => {
    answers.splice(0, answers.length, ...next)
    const context: WorkflowContext = { runId: `click-${Math.random()}`, projectPath: root, projectSession: { projectId, projectPath: root, leaseId: epoch }, generationModelId: model.id,
      writingLanguage: novelConfig.writingLanguage!, uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), writingSkills: {}, data: {}, cancelled: false }
    const callbacks = { log: vi.fn(), appendText: vi.fn(), replaceText: vi.fn(), setProgress: vi.fn(), setReplacedReplies: vi.fn() }
    shownText = () => callbacks.replaceText.mock.lastCall?.[0]
    const failure = await command.execute({ context, callbacks, step: {} }).then(() => undefined, (error: unknown) => error)
    return { context, callbacks, failure, replaced: callbacks.setReplacedReplies.mock.lastCall?.[0] as string[] | undefined }
  }
  const snapshot = { expectedProjectPath: root, novelConfig }
  return { run, snapshot, failSynopsisSave: (fails: boolean) => { synopsisSaveFails = fails }, failConfigSave: () => { configSaveFails = true }, throwAfterExecute: () => { executeThrows = true }, get owner() { return owner }, core: () => ProjectCoreRepository.get(db)!, partial: () => partial as Record<string, unknown>,
    artifacts: () => (db.prepare('SELECT artifact_json FROM generation_artifacts ORDER BY rowid').pluck().all() as string[]).map(json => JSON.parse(json) as { text: string; finalStart?: number }),
    restart: () => { owner.suspendForProjectClose(); epoch = 'epoch-2'; owner = open(); openProject() } }
}

const FIRST = '先写的一遍。\n\n字数不够，再写一遍。\n\n'
const MARKED_STYLE = replies.marked['field-writingStyle'], [, STYLE] = split(MARKED_STYLE)
const MARKED_OUTLINE = replies.marked.outline, [OUTLINE_FIRST, OUTLINE] = split(MARKED_OUTLINE)
const LONG = '雾港的钟声早七分钟，潮汐表就错七分钟。'.repeat(20), STREAMED = LONG.repeat(15)
const steps = (replaceText: { mock: { calls: unknown[][] } }) => new Set(replaceText.mock.calls.map(([text]) => text)).size

describe('设定、架构、文风：模型在一次回复里自己重写了一遍（#1327）', () => {
  it('写作风格单项生成：存进设定的只有重写后的一遍，产物原文一个字不少', async () => {
    const p = project()
    expect((await p.run(new GenerateFieldCommand('writingStyle'), MARKED_STYLE)).failure).toBeUndefined()
    expect(p.core().writingStyle).toBe(STYLE.trim())
    expect(useProjectStore.getState().currentProject?.novelConfig.writingStyle).toBe(STYLE.trim())
    expect(p.artifacts()[0]!.text).toBe(MARKED_STYLE.replace('</think>', ''))
  })

  it.each(['coreOutline', 'worldSetting', 'goldenFinger', 'protagonistProfile'] satisfies GeneratableField[])('单项生成 %s：同样只存重写后的一遍', async key => {
    const p = project()
    await p.run(new GenerateFieldCommand(key), `${FIRST}</think>${LONG}`)
    expect(p.core()[key]).toBe(LONG)
  })

  it('故事前提：只存重写后的一遍，被换掉的那一遍留在运行卡片里', async () => {
    const p = project()
    const run = await p.run(new GenerateCoreSeedCommand(p.snapshot), `${FIRST}</think>${LONG}`)
    expect(p.core().premise).toContain(LONG)
    expect(p.core().premise).not.toContain('再写一遍')
    expect(run.replaced).toEqual([FIRST.trim()])
    expect(run.callbacks.replaceText.mock.lastCall?.[0]).toBe(LONG)
  })

  it('世界观写到上限再续写，两次都自己重写：各取重写后的文字', async () => {
    const p = project({ premise: PREMISE }), next = '她把潮汐表翻到那一夜，用右手抄下来。'.repeat(20)
    const run = await p.run(new GenerateWorldBuildingCommand(p.snapshot), { text: `${FIRST}</think>${LONG}`, finishReason: 'length' }, `${FIRST}</think>${next}`)
    expect(run.failure).toBeUndefined()
    expect(p.core().worldbuilding).toContain(`${LONG}\n\n${next}`)
    expect(p.core().worldbuilding).not.toContain('再写一遍')
    expect(run.replaced).toEqual([FIRST.trim(), FIRST.trim()])
  })

  it('文风分析：只存重写后的一遍', async () => {
    const p = project()
    const run = await p.run(new AnalyzeWritingStyleCommand({ sampleText: '雨夜，铜钥匙落在门前。' }), MARKED_STYLE)
    expect(p.core().writingStyle).toBe(STYLE.trim())
    expect(run.replaced).toEqual([split(MARKED_STYLE)[0].trim()])
  })

  it('情节大纲：先写的一遍和定稿粘在一行，仍只存定稿，只发一次请求', async () => {
    const p = project({ premise: PREMISE, worldbuilding: LONG })
    const run = await p.run(new GeneratePlotArchitectureCommand(['synopsis'], p.snapshot), MARKED_OUTLINE)
    expect(run.failure).toBeUndefined()
    expect(p.core().synopsis).toContain(OUTLINE.trim())
    expect(p.core().synopsis).not.toContain('本章约 600 字')
    expect(p.artifacts()).toHaveLength(1)
    expect(run.replaced).toEqual([OUTLINE_FIRST.trim()])
  })

  it('世界观写到一半关掉，重开后接着写：接在重写后的文字后面，前一次换掉的那一遍仍列出', async () => {
    const p = project({ premise: PREMISE }), next = '她把潮汐表翻到那一夜，用右手抄下来。'.repeat(20)
    const first = await p.run(new GenerateWorldBuildingCommand(p.snapshot), { text: `${FIRST}</think>${LONG}`, finishReason: 'length' }, '')
    expect(first.failure).toBeDefined()
    expect(first.replaced).toEqual([FIRST.trim()])
    p.restart()
    const resumed = await p.run(new GenerateWorldBuildingCommand(p.snapshot, undefined, { resumeWorldBuilding: true, resumeHandle: first.context.mainGenerationRunHandle }), next)
    expect(resumed.failure).toBeUndefined()
    expect(p.core().worldbuilding).toBe(`# 世界观\n\n${LONG}\n\n${next}`)
    expect(resumed.replaced).toEqual([FIRST.trim()])
  })

  it('世界观续跑又没写出来：说明行仍只列一份', async () => {
    const p = project({ premise: PREMISE })
    const first = await p.run(new GenerateWorldBuildingCommand(p.snapshot), { text: `${FIRST}</think>${LONG}`, finishReason: 'length' }, '')
    p.restart()
    const resumed = await p.run(new GenerateWorldBuildingCommand(p.snapshot, undefined, { resumeWorldBuilding: true, resumeHandle: first.context.mainGenerationRunHandle }), '')
    expect(resumed.failure).toBeDefined()
    expect(resumed.replaced).toEqual([FIRST.trim()])
  })

  it('大纲各章都写完，保存时失败：重开后接着保存，不再请求，换掉的那一遍仍列出', async () => {
    const p = project({ premise: PREMISE, worldbuilding: LONG })
    p.failSynopsisSave(true)
    const first = await p.run(new GeneratePlotArchitectureCommand(['synopsis'], p.snapshot), MARKED_OUTLINE)
    expect(first.failure).toBeDefined()
    expect(p.core().synopsis).not.toContain(OUTLINE.trim())
    p.failSynopsisSave(false)
    p.restart()
    const resumed = await p.run(new GeneratePlotArchitectureCommand(['synopsis'], p.snapshot, undefined, { resumeSynopsis: true, resumeHandle: first.context.mainGenerationRunHandle }))
    expect(resumed.failure).toBeUndefined()
    expect(p.artifacts()).toHaveLength(1)
    expect(p.core().synopsis).toContain(OUTLINE.trim())
    expect(resumed.replaced).toEqual([OUTLINE_FIRST.trim()])
  })

  it.each(['写到一半停了', '写完没存上'])('故事前提%s：卡片上留着重写后的文字，说明行也留着，只列一份', async why => {
    const p = project()
    if (why === '写完没存上') p.failConfigSave()
    const run = await p.run(new GenerateCoreSeedCommand(p.snapshot), { text: `${FIRST}</think>${STREAMED}`, finishReason: why === '写到一半停了' ? 'length' : 'stop' }, '')
    expect(run.failure).toBeDefined()
    expect(p.core().premise).not.toContain(LONG)
    expect(steps(run.callbacks.replaceText)).toBeGreaterThan(2)
    expect(run.callbacks.replaceText.mock.lastCall?.[0]).toBe(STREAMED)
    expect(run.replaced).toEqual([FIRST.trim()])
  })

  describe.each([
    ['故事前提', (p: ReturnType<typeof project>) => new GenerateCoreSeedCommand(p.snapshot)],
    ['世界观', (p: ReturnType<typeof project>) => new GenerateWorldBuildingCommand(p.snapshot)],
    ['大纲', (p: ReturnType<typeof project>) => new GeneratePlotArchitectureCommand(['synopsis'], p.snapshot)],
    ['文风分析', () => new AnalyzeWritingStyleCommand({ sampleText: '雨夜，铜钥匙落在门前。' })],
  ] as const)('%s写到重写后的文字', (_name, command) => {
    it.each(['断开', '抛错'])('%s：卡片留着这份文字，说明行也留着，只列一份', async how => {
      const p = project({ premise: PREMISE, worldbuilding: LONG })
      if (how === '抛错') p.throwAfterExecute()
      const broken: Reply = { text: `${FIRST}</think>${STREAMED}`, finishReason: how === '断开' ? 'cut' : 'stop' }
      const run = await p.run(command(p), broken, broken)
      expect(run.failure).toBeDefined()
      expect(p.artifacts()).toHaveLength(1)
      expect(steps(run.callbacks.replaceText)).toBeGreaterThan(2)
      expect(run.callbacks.replaceText.mock.lastCall?.[0]).toBe(STREAMED)
      expect(run.replaced).toEqual([FIRST.trim()])
    })
  })

  it('大纲第一次写到上限没写完，自动重写又写成：只列存下的那份换掉的文字', async () => {
    const p = project({ premise: PREMISE, worldbuilding: LONG })
    const run = await p.run(new GeneratePlotArchitectureCommand(['synopsis'], p.snapshot), { text: `${FIRST}</think>${LONG}`, finishReason: 'length' }, MARKED_OUTLINE)
    expect(run.failure).toBeUndefined()
    expect(p.artifacts()).toHaveLength(2)
    expect(run.replaced).toEqual([OUTLINE_FIRST.trim()])
  })

  it('文风分析写完没存上：卡片上留着重写后的文字，说明行也留着，只列一份', async () => {
    const p = project()
    const run = await p.run(new AnalyzeWritingStyleCommand({ sampleText: '雨夜，铜钥匙落在门前。' }, undefined, async () => { throw new Error('disk full') }), `${FIRST}</think>${STREAMED}`)
    expect(run.failure).toBeDefined()
    expect(steps(run.callbacks.replaceText)).toBeGreaterThan(2)
    expect(run.callbacks.replaceText.mock.lastCall?.[0]).toBe(STREAMED)
    expect(run.replaced).toEqual([FIRST.trim()])
  })

  it('大纲第二章先写一遍又断在中途：说明行列出第一章的和卡片上这一章的', async () => {
    const p = project({ premise: PREMISE, worldbuilding: LONG, totalChapters: 2 }, { totalChapters: 2 })
    const cut = { text: `${FIRST}</think>${LONG}`, finishReason: 'length' } as const
    const run = await p.run(new GeneratePlotArchitectureCommand(['synopsis'], p.snapshot), MARKED_OUTLINE, cut, cut)
    expect(run.failure).toBeDefined()
    expect(run.callbacks.replaceText.mock.lastCall?.[0]).toBe(LONG)
    expect(run.replaced).toEqual([OUTLINE_FIRST.trim(), FIRST.trim()])
  })

  it('大纲写到第二章停下：重开后恢复稿里第一章是重写后的一遍', async () => {
    const p = project({ premise: PREMISE, worldbuilding: LONG, totalChapters: 2 }, { totalChapters: 2 })
    const first = await p.run(new GeneratePlotArchitectureCommand(['synopsis'], p.snapshot), MARKED_OUTLINE, '不是大纲', '不是大纲')
    expect(first.failure).toBeDefined()
    expect(first.replaced).toEqual([OUTLINE_FIRST.trim()])
    p.restart()
    const handle = first.context.mainGenerationRunHandle!
    expect(plotOutlineRecoveryDraft(p.owner.read(handle).plotOutline!)).toContain(OUTLINE.trim())
    expect(plotOutlineRecoveryDraft(p.owner.read(handle).plotOutline!)).not.toContain('本章约 600 字')
  })
})
