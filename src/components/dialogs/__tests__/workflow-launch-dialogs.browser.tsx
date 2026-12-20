import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import ArchitectureConfirmDialog from '../ArchitectureConfirmDialog'
import GenerateBlueprintsDialog from '../../stage/blueprint/GenerateBlueprintsDialog'
import { renderPlotOutlineSynopsis } from '../../../shared/plot-outline-contract'

const NO_OUTLINE = { synopsis: '', totalChapters: 100, writingLanguage: 'zh-CN' as const }

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let authoritativeNextChapter: number
let authorityGap: number | null
let blueprintChapterNumbers: number[]
let planningPreferences: { outlineTargetUnits?: number; blueprintTargetUnits?: number }

const project = {
  id: 'dialogs', sessionLease: 'lease-dialogs', name: 'Dialogs', path: 'C:\\novels\\dialogs',
  novelConfig: {
    genre: '奇幻', subGenre: '', targetAudience: '', totalChapters: 10, wordsPerChapter: 3000,
    plotStructure: 'three_act', narrativePOV: 'third_limited', coreOutline: '完整的故事构想',
    worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '',
  },
}

beforeEach(() => {
  authoritativeNextChapter = 1
  authorityGap = null
  blueprintChapterNumbers = []
  planningPreferences = {}
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: project as never })
  useWorkflowStore.setState({
    activeRuns: [], history: [], globalLogs: [], waitingRuns: {},
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'config:get') return planningPreferences
    if (channel === 'config:set') {
      const patch = args[0]
      if (typeof patch !== 'object' || patch === null) throw new Error('Invalid preference patch')
      planningPreferences = { ...planningPreferences, ...patch }
      return { success: true }
    }
    if (channel === 'generation:list-directory-progress') return { progress: [], diagnostics: [] }
    if (channel === 'db:blueprint-character-sync-list-pending') return []
    if (channel === 'db:blueprint-get-all') {
      return blueprintChapterNumbers.map(chapterNumber => ({ chapterNumber }))
    }
    if (channel === 'db:draft-authority-sequence') return {
      status: authorityGap !== null ? 'gapped' : authoritativeNextChapter === 1 ? 'empty' : 'continuous',
      lastChapterNumber: authoritativeNextChapter - 1,
      nextChapterNumber: authoritativeNextChapter,
      gaps: authorityGap === null ? [] : [{ from: authorityGap, to: authorityGap, cause: 'deleted' }],
      duplicateChapterNumbers: [],
      authorityFingerprint: 'a'.repeat(64),
    }
    return { success: true }
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: {
      invoke,
      on: vi.fn(() => () => {}),
      once: vi.fn(),
      send: vi.fn(),
      setZoomLevel: vi.fn(),
      setZoomFactor: vi.fn(),
      getZoomLevel: vi.fn(() => 0),
    },
  })
})

