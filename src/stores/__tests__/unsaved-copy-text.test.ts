import { describe, expect, it } from 'vitest'

import { ledgerCopyText } from '../unsaved-copy-text'

const copyOf = (role: string, pick: (labels: string[]) => string) => ledgerCopyText(
  { key: 'chapter-card-editor', entry: { blueprints: [{ chapterNumber: 2, role }], dirtyChapterNumbers: [2] } } as never,
  (...labels: string[]) => pick(labels),
)

describe('蓝图副本里的章节定位', () => {
  it.each([
    ['中文', 0, '第 2 章\n章节定位：高潮'],
    ['英文', 1, 'Climax'],
    ['日文', 2, 'クライマックス'],
  ] as const)('%s界面用界面语言写', (_name, index, expected) => {
    expect(copyOf('高潮', labels => labels[index])).toContain(expected)
  })

  it('作者自己写的定位照原文', () => {
    expect(copyOf('间章', labels => labels[1])).toContain('间章')
  })
})
