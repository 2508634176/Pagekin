import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useLLMStore } from '../../../../stores/llm-store'
import { useProjectStore } from '../../../../stores/project-store'
import type { CharacterRosterEntry } from '../../../../shared/character-roster'
import type { StepCallbacks, WorkflowContext } from '../../../../stores/workflow-store'
import { InferGlobalSettingsCommand as RuntimeInferGlobalSettingsCommand } from '../import-novel.command'
import {
  decodeRecoveredImportInference,
  importRecoveryBatches,
} from '../import-inference-contract'
import { createWorkflowRuntimeDependencies, DEFAULT_CAPABILITY_EVIDENCE, useFakeModelStream, workflowRuntimeDependencies, type FakeGenerateStream } from './workflow-generation-runtime.fixture'
import type { WorkflowGenerationRuntimeDependencies } from '../base-command'
import { shown } from '../../../../i18n/__tests__/shown-locale'

class InferGlobalSettingsCommand extends RuntimeInferGlobalSettingsCommand {
  constructor() { super(workflowRuntimeDependencies) }
}

const originalGenerateStream = useFakeModelStream.getState().generateStream
const originalDefaultModelId = useLLMStore.getState().defaultModelId
const callbacks: StepCallbacks = {
  log: vi.fn(),
  setProgress: vi.fn(),
  appendText: vi.fn(),
}

function createContext(importRunPurpose: 'reference' | 'author-manuscript' = 'reference'): WorkflowContext {
  return {
    runId: 'test-run',
    projectPath: 'C:\\tmp\\vela-import-test',
    projectSession: {
      projectId: 'project-1',
      leaseId: 'lease-project-1',
      projectPath: 'C:\\tmp\\vela-import-test',
    },
    writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'),
    writingSkills: {},
    data: {
      importRunPurpose,
      novelConfigSummary: '类型: 玄幻',
      chapters: [
        {
          number: 1,
          title: '启程',
          content: '主角在雨夜发现异常，并踏上旅程。',
          wordCount: 18,
        },
      ],
    },
    cancelled: false,
  }
}

function card(name: string, role: CharacterRosterEntry['role']): CharacterRosterEntry {
  return {
    name,
    role,
    gender: '未知',
    age: '18',
    appearance: '外貌明确',
    personality: '性格明确',
    background: '背景明确',
    abilities: '能力明确',
    motivation: '动机明确',
    relationships: [],
    arc: '角色弧光',
    notes: '待确认',
    currentState: {
      location: '城中',
      powerLevel: '普通',
      physicalState: '正常',
      mentalState: '警觉',
      keyItems: '无',
      recentEvents: '启程',
      updatedAtChapter: 1,
    },
  }
}

function validInference() {
  return {
    novelConfig: {
      genre: '现实',
      subGenre: '讽刺',
      targetAudience: '通用',
      plotStructure: 'three_act',
      narrativePOV: 'third_limited',
      coreOutline: '主角在冲突中逐步认识世界。',
      worldSetting: '现实社会。',
      goldenFinger: '无。',
      protagonistProfile: '敏感而倔强。',
      globalGuidance: '保持克制叙事。',
    },
    architectureFiles: {
      premise: '个人与环境持续冲突。',
      worldbuilding: '现实社会结构。',
      synopsis: '主角经历挫折并作出选择。',
    },
    characterCards: [
      card('陆舟', 'protagonist'),
      card('苏绾', 'supporting'),
      card('顾岩', 'antagonist'),
    ],
  }
}

function withMissingEndpoint(name = '韩烁') {
  const inference = validInference()
  inference.characterCards[0].relationships.push({ target: name, relation: '旧债牵连' })
  return inference
}

function stubIpcInvoke(handler: (channel: string, ...args: unknown[]) => unknown) {
  const invoke = vi.fn((channel: string, ...args: unknown[]) => Promise.resolve(
    channel === 'prompt:load-global' ? { templates: [], diagnostics: [] }
      : channel === 'fs:check-exists' && String(args[0]).endsWith('/.ai-novel/prompts') ? false
        : handler(channel, ...args),
  ))
  vi.stubGlobal('window', {
    aiNovelAPI: {
      invoke,
      on: vi.fn(),
      once: vi.fn(),
      send: vi.fn(),
      setZoomLevel: vi.fn(),
      setZoomFactor: vi.fn(),
      getZoomLevel: vi.fn(),
    },
  })
  return invoke
}

function stubSuccessfulImportIpc() {
  return stubIpcInvoke((channel, request) => {
    if (channel === 'kb:search') return []
    if (channel === 'db:character-roster-read') return { status: 'ready', revision: 7, entries: [] }
    if (channel === 'db:import-global-facts-commit') {
      const candidate = request as { operationId: string; core: object; characterEntries: unknown[] }
      return {
        success: true,
        receipt: {
          operationId: candidate.operationId,
          payloadHash: 'f'.repeat(64),
          idempotent: false,
          core: candidate.core,
          roster: { snapshot: { status: 'ready', entries: candidate.characterEntries } },
        },
      }
    }
    throw new Error(`unexpected IPC ${channel}`)
  })
}

