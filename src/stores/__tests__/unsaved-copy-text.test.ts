import { describe, expect, it } from 'vitest'

import { selectCopy, type InterfaceLocale } from '../../i18n/core'
import type { UnsavedLedger } from '../../shared/unsaved-edits'
import { ledgerCopyText } from '../unsaved-copy-text'

const copyOf = (role: string, locale: InterfaceLocale) => {
  const entry = { blueprints: [{ chapterNumber: 2, role }], dirtyChapterNumbers: [2] }
  return ledgerCopyText({ key: 'chapter-card-editor', entry } as unknown as UnsavedLedger, (zh, en, ja) => selectCopy(locale, zh, en, ja))
}

describe('蓝图副本里的章节定位', () => {
  it.each([
    ['zh-CN', '第 2 章\n章节定位：高潮'],
    ['en-US', 'Chapter 2\nChapter role: Climax'],
    ['ja-JP', '第2章\n章の役割：クライマックス'],
  ] as const)('%s 界面用界面语言写', (locale, expected) => {
    expect(copyOf('高潮', locale)).toBe(expected)
  })

  it('作者自己写的定位照原文', () => {
    expect(copyOf('间章', 'en-US')).toBe('Chapter 2\nChapter role: 间章')
  })
})
