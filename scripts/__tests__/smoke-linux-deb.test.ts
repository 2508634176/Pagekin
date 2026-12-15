import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { assertNothingLeft, fileHashes, sandboxProblems, useThenClose } from '../smoke-linux-deb.mjs'

const apparmor = 'ai-novel-writer (unconfined)'
const main = { pid: 1, args: ['/usr/bin/ai-novel-writer'], seccomp: 0, apparmor }
const renderer = { pid: 2, args: ['/opt/书童/ai-novel-writer', '--type=renderer'], seccomp: 2, apparmor }

describe('安装后的沙箱检查', () => {
  it('渲染进程在沙箱里时没有问题', () => {
    expect(sandboxProblems([main, renderer])).toEqual([])
  })

  it.each([
    ['没有渲染进程', [main]],
    ['没有主进程', [renderer]],
    ['渲染进程没有 seccomp 过滤', [main, { ...renderer, seccomp: 0 }]],
    ['AppArmor 配置没有套用到主进程', [{ ...main, apparmor: 'unconfined' }, renderer]],
    ['主进程带了 --no-sandbox', [{ ...main, args: [...main.args, '--no-sandbox'] }, renderer]],
    ['关掉了命名空间沙箱', [main, { ...renderer, args: [...renderer.args, '--disable-namespace-sandbox'] }]],
  ])('%s时报出问题', (_name, processes) => {
    expect(sandboxProblems(processes)).toHaveLength(1)
  })
})

it('不在云端构建里就拒绝运行，什么都不装', () => {
  const env = { ...process.env }
  delete env.GITHUB_ACTIONS
  const result = spawnSync(process.execPath, [resolve('scripts/smoke-linux-deb.mjs'), '--deb', 'a.deb'], { env, encoding: 'utf8' })
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('只能在 GitHub Actions 里运行')
})

describe('用完后关闭应用', () => {
  const runningApp = (close: () => Promise<void>) => {
    const kill = vi.fn()
    return { app: { close, process: () => ({ kill }) }, kill }
  }
  const neverCloses = () => new Promise<void>(() => {})

  it('正常关闭时交回结果，不强行结束', async () => {
    const { app, kill } = runningApp(async () => {})
    await expect(useThenClose(app, async () => '写好了', 50)).resolves.toBe('写好了')
    expect(kill).not.toHaveBeenCalled()
  })

  it('一直关不掉时强行结束，并报出来', async () => {
    const { app, kill } = runningApp(neverCloses)
    await expect(useThenClose(app, async () => '写好了', 50)).rejects.toThrow('没有关闭')
    expect(kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('关闭时抛错也强行结束，报的是关闭的错误', async () => {
    const { app, kill } = runningApp(async () => { throw new Error('连接已断开') })
    await expect(useThenClose(app, async () => '写好了', 50)).rejects.toThrow('连接已断开')
    expect(kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('生成失败又关不掉时，报的仍是生成失败', async () => {
    const { app, kill } = runningApp(neverCloses)
    await expect(useThenClose(app, async () => { throw new Error('生成超时') }, 50)).rejects.toThrow('生成超时')
    expect(kill).toHaveBeenCalledWith('SIGKILL')
  })
})

it('卸载后有东西留下就报出路径，目标已经不在的链接也算', () => {
  const root = mkdtempSync(join(tmpdir(), 'linux-deb-smoke-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const target = join(root, 'target')
  const link = join(root, 'link')
  mkdirSync(target)
  symlinkSync(target, link, 'junction')
  rmSync(target, { recursive: true })

  expect(() => assertNothingLeft([target, link])).toThrow(link)
  expect(() => assertNothingLeft([target])).not.toThrow()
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
