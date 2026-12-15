/* eslint-disable react-refresh/only-export-components */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { DraftMeta } from '../../../../electron/repositories/draft-repository'
import type { NovelConfig, ProjectData, ProjectSessionContext } from '../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { disposeProjectService, initProjectService } from '../../../services/project-service'
import { useDraftStore } from '../../../stores/draft-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore, type WorkflowDefinition } from '../../../stores/workflow-store'
import { useStageView, useStageWorkRefresh } from '../use-stage-work'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PATH = 'C:\\novels\\tide'
const SESSION: ProjectSessionContext = { projectId: 'tide', leaseId: 'lease', projectPath: PATH }
const CONFIG: Partial<NovelConfig> = { coreOutline: '潮水每夜退得更慢。', genre: '悬疑', targetAudience: '成年读者', totalChapters: 3, wordsPerChapter: 3000 }
const LONG = '潮'.repeat(60)
const NEW_DRAFT: DraftMeta = {
  id: 7, chapterNumber: 1, chapterTitle: '北堤', version: 1, status: 'draft', source: 'ai', contentId: 7, wordCount: 3000,
  sourceDependencies: [], dependenciesStale: false, finalizationId: null, createdAt: '2026-12-15T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
}
const WATCHED = ['db:draft-list-all', 'db:character-roster-read'] as const

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [snapshot(useDraftStore), snapshot(useStageStore), snapshot(useProjectStore), snapshot(useWorkflowStore)]

let drafts: DraftMeta[]
let reads: string[]
let root: Root | undefined
let host: HTMLDivElement | undefined

function Probe() {
  useStageWorkRefresh()
  const row = useStageView().chapters.find(chapter => chapter.number === 1)
  return <output data-phase={row?.phase ?? ''} data-draft={row?.draft?.id ?? ''} />
}

const elapse = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
const watchedReads = () => reads.filter(channel => (WATCHED as readonly string[]).includes(channel))
const count = (channel: typeof WATCHED[number]) => reads.filter(read => read === channel).length
const shown = () => host!.querySelector<HTMLElement>('output')!.dataset
const chapterOne = () => ({ phase: shown().phase, draftId: shown().draft })

function writeChapterRun(runId: string, write: () => Promise<void>): WorkflowDefinition {
  return {
    runId, type: 'chapter_creation', title: '第 1 章 · 写稿', projectPath: PATH, projectSession: SESSION,
    steps: [{ name: { key: 'chapter.draft' }, executor: async () => { await write(); return '草稿已生成' } }],
  }
}

async function commitDraftLikeTheWriteCommand() {
  drafts = [NEW_DRAFT]
  await useDraftStore.getState().loadAllDrafts(PATH, SESSION)
}

beforeEach(async () => {
  drafts = []
  reads = []
  const invoke = async (channel: string) => {
    reads.push(channel)
    switch (channel) {
      case 'db:project-core-get': return { premise: LONG, worldbuilding: LONG, synopsis: LONG }
      case 'db:character-roster-read': return { status: 'ready', entries: [] }
      case 'db:blueprint-get-all': return [{ chapterNumber: 1, title: '北堤' }]
      case 'db:draft-list-all': return drafts.map(draft => ({ ...draft }))
      case 'fs:read-json': return { success: false }
      case 'db:revision-list':
      case 'db:review-list':
      case 'skills:list-user': return []
      case 'fs:check-exists': return false
      case 'window:notify-stage': return undefined
      default: throw new Error(`unexpected IPC ${channel}`)
    }
  }
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => {}, once: () => {}, send: () => {} } })
  await act(async () => {
    useLocaleStore.setState({ locale: 'zh-CN', initialized: true })
    setActiveProjectSessionContext(SESSION)
    useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
    useStageStore.setState({ work: null, spineFacts: null })
    useDraftStore.setState({ draftsByChapter: {}, dataProjectSession: null, loading: false })
    useProjectStore.setState({ currentProject: { id: SESSION.projectId, sessionLease: SESSION.leaseId, name: '潮汐', path: PATH, novelConfig: CONFIG } as unknown as ProjectData })
  })
  initProjectService()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<Probe />))
  await vi.waitFor(async () => {
    await elapse(20)
    expect(chapterOne().phase).toBe('todo')
  })
  await elapse(200)
  reads = []
})

