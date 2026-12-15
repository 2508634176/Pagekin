import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

import { useLocaleStore } from '../locale-store'
import { failureText } from '../../i18n/app-errors'
import { shown } from '../../i18n/__tests__/shown-locale'
import { useProjectStore } from '../project-store'
import {
  useWorkflowStore,
  workflowResourceConflictMessage,
  type WorkflowDefinition,
} from '../workflow-store'

const projectPath = 'C:\\novels\\resource-conflict'
const projectSession = {
  projectId: 'resource-conflict',
  leaseId: 'lease-resource-conflict',
  projectPath,
}

function definition(
  title: string,
  resourceKeys: string[],
  execute: WorkflowDefinition['steps'][number]['executor'],
  readResourceKeys: string[] = [],
): WorkflowDefinition {
  return {
    type: 'chapter_creation',
    title,
    projectPath,
    projectSession,
    resourceKeys,
    ...(readResourceKeys.length > 0 ? { readResourceKeys } : {}),
    steps: [{ name: { key: 'chapter.draft' }, executor: execute }],
  }
}

beforeEach(() => {
  vi.stubGlobal('window', {
    aiNovelAPI: {
      invoke: vi.fn(async (channel: string) => {
        if (channel === 'skills:list-user') return []
        if (channel === 'fs:check-exists') return false
        throw new Error(`测试未配置桌面调用：${channel}`)
      }),
      on: vi.fn(() => () => {}),
      once: vi.fn(),
    },
  })
  useLocaleStore.setState({ locale: 'en-US' })
  useProjectStore.setState({
    currentProject: {
      id: projectSession.projectId,
      sessionLease: projectSession.leaseId,
      name: 'Resource conflict',
      path: projectPath,
      novelConfig: {},
    } as never,
  })
  useWorkflowStore.setState({
    activeRuns: [],
    history: [],
    globalLogs: [],
    waitingRuns: {},
  })
})

describe('workflow logical resource single-flight', () => {
  it('provides the conflict explanation in both interface languages', () => {
    expect(workflowResourceConflictMessage('zh-CN', '第 1 章')).toBe(
      '「第 1 章」在生成同样的内容，请等它完成，或先取消它。',
    )
    expect(workflowResourceConflictMessage('en-US', 'Chapter 1')).toBe(
      '“Chapter 1” is already generating this. Wait for it to finish, or cancel it.',
    )
  })

  it('rejects a duplicate resource in the same project while preserving the first run', async () => {
    let releaseFirst!: () => void
    const firstExecutor = vi.fn(() => new Promise<void>((resolve) => { releaseFirst = resolve }))
    const duplicateExecutor = vi.fn().mockResolvedValue(undefined)

    const firstCompletion = useWorkflowStore.getState().startWorkflow(
      definition('Chapter 1 first', ['chapter:1'], firstExecutor),
    )
    await vi.waitFor(() => expect(firstExecutor).toHaveBeenCalledOnce())

    const duplicate = definition('Chapter 1 duplicate', ['chapter:1'], duplicateExecutor)
    expect(useWorkflowStore.getState().getResourceConflict(duplicate)).toMatchObject({
      title: 'Chapter 1 first',
    })
    await useWorkflowStore.getState().startWorkflow(duplicate)

    expect(duplicateExecutor).not.toHaveBeenCalled()
    expect(useWorkflowStore.getState().history[0]).toMatchObject({
      title: 'Chapter 1 duplicate',
      status: 'failed',
    })
    expect(failureText(shown('en-US'), useWorkflowStore.getState().history[0]?.failure))
      .toBe('“Chapter 1 first” is already generating this. Wait for it to finish, or cancel it.')

    releaseFirst()
    await firstCompletion
  })

  it('rejects a blueprint writer while a chapter is reading the blueprint authority', async () => {
    let releaseChapter!: () => void
    const chapterExecutor = vi.fn(() => new Promise<void>((resolve) => { releaseChapter = resolve }))
    const blueprintExecutor = vi.fn().mockResolvedValue(undefined)

    const chapterCompletion = useWorkflowStore.getState().startWorkflow(
      definition('Chapter 1', ['chapter:1'], chapterExecutor, ['blueprints']),
    )
    await vi.waitFor(() => expect(chapterExecutor).toHaveBeenCalledOnce())

    const blueprintRewrite = definition('Rewrite blueprints', ['blueprints'], blueprintExecutor)
    expect(useWorkflowStore.getState().getResourceConflict(blueprintRewrite)).toMatchObject({
      title: 'Chapter 1',
    })
    await useWorkflowStore.getState().startWorkflow(blueprintRewrite)
    expect(blueprintExecutor).not.toHaveBeenCalled()

    releaseChapter()
    await chapterCompletion
  })

  it('allows different chapter resources in the same project to run concurrently', async () => {
    let releaseFirst!: () => void
    let releaseSecond!: () => void
    const firstExecutor = vi.fn(() => new Promise<void>((resolve) => { releaseFirst = resolve }))
    const secondExecutor = vi.fn(() => new Promise<void>((resolve) => { releaseSecond = resolve }))

    const firstCompletion = useWorkflowStore.getState().startWorkflow(
      definition('Chapter 1', ['chapter:1'], firstExecutor, ['blueprints']),
    )
    const secondDefinition = definition(
      'Chapter 2',
      ['chapter:2'],
      secondExecutor,
      ['blueprints'],
    )
    await vi.waitFor(() => expect(firstExecutor).toHaveBeenCalledOnce())

    expect(useWorkflowStore.getState().getResourceConflict(secondDefinition)).toBeNull()
    const secondCompletion = useWorkflowStore.getState().startWorkflow(secondDefinition)
    await vi.waitFor(() => expect(secondExecutor).toHaveBeenCalledOnce())
    expect(useWorkflowStore.getState().activeRuns).toHaveLength(2)

    releaseFirst()
    releaseSecond()
    await Promise.all([firstCompletion, secondCompletion])
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})