afterEach(async () => {
  for (const close of document.querySelectorAll<HTMLButtonElement>('.pi-toast button[aria-label="关闭通知"]')) await act(async () => close.click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
  await act(async () => root.unmount())
  container.remove()
  useProjectStore.setState({ currentProject: null })
  Reflect.deleteProperty(window, 'aiNovelAPI')
})

describe('workflow launch dialogs', () => {
  it('does not mistake an active batch-writing task for blueprint generation', async () => {
    useWorkflowStore.setState({
      activeRuns: [{
        id: 'active-batch-writing',
        projectPath: project.path,
        projectSession: {
          projectId: project.id,
          leaseId: project.sessionLease,
          projectPath: project.path,
        },
        type: 'batch_generate',
        title: '批量创作',
        status: 'running',
        currentStepIndex: 0,
        createdAt: new Date().toISOString(),
        writingLanguage: 'zh-CN',
        uiLocale: 'zh-CN',
        resourceKeys: ['chapter:1'],
        steps: [],
      }],
    })
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    await act(async () => root.render(
      <GenerateBlueprintsDialog isOpen onClose={vi.fn()} existingCount={0} onConfirm={onConfirm} />,
    ))

    await act(async () => page.getByRole('button', { name: '开始生成' }).click())

    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
  })

  it('defaults blueprint append generation to Chapter 10 after imported finalized Chapters 1 through 9', async () => {
    authoritativeNextChapter = 10
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    await act(async () => root.render(
      <GenerateBlueprintsDialog
        isOpen
        onClose={vi.fn()}
        existingCount={0}
        onConfirm={onConfirm}
      />,
    ))

    await expect.element(page.getByText(/蓝图从第 10 章开始/)).toBeVisible()
    await act(async () => page.getByRole('button', { name: '开始生成' }).click())

    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'append',
      startChapter: 10,
      count: 1,
    }))
  })

  it('appends after existing blueprints when finalized manuscript authority is behind', async () => {
    authoritativeNextChapter = 1
    blueprintChapterNumbers = [1, 2, 3, 4]
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    await act(async () => root.render(
      <GenerateBlueprintsDialog
        isOpen
        onClose={vi.fn()}
        existingCount={4}
        onConfirm={onConfirm}
      />,
    ))

    await expect.element(page.getByText(/已有 4 章蓝图/)).toBeVisible()
    await act(async () => page.getByRole('spinbutton').nth(0).fill('4'))
    await act(async () => page.getByRole('button', { name: '开始生成' }).click())

    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'append',
      startChapter: 5,
      count: 4,
    }))
  })

  it('appends after the highest existing blueprint when chapter numbers are non-consecutive', async () => {
    authoritativeNextChapter = 1
    blueprintChapterNumbers = [1, 3, 4]
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    await act(async () => root.render(
      <GenerateBlueprintsDialog
        isOpen
        onClose={vi.fn()}
        existingCount={3}
        onConfirm={onConfirm}
      />,
    ))

    await expect.element(page.getByText(/已有 3 章蓝图/)).toBeVisible()
    await act(async () => page.getByRole('button', { name: '开始生成' }).click())

    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'append',
      startChapter: 5,
    }))
  })

  it('keeps blueprint generation available after a deleted middle chapter and appends after the last chapter (#564)', async () => {
    authorityGap = 4
    authoritativeNextChapter = 7
    blueprintChapterNumbers = [1, 2, 3, 4, 5, 6]
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    await act(async () => root.render(
      <GenerateBlueprintsDialog
        isOpen
        onClose={vi.fn()}
        existingCount={6}
        onConfirm={onConfirm}
      />,
    ))

    await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
    await act(async () => page.getByRole('button', { name: '开始生成' }).click())

    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ mode: 'append', startChapter: 7 }))
  })

  it('keeps architecture confirmation open and reports launcher rejection', async () => {
    const onClose = vi.fn()
    await act(async () => root.render(
      <ArchitectureConfirmDialog
        isOpen
        onClose={onClose}
        archStatus={{ premise: false, characters: false, worldbuilding: false, synopsis: false }}
        synopsisSource={NO_OUTLINE}
        initialSelectedSteps={['premise']}
        onConfirm={vi.fn().mockRejectedValue(new Error('架构启动被领域门禁拒绝'))}
      />,
    ))

    await act(async () => page.getByRole('button', { name: /确认生成/ }).click())

    await expect.element(page.getByText('出了意外问题，暂时说不清原因。请再试一次。')).toBeVisible()
    expect(document.body.textContent).not.toContain('架构启动被领域门禁拒绝')
    expect(onClose).not.toHaveBeenCalled()
    await expect.element(page.getByRole('dialog')).toBeVisible()
  })

  it('defaults a large-book synopsis batch to chapters 1-5 and a 600-character target', async () => {
    useProjectStore.setState({
      currentProject: {
        ...project,
        novelConfig: { ...project.novelConfig, totalChapters: 100 },
      } as never,
    })
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    await act(async () => root.render(
      <ArchitectureConfirmDialog
        isOpen
        onClose={vi.fn()}
        archStatus={{ premise: true, characters: true, worldbuilding: true, synopsis: false }}
        synopsisSource={NO_OUTLINE}
        initialSelectedSteps={['synopsis']}
        onConfirm={onConfirm}
      />,
    ))

    await expect.element(page.getByRole('spinbutton', { name: '本次生成范围的起始章' })).toHaveValue(1)
    await expect.element(page.getByRole('spinbutton', { name: '本次生成范围的结束章' })).toHaveValue(5)
    await expect.element(page.getByRole('spinbutton', { name: '每章大纲目标字数' })).toHaveValue(600)
    await act(async () => page.getByRole('button', { name: /确认生成/ }).click())

    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledWith(
      ['synopsis'],
      {},
      { from: 1, to: 5 },
      600,
    ))
  })

  it('keeps the continuation start and caps the prefilled new action at ten chapters', async () => {
    useProjectStore.setState({
      currentProject: {
        ...project,
        novelConfig: { ...project.novelConfig, totalChapters: 100 },
      } as never,
    })
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    await act(async () => root.render(
      <ArchitectureConfirmDialog
        isOpen
        onClose={vi.fn()}
        archStatus={{ premise: true, characters: true, worldbuilding: true, synopsis: true }}
        synopsisSource={{ ...NO_OUTLINE, synopsis: renderPlotOutlineSynopsis(Array.from({ length: 20 }, (_, index) => `## 第${index + 1}章：站${index + 1}\n列车停靠第${index + 1}站。`).join('\n\n'), 20, NO_OUTLINE) }}
        initialSelectedSteps={['synopsis']}
        initialSynopsisRange={{ from: 21, to: 40 }}
        onConfirm={onConfirm}
      />,
    ))

    await expect.element(page.getByRole('spinbutton', { name: '本次生成范围的起始章' })).toHaveValue(21)
    await expect.element(page.getByRole('spinbutton', { name: '本次生成范围的结束章' })).toHaveValue(30)
    await act(async () => page.getByRole('button', { name: /确认生成/ }).click())

    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledWith(
      ['synopsis'],
      {},
      { from: 21, to: 30 },
      600,
    ))
  })

  it('marks outline ranges by the main-process rule and disables submit only for a range it would reject', async () => {
    useProjectStore.setState({
      currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 24 } } as never,
    })
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const source = { synopsis: '', totalChapters: 24, writingLanguage: 'zh-CN' as const }
    source.synopsis = renderPlotOutlineSynopsis(Array.from({ length: 16 }, (_, index) => `## 第${index + 1}章：站${index + 1}\n列车停靠第${index + 1}站。`).join('\n\n'), 16, source)
    await act(async () => root.render(
      <ArchitectureConfirmDialog
        isOpen
        onClose={vi.fn()}
        archStatus={{ premise: true, characters: true, worldbuilding: true, synopsis: true }}
        confirmed={{ premise: true, characters: true, worldbuilding: true, synopsis: false }}
        synopsisSource={source}
        onConfirm={onConfirm}
      />,
    ))
    const from = page.getByRole('spinbutton', { name: '本次生成范围的起始章' })
    const to = page.getByRole('spinbutton', { name: '本次生成范围的结束章' })
    const submit = page.getByRole('button', { name: /确认生成/ })
    await expect.element(from).toHaveValue(17)
    await expect.element(page.getByText('续写', { exact: true })).toBeVisible()

    await act(async () => { await from.fill('20'); await to.fill('24') })
    await expect.element(page.getByRole('alert')).toHaveTextContent('请从第 17 章或更早开始')
    await expect.element(submit).toBeDisabled()

    await act(async () => { await from.fill('1'); await to.fill('5') })
    await expect.element(page.getByText('将覆盖第 1–5 章')).toBeVisible()
    await expect.element(page.getByText('第 1–5 章按本次结果替换，第 6–16 章原样保留。')).toBeVisible()
    await act(async () => submit.click())
    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledWith(['synopsis'], {}, { from: 1, to: 5 }, 600))
  })

  it('#1140：AI 写完第 1–16 章后作者在说明后手写第 17–18 章，默认从第 19 章续写且可提交', async () => {
    useProjectStore.setState({
      currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 24 } } as never,
    })
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const source = { synopsis: '', totalChapters: 24, writingLanguage: 'zh-CN' as const }
    source.synopsis = `${renderPlotOutlineSynopsis(Array.from({ length: 16 }, (_, index) => `## 第${index + 1}章：站${index + 1}\n列车停靠第${index + 1}站。`).join('\n\n'), 16, source)}\n\n## 第17章：作者手写\n作者写的第17章。\n\n## 第18章：作者手写\n作者写的第18章。`
    await act(async () => root.render(
      <ArchitectureConfirmDialog
        isOpen
        onClose={vi.fn()}
        archStatus={{ premise: true, characters: true, worldbuilding: true, synopsis: true }}
        confirmed={{ premise: true, characters: true, worldbuilding: true, synopsis: false }}
        synopsisSource={source}
        onConfirm={onConfirm}
      />,
    ))
    await expect.element(page.getByRole('spinbutton', { name: '本次生成范围的起始章' })).toHaveValue(19)
    await expect.element(page.getByText('续写', { exact: true })).toBeVisible()
    await expect.element(page.getByText('接在第 18 章之后写第 19–23 章，已有章节不动。')).toBeVisible()
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await act(async () => page.getByRole('button', { name: /确认生成/ }).click())
    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledWith(['synopsis'], {}, { from: 19, to: 23 }, 600))
  })

  it.each(['', '0', '-1', '1.5'])('rejects invalid synopsis range value %s without falling back to the whole book', async invalidFrom => {
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    await act(async () => root.render(
      <ArchitectureConfirmDialog
        isOpen
        onClose={vi.fn()}
        archStatus={{ premise: true, characters: true, worldbuilding: true, synopsis: false }}
        synopsisSource={NO_OUTLINE}
        initialSelectedSteps={['synopsis']}
        onConfirm={onConfirm}
      />,
    ))

    await act(async () => page.getByRole('spinbutton', { name: '本次生成范围的起始章' }).fill(invalidFrom))
    await act(async () => page.getByRole('button', { name: /确认生成/ }).click())

    await expect.element(page.getByText(/情节大纲范围无效/)).toBeVisible()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('restores missing architecture steps after the controlled dialog closes and reopens', async () => {
    const onClose = vi.fn()
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const renderDialog = async (isOpen: boolean) => act(async () => root.render(
      <ArchitectureConfirmDialog
        isOpen={isOpen}
        onClose={onClose}
        archStatus={{ premise: false, characters: false, worldbuilding: false, synopsis: false }}
        synopsisSource={NO_OUTLINE}
        onConfirm={onConfirm}
      />,
    ))

    await renderDialog(true)
    const charactersRow = Array.from(document.querySelectorAll('label'))
      .find(label => label.textContent?.includes('角色名单'))
    expect(charactersRow).toBeDefined()
    await act(async () => charactersRow?.click())
    await expect.element(page.getByRole('button', { name: '确认生成（3/4）' })).toBeVisible()

    await act(async () => page.getByRole('button', { name: '取消' }).click())
    await renderDialog(false)
    await renderDialog(true)

    await expect.element(page.getByRole('button', { name: '确认生成（4/4）' })).toBeVisible()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('keeps directory configuration open and reports launcher rejection', async () => {
    const onClose = vi.fn()
    await act(async () => root.render(
      <GenerateBlueprintsDialog
        isOpen
        onClose={onClose}
        existingCount={0}
        onConfirm={vi.fn().mockRejectedValue(new Error('故事前提尚未生成'))}
      />,
    ))

    await expect.element(page.getByText(/预计至少 1 次模型调用/)).toBeVisible()

    await act(async () => page.getByRole('button', { name: '开始生成' }).click())

    await expect.element(page.getByText('出了意外问题，暂时说不清原因。请再试一次。')).toBeVisible()
    expect(document.body.textContent).not.toContain('故事前提尚未生成')
    expect(onClose).not.toHaveBeenCalled()
    await expect.element(page.getByRole('dialog')).toBeVisible()
  })

  it('shows and completes a durable character-sync repair without launching generation', async () => {
    let pending = true
    const operation = {
      operationId: 'blueprint-sync-directory-restart',
      blueprintCommitOperationId: 'directory-restart',
      blueprintCommitPayloadHash: 'a'.repeat(64),
      status: 'pending' as const,
      startChapter: 1,
      endChapter: 2,
      characterSyncInput: [],
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    }
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:list-directory-progress') return { progress: [], diagnostics: [] }
      if (channel === 'db:blueprint-get-all') return []
      if (channel === 'db:draft-authority-sequence') return {
        status: 'empty',
        lastChapterNumber: 0,
        nextChapterNumber: 1,
        gaps: [],
        duplicateChapterNumbers: [],
        authorityFingerprint: 'c'.repeat(64),
      }
      if (channel === 'db:blueprint-character-sync-list-pending') return pending ? [operation] : []
      if (channel === 'db:blueprint-character-sync-get') return operation
      if (channel === 'db:blueprint-character-sync-complete') {
        pending = false
        return {
          success: true,
          operation: {
            ...operation,
            status: 'completed',
            completionReceipt: args[1],
          },
        }
      }
      return { success: true }
    })
    const onConfirm = vi.fn()
    await act(async () => root.render(
      <GenerateBlueprintsDialog
        isOpen
        onClose={vi.fn()}
        existingCount={2}
        onConfirm={onConfirm}
      />,
    ))

    await expect.element(page.getByText(/1 次角色同步待修复/)).toBeVisible()
    await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
    await act(async () => page.getByRole('button', { name: '重试角色同步' }).click())

    expect(invoke.mock.calls.some(([channel]) => (
      channel === 'db:blueprint-character-sync-complete'
    ))).toBe(true)
    expect(onConfirm).not.toHaveBeenCalled()
    await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  })
})


