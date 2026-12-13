import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const children: FakeChild[] = []
class FakeChild extends EventEmitter {
  readonly stdin = { destroy: vi.fn() }
}
const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))

async function load(platform: NodeJS.Platform) {
  vi.resetModules()
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: platform })
  onTestFinished(() => { Object.defineProperty(process, 'platform', { value: original }) })
  return (await import('../session-end-hold')).holdSessionEnd
}

beforeEach(() => {
  children.length = 0
  spawn.mockReset().mockImplementation(() => {
    const child = new FakeChild()
    children.push(child)
    return child
  })
})

describe('有未保存内容时让系统的注销、关机框提醒作者', () => {
  it('Linux 上登记原因，保存后关掉管道解除', async () => {
    const hold = await load('linux')
    hold('有未保存的修改')
    expect(spawn).toHaveBeenCalledOnce()
    const [command, args] = spawn.mock.calls[0]
    expect(command).toBe('gnome-session-inhibit')
    expect(args).toEqual(['--inhibit', 'logout', '--app-id', 'ai-novel-writer', '--reason', '有未保存的修改', 'cat'])
    expect(children[0].stdin.destroy).not.toHaveBeenCalled()

    hold(null)
    expect(children[0].stdin.destroy).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledOnce()
  })

  it('换了原因文字时只留最新的一条', async () => {
    const hold = await load('linux')
    hold('有未保存的修改')
    hold('Unsaved changes')
    expect(children[0].stdin.destroy).toHaveBeenCalledOnce()
    expect(children[1].stdin.destroy).not.toHaveBeenCalled()
  })

  it('没有这个系统命令时不影响写作', async () => {
    const hold = await load('linux')
    onTestFinished(() => { vi.restoreAllMocks() })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    hold('有未保存的修改')
    expect(() => children[0].emit('error', new Error('spawn gnome-session-inhibit ENOENT'))).not.toThrow()
    expect(() => hold(null)).not.toThrow()
  })

  it('助手没登记成就退出时记一条日志，主动撤回不记', async () => {
    const hold = await load('linux')
    onTestFinished(() => { vi.restoreAllMocks() })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    hold('有未保存的修改')
    hold(null)
    children[0].emit('exit', 0)
    expect(warn).not.toHaveBeenCalled()

    hold('有未保存的修改')
    children[1].emit('exit', 1)
    expect(warn).toHaveBeenCalledOnce()
  })

  it.each(['win32', 'darwin'] as const)('%s 上什么都不启动', async platform => {
    const hold = await load(platform)
    hold('有未保存的修改')
    hold(null)
    expect(spawn).not.toHaveBeenCalled()
  })
})
