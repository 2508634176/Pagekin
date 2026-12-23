import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { exportNovel, type ExportFormat } from '../../services/export-service'
import { ipc } from '../../services/ipc-client'
import type { ProjectSessionContext } from '../ipc-channels'
import { setActiveProjectSessionContext } from '../project-session-context'
import type { WritingLanguage } from '../writing-language'
import { useLocaleStore } from '../../stores/locale-store'

vi.mock('../../services/ipc-client', () => ({
  ipc: {
    invoke: vi.fn(),
    invokeWithProjectSession: vi.fn(),
  },
}))

const addLog = vi.fn()

vi.mock('../../stores/workflow-store', () => ({
  useWorkflowStore: {
    getState: vi.fn(() => ({ addLog })),
  },
}))

const projectPath = 'C:/novels/dedup-export'
const projectSession: ProjectSessionContext = {
  projectId: 'project-dedup',
  leaseId: 'lease-dedup',
  projectPath,
}

function makeSnapshot(writingLanguage: WritingLanguage = 'zh-CN') {
  return {
    id: projectSession.projectId,
    sessionLease: projectSession.leaseId,
    path: projectPath,
    name: '渡口笔记',
    novelConfig: {
      genre: '悬疑',
      targetAudience: '大众',
      writingLanguage,
    },
  }
}

function writtenPayload(): string {
  const call = vi.mocked(ipc.invoke).mock.calls.find(([channel]) => channel === 'fs:grant-write-file')
  if (!call || typeof call[3] !== 'string') throw new Error('Expected fs:grant-write-file payload')
  return call[3]
}

function mockSingleChapter(params: {
  chapterNumber: number
  title: string
  content: string
  contentHash?: string
}) {
  const hash = params.contentHash ?? 'b'.repeat(64)
  vi.mocked(ipc.invokeWithProjectSession).mockImplementation((async (_session: ProjectSessionContext, channel: string) => {
    if (channel === 'db:draft-export-snapshot') {
      return [{
        draftId: params.chapterNumber,
        chapterNumber: params.chapterNumber,
        version: 1,
        title: params.title,
        content: params.content,
        finalizationId: `fin-${params.chapterNumber}`,
        contentHash: hash,
      }] as never
    }
    if (channel === 'db:draft-export-authority-current') return true as never
    if (channel === 'db:project-core-get') return { synopsis: '' } as never
    throw new Error(`Unexpected channel: ${channel}`)
  }) as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  setActiveProjectSessionContext(projectSession)
  vi.mocked(ipc.invoke).mockResolvedValue({ success: true } as never)
})

afterEach(() => {
  setActiveProjectSessionContext(null)
})

describe('导出首行重复章头去重（#1401）', () => {
  it.each<ExportFormat>(['split-md', 'merged-md', 'txt'])(
    '%s 导出时剥离正文首行纯文本中文数字重复章头与多余空行，且不改动 authorityReceipt',
    async (format) => {
      const contentHash = 'c'.repeat(64)
      mockSingleChapter({
        chapterNumber: 1,
        title: '药渣坑底有活气',
        content: '\r\n  \r\n　　第一章 药渣坑底有活气\r\n\r\n\r\n　　林晚蹲在灶前扇火。',
        contentHash,
      })

      const result = await exportNovel(
        { format, grantId: 'export-grant' },
        makeSnapshot('zh-CN'),
        projectSession,
      )

      expect(result).toMatchObject({ success: true })
      const output = writtenPayload()
      expect(output).not.toContain('第一章 药渣坑底有活气')
      expect(output).not.toContain('\n\n\n')
      if (format === 'txt') {
        expect(output).toContain('第1章 药渣坑底有活气\n\n　　林晚蹲在灶前扇火。')
      } else {
        expect(output).toContain('# 第1章 药渣坑底有活气\n\n　　林晚蹲在灶前扇火。')
      }
      expect(ipc.invokeWithProjectSession).toHaveBeenCalledWith(
        projectSession,
        'db:draft-export-authority-current',
        [{
          draftId: 1,
          chapterNumber: 1,
          version: 1,
          finalizationId: 'fin-1',
          contentHash,
        }],
        projectPath,
      )
    },
  )

  it('分章 Markdown 导出剥离错章号但精确匹配章名的首行重复章头', async () => {
    mockSingleChapter({
      chapterNumber: 6,
      title: '第一百零八号',
      content: '第七章 第一百零八号\n\n渡船靠岸时天刚蒙蒙亮。',
    })

    const result = await exportNovel(
      { format: 'split-md', grantId: 'export-grant' },
      makeSnapshot('zh-CN'),
      projectSession,
    )

    expect(result).toMatchObject({ success: true })
    expect(writtenPayload()).toBe('# 第6章 第一百零八号\n\n渡船靠岸时天刚蒙蒙亮。')
  })

  it('英文项目导出剥离 Chapter N / 英文序数 / 罗马数字重复章头', async () => {
    mockSingleChapter({
      chapterNumber: 3,
      title: 'Night Ferry',
      content: '  ## Chapter III: Night Ferry ##\n\n\nThe lantern flickered.',
    })

    const result = await exportNovel(
      { format: 'split-md', grantId: 'export-grant' },
      makeSnapshot('en-US'),
      projectSession,
    )

    expect(result).toMatchObject({ success: true })
    expect(writtenPayload()).toBe('# Chapter 3 Night Ferry\n\nThe lantern flickered.')
  })

  it.each([
    {
      name: '错章号后标题继续接正文句不误删',
      chapterNumber: 4,
      title: '归来',
      content: '第七章 归来的人已经不在了。\n\n院子里只剩冷风。',
    },
    {
      name: '错章号后标题接句号不误删',
      chapterNumber: 4,
      title: '归来',
      content: '第七章 归来。\n\n院子里只剩冷风。',
    },
    {
      name: '无标题章首句「第一章结束。」不误删',
      chapterNumber: 1,
      title: '',
      content: '第一章结束。\n\n第二段继续。',
    },
    {
      name: '非章头 Markdown 小节标题不误删',
      chapterNumber: 1,
      title: '雾钟',
      content: '# 场景一\n\n钟声穿过海雾。',
    },
  ])('$name', async ({ chapterNumber, title, content }) => {
    mockSingleChapter({ chapterNumber, title, content })

    const result = await exportNovel(
      { format: 'split-md', grantId: 'export-grant' },
      makeSnapshot('zh-CN'),
      projectSession,
    )

    expect(result).toMatchObject({ success: true })
    const expectedHeading = title ? `# 第${chapterNumber}章 ${title}` : `# 第${chapterNumber}章`
    expect(writtenPayload()).toBe(`${expectedHeading}\n\n${content}`)
  })
})