it('shows the committed directory chain endpoint and resumes only its explicit remaining receipt', async () => {
  const handle = { projectId: project.id, epoch: '上次会话', rootActionId: '原作者动作', runId: '最初运行' }
  const nextHandle = { ...handle, runId: '后续运行' }
  const original = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
  invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    if (channel === 'generation:list-directory-progress') return { progress: [
      { operationId: '父提交', payloadHash: 'a'.repeat(64), sourceHandle: handle,
        requestedRange: { startChapter: 1, endChapter: 200 }, committedRange: { startChapter: 1, endChapter: 160 },
        remainingRange: { startChapter: 161, endChapter: 200 }, continuationHandle: nextHandle },
      { operationId: '末端提交', payloadHash: 'b'.repeat(64), sourceHandle: nextHandle,
        requestedRange: { startChapter: 161, endChapter: 200 }, committedRange: { startChapter: 161, endChapter: 180 },
        remainingRange: { startChapter: 181, endChapter: 200 } },
    ], diagnostics: [] }
    return original(channel, ...args)
  })
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={180} onConfirm={onConfirm} />))
  await expect.element(page.getByText('已保存第 161～180 章蓝图')).toBeVisible()
  await expect.element(page.getByRole('button', { name: '继续第 161～200 章' })).not.toBeInTheDocument()
  await act(async () => page.getByRole('button', { name: '继续第 181～200 章' }).click())
  expect(onConfirm).toHaveBeenCalledWith({ mode: 'append', continueDirectoryOperationId: '末端提交' })
})


