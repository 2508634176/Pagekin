import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright'

import { FAKE_MODEL, startFakeModel } from './redesign/fake-model.mjs'
import * as arch from './redesign/pages/architecture.mjs'
import * as bookshelf from './redesign/pages/bookshelf.mjs'
import * as runSheet from './redesign/pages/run-sheet.mjs'
import { dismissStartupNotice, waitForShell } from './redesign/pages/shell.mjs'
import * as stage from './redesign/pages/stage.mjs'
import { trackOpenedSession, uiSession } from './redesign/opened-session.mjs'

const PACKAGE = 'ai-novel-writer'
const COMMAND = `/usr/bin/${PACKAGE}`
const INSTALL_DIRECTORY = '/opt/书童'
const APPARMOR_PROFILE = `/etc/apparmor.d/${PACKAGE}`
const APPARMOR_RESTRICTION = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns'
const BOOK = '灯塔'
const ARCHITECTURE = ['premise', 'worldbuilding']

export function sandboxProblems(processes) {
  const renderers = processes.filter(({ args }) => args.includes('--type=renderer'))
  const mains = processes.filter(({ args }) => !args.some(arg => arg.startsWith('--type=')))
  return [
    ...(renderers.length === 0 ? ['没有找到渲染进程'] : []),
    ...renderers.filter(({ seccomp }) => seccomp !== 2).map(({ pid, seccomp }) => `渲染进程 ${pid} 的 Seccomp 是 ${seccomp}，应为 2`),
    ...(mains.length === 0 ? ['没有找到主进程'] : []),
    ...mains.filter(({ apparmor }) => !apparmor.startsWith(PACKAGE))
      .map(({ pid, apparmor }) => `主进程 ${pid} 没有套用 AppArmor 配置：${apparmor}`),
    ...processes.filter(({ args }) => args.some(arg => /^--(no-sandbox|disable-setuid-sandbox|disable-namespace-sandbox|disable-seccomp-filter-sandbox)$/.test(arg)))
      .map(({ pid, args }) => `进程 ${pid} 关掉了沙箱：${args.join(' ')}`),
  ]
}

export function fileHashes(directories) {
  return Object.fromEntries(directories.flatMap(directory => fs.readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name))
    .sort()
    .map(file => [file, createHash('sha256').update(fs.readFileSync(file)).digest('hex')])))
}

function installedProcesses() {
  return fs.readdirSync('/proc').filter(name => /^\d+$/.test(name)).flatMap(pid => {
    try {
      const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split(/[\0 ]/).filter(Boolean)
      if (args[0] !== COMMAND && !args[0]?.startsWith(`${INSTALL_DIRECTORY}/`)) return []
      const seccomp = Number(/^Seccomp:\s*(\d)/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1])
      const apparmor = fs.readFileSync(`/proc/${pid}/attr/current`, 'utf8').trim()
      return [{ pid: Number(pid), args, seccomp, apparmor }]
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') return []
      throw error
    }
  })
}

async function until(check, message, timeoutMs = 30_000) {
  for (const deadline = Date.now() + timeoutMs; ;) {
    const value = await check()
    if (value) return value
    if (Date.now() >= deadline) throw new Error(message)
    await delay(200)
  }
}

const gone = () => until(() => installedProcesses().length === 0, '应用退出后仍有残留进程')
const sudo = (...args) => execFileSync('sudo', args, { stdio: 'inherit' })

async function verifySandbox() {
  const child = spawn(COMMAND, [], { stdio: 'inherit' })
  await once(child, 'spawn')
  try {
    await until(() => installedProcesses().some(({ args }) => args.includes('--type=renderer')), '直接启动后没有出现渲染进程')
    await delay(3_000)
    const processes = installedProcesses()
    assert.deepEqual(sandboxProblems(processes), [])
    return processes.map(({ args, seccomp, apparmor }) => ({ type: args.find(arg => arg.startsWith('--type=')) ?? 'main', seccomp, apparmor }))
  } finally {
    child.kill('SIGTERM')
    await gone()
  }
}

async function launch() {
  const app = await electron.launch({ executablePath: COMMAND, chromiumSandbox: true, args: ['--lang=zh-CN'], timeout: 60_000 })
  const page = await app.firstWindow({ timeout: 60_000 })
  page.setDefaultTimeout(20_000)
  await waitForShell(page, 60_000)
  await dismissStartupNotice(page)
  await trackOpenedSession(app)
  return { app, page }
}

const invoke = (page, channel, ...args) =>
  page.evaluate(({ channel, args }) => window.aiNovelAPI.invoke(channel, ...args), { channel, args })

async function readArchitecture({ app, page }) {
  const session = await uiSession(app)
  const core = await invoke(page, 'db:project-core-get', session.projectPath, session)
  return Object.fromEntries(ARCHITECTURE.map(key => [key, core[key]]))
}

