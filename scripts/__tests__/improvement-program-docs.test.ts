import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { USAGE_STATS_ENDPOINT } from '../../electron/services/usage-stats/setup'
import { repoSourceFiles } from '../../test/helpers/repo-source-files'

const DOCS = ['README.md', 'README_en.md', 'README_ja.md', ...repoSourceFiles('docs/guide')]
const INTERFACE = repoSourceFiles('src').filter(file => /\.tsx?$/.test(file) && !file.includes('/__tests__/'))
const read = (file: string) => readFileSync(file, 'utf8')

const anchors = (file: string) => [...read(file).matchAll(/^#{2,6} (.+)$/gmu)]
  .map(([, heading]) => heading!.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/gu, '-'))

describe('软件改进计划的公开说明', () => {
  it('界面和用户文档不写接收地址', () => {
    const { host } = new URL(USAGE_STATS_ENDPOINT)
    expect([...DOCS, ...INTERFACE, 'scripts/append-linux-release.mjs'].filter(file => read(file).includes(host))).toEqual([])
  })

  it.each([
    ['faq.zh.md', '参与软件改进计划会发送什么', ['docs/guide/faq.zh.md', 'docs/guide/features.zh.md', 'README.md', 'scripts/append-linux-release.mjs']],
    ['faq.en.md', 'what-does-the-software-improvement-program-send', ['docs/guide/faq.en.md', 'docs/guide/features.en.md', 'README_en.md', 'README_ja.md', 'scripts/append-linux-release.mjs']],
  ])('%s 有完整清单，各处链接都指到它', (faq, anchor, sources) => {
    expect(anchors(`docs/guide/${faq}`)).toContain(anchor)
    expect(sources.filter(file => !read(file).includes(`#${anchor})`))).toEqual([])
  })
})