it('shows blueprint recovery diagnostics without blocking independent generation', async () => {
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'generation:list-directory-progress') return { progress: [], diagnostics: [
      { runId: 'retired', kind: 'retired', code: 'GENERATION_BLUEPRINTS_CLEARED' },
      { runId: 'invalid-progress', kind: 'invalid', code: 'GENERATION_DIRECTORY_PROGRESS_INVALID' },
      { runId: 'invalid-author-save', kind: 'invalid', code: 'GENERATION_BLUEPRINT_AUTHOR_RECEIPT_INVALID' },
    ] }
    return original(channel, ...args)
  })
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={onConfirm} />))
  await expect.element(page.getByText('蓝图已清空，旧生成记录不能续接')).toBeVisible()
  await expect.element(page.getByText('旧蓝图生成进度校验失败，不能续接')).toBeVisible()
  await expect.element(page.getByText('旧蓝图作者保存记录校验失败，不能续接')).toBeVisible()
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  expect(onConfirm).toHaveBeenCalledOnce()
  expect(onConfirm).toHaveBeenCalledWith({ mode: 'full', startChapter: 1, count: 5, targetUnits: 600, pacingGuidance: undefined })
})


it('rejects a new 200-chapter action while retaining the entered value', async () => {
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 200 } } as never })
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={onConfirm} />))
  await act(async () => page.getByRole('spinbutton').nth(0).fill('200'))
  expect(document.body.textContent).not.toContain('预计至少')
  expect(document.body.textContent).not.toContain('大范围可能耗尽本次预算')
  await expect.element(page.getByText(/一次最多 10 章。请改「接着生成」的章数，或填起止章。/)).toBeVisible()
  expect(document.querySelector('[role="alert"]')).toBeNull()
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  expect(onConfirm).not.toHaveBeenCalled()
  await expect.element(page.getByRole('alert')).toHaveTextContent('一次最多 10 章。请改「接着生成」的章数，或填起止章。')
  await expect.element(page.getByRole('spinbutton', { name: '本次蓝图章数' })).toHaveValue(200)
})

