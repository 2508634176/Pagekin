import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  invokeWithProjectSession,
  syncTabContent,
  markTabSaved,
  settleMergedRevision,
  startWorkflow,
  editorTabs,
  workflowHistory,
  interfaceLocale,
} = vi.hoisted(() => ({
  interfaceLocale: { current: 'zh-CN' as 'zh-CN' | 'en-US' },
  invokeWithProjectSession: vi.fn(),
  syncTabContent: vi.fn(),
  markTabSaved: vi.fn(),
  settleMergedRevision: vi.fn(),
  startWorkflow: vi.fn(),
  workflowHistory: [] as Array<{ id: string; status: string }>,
  editorTabs: [] as Array<{
    id: string
    filePath: string
    projectKey: string
    content: string
    contentRevision: number
    dirty: boolean
  }>,
}))

vi.mock('../../services/ipc-client', () => ({
  ipc: { invokeWithProjectSession },
}))

vi.mock('../project-store', () => ({
  useProjectStore: {
    getState: () => ({
      currentProject: {
        id: 'project-a',
        name: '隔离测试项目',
        path: 'C:\\novels\\project-a',
        sessionLease: 'lease-a',
      },
    }),
  },
}))

vi.mock('../editor-store', () => ({
  useEditorStore: {
    getState: () => ({
      tabs: editorTabs,
      syncTabContent,
      markTabSaved,
      settleMergedRevision,
    }),
  },
}))

vi.mock('../workflow-store', () => ({
  useWorkflowStore: { getState: () => ({ startWorkflow, history: workflowHistory, getResourceConflict: () => null }) },
  workflowResourceKey: (...parts: unknown[]) => parts.join(':'),
}))

vi.mock('../locale-store', () => ({
  useLocaleStore: { getState: () => ({ locale: interfaceLocale.current, text: (zh: string, en: string) => interfaceLocale.current === 'en-US' ? en : zh }) },
  currentInterfaceLocale: () => interfaceLocale.current,
}))

import { useDraftStore } from '../draft-store'
import { failureText } from '../../i18n/app-errors'
import { note } from '../../shared/failure'
import { shown } from '../../i18n/__tests__/shown-locale'

const projectPath = 'C:\\novels\\project-a'
const projectSession = {
  projectId: 'project-a',
  leaseId: 'lease-a',
  projectPath,
}

