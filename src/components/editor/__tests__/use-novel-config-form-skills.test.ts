import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationSession, GenerationTask } from '../../../services/generation/generation-harness'
import { BaseWorkflowCommand, type CommandExecuteParams, type WorkflowGenerationRuntimeDependencies } from '../../../services/workflows/commands/base-command'
import { GenerateFieldCommand } from '../../../services/workflows/commands/generate-field.command'
import { freezeWritingSkillsSnapshot } from '../../../services/agent/writing-skill-bindings'
import { useFakeModelStream, workflowRuntimeDependencies } from '../../../services/workflows/commands/__tests__/workflow-generation-runtime.fixture'
import { useProjectStore } from '../../../stores/project-store'
import { useLLMStore } from '../../../stores/llm-store'
import type { StepCallbacks, WorkflowContext } from '../../../stores/workflow-store'
import { shown } from '../../../i18n/__tests__/shown-locale'

const originalGenerateStream = useFakeModelStream.getState().generateStream
const originalDefaultModelId = useLLMStore.getState().defaultModelId

function createDependencies(complete: ReturnType<typeof vi.fn>): WorkflowGenerationRuntimeDependencies {
  const session = { budget: {}, complete } as unknown as GenerationSession
  return {
    createRuntime: async () => ({
      execute: operation => operation({ session }),
      close: async () => {},
    }),
  }
}