it('200 章书隐藏「全部 200 章」快捷项，顶部写明每次最多 10 章，默认 5 章可正常生成', async () => {
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 200 } } as never })
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={4} onConfirm={onConfirm} />))
  await expect.element(page.getByRole('button', { name: '覆盖' })).toBeVisible()
  expect(document.body.textContent).toContain('每次最多 10 章')
  expect(page.getByRole('radio', { name: '全部 200 章' }).query()).toBeNull()
  await act(async () => page.getByRole('button', { name: '覆盖' }).click())
  expect(page.getByRole('radio', { name: '全部 200 章' }).query()).toBeNull()
  await act(async () => page.getByRole('button', { name: '保留，只补空缺' }).click())
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ mode: 'append', startChapter: 1, count: 5 }))
})

it.each([
  ['起始章在已有蓝图或定稿里', 5, 1, 5, '前 4 章已有蓝图或定稿，请选第 5–20 章里的。'],
  ['结束章超出全书', 5, 18, 22, '全书只有 20 章，请选第 5–20 章里的。'],
  ['结束章在起始章前面', 5, 9, 7, '请选连续的 1–10 章。'],
  ['已经排到最后一章', 21, 3, 5, '已排到最后一章。要加章，请先到「设定」调大总章数。'],
])('起止章不能用时说明原因和能选的范围：%s', async (_name, next, from, to, expected) => {
  authoritativeNextChapter = next
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 20 } } as never })
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={onConfirm} />))
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  await act(async () => page.getByRole('spinbutton', { name: '蓝图起始章' }).fill(String(from)))
  await act(async () => page.getByRole('spinbutton', { name: '蓝图结束章' }).fill(String(to)))
  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await expect.element(page.getByText(expected, { exact: true })).toBeVisible()
  expect(onConfirm).not.toHaveBeenCalled()
})

const LIMIT_MESSAGE = '一次最多 10 章。请改「接着生成」的章数，或填起止章。'
const LAST_CHAPTER_MESSAGE = '已排到最后一章。要加章，请先到「设定」调大总章数。'
const CONSECUTIVE_MESSAGE = '请选连续的 1–10 章。'

it.each([
  ['覆盖，章数填 11', { total: 10, next: 11, overwrite: true, count: '11' }, LIMIT_MESSAGE],
  ['覆盖，章数填 2.5', { total: 10, next: 11, overwrite: true, count: '2.5' }, CONSECUTIVE_MESSAGE],
  ['覆盖，章数留空', { total: 10, next: 11, overwrite: true, count: '' }, CONSECUTIVE_MESSAGE],
  ['保留，章数填 5', { total: 10, next: 11, overwrite: false, count: '5' }, LAST_CHAPTER_MESSAGE],
  ['保留，剩 2 章，章数填 11', { total: 10, next: 9, overwrite: false, count: '11' }, LIMIT_MESSAGE],
  ['覆盖，填起止章', { total: 10, next: 11, overwrite: true, range: ['3', '5'] }, LAST_CHAPTER_MESSAGE],
  ['覆盖，起止章超过 10 章', { total: 30, next: 5, overwrite: true, range: ['5', '15'] }, LIMIT_MESSAGE],
] as [string, { total: number; next: number; overwrite: boolean; count?: string; range: [string, string] }, string][])('每种范围选法失败时都说对原因，不给前大后小的范围：%s', async (_name, input, expected) => {
  authoritativeNextChapter = input.next
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: input.total } } as never })
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={input.next - 1} onConfirm={onConfirm} />))
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  if (input.overwrite) await act(async () => page.getByRole('button', { name: '覆盖' }).click())
  if (input.count !== undefined) await act(async () => page.getByRole('spinbutton', { name: '本次蓝图章数' }).fill(input.count!))
  else await act(async () => {
    await page.getByRole('spinbutton', { name: '蓝图起始章' }).fill(input.range[0])
    await page.getByRole('spinbutton', { name: '蓝图结束章' }).fill(input.range[1])
  })
  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await expect.element(page.getByRole('alert')).toHaveTextContent(expected)
  expect(onConfirm).not.toHaveBeenCalled()
})

it.each(['outline', 'blueprint'] as const)('persists the %s target independently and accepts ten chapters with target 1000', async kind => {
  planningPreferences = { outlineTargetUnits: 700, blueprintTargetUnits: 800 }
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 20 } } as never })
  const onConfirm = vi.fn().mockResolvedValue(true)
  const renderDialog = async (isOpen: boolean) => act(async () => root.render(kind === 'outline'
    ? <ArchitectureConfirmDialog isOpen={isOpen} onClose={() => {}} synopsisSource={NO_OUTLINE} archStatus={{ premise: true, characters: true, worldbuilding: true }} initialSelectedSteps={['synopsis']} onConfirm={onConfirm} />
    : <GenerateBlueprintsDialog isOpen={isOpen} onClose={() => {}} existingCount={0} onConfirm={onConfirm} />))
  await renderDialog(true)
  const target = page.getByRole('spinbutton', { name: kind === 'outline' ? '每章大纲目标字数' : '每章蓝图目标字数' })
  await expect.element(target).toHaveValue(kind === 'outline' ? 700 : 800)
  await act(async () => {
    await target.fill('1000')
    await page.getByRole('spinbutton', { name: kind === 'outline' ? '本次生成范围的结束章' : '本次蓝图章数' }).fill('10')
    await page.getByRole('button', { name: kind === 'outline' ? /确认生成/ : '开始生成' }).click()
  })
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
  if (kind === 'outline') expect(onConfirm).toHaveBeenCalledWith(['synopsis'], {}, { from: 1, to: 10 }, 1000)
  else expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ count: 10, targetUnits: 1000 }))
  expect(planningPreferences).toEqual(kind === 'outline'
    ? { outlineTargetUnits: 1000, blueprintTargetUnits: 800 }
    : { outlineTargetUnits: 700, blueprintTargetUnits: 1000 })
  await renderDialog(false)
  await renderDialog(true)
  await expect.element(target).toHaveValue(1000)
})

