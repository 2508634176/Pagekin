import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import type { ProjectData } from '../../../../shared/ipc-channels'
import { globalEventBus } from '../../../../shared/event-bus'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import type { ChapterBlueprint } from '../../../../services/workflows/directory-workflow'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import StageBlueprint from '../StageBlueprint'

const launchMock = vi.hoisted(() => vi.fn(async (
  _intent?: unknown,
  _session?: unknown,
  options?: { assertActive?: () => void },
) => {
  options?.assertActive?.()
  return undefined
}))
vi.mock('../../../../services/workflows/creative-workflow-launcher', () => ({
  launchCreativeWorkflow: launchMock,
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROJECT_PATH = 'C:\\novels\\blueprint-mount-decoupling'
const SESSION = { projectId: 'blueprint-mount-decoupling', leaseId: 'bp-decouple-lease', projectPath: PROJECT_PATH }
const originalEditor = useEditorStore.getState()
const originalProject = useProjectStore.getState()
const originalStage = useStageStore.getState()

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => { resolve = res })
  return { promise, resolve }
}

function makeBlueprint(chapterNumber: number, title: string): ChapterBlueprint {
  return {
    chapterNumber,
    title,
    role: '发展',
    purpose: '推进剧情',
    keyEvents: '钟声响起',
    characters: ['林岚'],
    suspenseHook: '',
    userGuidance: '',
    notes: '',
    notesUpdatedAt: '',
  }
}

function makeProject(): ProjectData {
  return {
    id: SESSION.projectId,
    sessionLease: SESSION.leaseId,
    name: '渡口',
    path: PROJECT_PATH,
    novelConfig: {
      genre: '悬疑',
      subGenre: '',
      targetAudience: '成人',
      totalChapters: 12,
      wordsPerChapter: 3000,
      plotStructure: 'three_act',
      narrativePOV: 'third_limited',
      coreOutline: '渡口',
      worldSetting: '',
      goldenFinger: '',
      protagonistProfile: '',
      globalGuidance: '',
    },
    characterStates: '',
    createdAt: '',
    updatedAt: '',
  }
}

let root: Root | undefined
let container: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn>
let blueprintsGates: Deferred<ChapterBlueprint[]>[]
let recoveryGates: Deferred<unknown>[]
let stateFindingsGate: Deferred<unknown[]>
let latestContinuityGate: Deferred<unknown>

beforeEach(async () => {
  await page.viewport(1280, 900)
  launchMock.mockClear()
  blueprintsGates = [deferred<ChapterBlueprint[]>()]
  recoveryGates = [deferred<unknown>()]
  stateFindingsGate = deferred<unknown[]>()
  latestContinuityGate = deferred<unknown>()
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useProjectStore.setState({ currentProject: makeProject() })
  useStageStore.setState({ writeRequest: null, work: null })
  setActiveProjectSessionContext(SESSION)

  let blueprintCall = 0
  let recoveryCall = 0
  invoke = vi.fn(async (channel: string) => {
    if (channel === 'db:blueprint-get-all') {
      const gate = blueprintsGates[Math.min(blueprintCall++, blueprintsGates.length - 1)]!
      return gate.promise
    }
    if (channel === 'db:draft-authority-sequence') {
      return { status: 'continuous', lastChapterNumber: 0, nextChapterNumber: 1, gaps: [], duplicateChapterNumbers: [], authorityFingerprint: 'a'.repeat(64) }
    }
    if (channel === 'generation:find-blueprint-recovery') {
      const gate = recoveryGates[Math.min(recoveryCall++, recoveryGates.length - 1)]!
      return gate.promise
    }
    if (channel === 'graph-generation:state-findings') return stateFindingsGate.promise
    if (channel === 'graph-generation:latest-continuity') return latestContinuityGate.promise
    if (channel === 'db:character-continuity-preflight-nodes') return []
    if (channel === 'db:consistency-exemption-list') return []
    if (channel === 'db:blueprint-relationship-hints') return {}
    if (channel === 'db:continuity-list-before') return []
    if (channel === 'chapter:trash-list') return { success: true, entries: [], damaged: [] }
    if (channel === 'db:draft-list-all') return []
    if (channel === 'config:get') return { blueprintTargetUnits: 800 }
    if (channel === 'config:set') return { success: true }
    if (channel === 'generation:list-directory-progress') return { progress: [], diagnostics: [] }
    if (channel === 'db:blueprint-character-sync-list-pending') return []
    if (channel === 'db:project-core-get') return {
      premise: '足够长的故事前提用于通过前置校验，讲述一段关于渡口与灯塔的悬疑长篇故事，包含冲突、伏笔与主角目标。'.repeat(2),
      charactersArch: '足够长的角色架构说明，用于通过蓝图生成前置检查，完整描述主角与对手的目标与矛盾。'.repeat(2),
      worldbuilding: '足够长的世界观设定说明，用于通过蓝图生成前置检查，交代时代背景与规则。'.repeat(2),
      synopsis: '足够长的情节大纲说明，用于通过蓝图生成前置检查，交代三幕推进与高潮。'.repeat(2),
    }
    if (channel === 'db:character-get-all') return [{ id: 1 }]
    throw new Error(`unexpected IPC ${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useEditorStore.setState(originalEditor)
  useProjectStore.setState(originalProject)
  useStageStore.setState(originalStage)
})

const calls = (channel: string) => invoke.mock.calls.filter(call => call[0] === channel)

describe('蓝图页挂载期三路重 IPC 解耦（#1402）', () => {
  it('loadBlueprints 首帧完成前不发三路重 IPC，首帧后并发发起，且恢复查询返回前阻断目录生成防竞态', async () => {
    await act(async () => root!.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} /></div>))
    await vi.waitFor(() => expect(calls('db:blueprint-get-all')).toHaveLength(1))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })

    expect(calls('generation:find-blueprint-recovery')).toHaveLength(0)
    expect(calls('graph-generation:state-findings')).toHaveLength(0)
    expect(calls('graph-generation:latest-continuity')).toHaveLength(0)

    const items = [makeBlueprint(1, '旧港'), makeBlueprint(2, '北堤')]
    await act(async () => { blueprintsGates[0]!.resolve(items) })

    await expect.element(page.getByRole('complementary', { name: '章节规划' })).toBeVisible()
    await vi.waitFor(() => {
      expect(calls('generation:find-blueprint-recovery')).toHaveLength(1)
      expect(calls('graph-generation:state-findings')).toHaveLength(1)
      expect(calls('graph-generation:latest-continuity')).toHaveLength(1)
    })

    await act(async () => page.getByRole('button', { name: 'AI 生成蓝图' }).click())
    const dialog = page.getByRole('dialog', { name: 'AI 生成蓝图' })
    await expect.element(dialog).toBeVisible()
    await vi.waitFor(() => expect(dialog.getByRole('button', { name: '开始生成' }).element().hasAttribute('disabled')).toBe(false))
    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    await vi.waitFor(() => expect(dialog.getByRole('alert').query()?.textContent).toContain('正在检查蓝图恢复记录'))
    expect(launchMock).not.toHaveBeenCalled()

    await act(async () => {
      recoveryGates[0]!.resolve(null)
      stateFindingsGate.resolve([])
      latestContinuityGate.resolve(null)
    })

    await vi.waitFor(() => expect(dialog.getByRole('button', { name: '开始生成' }).element().hasAttribute('disabled')).toBe(false))
    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    await vi.waitFor(() => expect(launchMock).toHaveBeenCalledTimes(1))
  })

  it('loadBlueprints 未返回前卸载再重挂同一本书，晚到响应不污染状态且仍须完成首帧后才发三路重 IPC', async () => {
    const secondLoad = deferred<ChapterBlueprint[]>()
    blueprintsGates.push(secondLoad)

    await act(async () => root!.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} /></div>))
    await vi.waitFor(() => expect(calls('db:blueprint-get-all')).toHaveLength(1))

    await act(async () => root!.render(<div className="paper-ink" />))
    await act(async () => {
      blueprintsGates[0]!.resolve([makeBlueprint(1, '旧港')])
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(calls('generation:find-blueprint-recovery')).toHaveLength(0)
    expect(calls('graph-generation:state-findings')).toHaveLength(0)
    expect(calls('graph-generation:latest-continuity')).toHaveLength(0)

    await act(async () => root!.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} /></div>))
    await vi.waitFor(() => expect(calls('db:blueprint-get-all')).toHaveLength(2))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })

    expect(calls('generation:find-blueprint-recovery')).toHaveLength(0)
    expect(calls('graph-generation:state-findings')).toHaveLength(0)
    expect(calls('graph-generation:latest-continuity')).toHaveLength(0)

    await act(async () => { secondLoad.resolve([makeBlueprint(1, '旧港'), makeBlueprint(2, '北堤')]) })
    await expect.element(page.getByRole('complementary', { name: '章节规划' })).toBeVisible()
    await vi.waitFor(() => {
      expect(calls('generation:find-blueprint-recovery')).toHaveLength(1)
      expect(calls('graph-generation:state-findings')).toHaveLength(1)
      expect(calls('graph-generation:latest-continuity')).toHaveLength(1)
    })
  })

  it('同会话因恢复事件重查期间重置校验门禁，重查返回前阻断开始生成', async () => {
    const secondRecovery = deferred<unknown>()
    recoveryGates.push(secondRecovery)

    await act(async () => root!.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} /></div>))
    await vi.waitFor(() => expect(calls('db:blueprint-get-all')).toHaveLength(1))
    await act(async () => {
      blueprintsGates[0]!.resolve([makeBlueprint(1, '旧港')])
      recoveryGates[0]!.resolve(null)
      stateFindingsGate.resolve([])
      latestContinuityGate.resolve(null)
    })
    await vi.waitFor(() => expect(calls('generation:find-blueprint-recovery')).toHaveLength(1))

    await act(async () => {
      globalEventBus.emit('PLANNING_RECOVERY_CHANGED', { projectSession: SESSION })
    })
    await vi.waitFor(() => expect(calls('generation:find-blueprint-recovery')).toHaveLength(2))

    await act(async () => page.getByRole('button', { name: 'AI 生成蓝图' }).click())
    const dialog = page.getByRole('dialog', { name: 'AI 生成蓝图' })
    await expect.element(dialog).toBeVisible()
    await vi.waitFor(() => expect(dialog.getByRole('button', { name: '开始生成' }).element().hasAttribute('disabled')).toBe(false))
    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    await vi.waitFor(() => expect(dialog.getByRole('alert').query()?.textContent).toContain('正在检查蓝图恢复记录'))
    expect(launchMock).not.toHaveBeenCalled()

    await act(async () => { secondRecovery.resolve(null) })
    await vi.waitFor(() => expect(dialog.getByRole('button', { name: '开始生成' }).element().hasAttribute('disabled')).toBe(false))
    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    await vi.waitFor(() => expect(launchMock).toHaveBeenCalledTimes(1))
  })

  it('启动前置校验异步等待期间触发恢复重查，launchCreativeWorkflow 的 assertActive 复核会阻断注册运行', async () => {
    const secondRecovery = deferred<unknown>()
    recoveryGates.push(secondRecovery)

    await act(async () => root!.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} /></div>))
    await vi.waitFor(() => expect(calls('db:blueprint-get-all')).toHaveLength(1))
    await act(async () => {
      blueprintsGates[0]!.resolve([makeBlueprint(1, '旧港')])
      recoveryGates[0]!.resolve(null)
      stateFindingsGate.resolve([])
      latestContinuityGate.resolve(null)
    })
    await vi.waitFor(() => expect(calls('generation:find-blueprint-recovery')).toHaveLength(1))

    await act(async () => page.getByRole('button', { name: 'AI 生成蓝图' }).click())
    const dialog = page.getByRole('dialog', { name: 'AI 生成蓝图' })
    await expect.element(dialog).toBeVisible()
    await vi.waitFor(() => expect(dialog.getByRole('button', { name: '开始生成' }).element().hasAttribute('disabled')).toBe(false))

    launchMock.mockImplementationOnce(async (_intent, _session, options) => {
      await act(async () => {
        globalEventBus.emit('PLANNING_RECOVERY_CHANGED', { projectSession: SESSION })
      })
      await vi.waitFor(() => expect(calls('generation:find-blueprint-recovery')).toHaveLength(2))
      options?.assertActive?.()
      return undefined
    })

    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    await vi.waitFor(() => expect(dialog.getByRole('alert').query()?.textContent).toContain('正在检查蓝图恢复记录'))
    expect(launchMock).toHaveBeenCalledTimes(1)

    await act(async () => { secondRecovery.resolve(null) })
    await vi.waitFor(() => expect(dialog.getByRole('button', { name: '开始生成' }).element().hasAttribute('disabled')).toBe(false))
    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    await vi.waitFor(() => expect(launchMock).toHaveBeenCalledTimes(2))
  })
})