function committedEntries(invoke: ReturnType<typeof stubIpcInvoke>): CharacterRosterEntry[] {
  const commit = invoke.mock.calls.find(([channel]) => channel === 'db:import-global-facts-commit')
  if (!commit) throw new Error('global facts were not committed')
  return (commit[1] as { characterEntries: CharacterRosterEntry[] }).characterEntries
}

function relationshipsOf(entries: CharacterRosterEntry[]) {
  return Object.fromEntries(entries.map(entry => [entry.name, entry.relationships]))
}

function stubNoCommitIpc() {
  return stubIpcInvoke((channel) => {
    if (channel === 'kb:search') return []
    throw new Error(`unexpected IPC ${channel}`)
  })
}

function respondWith(responses: unknown[], finishReasons: Array<'stop' | 'length' | 'error'> = []) {
  const serialized = responses.map(response => typeof response === 'string' ? response : JSON.stringify(response))
  let callCount = 0
  const generateStream = vi.fn<FakeGenerateStream>(
    async (_messages, streamCallbacks) => {
      const output = serialized[callCount]
      if (output === undefined) throw new Error('unexpected import inference request')
      const finishReason = finishReasons[callCount] ?? 'stop'
      callCount += 1
      if (finishReason === 'error') streamCallbacks.onError?.('NETWORK_ERROR')
      else streamCallbacks.onDone?.(output, undefined, finishReason)
      return `request-${callCount}`
    },
  )
  useLLMStore.setState({ defaultModelId: 'model-a' })
  useFakeModelStream.setState({ generateStream })
  return generateStream
}