it.each(['outline', 'blueprint'] as const)('rejects eleven chapters and target 1001 in the %s dialog', async kind => {
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 20 } } as never })
  const onConfirm = vi.fn().mockResolvedValue(true)
  await act(async () => root.render(kind === 'outline'
    ? <ArchitectureConfirmDialog isOpen onClose={() => {}} synopsisSource={NO_OUTLINE} archStatus={{}} initialSelectedSteps={['synopsis']} onConfirm={onConfirm} />
    : <GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={onConfirm} />))
  const count = page.getByRole('spinbutton', { name: kind === 'outline' ? '本次生成范围的结束章' : '本次蓝图章数' })
  const submit = page.getByRole('button', { name: kind === 'outline' ? /确认生成/ : '开始生成' })
  await act(async () => { await count.fill('11') })
  if (kind === 'outline') await expect.element(submit).toBeDisabled()
  else await act(async () => { await submit.click() })
  expect(onConfirm).not.toHaveBeenCalled()
  await act(async () => {
    await count.fill('10')
    await page.getByRole('spinbutton', { name: kind === 'outline' ? '每章大纲目标字数' : '每章蓝图目标字数' }).fill('1001')
    await submit.click()
  })
  await expect.element(page.getByText(/目标须为 1–1000 的整数/)).toBeVisible()
  expect(onConfirm).not.toHaveBeenCalled()
  expect(invoke.mock.calls.some(([channel]) => channel === 'config:set')).toBe(false)
})

it.each(['outline', 'blueprint'] as const)('retains %s input and does not start generation when saving preferences fails', async kind => {
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'config:set') return { success: false, failure: { code: 'CONFIG_WRITE_FAILED' } }
    return original(channel, ...args)
  })
  const onConfirm = vi.fn().mockResolvedValue(true)
  const onClose = vi.fn()
  await act(async () => root.render(kind === 'outline'
    ? <ArchitectureConfirmDialog isOpen onClose={onClose} synopsisSource={NO_OUTLINE} archStatus={{}} initialSelectedSteps={['synopsis']} onConfirm={onConfirm} />
    : <GenerateBlueprintsDialog isOpen onClose={onClose} existingCount={0} onConfirm={onConfirm} />))
  const target = page.getByRole('spinbutton', { name: kind === 'outline' ? '每章大纲目标字数' : '每章蓝图目标字数' })
  await act(async () => { await target.fill('900'); await page.getByRole('button', { name: kind === 'outline' ? /确认生成/ : '开始生成' }).click() })
  await expect.element(page.getByText('目标篇幅偏好保存失败。请重试，输入已保留。')).toBeVisible()
  await expect.element(target).toHaveValue(900)
  expect(onConfirm).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

it('hides full-book option above ten chapters and does not normalize an empty quantity', async () => {
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 20 } } as never })
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={onConfirm} />))
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  expect(page.getByRole('radio', { name: '全部 20 章' }).query()).toBeNull()
  await act(async () => {
    await page.getByRole('radio', { name: '接着生成' }).click()
    await page.getByRole('spinbutton', { name: '本次蓝图章数' }).fill('')
    await page.getByRole('button', { name: '开始生成' }).click()
  })
  expect(onConfirm).not.toHaveBeenCalled()
  await expect.element(page.getByRole('spinbutton', { name: '本次蓝图章数' })).toHaveValue(null)
})

it('total = 10 无进度时显示「全部 10 章」并提交 full 模式', async () => {
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={onConfirm} />))
  await expect.element(page.getByRole('radio', { name: '全部 10 章' })).toBeVisible()
  await act(async () => page.getByRole('radio', { name: '全部 10 章' }).click())
  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ mode: 'full', startChapter: 1, count: 10 }))
})

it('total = 160 剩 6 章时显示剩余快捷项，切覆盖后回退至接着生成，切回保留不抢焦点', async () => {
  authoritativeNextChapter = 155
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 160 } } as never })
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={154} onConfirm={onConfirm} />))
  const tailRadio = page.getByRole('radio', { name: '剩余 6 章（第 155–160 章）' })
  await expect.element(tailRadio).toBeVisible()
  await act(async () => tailRadio.click())
  await expect.element(tailRadio).toBeChecked()

  await act(async () => page.getByRole('button', { name: '覆盖' }).click())
  expect(document.activeElement).toBe(page.getByRole('button', { name: '覆盖' }).element())
  expect(page.getByRole('radio', { name: '剩余 6 章（第 155–160 章）' }).query()).toBeNull()
  expect(page.getByRole('radio', { name: '全部 160 章' }).query()).toBeNull()
  await expect.element(page.getByRole('radio', { name: '接着生成' })).toBeChecked()

  await act(async () => page.getByRole('button', { name: '保留，只补空缺' }).click())
  expect(document.activeElement).toBe(page.getByRole('button', { name: '保留，只补空缺' }).element())
  await expect.element(page.getByRole('radio', { name: '剩余 6 章（第 155–160 章）' })).toBeVisible()
  await expect.element(page.getByRole('radio', { name: '接着生成' })).toBeChecked()

  await act(async () => page.getByRole('radio', { name: '剩余 6 章（第 155–160 章）' }).click())
  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ mode: 'append', startChapter: 155, count: 6 }))
})

