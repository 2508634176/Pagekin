import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { fileHelperGuideUrl } from '../../src/shared/file-helper'
import { markdownAnchors } from '../../test/helpers/markdown-anchors'

describe('文件助手提示页的安装指南链接', () => {
  it.each([
    ['win32', 'zh-CN', 'install.zh.md'],
    ['win32', 'en-US', 'install.en.md'],
    ['win32', 'ja-JP', 'install.en.md'],
    ['darwin', 'zh-CN', 'install.zh.md'],
    ['darwin', 'en-US', 'install.en.md'],
    ['darwin', 'ja-JP', 'install.en.md'],
  ] as const)('%s、%s 指到 %s 里真实存在的一节', (platform, locale, file) => {
    const url = new URL(fileHelperGuideUrl(platform, locale))
    expect(url.pathname).toBe(`/EthanYoQ/Pagekin/blob/master/docs/guide/${file}`)
    expect(markdownAnchors(readFileSync(`docs/guide/${file}`, 'utf8'))).toContain(decodeURIComponent(url.hash.slice(1)))
  })
})
