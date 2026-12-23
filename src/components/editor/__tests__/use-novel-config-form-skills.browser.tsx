import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectData } from '../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useProjectStore } from '../../../stores/project-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { authorError } from '../../../i18n/app-errors'
import { shown } from '../../../i18n/__tests__/shown-locale'
import { authorOwned, note } from '../../../shared/failure'
import type { CommandExecuteParams } from '../../../services/workflows/commands/base-command'
import type { FrozenWritingSkillSnapshot } from '../../../services/agent/writing-skill-bindings'

const { freezeWritingSkillsSnapshot, executeFieldCommand } = vi.hoisted(() => ({
  freezeWritingSkillsSnapshot: vi.fn(),
  executeFieldCommand: vi.fn(),
}))

vi.mock('../../../services/agent/writing-skill-bindings', async importOriginal => ({
  ...await importOriginal<typeof import('../../../services/agent/writing-skill-bindings')>(),
  freezeWritingSkillsSnapshot,
}))

vi.mock('../../../services/workflows/commands/generate-field.command', () => ({
  GenerateFieldCommand: class MockGenerateFieldCommand {
    constructor(readonly fieldKey: string) {}
    execute(params: CommandExecuteParams) {
      return executeFieldCommand(this.fieldKey, params)
    }
  },
}))

import { useNovelConfigForm } from '../use-novel-config-form'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeProject(id: string, leaseId: string, writingLanguage: 'zh-CN' | 'en-US' = 'zh-CN'): ProjectData {
  return {
    id,
    name: `作品-${id}`,
    path: `C:\\synthetic\\${id}`,
    sessionLease: leaseId,
    novelConfig: {
      genre: '悬疑',
      subGenre: '',
      targetAudience: '',
      totalChapters: 20,
      wordsPerChapter: 3000,
      plotStructure: 'three_act',
      narrativePOV: 'third_limited',
      coreOutline: '',
      worldSetting: '',
      goldenFinger: '',
      protagonistProfile: '',
      globalGuidance: '',
      writingLanguage,
    },
    characterStates: '',
    createdAt: '',
    updatedAt: '',
  }
}

const originalProject = useProjectStore.getState()
const originalLocale = useLocaleStore.getState()
const originalLLM = useLLMStore.getState()
const originalWorkflow = useWorkflowStore.getState()

let root: Root
let container: HTMLDivElement

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  const projectA = makeProject('project-a', 'lease-a')
  useProjectStore.setState({ currentProject: projectA })
  useLocaleStore.setState({ locale: 'zh-CN' })
  useLLMStore.setState({
    models: [{ id: 'model-1', purposes: ['generation'] }] as never,
    defaultModelId: 'model-1',
  })
  useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
  setActiveProjectSessionContext({
    projectId: projectA.id,
    projectPath: projectA.path,
    leaseId: projectA.sessionLease!,
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  setActiveProjectSessionContext(null)
  useProjectStore.setState(originalProject)
  useLocaleStore.setState(originalLocale)
  useLLMStore.setState(originalLLM)
  useWorkflowStore.setState(originalWorkflow)
})

