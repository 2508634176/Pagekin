import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { globalEventBus } from '../../../../shared/event-bus'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { FINALIZATION_SHARED_WRITE_RESOURCE_KINDS } from '../../../../shared/workflow-resource-claims'
import { getChapterFinalizeScope } from '../../../../services/workflows/workflow-utils'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore, workflowResourceKey, type WorkflowRun } from '../../../../stores/workflow-store'
import PostProcessSteps from '../PostProcessSteps'
import { SESSION, chapterProject, createChapterBackend } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const originalProject = useProjectStore.getState()
let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>

const render = (busy: boolean, publication: 'pending' | 'published' | undefined = undefined) => act(async () => root!.render(
  <PostProcessSteps chapterNumber={3} publication={publication} busy={busy} onRetryStep={vi.fn()} onRetryFailed={vi.fn()} onRetryPublication={vi.fn()} />,
))

const KB_UNAVAILABLE = '知识库用不了，书童缺少组件。请重新安装书童。'
const SESSION_STALE = '没有执行，作品切换或重新打开过。请在当前作品里再试。'
const failedWith = (errorMsg: string) => ({ steps: [
  { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
  { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg },
] })

beforeEach(() => {
  backend = createChapterBackend()
  backend.install()
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject() })
  setActiveProjectSessionContext(SESSION)
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useProjectStore.setState(originalProject, true)
})

it('#420 修复失败后不发 WORKFLOW_COMPLETE：本章由忙转闲时重读，失败说明换成最新一次的原因', async () => {
  backend.state.postProcess = failedWith('KNOWLEDGE_BASE_NATIVE_UNAVAILABLE')
  await render(false)
  await expect.element(page.getByText(KB_UNAVAILABLE)).toBeVisible()

  await render(true)
  backend.state.postProcess = failedWith('PROJECT_SESSION_STALE')
  await render(false)

  await expect.element(page.getByText(SESSION_STALE)).toBeVisible()
  expect(host!.textContent).not.toContain(KB_UNAVAILABLE)
})

it('批量自动定稿停在后处理：这一批结束时重读，写出哪一步没完成并能重试', async () => {
  onTestFinished(() => useWorkflowStore.setState({ history: [] }))
  await render(false)
  await vi.waitFor(() => expect(backend.state.calls.some(call => call.channel === 'db:post-process-get-latest-run')).toBe(true))
  expect(host!.textContent).not.toContain('角色状态更新')

  backend.state.postProcess = failedWith('FINALIZED_CHARACTER_UPDATES_INVALID')
  await act(async () => useWorkflowStore.setState({ history: [{ id: '批量', status: 'failed' } as unknown as WorkflowRun] }))
  await expect.element(page.getByText('定稿已保存，角色没更新。请重试，或给「定稿后处理」换模型。')).toBeVisible()
  await expect.element(page.getByRole('button', { name: '重试失败步骤' })).toBeVisible()
})

it('几次重读乱序返回：先发的旧结果后到，界面仍是最新一次的结果', async () => {
  onTestFinished(() => useWorkflowStore.setState({ history: [] }))
  const api = (window as unknown as { aiNovelAPI: { invoke: (...args: unknown[]) => Promise<unknown> } }).aiNovelAPI
  const invoke = api.invoke
  const held: (() => void)[] = []
  api.invoke = async (...args) => {
    const reply = await invoke(...args)
    if (args.some(arg => arg === 'db:post-process-get-latest-run')) await new Promise<void>(resolve => held.push(resolve))
    return reply
  }
  const ended = (id: string) => act(async () => useWorkflowStore.setState({ history: [{ id, status: 'failed' } as unknown as WorkflowRun] }))
  await render(false)
  await vi.waitFor(() => expect(held).toHaveLength(1))
  backend.state.postProcess = failedWith('PROJECT_SESSION_STALE')
  await ended('先')
  await vi.waitFor(() => expect(held).toHaveLength(2))

  await act(async () => held[1]())
  await expect.element(page.getByText(SESSION_STALE)).toBeVisible()
  await act(async () => held[0]())
  await act(async () => new Promise(resolve => setTimeout(resolve, 50)))
  expect(host!.textContent).toContain(SESSION_STALE)
})

it('从提示点「去重试」过来时没读到状态：后来读到了再滚过去', async () => {
  onTestFinished(() => useWorkflowStore.setState({ history: [] }))
  const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
  onTestFinished(() => scrolled.mockRestore())
  await render(false)
  await vi.waitFor(() => expect(backend.state.calls.some(call => call.channel === 'db:post-process-get-latest-run')).toBe(true))
  await act(async () => useStageStore.setState({ postProcessRequest: { session: SESSION, chapterNumber: 3 } }))
  expect(scrolled).not.toHaveBeenCalled()

  backend.state.postProcess = failedWith('PROJECT_SESSION_STALE')
  await act(async () => useWorkflowStore.setState({ history: [{ id: '后来', status: 'completed' } as unknown as WorkflowRun] }))
  await expect.element(page.getByText(SESSION_STALE)).toBeVisible()
  expect(scrolled).toHaveBeenCalledOnce()
  expect(useStageStore.getState().postProcessRequest).toBeNull()
})

