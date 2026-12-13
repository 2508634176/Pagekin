import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'

import { fileHashes, sandboxProblems } from '../smoke-linux-deb.mjs'

const main = { pid: 1, args: ['/usr/bin/ai-novel-writer'], seccomp: 0 }
const renderer = { pid: 2, args: ['/opt/书童/ai-novel-writer', '--type=renderer'], seccomp: 2 }

describe('安装后的沙箱检查', () => {
  it('渲染进程在沙箱里时没有问题', () => {
    expect(sandboxProblems([main, renderer])).toEqual([])
  })

  it.each([
    ['没有渲染进程', [main]],
    ['渲染进程没有 seccomp 过滤', [main, { ...renderer, seccomp: 0 }]],
    ['主进程带了 --no-sandbox', [{ ...main, args: [...main.args, '--no-sandbox'] }, renderer]],
    ['关掉了命名空间沙箱', [main, { ...renderer, args: [...renderer.args, '--disable-namespace-sandbox'] }]],
  ])('%s时报出问题', (_name, processes) => {
    expect(sandboxProblems(processes)).toHaveLength(1)
  })
})

describe('卸载前后的用户文件比对', () => {
  it('内容改动、少一个或多一个文件都会让结果不同', () => {
    const root = mkdtempSync(join(tmpdir(), 'linux-deb-smoke-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(join(root, '灯塔'))
    const chapter = join(root, '灯塔', '第1章.md')
    writeFileSync(chapter, '潮水刚退。')
    const before = fileHashes([root])
    expect(fileHashes([root])).toEqual(before)

    writeFileSync(chapter, '潮水刚涨。')
    expect(fileHashes([root])).not.toEqual(before)
    writeFileSync(chapter, '潮水刚退。')
    writeFileSync(join(root, '多出来.txt'), '')
    expect(fileHashes([root])).not.toEqual(before)
    rmSync(join(root, '多出来.txt'))
    rmSync(chapter)
    expect(fileHashes([root])).not.toEqual(before)
  })
})