afterEach(async () => {
  disposeProjectService()
  await act(async () => root?.unmount())
  host?.remove()
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  Reflect.deleteProperty(window, 'aiNovelAPI')
})

describe('写一章时渲染端的重复读取（#1307）', () => {
  it('写作进行中不重读草稿列表和角色名单；写完草稿列表最多读两次、名单一次，流程脊显示刚写好的草稿', async () => {
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let pending!: Promise<unknown>
    await act(async () => {
      pending = useWorkflowStore.getState().startWorkflow(writeChapterRun('write-1', async () => {
        await held
        await commitDraftLikeTheWriteCommand()
      }))
    })
    await elapse(300)
    expect(watchedReads()).toEqual([])
    expect(chapterOne().phase).toBe('todo')

    await act(async () => {
      release()
      await pending
    })
    await vi.waitFor(async () => {
      await elapse(20)
      expect(chapterOne().draftId).toBe(String(NEW_DRAFT.id))
      expect(chapterOne().phase).toBe('draft')
    })
    await elapse(300)
    expect(count('db:draft-list-all')).toBeLessThanOrEqual(2)
    expect(count('db:character-roster-read')).toBeLessThanOrEqual(1)
    expect(useDraftStore.getState().draftsByChapter[1]?.map(draft => draft.id)).toEqual([NEW_DRAFT.id])
  })

  it('写稿步骤落盘后失败：流程脊照样重读，显示已经写下的草稿', async () => {
    await act(async () => {
      await useWorkflowStore.getState().startWorkflow(writeChapterRun('write-fails', async () => {
        drafts = [NEW_DRAFT]
        throw new Error('写完之后出错')
      }))
    })
    await vi.waitFor(async () => {
      await elapse(20)
      expect(chapterOne().draftId).toBe(String(NEW_DRAFT.id))
    })
    expect(useWorkflowStore.getState().history[0]?.status).toBe('failed')
  })

  it('别的作品里的运行结束：不重读这部作品的草稿列表和角色名单', async () => {
    const other = { id: 'other-book', type: 'chapter_creation', title: '别的作品 · 写稿', projectPath: 'C:\\novels\\other', projectSession: { ...SESSION, projectId: 'other', projectPath: 'C:\\novels\\other' },
      status: 'running', startedAt: '2026-12-15T00:00:00.000Z', steps: [{ id: 's1', name: { key: 'chapter.draft' }, status: 'running' }] }
    await act(async () => useWorkflowStore.setState({ activeRuns: [other] as never }))
    await act(async () => useWorkflowStore.setState({ activeRuns: [{ ...other, status: 'completed', steps: [{ ...other.steps[0], status: 'completed' }] }] as never }))
    await act(async () => useWorkflowStore.setState(state => ({
      activeRuns: [],
      history: [{ ...other, status: 'completed', completedAt: '2026-12-15T00:00:05.000Z', steps: [{ ...other.steps[0], status: 'completed' }] }, ...state.history] as never,
    })))
    await elapse(300)
    expect(watchedReads()).toEqual([])
  })

  it('一步的运行落盘后被取消，取消和移出列表在同一次更新里：流程脊照样重读，显示已经写下的草稿', async () => {
    const run = { id: 'cancelled-write', type: 'chapter_creation', title: '第 1 章 · 写稿', projectPath: PATH, projectSession: SESSION,
      status: 'running', startedAt: '2026-12-15T00:00:00.000Z', steps: [{ id: 's1', name: { key: 'chapter.draft' }, status: 'running' }] }
    await act(async () => useWorkflowStore.setState({ activeRuns: [run] as never }))
    await elapse(300)
    drafts = [NEW_DRAFT]
    await act(async () => useWorkflowStore.setState(state => ({
      activeRuns: [],
      history: [{ ...run, status: 'cancelled', completedAt: '2026-12-15T00:00:05.000Z', steps: [{ ...run.steps[0], status: 'cancelled' }] }, ...state.history] as never,
    })))
    await vi.waitFor(async () => {
      await elapse(20)
      expect(chapterOne().draftId).toBe(String(NEW_DRAFT.id))
    })
  })
})