async function writeWithFakeModel(books, shot) {
  const diagnostics = []
  const fake = await startFakeModel(diagnostics)
  const first = await launch()
  let written
  try {
    const { app, page } = first
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }) }, books)
    await bookshelf.createProject(page, BOOK)
    const model = { ...FAKE_MODEL, baseUrl: `http://127.0.0.1:${fake.port}/v1` }
    assert.equal((await invoke(page, 'llm:save-model', model)).success, true)
    assert.equal((await invoke(page, 'llm:set-default-model', model.id)).success, true)
    const session = await uiSession(app)
    assert.equal((await invoke(page, 'db:project-core-update', { genre: '悬疑', targetAudience: '成年读者', coreOutline: '林岚追查灯塔与沉船的旧事',
      worldSetting: '雾中的旧港', totalChapters: 8, wordsPerChapter: 2000 }, session.projectPath, session)).success, true)
    await page.reload()
    await waitForShell(page, 60_000)
    await stage.openAfterRestart(page, BOOK)
    await arch.open(page)
    await arch.primary(page).click()
    await arch.dialog(page).waitFor({ state: 'visible' })
    await arch.selectOnly(page, ARCHITECTURE)
    await arch.startGenerate(page)
    await runSheet.waitForRunDone(page, 180_000)
    written = await readArchitecture(first)
    for (const key of ARCHITECTURE) assert.ok(written[key], `${arch.SECTION_NAMES[key]}没有生成出来`)
    await page.screenshot({ path: shot('01-generated') })
  } catch (error) {
    await first.page.screenshot({ path: shot('01-failure') }).catch(() => {})
    console.error(diagnostics.join('\n') || '假模型没有收到请求')
    throw error
  } finally {
    await first.app.close()
    await fake.close()
  }
  await gone()

  const second = await launch()
  try {
    await stage.openAfterRestart(second.page, BOOK)
    await arch.open(second.page)
    assert.deepEqual(await readArchitecture(second), written, '重开后内容和关闭前不一致')
    await second.page.screenshot({ path: shot('02-reopened') })
    return { modelRequests: fake.requests.length, characters: Object.fromEntries(ARCHITECTURE.map(key => [key, written[key].length])) }
  } finally {
    await second.app.close()
    await gone()
  }
}

async function run({ deb, evidence, expectedVersion }) {
  const directory = path.resolve(evidence)
  fs.mkdirSync(directory, { recursive: true })
  const record = { kind: 'linux-deb-smoke', accepted: false, expectedVersion }
  const config = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')
  const profile = path.join(config, PACKAGE)
  const books = path.join(os.homedir(), 'pagekin-smoke-books')
  try {
    assert.notEqual(process.getuid(), 0, '不能用 root 跑：root 启动不能证明沙箱可用')
    assert.equal(fs.readFileSync(APPARMOR_RESTRICTION, 'utf8').trim(), '1', '这台机器没有限制非特权用户命名空间，验不出默认 Ubuntu 上的沙箱')
    for (const existing of [profile, `${profile}-data`, path.join(os.homedir(), '.vela'), books]) {
      assert.equal(fs.existsSync(existing), false, `已有用户数据，拒绝运行：${existing}`)
    }
    record.kernel = os.release()

    sudo('apt-get', 'install', '-y', path.resolve(deb))
    const [status, version] = execFileSync('dpkg-query', ['-W', '-f', '${db:Status-Status} ${Version}', PACKAGE], { encoding: 'utf8' }).split(' ')
    assert.equal(status, 'installed')
    assert.equal(version, expectedVersion)
    assert.ok(fs.existsSync(APPARMOR_PROFILE), '安装后没有 AppArmor 配置')

    record.processes = await verifySandbox()
    fs.mkdirSync(books)
    record.writing = await writeWithFakeModel(books, name => path.join(directory, `${name}.png`))

    const userDirectories = [profile, `${profile}-data`, books].filter(existing => fs.existsSync(existing))
    assert.ok(userDirectories.includes(profile) && userDirectories.includes(books), '默认位置没有写入用户数据')
    const before = fileHashes(userDirectories)
    assert.ok(Object.keys(before).some(file => path.basename(file) === 'models.json'), '卸载前后的比对里没有模型设置')
    sudo('apt-get', 'remove', '-y', PACKAGE)
    assert.deepEqual(fileHashes(userDirectories), before, '卸载改动了用户数据')
    for (const removed of [COMMAND, INSTALL_DIRECTORY, APPARMOR_PROFILE]) assert.equal(fs.existsSync(removed), false, `卸载后还在：${removed}`)
    record.userFilesKept = Object.keys(before).length
    record.accepted = true
  } catch (error) {
    record.error = error instanceof Error ? error.stack : String(error)
    throw error
  } finally {
    fs.writeFileSync(path.join(directory, 'smoke.json'), `${JSON.stringify(record, null, 2)}\n`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', '只能在 GitHub Actions 里运行：脚本会用 sudo 装卸书童，并写入默认用户目录')
  const { values } = parseArgs({ options: { deb: { type: 'string' }, evidence: { type: 'string' }, 'expected-version': { type: 'string' } } })
  await run({ deb: values.deb, evidence: values.evidence, expectedVersion: values['expected-version'] })
}
