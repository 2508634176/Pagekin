import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { exportNovel, type ExportFormat } from '../../services/export-service'
import { ipc } from '../../services/ipc-client'
import type { ProjectSessionContext } from '../ipc-channels'
import { stripLeadingDuplicateChapterHeading } from '../manuscript-heading-dedup'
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

describe('stripLeadingDuplicateChapterHeading 边界矩阵', () => {
  it.each([
    ['中文数字与空行', 1, '陈阿婆的渡票', '第一章 陈阿婆的渡票\n\n\n正文。', '正文。'],
    ['全角空格与全角冒号', 2, '纸扎铺的封套', '\n\n　　第二章：纸扎铺的封套\n\n　　段落。', '　　段落。'],
    ['全角数字与破折号', 5, '灯影里的第七夜', '第５章——灯影里的第七夜\r\n\r\n正文。', '正文。'],
    ['大中文数字', 108, '渡口', '第一百零八章 渡口\n\n正文。', '正文。'],
    ['零简写〇与两', 202, '归帆', '第两百〇二章 归帆\n\n正文。', '正文。'],
    ['一万以上中文数字', 12005, '尾声', '第一万二千零五章：尾声\n\n正文。', '正文。'],
    ['一千零十省略一与一万零十对称', 1010, '尾声', '第一千零十章 尾声\n\n正文。', '正文。'],
    ['一万零十省略一', 10010, '尾声', '第一万零十章 尾声\n\n正文。', '正文。'],
    ['ATX 标题与末尾井号', 1, 'C#', '## 第1章 C# ##\n\n正文。', '正文。'],
    ['仅独立本章章号', 3, '', '  ### 第三章：\n\n正文。', '正文。'],
    ['仅独立本章章号加双破折号', 1, '', '第一章——\n\n正文。', '正文。'],
    ['有章名但首行仅独立本章章号', 3, '雾钟', '第3章\n\n正文。', '正文。'],
    ['章名本身为章号时剥离独立章号', 3, '第3章', '第三章\n\n正文。', '正文。'],
    ['英文阿拉伯数字', 1, 'Departure', 'Chapter 1 Departure\n\nBody.', 'Body.'],
    ['英文单词与连字符', 42, 'The Answer', 'Chapter Forty-Two — The Answer\n\nBody.', 'Body.'],
    ['英文百位数与 and', 105, 'Harbor', 'Chapter One Hundred and Five: Harbor\n\nBody.', 'Body.'],
    ['英文十一词上限内最大合法数字', 999999, 'Finale', 'Chapter Nine Hundred and Ninety-Nine Thousand Nine Hundred and Ninety-Nine: Finale\n\nBody.', 'Body.'],
    ['英文罗马数字', 49, 'Crossing', '# CHAPTER XLIX - Crossing\n\n\nBody.', 'Body.'],
    ['英文标题以数词开头不吞标题', 1, 'Hundred Years', 'Chapter One Hundred Years\n\nBody.', 'Body.'],
    ['英文错章号精确匹配非空章名', 6, 'Night Ferry', 'Chapter 7: Night Ferry\n\nBody.', 'Body.'],
    ['中文错章号精确匹配非空章名', 6, '第一百零八号', '第七章 第一百零八号\n\n正文。', '正文。'],
    ['标题本身为破折号时不被分隔符吞掉', 3, '——', '第4章 ——\n\n正文。', '正文。'],
    ['首行仅有重复章头无正文时返回空串', 1, '起航', '第一章 起航\r\n\r\n', ''],
  ])('剥离：%s', (_name, chapterNumber, chapterTitle, content, expected) => {
    expect(stripLeadingDuplicateChapterHeading({ chapterNumber, chapterTitle, content })).toBe(expected)
  })

  it.each([
    ['错章号标题后接正文文字', 4, '归来', '第七章 归来的人已经不在了。\n\n正文。'],
    ['错章号标题后接句号', 4, '归来', '第七章 归来。\n\n正文。'],
    ['错章号标题与章号间用了非允许符号', 4, '归来', '第七章，归来\n\n正文。'],
    ['错章号且无标题时绝不剥离', 1, '', '第二章\n\n正文。'],
    ['错章号独立双破折号不误删', 1, '', '第二章——\n\n正文。'],
    ['错章号且章名就是本章章号时绝不剥离', 3, '第3章', '第四章 第3章\n\n正文。'],
    ['无标题章首句「第一章结束。」', 1, '', '第一章结束。\n\n正文。'],
    ['本章章号后接句号', 1, '', '第一章。\n\n正文。'],
    ['非法中文数字「第万章」', 3, '雾钟', '第万章 雾钟\n\n正文。'],
    ['非零位百后直接接十不合法', 110, '尾声', '第一百十章 尾声\n\n正文。'],
    ['全井号 ATX 标题行不剥离为空', 1, '', '## ##\n\n正文。'],
    ['非章头 Markdown 小节标题', 1, '雾钟', '# 场景一\n\n正文。'],
    ['普通正文首行恰与章名相同但无章号前缀', 1, '归来', '归来\n\n正文。'],
    ['英文伪罗马数字 Chapter civil', 3, 'Harbor', 'Chapter civil Harbor\n\nBody.'],
    ['英文错章号后接正文', 6, 'Return', 'Chapter 7: Return of the tide.\n\nBody.'],
    ['无重复章头时保留原有前导空行', 1, '起航', '\n\n风从海上来。'],
  ])('保留不误删：%s', (_name, chapterNumber, chapterTitle, content) => {
    expect(stripLeadingDuplicateChapterHeading({ chapterNumber, chapterTitle, content })).toBe(content)
  })

  it('长空白与重复英文数词首行在线性时间内安全返回且不误删', async () => {
    const longAtx = `# a${' '.repeat(50_000)}b\n\n正文。`
    const longAtxTrailingHash = `# a${' '.repeat(50_000)}b#\n\n正文。`
    const longStandalone = `第一章${' '.repeat(50_000)}x\n\n正文。`
    const longEnglishWords = `Chapter ${'one '.repeat(20_000)}x\n\nBody.`

    expect(stripLeadingDuplicateChapterHeading({
      chapterNumber: 1,
      chapterTitle: '归来',
      content: longAtx,
    })).toBe(longAtx)
    expect(stripLeadingDuplicateChapterHeading({
      chapterNumber: 1,
      chapterTitle: '归来',
      content: longAtxTrailingHash,
    })).toBe(longAtxTrailingHash)
    expect(stripLeadingDuplicateChapterHeading({
      chapterNumber: 1,
      chapterTitle: '归来',
      content: longStandalone,
    })).toBe(longStandalone)
    expect(stripLeadingDuplicateChapterHeading({
      chapterNumber: 1,
      chapterTitle: 'Return',
      content: longEnglishWords,
    })).toBe(longEnglishWords)
    await new Promise<void>(resolve => setTimeout(resolve, 0))
  })
})
