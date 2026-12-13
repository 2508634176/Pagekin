import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listTemporaryDirectory } from '../../../test/helpers/temporary-directory'
import {
  atomicWriteFailureCommitState,
  captureSecureRootIdentity,
  createSecureFileSystem,
  createSecureFileCapability,
} from '../windows-safe-file-system'

describe.runIf(process.platform === 'linux')('Linux 安全文件层', () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-linux-fs-'))
    fs.mkdirSync(path.join(root, 'nested'))
    fs.writeFileSync(path.join(root, 'secret.txt'), 'secret', 'utf8')
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  const capability = (relative: string) => createSecureFileCapability(root, path.join(root, relative))
  const system = () => createSecureFileSystem({ platform: 'linux' })

  it('拒绝指向根目录之外的符号链接', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-outside-'))
    fs.writeFileSync(path.join(outside, 'data.txt'), 'outside', 'utf8')
    fs.symlinkSync(path.join(outside, 'data.txt'), path.join(root, 'link.txt'))
    try {
      await expect(system().readText(capability('link.txt'))).rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('拒绝祖先目录是符号链接的路径', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-outside-'))
    fs.writeFileSync(path.join(outside, 'data.txt'), 'outside', 'utf8')
    fs.rmSync(path.join(root, 'nested'), { recursive: true })
    fs.symlinkSync(outside, path.join(root, 'nested'))
    try {
      await expect(system().readText(capability('nested/data.txt'))).rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
      await expect(system().exists(capability('nested/data.txt'))).rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
      await expect(system().writeTextAtomically(capability('nested/data.txt'), 'x', undefined))
        .rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
      expect(fs.readFileSync(path.join(outside, 'data.txt'), 'utf8')).toBe('outside')
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('提交守卫拒绝时不改动目标文件', async () => {
    const target = path.join(root, 'chapter.txt')
    fs.writeFileSync(target, 'old content', 'utf8')
    await expect(system().writeTextAtomically(capability('chapter.txt'), 'new content', () => {
      throw new Error('lease-revalidation-rejected')
    })).rejects.toThrow('lease-revalidation-rejected')
    expect(fs.readFileSync(target, 'utf8')).toBe('old content')
    expect(listTemporaryDirectory(root).map(entry => entry.name).filter(name => name.startsWith('.pagekin-') && name.endsWith('.tmp'))).toEqual([])
  })

  it('根目录被替换后拒绝写入', async () => {
    const stale = capability('chapter.txt')
    const moved = `${root}-old`
    fs.renameSync(root, moved)
    fs.mkdirSync(root)
    try {
      await expect(system().writeTextAtomically(stale, 'x', undefined)).rejects.toThrow(/^SECURE_FS_ROOT_CHANGED$/)
      expect(listTemporaryDirectory(root).map(entry => entry.name).filter(name => name.startsWith('.pagekin-'))).toEqual([])
    } finally {
      fs.rmSync(moved, { recursive: true, force: true })
    }
  })

  it('写入保留目标文件的权限位', async () => {
    const target = path.join(root, 'private.txt')
    fs.writeFileSync(target, 'old', 'utf8')
    fs.chmodSync(target, 0o600)
    await system().writeTextAtomically(capability('private.txt'), 'new', undefined)
    expect(fs.statSync(target).mode & 0o777).toBe(0o600)
  })

  it('读取遵守 maxBytes 限制', async () => {
    fs.writeFileSync(path.join(root, 'long.txt'), 'x'.repeat(1024), 'utf8')
    await expect(system().readText(capability('long.txt'), 10)).rejects.toThrow(/^SECURE_FS_FILE_TOO_LARGE$/)
    expect(await system().readText(capability('long.txt'), 2048)).toHaveLength(1024)
  })

  it('rename 不覆盖已存在的目标', async () => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'a', 'utf8')
    fs.writeFileSync(path.join(root, 'b.txt'), 'b', 'utf8')
    await expect(system().renameWithoutReplacing(capability('a.txt'), 'b.txt'))
      .rejects.toThrow(/^SECURE_FS_ALREADY_EXISTS$/)
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('a')
    expect(fs.readFileSync(path.join(root, 'b.txt'), 'utf8')).toBe('b')
  })

  it('根目录身份变化时拒绝操作', async () => {
    const stale = createSecureFileCapability(root, path.join(root, 'secret.txt'))
    const moved = `${root}-old`
    fs.renameSync(root, moved)
    fs.mkdirSync(root)
    try {
      expect(captureSecureRootIdentity(root)).not.toEqual(stale.rootIdentity)
      await expect(system().readText(stale)).rejects.toThrow(/^SECURE_FS_ROOT_CHANGED$/)
    } finally {
      fs.rmSync(moved, { recursive: true, force: true })
    }
  })

  it('超过 MAX_TEXT_BYTES 的写入被拒绝', async () => {
    const oversized = 'x'.repeat(64 * 1024 * 1024 + 1)
    await expect(system().writeTextAtomically(capability('big.txt'), oversized, undefined))
      .rejects.toThrow(/^SECURE_FS_FILE_TOO_LARGE$/)
    expect(fs.existsSync(path.join(root, 'big.txt'))).toBe(false)
  })

  it('建目录、写入、列出、读回和改名', async () => {
    await system().mkdir(capability('正文/第一卷'))
    await system().writeTextAtomically(capability('正文/第一卷/第1章.md'), '雾钟响了三次。')
    await system().writeTextAtomically(capability('正文/第一卷/第1章.md'), '雾钟响了四次。')
    expect(await system().listDirectory(capability('正文/第一卷'))).toEqual([{ name: '第1章.md', isDirectory: false }])
    expect(await system().readText(capability('正文/第一卷/第1章.md'))).toBe('雾钟响了四次。')

    await system().renameWithoutReplacing(capability('正文/第一卷/第1章.md'), '正文/旧稿.md')
    expect(await system().exists(capability('正文/第一卷/第1章.md'))).toBe(false)
    expect(await system().readText(capability('正文/旧稿.md'))).toBe('雾钟响了四次。')
  })

  it('换上新内容后目录落盘失败，报告提交状态未知', async () => {
    const directory = path.join(root, 'nested')
    fs.writeFileSync(path.join(directory, 'chapter.txt'), 'old', 'utf8')
    fs.chmodSync(directory, 0o300)
    try {
      const error = await system().writeTextAtomically(capability('nested/chapter.txt'), 'new').catch((reason: unknown) => reason)
      expect(error).toEqual(new Error('SECURE_FS_WRITE_FAILED'))
      expect(atomicWriteFailureCommitState(error)).toBe('unknown')
      expect(fs.readFileSync(path.join(directory, 'chapter.txt'), 'utf8')).toBe('new')
    } finally {
      fs.chmodSync(directory, 0o700)
    }
  })

  it('没有权限打开的文件报打开失败', async () => {
    fs.chmodSync(path.join(root, 'secret.txt'), 0o000)
    await expect(system().readText(capability('secret.txt'))).rejects.toThrow(/^SECURE_FS_OPEN_FAILED$/)
  })

  it('根目录不在了，写入报找不到且不带路径', async () => {
    const gone = capability('chapter.txt')
    fs.rmSync(root, { recursive: true, force: true })
    await expect(system().writeTextAtomically(gone, 'x')).rejects.toThrow(/^SECURE_FS_NOT_FOUND$/)
  })

  it('不能把根目录本身当文件写', async () => {
    await expect(system().writeTextAtomically(capability(''), 'x')).rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
  })
})