beforeEach(() => {
  vi.clearAllMocks()
  useProjectStore.setState({
    currentProject: {
      id: 'project-1',
      name: '导入项目',
      path: 'C:\\tmp\\vela-import-test',
      sessionLease: 'lease-project-1',
      novelConfig: {
        genre: '玄幻',
        subGenre: '',
        targetAudience: '男频',
        totalChapters: 1,
        wordsPerChapter: 3000,
        plotStructure: 'three_act',
        narrativePOV: 'third_limited',
        coreOutline: '',
        worldSetting: '',
        goldenFinger: '',
        protagonistProfile: '',
        globalGuidance: '',
      },
      characterStates: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useProjectStore.setState({ currentProject: null })
  useLLMStore.setState({ defaultModelId: originalDefaultModelId })
  useFakeModelStream.setState({ generateStream: originalGenerateStream })
})

describe('InferGlobalSettingsCommand relationship endpoint recovery', () => {
  it.each(['reference', 'author-manuscript'] as const)('%s import gives every named person a card: main cards first, the rest in batches of five, keeping relationships to later batches', async (purpose) => {
    const invoke = stubSuccessfulImportIpc()
    const others = ['林照', '白榆', '沈珩', '周砚', '秦若', '叶宁', '韩烁', '秦川', '许砚', '唐霁', '闻策']
    const initial = { ...validInference(), otherCharacters: others.map(name => ({ name, role: 'supporting', note: '原稿里出场的人物' })) }
    initial.characterCards[0].relationships.push({ target: '苏绾', relation: '同窗' }, { target: '闻策', relation: '旧债牵连' })
    const batches = [others.slice(0, 5), others.slice(5, 10), others.slice(10)]
    const deltas = batches.map(names => ({ characterCards: names.map(name => card(name, 'supporting')) }))
    deltas[0].characterCards[0].relationships.push({ target: '唐霁', relation: '师兄' })
    const generateStream = respondWith([initial, ...deltas])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(purpose), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(4)
    const entries = committedEntries(invoke)
    expect(entries.map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', ...others])
    expect(relationshipsOf(entries)).toMatchObject({
      陆舟: [{ target: '苏绾', relation: '同窗' }, { target: '闻策', relation: '旧债牵连' }],
      林照: [{ target: '唐霁', relation: '师兄' }],
    })
    expect(callbacks.log).not.toHaveBeenCalledWith(expect.stringMatching(/已丢弃/))
  })

  it('still asks for cards when the first round is complete but lists people without cards', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = { ...validInference(), otherCharacters: [{ name: '韩烁', role: 'minor', note: '码头脚夫' }] }
    const generateStream = respondWith([initial, { characterCards: [card('韩烁', 'minor')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    expect(committedEntries(invoke).map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '韩烁'])
  })

  it('keeps the batches that came back right and tells the author who is still missing a card', async () => {
    const invoke = stubSuccessfulImportIpc()
    const others = ['林照', '白榆', '沈珩', '秦若', '叶宁', '周砚']
    const initial = { ...validInference(), otherCharacters: others.map(name => ({ name, role: 'supporting', note: '原稿人物' })) }
    initial.characterCards[0].relationships.push({ target: '周砚', relation: '旧识' })
    const generateStream = respondWith([initial, { characterCards: others.slice(0, 5).map(name => card(name, 'supporting')) }, { characterCards: [card('任意新增', 'minor')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(3)
    expect(committedEntries(invoke).map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '林照', '白榆', '沈珩', '秦若', '叶宁'])
    const logged = vi.mocked(callbacks.log).mock.calls.map(([line]) => line).join('\n')
    expect(logged).toMatch(/周砚/)
    expect(logged).toMatch(/新建角色/)
    expect(logged).not.toMatch(/最多 8/)
  })

  it('still fails a first round whose relationship violates another contract rule', async () => {
    const invoke = stubNoCommitIpc()
    const initial = validInference()
    initial.characterCards[0].relationships.push({ target: '陆舟', relation: '自我' })
    const generateStream = respondWith([initial])

    await expect(new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks }))
      .rejects.toThrow()

    expect(generateStream).toHaveBeenCalledOnce()
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:import-global-facts-commit')
  })

  it('adds only missing endpoint cards from a strict delta through one bounded correction before the atomic global-facts commit', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = withMissingEndpoint()
    const delta = { characterCards: [card('韩烁', 'supporting')] }
    const generateStream = respondWith([initial, delta])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('正在补 1 张角色卡：韩烁'))
    expect(invoke).toHaveBeenLastCalledWith(
      'db:import-global-facts-commit',
      expect.objectContaining({
        expectedRosterRevision: 7,
        characterEntries: [
          expect.objectContaining({
            name: '陆舟',
            relationships: [{ target: '韩烁', relation: '旧债牵连' }],
          }),
          expect.objectContaining({ name: '苏绾' }),
          expect.objectContaining({ name: '顾岩' }),
          expect.objectContaining({ name: '韩烁', relationships: [] }),
        ],
      }),
      'C:\\tmp\\vela-import-test',
      expect.objectContaining({ projectId: 'project-1' }),
    )
  })

  it.each([
    ['a full-object correction', (initial: ReturnType<typeof validInference>) => ({
      ...initial,
      characterCards: [
        { ...initial.characterCards[0], relationships: [{ target: '韩烁', relation: '改写关系' }] },
        initial.characterCards[1],
        initial.characterCards[2],
        card('韩烁', 'supporting'),
      ],
    })],
    ['a delta card with extra keys', () => ({
      characterCards: [{ ...card('韩烁', 'supporting'), extraFact: '不允许的字段' }],
    })],
    ['a delta with an arbitrary extra card', () => ({
      characterCards: [card('韩烁', 'supporting'), card('任意新增', 'minor')],
    })],
    ['a delta card with an invalid role', () => ({
      characterCards: [{ ...card('韩烁', 'supporting'), role: '配角' }],
    })],
    ['a delta relationship with a non-text target', () => ({
      characterCards: [{ ...card('韩烁', 'supporting'), relationships: [{ target: null, relation: '旧识' }] }],
    })],
    ['a delta relationship with a non-text relation to a missing character', () => ({
      characterCards: [{ ...card('韩烁', 'supporting'), relationships: [{ target: '无名氏', relation: 5 }] }],
    })],
  ])('adopts no card from %s and commits the original cards without the dangling relationship', async (_name, correction) => {
    const invoke = stubSuccessfulImportIpc()
    const initial = withMissingEndpoint()
    initial.characterCards[0].relationships.unshift({ target: '苏绾', relation: '同窗' })
    const generateStream = respondWith([initial, correction(initial)])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    const entries = committedEntries(invoke)
    expect(entries.map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩'])
    expect(relationshipsOf(entries).陆舟).toEqual([{ target: '苏绾', relation: '同窗' }])
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringMatching(/陆舟→韩烁.*角色/))
  })

  it('adopts no card from duplicate delta cards that omit another endpoint and drops both dangling relationships', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = withMissingEndpoint('韩烁')
    initial.characterCards[1].relationships.push({ target: '叶宁', relation: '暗中相助' })
    const generateStream = respondWith([initial, { characterCards: [card('韩烁', 'supporting'), card('韩烁', 'minor')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    const entries = committedEntries(invoke)
    expect(entries.map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩'])
    expect(relationshipsOf(entries)).toMatchObject({ 陆舟: [], 苏绾: [] })
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringMatching(/已丢弃 2 条关系/))
  })

  it('matches names and relationship targets the way the decoder trims them', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = validInference()
    initial.characterCards[1].name = '苏绾 '
    initial.characterCards[0].relationships.push(
      { target: '苏绾', relation: '同窗' },
      { target: '韩烁 ', relation: '旧债牵连' },
    )
    const generateStream = respondWith([initial, { characterCards: [card('韩烁', 'supporting')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(JSON.stringify(generateStream.mock.calls[1][0])).toContain(JSON.stringify(JSON.stringify([{ name: '韩烁' }])).slice(1, -1))
    const entries = committedEntries(invoke)
    expect(entries.map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '韩烁'])
    expect(relationshipsOf(entries).陆舟).toEqual([
      { target: '苏绾', relation: '同窗' },
      { target: '韩烁', relation: '旧债牵连' },
    ])
  })

  it('adopts a correction card whose name differs from the endpoint only by surrounding whitespace', async () => {
    const invoke = stubSuccessfulImportIpc()
    const generateStream = respondWith([withMissingEndpoint(), { characterCards: [card(' 韩烁 ', 'supporting')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    const entries = committedEntries(invoke)
    expect(entries.map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '韩烁'])
    expect(relationshipsOf(entries).陆舟).toEqual([{ target: '韩烁', relation: '旧债牵连' }])
  })

  it.each(['length', 'error'] as const)('keeps the first round and earlier batches when a card batch ends with %s, and asks for no more batches', async (failure) => {
    const invoke = stubSuccessfulImportIpc()
    const others = Array.from({ length: 40 }, (_, index) => `路人${index + 1}`)
    const initial = { ...validInference(), otherCharacters: others.map(name => ({ name, role: 'minor', note: '原稿人物' })) }
    initial.characterCards[0].relationships.push({ target: '路人6', relation: '旧识' })
    const deltas = [0, 1, 2].map(batch => ({ characterCards: others.slice(batch * 5, batch * 5 + 5).map(name => card(name, 'minor')) }))
    const generateStream = respondWith([initial, ...deltas], ['stop', 'stop', failure])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(3)
    const entries = committedEntries(invoke)
    expect(entries.map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '路人1', '路人2', '路人3', '路人4', '路人5'])
    expect(relationshipsOf(entries).陆舟).toEqual([])
    const logged = vi.mocked(callbacks.log).mock.calls.map(([line]) => line).join('\n')
    expect(logged).toMatch(/35 位人物没有补出角色卡：路人6、/)
    expect(logged).toMatch(/已丢弃 1 条关系/)
  })

  it('stops asking for batches once the request budget is used up and still commits', async () => {
    const invoke = stubSuccessfulImportIpc()
    const others = Array.from({ length: 100 }, (_, index) => `路人${index + 1}`)
    const initial = { ...validInference(), otherCharacters: others.map(name => ({ name, role: 'minor', note: '原稿人物' })) }
    const deltas = Array.from({ length: 20 }, (_, batch) => ({ characterCards: others.slice(batch * 5, batch * 5 + 5).map(name => card(name, 'minor')) }))
    const generateStream = respondWith([initial, ...deltas])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(16)
    expect(committedEntries(invoke)).toHaveLength(3 + 75)
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringMatching(/25 位人物没有补出角色卡：路人76、/))
  })

  it('stops at the 32-request import slot ceiling when the root allows more, and still commits the accepted cards', async () => {
    const base = createWorkflowRuntimeDependencies({ ...DEFAULT_CAPABILITY_EVIDENCE, maxOutputTokens: 4096 })
    const mainOwnedRoot: WorkflowGenerationRuntimeDependencies = {
      async createRuntime(options, main) {
        const runtime = await base.createRuntime({ ...options, budget: { ...options.budget, maxAttempts: 32, maxRequestedOutputTokens: 32 * 4096 } }, main)
        let ordinal = 0
        return {
          ...runtime,
          execute: operation => runtime.execute(execution => operation({ ...execution, session: {
            async complete(task, executionOptions) {
              if (ordinal >= 32) throw new Error('GENERATION_IMPORT_ORDINAL_INVALID')
              ordinal += 1
              const outcome = await execution.session.complete(task, executionOptions)
              return { ...outcome, receipt: { ...outcome.receipt, budget: { ...outcome.receipt.budget, maxAttempts: 40 } } }
            },
          } })),
        }
      },
    }
    const invoke = stubSuccessfulImportIpc()
    const others = Array.from({ length: 180 }, (_, index) => `路人${index + 1}`)
    const initial = { ...validInference(), otherCharacters: others.map(name => ({ name, role: 'minor', note: '原稿人物' })) }
    const deltas = Array.from({ length: 36 }, (_, batch) => ({ characterCards: others.slice(batch * 5, batch * 5 + 5).map(name => card(name, 'minor')) }))
    const generateStream = respondWith([initial, ...deltas])

    await new RuntimeInferGlobalSettingsCommand(mainOwnedRoot).execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(32)
    expect(committedEntries(invoke)).toHaveLength(3 + 31 * 5)
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringMatching(/25 位人物没有补出角色卡：路人156、/))
  })

  it('asks for a card for someone who shares a name with a main card, and keeps both', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = { ...validInference(), otherCharacters: [{ name: '王宁', role: 'minor', note: '渡口船夫' }] }
    initial.characterCards[1].name = '王宁'
    const generateStream = respondWith([initial, { characterCards: [card('王宁', 'minor')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(generateStream.mock.calls[1][0])).toContain('渡口船夫')
    expect(committedEntries(invoke).map(entry => [entry.name, entry.role])).toEqual([
      ['陆舟', 'protagonist'], ['王宁', 'supporting'], ['顾岩', 'antagonist'], ['王宁', 'minor']])
  })

  it('stops asking for batches after one comes back with an invalid card, and keeps the earlier batches', async () => {
    const invoke = stubSuccessfulImportIpc()
    const others = Array.from({ length: 12 }, (_, index) => `路人${index + 1}`)
    const initial = { ...validInference(), otherCharacters: others.map(name => ({ name, role: 'minor', note: '原稿人物' })) }
    const invalid = { ...card('路人6', 'minor'), currentState: { ...card('路人6', 'minor').currentState, updatedAtChapter: '0' } }
    const generateStream = respondWith([initial,
      { characterCards: others.slice(0, 5).map(name => card(name, 'minor')) },
      { characterCards: [invalid, card('路人7', 'minor'), card('路人8', 'minor'), card('路人9', 'minor'), card('路人10', 'minor')] },
      { characterCards: others.slice(10).map(name => card(name, 'minor')) }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(3)
    expect(committedEntries(invoke).map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '路人1', '路人2', '路人3', '路人4', '路人5'])
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringMatching(/7 位人物没有补出角色卡：路人6、/))
  })

  it('tells which same-name person is still missing when an earlier batch left them out', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = { ...validInference(), otherCharacters: [
      { name: '王宁', role: 'minor', note: '渡口船夫' }, { name: '林照', role: 'minor', note: '书生' }, { name: '白榆', role: 'minor', note: '绣娘' },
      { name: '王宁', role: 'minor', note: '茶馆掌柜' }] }
    const generateStream = respondWith([initial,
      { characterCards: [card('林照', 'minor'), card('白榆', 'minor')] },
      { characterCards: [card('王宁', 'supporting')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(3)
    expect(committedEntries(invoke).map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '林照', '白榆', '王宁'])
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringMatching(/1 位人物没有补出角色卡：王宁（渡口船夫）。/))
  })

  it('keeps a main card relationship to a listed person who shares its name, and asks for that person card', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = { ...validInference(), otherCharacters: [{ name: '王宁', role: 'minor', note: '渡口船夫' }] }
    initial.characterCards[1].name = '王宁'
    initial.characterCards[1].relationships.push({ target: '王宁', relation: '同名的远亲' })
    const generateStream = respondWith([initial, { characterCards: [card('王宁', 'minor')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    const entries = committedEntries(invoke)
    expect(entries.map(entry => [entry.name, entry.role])).toEqual([
      ['陆舟', 'protagonist'], ['王宁', 'supporting'], ['顾岩', 'antagonist'], ['王宁', 'minor']])
    expect(entries[1].relationships).toEqual([{ target: '王宁', relation: '同名的远亲' }])
  })

  it('keeps a relationship from one listed person to a same-name person in a later batch', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = { ...validInference(), otherCharacters: [
      { name: '王宁', role: 'minor', note: '渡口船夫' }, { name: '林照', role: 'minor', note: '书生' }, { name: '白榆', role: 'minor', note: '绣娘' },
      { name: '王宁', role: 'minor', note: '茶馆掌柜' }] }
    const boatman = { ...card('王宁', 'minor'), relationships: [{ target: '王宁', relation: '同名的表兄' }] }
    const generateStream = respondWith([initial,
      { characterCards: [boatman, card('林照', 'minor'), card('白榆', 'minor')] },
      { characterCards: [card('王宁', 'minor')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(3)
    const entries = committedEntries(invoke)
    expect(entries.map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '王宁', '林照', '白榆', '王宁'])
    expect(entries[3].relationships).toEqual([{ target: '王宁', relation: '同名的表兄' }])
  })

  it('cuts batches in listed order, starting a new one at a same name, so a stop never skips someone listed earlier', () => {
    const [boatman, keeper, lin, bai] = [{ name: '王宁', note: '渡口船夫' }, { name: '王宁', note: '茶馆掌柜' }, { name: '林照' }, { name: '白榆' }]
    expect(importRecoveryBatches([boatman, keeper, lin, bai])).toEqual([[boatman], [keeper, lin, bai]])
  })

  it('asks for two listed people with the same name in separate batches and keeps both', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = { ...validInference(), otherCharacters: [
      { name: '王宁', role: 'minor', note: '渡口船夫' }, { name: '王宁', role: 'minor', note: '茶馆掌柜' }, { name: '林照', role: 'minor', note: '书生' }] }
    const generateStream = respondWith([initial,
      { characterCards: [card('王宁', 'minor')] },
      { characterCards: [card('王宁', 'supporting'), card('林照', 'minor')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(generateStream.mock.calls[2][0])).toContain('茶馆掌柜')
    expect(committedEntries(invoke).map(entry => [entry.name, entry.role])).toEqual([
      ['陆舟', 'protagonist'], ['苏绾', 'supporting'], ['顾岩', 'antagonist'], ['王宁', 'minor'], ['王宁', 'supporting'], ['林照', 'minor']])
    expect(callbacks.log).not.toHaveBeenCalledWith(expect.stringMatching(/没有补出/))
  })

  it('extracts 45+ named characters in frequency-sorted batches of 5 well within the 32-request slot ceiling with grounded excerpts', async () => {
    const invoke = stubSuccessfulImportIpc()
    const others = Array.from({ length: 45 }, (_, index) => ({
      name: `配角${index + 1}`,
      role: 'supporting' as const,
      note: `第${index + 1}位人物`,
      aliases: index === 44 ? ['高频老友'] : undefined,
      evidenceChapters: index === 44 ? [1, 2, 3, 4, 5] : [1],
    }))
    const initial = { ...validInference(), otherCharacters: others }
    const expectedOrder = [others[44]!, ...others.slice(0, 44)]
    const deltas = Array.from({ length: 9 }, (_, batchIndex) => ({
      characterCards: expectedOrder.slice(batchIndex * 5, batchIndex * 5 + 5).map(item => ({
        ...card(item.name, 'supporting'),
        ...(item.aliases ? { aliases: item.aliases } : {}),
      })),
    }))
    const generateStream = respondWith([initial, ...deltas])
    const context = createContext('author-manuscript')
    context.data.importCastIndex = {
      candidates: [
        {
          rawName: '高频老友',
          chapters: [1, 2, 3, 4, 5],
          firstChapter: 1,
          lastChapter: 5,
          sampleEvents: ['Ch1: 高频老友在码头接应主角'],
          relationHints: ['陆舟→高频老友: 生死之交'],
          excerpts: [{ chapterNumber: 5, text: '高频老友递来半枚铜符，叮嘱陆舟天亮前离开。' }],
        },
      ],
      chapterSummaries: [{ chapterNumber: 5, title: '夜渡', keyEvents: '高频老友送别陆舟', characters: ['陆舟', '高频老友'] }],
    }

    await new InferGlobalSettingsCommand().execute({ step: {}, context, callbacks })

    expect(generateStream).toHaveBeenCalledTimes(10)
    expect(generateStream.mock.calls.length).toBeLessThanOrEqual(32)
    expect(JSON.stringify(generateStream.mock.calls[1][0])).toContain('半枚铜符')
    const entries = committedEntries(invoke)
    expect(entries).toHaveLength(3 + 45)
    expect(entries[3]).toMatchObject({ name: '配角45', aliases: ['高频老友'] })
  })

  it('deduplicates aliases in otherCharacters and canonicalizes alias relationship targets without spawning duplicate cards', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = {
      ...validInference(),
      characterCards: [
        { ...card('陆舟', 'protagonist'), aliases: ['舟哥'], relationships: [{ target: '老陈', relation: '线人' }] },
        { ...card('陈九', 'supporting'), aliases: ['老陈', '陈九爷'] },
        card('顾岩', 'antagonist'),
      ],
      otherCharacters: [
        { name: '老陈', role: 'supporting', note: '重复的别名条目' },
        { name: '韩烁', role: 'supporting', note: '真正的新配角', aliases: ['韩管事'] },
      ],
    }
    const generateStream = respondWith([initial, { characterCards: [card('韩烁', 'supporting')] }])

    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    const entries = committedEntries(invoke)
    expect(entries.map(entry => entry.name)).toEqual(['陆舟', '陈九', '顾岩', '韩烁'])
    expect(entries.find(entry => entry.name === '陆舟')?.relationships).toEqual([{ target: '陈九', relation: '线人' }])
    expect(entries.find(entry => entry.name === '韩烁')?.aliases).toEqual(['韩管事'])
  })

  it('recovers indexed cast candidates omitted from characterCards, otherCharacters, and excludedCandidates while skipping explicit exclusions', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = {
      ...validInference(),
      otherCharacters: [],
      excludedCandidates: [
        { rawName: '书灵系统', reason: 'system-ui' },
        { rawName: '车夫', reason: 'incidental' },
      ],
    }
    const generateStream = respondWith([initial, { characterCards: [card('赵老三', 'supporting')] }])
    const context = createContext('author-manuscript')
    context.data.importCastIndex = {
      candidates: [
        {
          rawName: '陆舟',
          chapters: [1, 2],
          firstChapter: 1,
          lastChapter: 2,
          sampleEvents: ['Ch1: 陆舟返港'],
          relationHints: [],
          excerpts: [],
        },
        {
          rawName: '赵老三',
          chapters: [2],
          firstChapter: 2,
          lastChapter: 2,
          sampleEvents: ['Ch2: 赵老三在码头交出密信'],
          relationHints: [],
          excerpts: [{ chapterNumber: 2, text: '赵老三压低帽檐，把密信塞进陆舟衣袋。' }],
        },
        {
          rawName: '书灵系统',
          chapters: [1],
          firstChapter: 1,
          lastChapter: 1,
          sampleEvents: ['Ch1: 提示音'],
          relationHints: [],
          excerpts: [],
        },
        {
          rawName: '车夫',
          chapters: [1],
          firstChapter: 1,
          lastChapter: 1,
          sampleEvents: ['Ch1: 路过'],
          relationHints: [],
          excerpts: [],
        },
      ],
      chapterSummaries: [{ chapterNumber: 2, title: '码头密信', keyEvents: '赵老三交出密信', characters: ['陆舟', '赵老三'] }],
    }

    await new InferGlobalSettingsCommand().execute({ step: {}, context, callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    expect(committedEntries(invoke).map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '赵老三'])
  })

  it('merges excluded alias-merged entries, excludes system-ui from dangling recovery, deduplicates internal otherCharacters aliases, sorts the full queue by frequency, and reconciles aliases confirmed by earlier batches', async () => {
    const invoke = stubSuccessfulImportIpc()
    const initial = {
      ...validInference(),
      characterCards: [
        {
          ...card('陆舟', 'protagonist'),
          relationships: [
            { target: '书灵系统', relation: '绑定面板' },
            { target: '高频端点', relation: '死敌' },
          ],
        },
        card('苏绾', 'supporting'),
        card('顾岩', 'antagonist'),
      ],
      otherCharacters: [
        { name: '陈九', role: 'supporting', note: '当铺掌柜', aliases: ['陈九爷'] },
        { name: '陈九爷', role: 'supporting', note: '内部重复别名' },
        { name: '低频路人', role: 'minor', note: '仅出场一章' },
        { name: '旧港老陈', role: 'supporting', note: '在第一批中被陈九确认为别名' },
        { name: '白薇', role: 'supporting', note: '药铺女大夫' },
        { name: '韩铮', role: 'supporting', note: '武馆教头' },
      ],
      excludedCandidates: [
        { rawName: '书灵系统', reason: 'system-ui' },
        { rawName: '舟哥', reason: 'alias-merged', mergedInto: '陆舟' },
      ],
    }
    const context = createContext('author-manuscript')
    context.data.importCastIndex = {
      candidates: [
        { rawName: '高频端点', chapters: [1, 2, 3, 4, 5], firstChapter: 1, lastChapter: 5, sampleEvents: [], relationHints: [], excerpts: [] },
        { rawName: '陈九', chapters: [1, 2, 3, 4], firstChapter: 1, lastChapter: 4, sampleEvents: [], relationHints: [], excerpts: [] },
        { rawName: '白薇', chapters: [1, 2, 3], firstChapter: 1, lastChapter: 3, sampleEvents: [], relationHints: [], excerpts: [] },
        { rawName: '韩铮', chapters: [1, 2], firstChapter: 1, lastChapter: 2, sampleEvents: [], relationHints: [], excerpts: [] },
        { rawName: '低频路人', chapters: [2], firstChapter: 2, lastChapter: 2, sampleEvents: [], relationHints: [], excerpts: [] },
        { rawName: '旧港老陈', chapters: [9], firstChapter: 9, lastChapter: 9, sampleEvents: [], relationHints: [], excerpts: [] },
      ],
      chapterSummaries: [],
    }
    const batch1 = {
      characterCards: [
        card('高频端点', 'antagonist'),
        { ...card('陈九', 'supporting'), aliases: ['旧港老陈'] },
        card('白薇', 'supporting'),
        card('韩铮', 'supporting'),
        card('低频路人', 'minor'),
      ],
    }
    const generateStream = respondWith([initial, batch1])

    await new InferGlobalSettingsCommand().execute({ step: {}, context, callbacks })

    expect(generateStream).toHaveBeenCalledTimes(2)
    const entries = committedEntries(invoke)
    expect(entries.map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '高频端点', '陈九', '白薇', '韩铮', '低频路人'])
    expect(entries.find(entry => entry.name === '陆舟')?.aliases).toEqual(['舟哥'])
    expect(entries.find(entry => entry.name === '陈九')?.aliases).toEqual(['陈九爷', '旧港老陈'])
  })

  it('keeps a deterministic representative for reciprocal aliases, bounds live dangling recovery to five cards, and preserves duplicate same-name targets during alias reconciliation', async () => {
    const reciprocalInvoke = stubSuccessfulImportIpc()
    const reciprocalInitial = {
      ...validInference(),
      otherCharacters: [
        { name: 'Alice', role: 'supporting', note: 'harbor clerk', aliases: ['Ally'] },
        { name: 'Ally', role: 'supporting', note: 'nickname', aliases: ['Alice'] },
      ],
    }
    const reciprocalStream = respondWith([reciprocalInitial, { characterCards: [card('Alice', 'supporting')] }])
    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })
    expect(reciprocalStream).toHaveBeenCalledTimes(2)
    expect(committedEntries(reciprocalInvoke).map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', 'Alice'])

    const danglingInvoke = stubSuccessfulImportIpc()
    const danglingNames = ['端点1', '端点2', '端点3', '端点4', '端点5', '端点6']
    const danglingInitial = validInference()
    danglingInitial.characterCards[0].relationships = danglingNames.map(name => ({ target: name, relation: '旧识' }))
    const danglingStream = respondWith([
      danglingInitial,
      { characterCards: danglingNames.slice(0, 5).map(name => card(name, 'supporting')) },
      { characterCards: [card('端点6', 'supporting')] },
    ])
    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })
    expect(danglingStream).toHaveBeenCalledTimes(3)
    expect(committedEntries(danglingInvoke).map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', ...danglingNames])

    const sameNameInvoke = stubSuccessfulImportIpc()
    const sameNameInitial = {
      ...validInference(),
      otherCharacters: [
        { name: '陈九', role: 'supporting', note: '当铺掌柜' },
        { name: '甲', role: 'supporting', note: '人物甲' },
        { name: '乙', role: 'supporting', note: '人物乙' },
        { name: '丙', role: 'supporting', note: '人物丙' },
        { name: '丁', role: 'supporting', note: '人物丁' },
        { name: '老陈', role: 'supporting', note: '码头老船工' },
        { name: '老陈', role: 'minor', note: '茶馆说书人' },
      ],
    }
    const sameNameStream = respondWith([
      sameNameInitial,
      {
        characterCards: [
          { ...card('陈九', 'supporting'), aliases: ['老陈'] },
          card('甲', 'supporting'),
          card('乙', 'supporting'),
          card('丙', 'supporting'),
          card('丁', 'supporting'),
        ],
      },
      { characterCards: [card('老陈', 'supporting')] },
      { characterCards: [card('老陈', 'minor')] },
    ])
    await new InferGlobalSettingsCommand().execute({ step: {}, context: createContext(), callbacks })
    expect(sameNameStream).toHaveBeenCalledTimes(4)
    expect(committedEntries(sameNameInvoke).filter(entry => entry.name === '老陈')).toHaveLength(2)
  })

  it('replays multiple unbatched legacy recovery deltas without truncating after the first delta', () => {
    const initial = validInference()
    initial.characterCards[0].relationships.push(
      { target: '韩烁', relation: '旧债牵连' },
      { target: '叶宁', relation: '暗中相助' },
    )
    const recovered = decodeRecoveredImportInference(
      JSON.stringify(initial),
      [
        JSON.stringify({ characterCards: [card('韩烁', 'supporting')] }),
        JSON.stringify({ characterCards: [card('叶宁', 'supporting')] }),
      ],
      zh => zh,
      undefined,
      { legacyReplay: true },
    )
    expect(recovered.accepted).toBe(2)
    expect(recovered.missing).toEqual([])
    expect(recovered.result.characterCards.map(entry => entry.name)).toEqual(['陆舟', '苏绾', '顾岩', '韩烁', '叶宁'])
  })

  it('preserves invalid non-string aliases so decodeOptionalAliases rejects them with invalid_type', () => {
    const initial = {
      ...validInference(),
      characterCards: [
        { ...card('陆舟', 'protagonist'), aliases: [123] },
        card('苏绾', 'supporting'),
        card('顾岩', 'antagonist'),
      ],
      excludedCandidates: [
        { rawName: '舟哥', reason: 'alias-merged', mergedInto: '陆舟' },
      ],
    }
    expect(() => decodeRecoveredImportInference(JSON.stringify(initial), [], zh => zh)).toThrow(
      expect.objectContaining({
        name: 'StructuredContractDiagnostic',
        code: 'invalid_type',
        path: 'characterCards[0].aliases',
      }),
    )
  })
})