it('total = 160 剩 11 章时隐藏第 3 项', async () => {
  authoritativeNextChapter = 150
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 160 } } as never })
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={149} onConfirm={vi.fn()} />))
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  expect(page.getByRole('radio', { name: /剩余 11 章/ }).query()).toBeNull()
  expect(page.getByRole('radio', { name: '全部 160 章' }).query()).toBeNull()
})

it('total = 160 已排到末章时隐藏第 3 项，顶部不写从第 161 章开始，提示不含调用次数估算', async () => {
  authoritativeNextChapter = 161
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 160 } } as never })
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={vi.fn()} />))
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  expect(document.body.textContent).not.toContain('蓝图从第 161 章开始')
  expect(document.body.textContent).toContain('每次最多 10 章')
  expect(document.querySelectorAll('[role="dialog"] input[type="radio"]')).toHaveLength(2)
  await expect.element(page.getByText('已排到最后一章。要重生成请切换为「覆盖」，要加章请先到「设定」调大总章数。')).toBeVisible()
  expect(document.body.textContent).not.toContain('预计至少')
})

it('total = 160 默认 5 章仍显示合法调用次数估算', async () => {
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 160 } } as never })
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={vi.fn()} />))
  await expect.element(page.getByText(/预计至少 1 次模型调用，自动分裂和恢复最多调用 15 次/)).toBeVisible()
})

it('total = 10 剩 6 章时切覆盖仍保留选中态并改为「全部 10 章」', async () => {
  authoritativeNextChapter = 5
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={4} onConfirm={vi.fn()} />))
  const tailRadio = page.getByRole('radio', { name: '剩余 6 章（第 5–10 章）' })
  await expect.element(tailRadio).toBeVisible()
  await act(async () => tailRadio.click())
  await expect.element(tailRadio).toBeChecked()

  await act(async () => page.getByRole('button', { name: '覆盖' }).click())
  const allRadio = page.getByRole('radio', { name: '全部 10 章' })
  await expect.element(allRadio).toBeVisible()
  await expect.element(allRadio).toBeChecked()
})

it('total = 160 仅剩末章 1 章时标签用单章形式', async () => {
  authoritativeNextChapter = 160
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 160 } } as never })
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={159} onConfirm={vi.fn()} />))
  await expect.element(page.getByRole('radio', { name: '剩余 1 章（第 160 章）' })).toBeVisible()
})

it('动态范围提示使用 role="status" 与 aria-live="polite"', async () => {
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={vi.fn()} />))
  const hint = document.querySelector('.stage-bp-dialog-hint')
  expect(hint).not.toBeNull()
  expect(hint?.getAttribute('role')).toBe('status')
  expect(hint?.getAttribute('aria-live')).toBe('polite')
})

it('选中剩余快捷项后，异步刷新让剩余超过 10 章时按「接着生成」提交且不复活隐藏选项', async () => {
  authoritativeNextChapter = 155
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 160 } } as never })
  const onConfirm = vi.fn(async () => true)
  const renderDialog = async (isOpen = true) => act(async () => root.render(
    <GenerateBlueprintsDialog isOpen={isOpen} onClose={() => {}} existingCount={154} onConfirm={onConfirm} />,
  ))
  await renderDialog(true)
  const tailRadio = page.getByRole('radio', { name: '剩余 6 章（第 155–160 章）' })
  await expect.element(tailRadio).toBeVisible()
  await act(async () => tailRadio.click())
  await expect.element(tailRadio).toBeChecked()

  authoritativeNextChapter = 150
  await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
  await act(async () => useLocaleStore.setState({ locale: 'zh-CN' }))
  await expect.element(page.getByRole('radio', { name: /剩余 11 章/ })).not.toBeInTheDocument()
  await expect.element(page.getByRole('radio', { name: '接着生成' })).toBeChecked()

  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ mode: 'append', startChapter: 150, count: 5 }))

  authoritativeNextChapter = 155
  await renderDialog(false)
  await renderDialog(true)
  await expect.element(page.getByRole('radio', { name: '剩余 6 章（第 155–160 章）' })).toBeVisible()
  await expect.element(page.getByRole('radio', { name: '接着生成' })).toBeChecked()
})

it('totalChapters 调大隐藏已选快捷项后，界面与提交都按「接着生成」执行', async () => {
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={onConfirm} />))
  const allRadio = page.getByRole('radio', { name: '全部 10 章' })
  await expect.element(allRadio).toBeVisible()
  await act(async () => allRadio.click())
  await expect.element(allRadio).toBeChecked()

  await act(async () => useProjectStore.setState({
    currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 20 } } as never,
  }))
  await expect.element(page.getByRole('radio', { name: '全部 20 章' })).not.toBeInTheDocument()
  await expect.element(page.getByRole('radio', { name: '接着生成' })).toBeChecked()

  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ mode: 'full', startChapter: 1, count: 5 }))
})