function baseContext(overrides: Partial<WorkflowContext> = {}): WorkflowContext {
  return {
    runId: 'skill-guard-run',
    projectPath: 'C:\\novels\\project-a',
    projectSession: { projectId: 'project-a', projectPath: 'C:\\novels\\project-a', leaseId: 'lease-a' },
    writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN',
    interfaceLocale: shown('zh-CN'),
    data: {},
    cancelled: false,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', {
    aiNovelAPI: {
      invoke: vi.fn(async (channel: string) => {
        if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
        if (channel === 'fs:check-exists') return false
        return { success: true }
      }),
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
  useLLMStore.setState({ defaultModelId: originalDefaultModelId })
  useFakeModelStream.setState({ generateStream: originalGenerateStream })
})

describe('BaseWorkflowCommand writingSkillStage snapshot guard (#1415)', () => {
  it('throws WRITING_SKILL_SNAPSHOT_REQUIRED when writingSkillStage is declared without context.writingSkills', async () => {
    const complete = vi.fn(async () => ({
      content: 'ok',
      finishReason: 'stop' as const,
      budget: {} as never,
      receipt: { model: {} as never, capabilities: {} as never, budget: {} as never, finishReason: 'stop' as const },
    }))
    class Probe extends BaseWorkflowCommand<string> {
      async execute(params: CommandExecuteParams) {
        return this.executeWithGenerationRuntime('text', params, () => this.callLLM(
          'FIELD PROMPT',
          'SYSTEM',
          params.callbacks,
          { writingSkillStage: 'planning' },
          params.context,
        ))
      }
    }

    await expect(new Probe(createDependencies(complete)).execute({
      step: {},
      context: baseContext(),
      callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
    })).rejects.toThrow(/^WRITING_SKILL_SNAPSHOT_REQUIRED$/u)
    expect(complete).not.toHaveBeenCalled()
  })

  it('throws WRITING_SKILL_SNAPSHOT_REQUIRED when writingSkillStage is declared and context argument is omitted', async () => {
    const complete = vi.fn(async () => ({
      content: 'ok',
      finishReason: 'stop' as const,
      budget: {} as never,
      receipt: { model: {} as never, capabilities: {} as never, budget: {} as never, finishReason: 'stop' as const },
    }))
    class ProbeWithoutContext extends BaseWorkflowCommand<string> {
      async execute(params: CommandExecuteParams) {
        return this.executeWithGenerationRuntime('text', params, () => this.callLLM(
          'FIELD PROMPT',
          'SYSTEM',
          params.callbacks,
          { writingSkillStage: 'planning' },
        ))
      }
    }

    await expect(new ProbeWithoutContext(createDependencies(complete)).execute({
      step: {},
      context: baseContext({ writingSkills: Object.freeze({}) }),
      callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
    })).rejects.toThrow(/^WRITING_SKILL_SNAPSHOT_REQUIRED$/u)
    expect(complete).not.toHaveBeenCalled()
  })

  it('allows an explicitly frozen empty writingSkills snapshot when no skill is bound for the stage', async () => {
    const complete = vi.fn(async (task: GenerationTask) => ({
      content: task.messages[1]!.content,
      finishReason: 'stop' as const,
      budget: {} as never,
      receipt: { model: {} as never, capabilities: {} as never, budget: {} as never, finishReason: 'stop' as const },
    }))
    class Probe extends BaseWorkflowCommand<string> {
      async execute(params: CommandExecuteParams) {
        return this.executeWithGenerationRuntime('text', params, () => this.callLLM(
          'FIELD PROMPT',
          'SYSTEM',
          params.callbacks,
          { writingSkillStage: 'planning' },
          params.context,
        ))
      }
    }

    const reply = await new Probe(createDependencies(complete)).execute({
      step: {},
      context: baseContext({ writingSkills: Object.freeze({}) }),
      callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
    })
    expect(reply).toBe('FIELD PROMPT')
    expect(complete).toHaveBeenCalledTimes(1)
  })
})

describe('GenerateFieldCommand planning skill injection (#1415)', () => {
  it('injects the frozen planning skill into the model prompt and logs its use', async () => {
    useProjectStore.setState({
      currentProject: {
        id: 'project-a',
        name: '潮汐港',
        path: 'C:\\novels\\project-a',
        sessionLease: 'lease-a',
        novelConfig: { genre: '悬疑', worldSetting: '', writingLanguage: 'zh-CN' },
      } as never,
      saveProject: vi.fn(async () => true),
    })
    const observedPrompts: string[] = []
    useLLMStore.setState({ defaultModelId: 'model-1' })
    useFakeModelStream.setState({
      generateStream: vi.fn<typeof originalGenerateStream>(async (messages, streamCallbacks) => {
        observedPrompts.push(messages.map(message => message.content).join('\n'))
        streamCallbacks.onDone?.('旧港以潮汐计时。', undefined, 'stop')
        return 'field-skill-req'
      }),
    })
    const callbacks: StepCallbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }
    const command = new GenerateFieldCommand('worldSetting', workflowRuntimeDependencies)

    await command.execute({
      step: {},
      context: baseContext({
        writingSkills: Object.freeze({
          planning: Object.freeze({
            skillId: 'user:world-craft',
            name: '世界构建准则',
            stage: 'planning',
            source: 'user',
            writingLanguage: 'zh-CN',
            content: '所有设定必须指向具体资源冲突。',
            utf8Bytes: 48,
          }),
        }),
      }),
      callbacks,
    })

    expect(observedPrompts).toHaveLength(1)
    expect(observedPrompts[0]).toContain('【补充写作 Skill：世界构建准则】')
    expect(observedPrompts[0]).toContain('所有设定必须指向具体资源冲突。')
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('世界构建准则'))
  })

  it('refuses to call the model when GenerateFieldCommand receives a context without writingSkills', async () => {
    useProjectStore.setState({
      currentProject: {
        id: 'project-a',
        name: '潮汐港',
        path: 'C:\\novels\\project-a',
        sessionLease: 'lease-a',
        novelConfig: { genre: '悬疑', worldSetting: '', writingLanguage: 'zh-CN' },
      } as never,
      saveProject: vi.fn(async () => true),
    })
    const generateStream = vi.fn()
    useLLMStore.setState({ defaultModelId: 'model-1' })
    useFakeModelStream.setState({ generateStream })
    const command = new GenerateFieldCommand('worldSetting', workflowRuntimeDependencies)

    await expect(command.execute({
      step: {},
      context: baseContext(),
      callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
    })).rejects.toThrow(/^WRITING_SKILL_SNAPSHOT_REQUIRED$/u)
    expect(generateStream).not.toHaveBeenCalled()
  })

  it('does not let a broken review binding block single-field planning generation', async () => {
    const projectSession = { projectId: 'project-a', projectPath: 'C:\\novels\\project-a', leaseId: 'lease-a' }
    useProjectStore.setState({
      currentProject: {
        id: 'project-a',
        name: '潮汐港',
        path: 'C:\\novels\\project-a',
        sessionLease: 'lease-a',
        novelConfig: { genre: '悬疑', worldSetting: '', writingLanguage: 'zh-CN' },
      } as never,
      saveProject: vi.fn(async () => true),
    })
    vi.stubGlobal('window', {
      aiNovelAPI: {
        invoke: vi.fn(async (channel: string, targetPath?: string) => {
          if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
          if (channel === 'skills:list-user') return []
          if (channel === 'fs:check-exists') return typeof targetPath === 'string' && targetPath.endsWith('writing-skills.json')
          if (channel === 'fs:read-file') {
            return {
              success: true,
              content: JSON.stringify({
                version: 1,
                bindings: {
                  planning: 'builtin:long-form-continuity',
                  review: 'user:missing-review-skill',
                },
              }),
            }
          }
          return { success: true }
        }),
      },
    })
    const observedPrompts: string[] = []
    useLLMStore.setState({ defaultModelId: 'model-1' })
    useFakeModelStream.setState({
      generateStream: vi.fn<typeof originalGenerateStream>(async (messages, streamCallbacks) => {
        observedPrompts.push(messages.map(message => message.content).join('\n'))
        streamCallbacks.onDone?.('旧港以潮汐计时。', undefined, 'stop')
        return 'field-planning-only-req'
      }),
    })

    const writingSkills = await freezeWritingSkillsSnapshot(projectSession, 'zh-CN', ['planning'])
    expect(writingSkills.planning?.skillId).toBe('builtin:long-form-continuity')
    expect(writingSkills.review).toBeUndefined()

    const callbacks: StepCallbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }
    const command = new GenerateFieldCommand('worldSetting', workflowRuntimeDependencies)
    const reply = await command.execute({
      step: {},
      context: baseContext({ writingSkills }),
      callbacks,
    })

    expect(reply).toBe('旧港以潮汐计时。')
    expect(observedPrompts).toHaveLength(1)
    expect(observedPrompts[0]).toContain('【补充写作 Skill：')
  })
})