describe('draft-store merged revision persistence', () => {
  beforeEach(() => {
    workflowHistory.length = 0
    invokeWithProjectSession.mockReset()
    syncTabContent.mockReset()
    markTabSaved.mockReset()
    settleMergedRevision.mockReset()
    startWorkflow.mockReset()
    editorTabs.splice(0)
    startWorkflow.mockResolvedValue('recheck')

    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:draft-list') {
        return [{
          id: 11,
          chapterNumber: 1,
          version: 1,
          status: 'draft',
          wordCount: 0,
          source: 'write',
          createdAt: '2026-08-22T00:00:00.000Z',
        }]
      }
      if (channel === 'db:revision-merge') {
        return {
          success: true,
          receipt: {
            revisionId: 1,
            targetDraftId: 11,
            status: 'revised',
            wordCount: 9,
            idempotent: false,
          },
        }
      }
      return { success: true }
    })

    useDraftStore.setState({
      draftsByChapter: {},
      loading: false,
      dataProjectKey: null,
      dataProjectSession: null,
      loadingProjectKey: null,
      loadingProjectSession: null,
    })
  })

  it('marks the direct revision URI as merged after its target draft is updated', async () => {
    const result = await useDraftStore.getState().applyMergedRevision(
      1,
      'ai-novel://draft/11',
      'ai-novel://revision/1',
      '已人工合并的修订稿',
      '原稿',
      projectPath,
      projectSession,
    )

    expect(result).toMatchObject({ success: true, receipt: { revisionId: 1, targetDraftId: 11 } })
    expect(invokeWithProjectSession).toHaveBeenCalledWith(
      projectSession,
      'db:revision-merge',
      {
        revisionId: 1,
        targetDraftId: 11,
        expectedDraftContent: '原稿',
        mergedContent: '已人工合并的修订稿',
        wordCount: 9,
      },
      projectPath,
    )
    expect(invokeWithProjectSession).not.toHaveBeenCalledWith(
      projectSession,
      'db:draft-update-content',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      projectPath,
    )
  })

  it('keeps the main-process code readable when the merge is rejected (#474)', async () => {
    invokeWithProjectSession.mockRejectedValueOnce(
      new Error("Error invoking remote method 'db:revision-merge': Error: REVISION_TARGET_CHANGED"),
    )
    const result = await useDraftStore.getState().applyMergedRevision(
      1, 'ai-novel://draft/11', 'ai-novel://revision/1', '合并稿', '原稿', projectPath, projectSession,
    )

    expect(result.success).toBe(false)
    expect(failureText(shown('en-US'), result.failure)).toBe('The text or status of this draft changed. Reopen the revision comparison, then merge again.')
    expect(failureText(shown('zh-CN'), result.failure)).toBe('这一稿的正文或状态已经变化。请重新打开修订对比后再合并。')
  })

  it('英文界面合并修订失败时显示原因', async () => {
    interfaceLocale.current = 'en-US'
    try {
      invokeWithProjectSession.mockResolvedValueOnce({ success: false, failure: { code: 'REVISION_NOT_PENDING' } })
      const result = await useDraftStore.getState().applyMergedRevision(
        1, 'ai-novel://draft/11', 'ai-novel://revision/1', '合并稿', '原稿', projectPath, projectSession,
      )

      expect(result.success).toBe(false)
      const shownText = (locale: 'en-US' | 'zh-CN') => failureText(shown(locale), { note: note('合并失败', 'Could not merge the revision.', '改訂稿を統合できませんでした。'), because: result.failure })
      expect(shownText('en-US')).not.toBe('Could not merge the revision.')
      expect(shownText('en-US')).toContain(failureText(shown('en-US'), { code: 'REVISION_NOT_PENDING' }))
      expect(shownText('zh-CN')).toContain(failureText(shown('zh-CN'), { code: 'REVISION_NOT_PENDING' }))
    } finally {
      interfaceLocale.current = 'zh-CN'
    }
  })

  it('说不出原因的合并失败，中文提示里只有一个「失败」（#944）', async () => {
    invokeWithProjectSession.mockResolvedValueOnce({ success: false })
    const result = await useDraftStore.getState().applyMergedRevision(
      1, 'ai-novel://draft/11', 'ai-novel://revision/1', '合并稿', '原稿', projectPath, projectSession,
    )

    const shownText = failureText(shown('zh-CN'), { note: note('合并失败', 'Could not merge the revision.', '改訂稿を統合できませんでした。'), because: result.failure })
    expect(shownText).toBe('合并失败：没能提交合并后的修订稿，请再试一次。')
    expect(shownText.match(/失败/gu)).toHaveLength(1)
  })

  it('freezes the editor snapshot before awaiting the merge receipt', async () => {
    let releaseMerge!: () => void
    const mergePending = new Promise<void>(resolve => { releaseMerge = resolve })
    editorTabs.push({
      id: 'draft-11',
      filePath: 'ai-novel://draft/11',
      projectKey: projectPath,
      content: '原稿',
      contentRevision: 3,
      dirty: false,
    })
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:revision-merge') {
        await mergePending
        return { success: true, receipt: { idempotent: false } }
      }
      if (channel === 'db:draft-list') return []
      return { success: true }
    })

    const merging = useDraftStore.getState().applyMergedRevision(
      1,
      'ai-novel://draft/11',
      'ai-novel://revision/1',
      '合并正文',
      '原稿',
      projectPath,
      projectSession,
    )
    editorTabs[0].content = '提交等待期间继续输入 C'
    editorTabs[0].contentRevision = 4
    editorTabs[0].dirty = true
    releaseMerge()

    await expect(merging).resolves.toMatchObject({ success: true, receipt: { idempotent: false } })
    expect(settleMergedRevision).toHaveBeenCalledWith(
      'draft-11',
      { content: '原稿', contentRevision: 3 },
      '合并正文',
    )
  })

  it.each(['required', 'not-required'] as const)('合并属于一条审修循环就在合并提交之后发起一次复查，不看旧复验要不要做（%s）', async disposition => {
    startWorkflow.mockImplementation(async definition => {
      definition.onStarted()
      return new Promise<string>(() => {})
    })
    editorTabs.push({ id: 'draft-11', filePath: 'ai-novel://draft/11', projectKey: projectPath,
      content: '原稿', contentRevision: 2, dirty: false })
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:revision-merge') return { success: true, receipt: { revisionId: 1, targetDraftId: 11,
        status: 'revised', wordCount: 4, idempotent: false, chapterNumber: 1, version: 1,
        reviewCycle: { cycleId: 'cycle-1', mergedHash: 'a'.repeat(64), disposition } } }
      if (channel === 'db:draft-list') return []
      return { success: true }
    })
    const result = await useDraftStore.getState().applyMergedRevision(1,
      'ai-novel://draft/11', 'ai-novel://revision/1', '合并正文', '原稿', projectPath, projectSession)
    expect(result.failure).toBeUndefined()
    expect(result.postCommitError).toBeUndefined()
    expect(startWorkflow).toHaveBeenCalledTimes(1)
    const mergeOrder = invokeWithProjectSession.mock.invocationCallOrder[invokeWithProjectSession.mock.calls.findIndex(call => call[1] === 'db:revision-merge')]!
    expect(startWorkflow.mock.invocationCallOrder[0]).toBeGreaterThan(mergeOrder)
    expect(startWorkflow.mock.calls[0]?.[0]).toMatchObject({ projectPath, title: '第 1 章 · 复查', followUpCycleId: 'cycle-1', steps: [{ name: { key: 'chapter.review' } }] })
    expect(startWorkflow.mock.calls[0]?.[1]).toBe(false)
  })

  it('同一次合并重复提交（库里认作幂等）：已经发起过复查就不再发第二次', async () => {
    startWorkflow.mockImplementation(async definition => {
      definition.onStarted()
      return new Promise<string>(() => {})
    })
    const receipt = (idempotent: boolean) => ({ success: true, receipt: { revisionId: 1, targetDraftId: 11,
      status: 'revised', wordCount: 4, idempotent, chapterNumber: 1, version: 1,
      reviewCycle: { cycleId: 'cycle-1', mergedHash: 'a'.repeat(64), disposition: 'required' } } })
    let again = false
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:revision-merge') return receipt(again)
      if (channel === 'db:draft-list') return []
      return { success: true }
    })
    const merge = () => useDraftStore.getState().applyMergedRevision(1,
      'ai-novel://draft/11', 'ai-novel://revision/1', '合并正文', '原稿', projectPath, projectSession)
    expect((await merge()).postCommitError).toBeUndefined()
    again = true
    expect((await merge()).postCommitError).toBeUndefined()
    expect(startWorkflow).toHaveBeenCalledTimes(1)
  })

  it('重启后内存记录已清空、重放已提交的幂等合并：不重复自动发起复查', async () => {
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:revision-merge') return { success: true, receipt: { revisionId: 1, targetDraftId: 11,
        status: 'revised', wordCount: 4, idempotent: true, chapterNumber: 1, version: 1,
        reviewCycle: { cycleId: 'cycle-1', mergedHash: 'a'.repeat(64), disposition: 'required' } } }
      if (channel === 'db:draft-list') return []
      return { success: true }
    })
    const result = await useDraftStore.getState().applyMergedRevision(1,
      'ai-novel://draft/11', 'ai-novel://revision/1', '合并正文', '原稿', projectPath, projectSession)
    expect(result.postCommitError).toBeUndefined()
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('复查已经开跑、后来才失败：不往外抛，也不留未处理的拒绝', async () => {
    let finish: (id: string) => void = () => {}
    startWorkflow.mockImplementation(async definition => {
      definition.onStarted()
      return new Promise<string>(resolve => { finish = resolve })
    })
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
        if (channel === 'db:revision-merge') return { success: true, receipt: { revisionId: 1, targetDraftId: 11,
          status: 'revised', wordCount: 4, idempotent: false, chapterNumber: 1, version: 1,
          reviewCycle: { cycleId: 'cycle-1', mergedHash: 'a'.repeat(64), disposition: 'required' } } }
        if (channel === 'db:draft-list') return []
        return { success: true }
      })
      const result = await useDraftStore.getState().applyMergedRevision(1,
        'ai-novel://draft/11', 'ai-novel://revision/1', '合并正文', '原稿', projectPath, projectSession)
      expect(result.postCommitError).toBeUndefined()
      const runId = 'follow-up-run'
      workflowHistory.push({ id: runId, status: 'failed', followUpCycleId: 'cycle-1' })
      finish(runId)
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      workflowHistory.length = 0
    }
  })

  it('合并没有改动正文：不发起复查，记下这次没有改动', async () => {
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:revision-merge') return { success: true, receipt: { revisionId: 1, targetDraftId: 11,
        status: 'revised', wordCount: 2, idempotent: false, chapterNumber: 1, version: 1,
        reviewCycle: { cycleId: 'cycle-2', mergedHash: 'a'.repeat(64), disposition: 'not-required' } } }
      if (channel === 'db:draft-list') return []
      return { success: true }
    })
    const result = await useDraftStore.getState().applyMergedRevision(1,
      'ai-novel://draft/11', 'ai-novel://revision/1', '原稿', '原稿', projectPath, projectSession)
    expect(result).toMatchObject({ success: true })
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('原稿带末尾空行且合并结果全选原稿（仅差末尾空行）：按无实质改动不发起复查', async () => {
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:revision-merge') return { success: true, receipt: { revisionId: 1, targetDraftId: 11,
        status: 'revised', wordCount: 6, idempotent: false, chapterNumber: 1, version: 1,
        reviewCycle: { cycleId: 'cycle-2', mergedHash: 'a'.repeat(64), disposition: 'required' } } }
      if (channel === 'db:draft-list') return []
      return { success: true }
    })
    const result = await useDraftStore.getState().applyMergedRevision(1,
      'ai-novel://draft/11', 'ai-novel://revision/1', '第一段。\n\n第二段。', '第一段。\n\n第二段。\n\n', projectPath, projectSession)
    expect(result).toMatchObject({ success: true })
    expect(result.postCommitError).toBeUndefined()
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it.each(['reject', 'failed-history'] as const)('合并后复查没启动（%s）：说合并已保存，不说合并失败 without claiming the durable merge failed', async failure => {
    editorTabs.push({ id: 'draft-11', filePath: 'ai-novel://draft/11', projectKey: projectPath,
      content: '原稿', contentRevision: 2, dirty: false })
    invokeWithProjectSession.mockImplementation(async (_session: unknown, channel: string) => {
      if (channel === 'db:revision-merge') return { success: true, receipt: { revisionId: 1, targetDraftId: 11,
        status: 'revised', wordCount: 4, idempotent: false, chapterNumber: 1, version: 1,
        reviewCycle: { cycleId: 'cycle-1', mergedHash: 'a'.repeat(64), disposition: 'required' } } }
      if (channel === 'db:draft-list') return []
      return { success: true }
    })
    if (failure === 'reject') startWorkflow.mockRejectedValue(new Error('synthetic recheck launch failure'))
    else workflowHistory.push({ id: 'recheck', status: 'failed' })

    await expect(useDraftStore.getState().applyMergedRevision(1,
      'ai-novel://draft/11', 'ai-novel://revision/1', '合并正文', '原稿', projectPath, projectSession))
      .resolves.toMatchObject({ success: true, receipt: { reviewCycle: { cycleId: 'cycle-1' } },
        postCommitError: expect.any(String) })
  })
})