it.each([
  ['total=10 appendStart=5 range 12–15', 10, 5, '12', '15'],
  ['total=20 appendStart=5 range 1–3', 20, 5, '1', '3'],
  ['total=20 appendStart=5 range 18–25', 20, 5, '18', '25'],
  ['total=20 appendStart=5 range 1.5–3.5', 20, 5, '1.5', '3.5'],
])('自定义范围越界/已排/小数端点不显示调用估算：%s', async (_name, totalChapters, next, from, to) => {
  authoritativeNextChapter = next
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters } } as never })
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={vi.fn()} />))
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()
  await act(async () => page.getByRole('spinbutton', { name: '蓝图起始章' }).fill(from))
  await act(async () => page.getByRole('spinbutton', { name: '蓝图结束章' }).fill(to))
  expect(document.body.textContent).not.toContain('预计至少')
})

it('小数超限 frontN=11.5 与 range 1–12.5 提示口径与提交一致', async () => {
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 20 } } as never })
  const onConfirm = vi.fn(async () => true)
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={0} onConfirm={onConfirm} />))
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()

  await act(async () => page.getByRole('spinbutton', { name: '本次蓝图章数' }).fill('11.5'))
  await expect.element(page.getByRole('status')).toHaveTextContent(LIMIT_MESSAGE)
  expect(document.body.textContent).not.toContain('预计至少')
  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await expect.element(page.getByRole('alert')).toHaveTextContent(LIMIT_MESSAGE)
  expect(onConfirm).not.toHaveBeenCalled()

  await act(async () => page.getByRole('spinbutton', { name: '蓝图起始章' }).fill('1'))
  await act(async () => page.getByRole('spinbutton', { name: '蓝图结束章' }).fill('12.5'))
  await expect.element(page.getByRole('status')).toHaveTextContent(LIMIT_MESSAGE)
  expect(document.body.textContent).not.toContain('预计至少')
  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await expect.element(page.getByRole('alert')).toHaveTextContent(LIMIT_MESSAGE)
  expect(onConfirm).not.toHaveBeenCalled()
})

it('自定义范围且已排到末章时，引导先切回「接着生成」再切换「覆盖」', async () => {
  authoritativeNextChapter = 11
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={10} onConfirm={vi.fn()} />))
  await expect.element(page.getByRole('button', { name: '开始生成' })).toBeEnabled()

  await act(async () => page.getByRole('spinbutton', { name: '蓝图起始章' }).fill('3'))
  await expect.element(page.getByRole('button', { name: '覆盖' })).not.toBeInTheDocument()
  await expect.element(page.getByRole('status')).toHaveTextContent('已排到最后一章。要重生成请先选「接着生成」，再切换为「覆盖」；要加章请先到「设定」调大总章数。')

  await act(async () => page.getByRole('radio', { name: '接着生成' }).click())
  await act(async () => page.getByRole('button', { name: '覆盖' }).click())
  await act(async () => page.getByRole('spinbutton', { name: '蓝图起始章' }).fill('3'))
  await expect.element(page.getByRole('status')).toHaveTextContent('已排到最后一章。要重生成请先选「接着生成」，当前已为「覆盖」；要加章请先到「设定」调大总章数。')
})

it.each([
  ['ja-JP', 160, '残り1章（第160章）'],
  ['ja-JP', 155, '残り6章（第155–160章）'],
  ['en-US', 160, 'Remaining 1 chapter (chapter 160)'],
  ['en-US', 155, 'Remaining 6 chapters (chapters 155–160)'],
] as const)('%s 剩余章节标签单复数：%s -> %s', async (locale, next, expected) => {
  authoritativeNextChapter = next
  useLocaleStore.setState({ interfaceLocale: locale, locale: 'en-US' })
  useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, totalChapters: 160 } } as never })
  await act(async () => root.render(<GenerateBlueprintsDialog isOpen onClose={() => {}} existingCount={next - 1} onConfirm={vi.fn()} />))
  await expect.element(page.getByRole('radio', { name: expected })).toBeVisible()
  if (locale === 'ja-JP') {
    await expect.element(page.getByRole('status')).toHaveTextContent('1つのまとまりは最大5章です。')
  }
})

it('取消覆盖二次确认后重新打开时保留「全部 10 章」选中态并按 full 提交', async () => {
  authoritativeNextChapter = 1
  blueprintChapterNumbers = [1, 2, 3, 4]
  let calls = 0
  const renderDialog = async (isOpen: boolean) => act(async () => root.render(
    <GenerateBlueprintsDialog isOpen={isOpen} onClose={() => void renderDialog(false)} existingCount={4} onConfirm={onConfirm} />,
  ))
  const onConfirm = vi.fn(async () => {
    calls += 1
    await renderDialog(false)
    if (calls === 1) {
      await renderDialog(true)
      return false
    }
    return true
  })

  await renderDialog(true)
  await act(async () => page.getByRole('button', { name: '覆盖' }).click())
  const allRadio = page.getByRole('radio', { name: '全部 10 章' })
  await expect.element(allRadio).toBeVisible()
  await act(async () => allRadio.click())
  await expect.element(allRadio).toBeChecked()

  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
  await expect.element(allRadio).toBeChecked()

  await act(async () => page.getByRole('button', { name: '开始生成' }).click())
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2))
  expect(onConfirm).toHaveBeenNthCalledWith(2, expect.objectContaining({ mode: 'full', startChapter: 1, count: 10 }))
})