it('从提示点「去重试」过来：滚到这一章的定稿后处理区；别的章的请求不理会', async () => {
  backend.state.postProcess = failedWith('FINALIZATION_GENERATION_CONTENT_FILTERED')
  const scroller = document.createElement('div')
  scroller.style.cssText = 'height: 200px; overflow: auto;'
  const above = document.createElement('div')
  above.style.height = '1200px'
  host!.replaceWith(scroller)
  scroller.append(above, host!)
  onTestFinished(() => scroller.remove())
  await render(false)
  await expect.element(page.getByText('内容被模型服务拦截。请给「定稿后处理」换模型再重试。')).toBeInTheDocument()

  await act(async () => useStageStore.setState({ postProcessRequest: { session: SESSION, chapterNumber: 9 } }))
  expect(scroller.scrollTop).toBe(0)
  expect(useStageStore.getState().postProcessRequest).not.toBeNull()

  await act(async () => useStageStore.setState({ postProcessRequest: { session: SESSION, chapterNumber: 3 } }))
  expect(scroller.scrollTop).toBeGreaterThan(900)
  expect(useStageStore.getState().postProcessRequest).toBeNull()
})

it('#702 步骤表外、已登记的码：落库的裸码和带 IPC 包装的码都显示报错目录文案，不露码名', async () => {
  for (const [errorMsg, shownText] of [
    ['KNOWLEDGE_BASE_NATIVE_UNAVAILABLE', KB_UNAVAILABLE],
    ["Error invoking remote method 'project-session:invoke': Error: PROJECT_SESSION_STALE", SESSION_STALE],
  ]) {
    backend.state.postProcess = failedWith(errorMsg)
    await render(true)
    await render(false)
    await expect.element(page.getByText(shownText)).toBeVisible()
    expect(host!.textContent).not.toMatch(/[A-Z]+_[A-Z_]+|Error invoking/u)
  }
})

it('两张表都有的码仍按后处理步骤说明，英文界面同样', async () => {
  backend.state.postProcess = failedWith('KNOWLEDGE_BASE_VOLUME_UNSUPPORTED')
  await render(false)
  await expect.element(page.getByText(/把作品移到 NTFS\/APFS 盘/u)).toBeVisible()

  useLocaleStore.setState({ locale: 'en-US' })
  backend.state.postProcess = failedWith('FINALIZATION_GENERATION_INCOMPLETE')
  await render(true)
  await render(false)
  await expect.element(page.getByText(/This step did not finish generating/u)).toBeVisible()
})

it('定稿进行中尚未建出后处理步骤时显示处理中，收到 POST_PROCESS_UPDATED 后实时推进计数并忽略其他章事件', async () => {
  onTestFinished(() => useWorkflowStore.setState({ activeRuns: [], history: [] }))
  const finalizeRun = {
    id: 'finalize-3',
    projectPath: SESSION.projectPath,
    resourceKeys: [
      workflowResourceKey('chapter', 3),
      ...FINALIZATION_SHARED_WRITE_RESOURCE_KINDS.map(kind => workflowResourceKey(kind)),
    ],
  } as unknown as WorkflowRun
  useWorkflowStore.setState({ activeRuns: [finalizeRun] })
  await render(false, 'published')

  const head = () => host!.querySelector('.stage-ch-post-title small')?.textContent
  await vi.waitFor(() => expect(head()).toBe('处理中'))
  expect(host!.textContent).not.toContain('1 / 1 完成')

  const latestRunCalls = () => backend.state.calls.filter(call => call.channel === 'db:post-process-get-latest-run').length
  const callsBeforeOther = latestRunCalls()
  await act(async () => {
    globalEventBus.emit('POST_PROCESS_UPDATED', {
      projectPath: SESSION.projectPath,
      projectSession: SESSION,
      scope: getChapterFinalizeScope(4),
    })
  })
  expect(latestRunCalls()).toBe(callsBeforeOther)

  backend.state.postProcess = {
    steps: [
      { stepKey: 'kb_import', label: '导入知识库', ok: false, attemptCount: 0 },
      { stepKey: 'chapter_notes', label: '章节剧情要点', ok: false, attemptCount: 0 },
      { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 0 },
    ],
  }
  await act(async () => {
    globalEventBus.emit('POST_PROCESS_UPDATED', {
      projectPath: SESSION.projectPath,
      projectSession: SESSION,
      scope: getChapterFinalizeScope(3),
    })
  })
  await vi.waitFor(() => expect(head()).toBe('1 / 4 完成'))
  expect([...host!.querySelectorAll('.stage-ch-post-step[data-state="pending"]')]).toHaveLength(3)

  backend.state.postProcess = {
    steps: [
      { stepKey: 'kb_import', label: '导入知识库', ok: true, attemptCount: 1 },
      { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true, attemptCount: 1 },
      { stepKey: 'character_cards', label: '角色状态更新', ok: true, attemptCount: 1 },
    ],
  }
  await act(async () => {
    globalEventBus.emit('POST_PROCESS_UPDATED', {
      projectPath: SESSION.projectPath,
      projectSession: SESSION,
      scope: getChapterFinalizeScope(3),
    })
  })
  await vi.waitFor(() => expect(head()).toBe('4 / 4 完成'))
})