describe('useNovelConfigForm single-field writing skill freezing (#1415)', () => {
  function FormHarness({ projectKey, pendingRef }: { projectKey: string; pendingRef: { current: Promise<void> | null } }) {
    const form = useNovelConfigForm(projectKey)
    return (
      <>
        <button data-field="worldSetting" onClick={() => { pendingRef.current = form.generateField('worldSetting') }}>worldSetting</button>
        <button data-field="coreOutline" onClick={() => { pendingRef.current = form.generateField('coreOutline') }}>coreOutline</button>
        <output data-role="generating">{form.generatingField ?? ''}</output>
        <p data-role="error">{form.generateError ? `${form.generateError.field}:${form.generateError.message}` : ''}</p>
      </>
    )
  }

  const generatingText = () => container.querySelector('[data-role="generating"]')?.textContent ?? ''
  const errorText = () => container.querySelector('[data-role="error"]')?.textContent ?? ''
  const clickField = (field: 'worldSetting' | 'coreOutline') => {
    const button = container.querySelector(`button[data-field="${field}"]`) as HTMLButtonElement
    button.click()
  }

  it('freezes writing skills before executing GenerateFieldCommand and passes the snapshot in context', async () => {
    const projectA = useProjectStore.getState().currentProject!
    const snapshot: FrozenWritingSkillSnapshot = Object.freeze({
      planning: Object.freeze({
        skillId: 'user:planning-guide',
        name: '策划方法',
        stage: 'planning',
        source: 'user',
        writingLanguage: 'zh-CN',
        content: '每项设定都应推动主线冲突。',
        utf8Bytes: 39,
      }),
    })
    freezeWritingSkillsSnapshot.mockResolvedValue(snapshot)
    executeFieldCommand.mockResolvedValue('生成的世界观')
    const pendingRef = { current: null as Promise<void> | null }

    await act(async () => root.render(<FormHarness projectKey={projectA.path} pendingRef={pendingRef} />))
    await act(async () => {
      clickField('worldSetting')
      await pendingRef.current
    })

    expect(freezeWritingSkillsSnapshot).toHaveBeenCalledWith(
      { projectId: projectA.id, projectPath: projectA.path, leaseId: projectA.sessionLease },
      'zh-CN',
      ['planning'],
    )
    expect(executeFieldCommand).toHaveBeenCalledTimes(1)
    const [, params] = executeFieldCommand.mock.calls[0] as [string, CommandExecuteParams]
    expect(params.context.writingSkills).toBe(snapshot)
    expect(generatingText()).toBe('')
  })

  it('aborts after switching projects during skill freezing and clears generatingField without clobbering a new session', async () => {
    const projectA = useProjectStore.getState().currentProject!
    const projectB = makeProject('project-b', 'lease-b')
    const freezeA = deferred<FrozenWritingSkillSnapshot>()
    const freezeB = deferred<FrozenWritingSkillSnapshot>()
    freezeWritingSkillsSnapshot
      .mockReturnValueOnce(freezeA.promise)
      .mockReturnValueOnce(freezeB.promise)
    executeFieldCommand.mockResolvedValue('B 的核心大纲')
    const pendingRef = { current: null as Promise<void> | null }

    await act(async () => root.render(<FormHarness projectKey={projectA.path} pendingRef={pendingRef} />))
    await act(async () => {
      clickField('worldSetting')
      await Promise.resolve()
    })
    const runA = pendingRef.current!
    expect(generatingText()).toBe('worldSetting')

    await act(async () => {
      setActiveProjectSessionContext({
        projectId: projectB.id,
        projectPath: projectB.path,
        leaseId: projectB.sessionLease!,
      })
      useProjectStore.setState({ currentProject: projectB })
      root.render(<FormHarness projectKey={projectB.path} pendingRef={pendingRef} />)
    })
    expect(generatingText()).toBe('')

    await act(async () => {
      clickField('coreOutline')
      await Promise.resolve()
    })
    const runB = pendingRef.current!
    expect(generatingText()).toBe('coreOutline')

    await act(async () => {
      freezeA.resolve(Object.freeze({}))
      await runA
    })
    expect(executeFieldCommand).not.toHaveBeenCalled()
    expect(generatingText()).toBe('coreOutline')

    await act(async () => {
      freezeB.resolve(Object.freeze({}))
      await runB
    })
    expect(executeFieldCommand).toHaveBeenCalledTimes(1)
    expect(executeFieldCommand.mock.calls[0]?.[0]).toBe('coreOutline')
    expect(generatingText()).toBe('')
  })

  it('reports freeze failures in generateError and clears generatingField', async () => {
    const projectA = useProjectStore.getState().currentProject!
    freezeWritingSkillsSnapshot.mockRejectedValue(authorError(shown('zh-CN'), {
      note: note(
        '写作 Skill 绑定目标不存在：{skillId}',
        'The bound writing Skill is missing: {skillId}',
        '割り当てた執筆スキル「{skillId}」が見つかりません。',
        { skillId: authorOwned('user:gone') },
      ),
    }))
    const pendingRef = { current: null as Promise<void> | null }

    await act(async () => root.render(<FormHarness projectKey={projectA.path} pendingRef={pendingRef} />))
    await act(async () => {
      clickField('worldSetting')
      await pendingRef.current
    })

    expect(executeFieldCommand).not.toHaveBeenCalled()
    expect(generatingText()).toBe('')
    expect(errorText()).toContain('worldSetting:')
    expect(errorText()).toContain('user:gone')
  })
})
