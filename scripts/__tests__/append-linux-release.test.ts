import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'

import { publishLinuxPackage, verifyLinuxPackage } from '../append-linux-release.mjs'

const REPOSITORY = 'EthanYoQ/Pagekin'
const SOURCE_SHA = 'b'.repeat(40)
const TAG_SHA = 'a'.repeat(40)
const DEB = 'ai-novel-writer-linux-x64-1.5.6.deb'
const ORIGINAL_BODY = '# 1.5.6\n\n原来的说明'
const digest = (bytes: string | Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`

interface Asset { id: number; name: string; size: number; digest: string; state: string }

function fakeGitHub() {
  const state = {
    run: {
      id: 71, path: '.github/workflows/linux-x64-cloud-build.yml', event: 'workflow_dispatch', status: 'completed', conclusion: 'success',
      head_sha: SOURCE_SHA, html_url: 'https://github.com/EthanYoQ/Pagekin/actions/runs/71',
    },
    artifact: { id: 72, name: `ai-novel-writer-linux-x64-1.5.6-${SOURCE_SHA}-1`, expired: false, digest: digest('zip'), workflow_run: { id: 71, head_sha: SOURCE_SHA } },
    comparison: 'ahead',
    tagSha: TAG_SHA,
    latest: 'v1.5.6',
    release: {
      id: 9, tag_name: 'v1.5.6', draft: false, prerelease: false, body: ORIGINAL_BODY,
      upload_url: 'https://uploads.github.com/repos/EthanYoQ/Pagekin/releases/9/assets{?name,label}',
      assets: ['latest.yml', 'ai-novel-writer-setup-1.5.6.exe'].map((name, index): Asset => ({ id: index + 1, name, size: name.length, digest: digest(name), state: 'uploaded' })),
    },
  }
  const writes: string[] = []
  let failBodyOnce = false
  const reply = (value: unknown) => new Response(JSON.stringify(value), { status: 200 })
  const fetcher = async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input)
    const route = `${init.method ?? 'GET'} ${url.pathname.replace(`/repos/${REPOSITORY}`, '')}`
    switch (route) {
      case 'GET ': return reply({ default_branch: 'master' })
      case 'GET /actions/runs/71/attempts/1': return reply(state.run)
      case 'GET /actions/artifacts/72': return reply(state.artifact)
      case `GET /compare/${SOURCE_SHA}...master`: return reply({ status: state.comparison })
      case 'GET /git/ref/tags/v1.5.6': return reply({ object: { type: 'tag', sha: 'f'.repeat(40) } })
      case 'GET /commits/tags/v1.5.6': return reply({ sha: state.tagSha })
      case 'GET /releases/latest': return reply({ tag_name: state.latest })
      case 'GET /releases/tags/v1.5.6': return reply(state.release)
      case 'POST /releases/9/assets': {
        const name = url.searchParams.get('name')!
        const bytes = new Uint8Array(init.body as ArrayBuffer)
        writes.push(`upload ${name}`)
        state.release.assets.push({ id: 100 + state.release.assets.length, name, size: bytes.length, digest: digest(bytes), state: 'uploaded' })
        return reply({})
      }
      case 'PATCH /releases/9': {
        if (failBodyOnce) { failBodyOnce = false; return new Response('', { status: 502 }) }
        const change = JSON.parse(init.body as string)
        writes.push(`edit ${Object.keys(change).join()}`)
        Object.assign(state.release, change)
        return reply({})
      }
      default: return new Response('', { status: 404 })
    }
  }
  return { state, writes, fetcher, failNextBodyEdit: () => { failBodyOnce = true } }
}

let github: ReturnType<typeof fakeGitHub>
let directory: string
const inputs = { runId: '71', runAttempt: '1', artifactId: '72', sourceSha: SOURCE_SHA, releaseTag: 'v1.5.6' }
const connection = () => ({ repository: REPOSITORY, token: 'test', fetcher: github.fetcher })
const verify = (changes: Partial<typeof inputs> = {}) =>
  verifyLinuxPackage({ ...connection(), inputs: { ...inputs, ...changes }, archive: join(directory, 'artifact.zip'), packageDirectory: join(directory, 'package') })
const publish = () => publishLinuxPackage({ ...connection(), packageDirectory: join(directory, 'package') })

beforeEach(() => {
  github = fakeGitHub()
  directory = mkdtempSync(join(tmpdir(), 'append-linux-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(join(directory, 'package'))
  writeFileSync(join(directory, 'artifact.zip'), 'zip')
  writeFileSync(join(directory, 'package', DEB), 'deb')
  writeFileSync(join(directory, 'package', `${DEB}.sha256`), `${digest('deb').slice(7)}  ${DEB}\n`)
})

describe('核对', () => {
  it('全部对得上时列出要追加的内容，什么都不写', async () => {
    const plan = await verify()
    expect(plan.uploads).toEqual([DEB, `${DEB}.sha256`])
    expect(plan.body.startsWith(ORIGINAL_BODY)).toBe(true)
    expect(plan.body).toContain(`Linux source: ${SOURCE_SHA}`)
    expect(plan.body).toContain(`v1.5.6 tag: ${TAG_SHA}`)
    expect(plan.body).toContain(digest('deb'))
    expect(github.writes).toEqual([])
  })

  it.each([
    ['运行没有成功', () => { github.state.run.conclusion = 'failure' }],
    ['运行来自别的工作流', () => { github.state.run.path = '.github/workflows/pr-ci.yml' }],
    ['运行的提交不是给定的源提交', () => { github.state.run.head_sha = TAG_SHA }],
    ['源提交不在默认分支上', () => { github.state.comparison = 'diverged' }],
    ['产物属于另一次尝试', () => { github.state.artifact.name = github.state.artifact.name.replace(/-1$/, '-2') }],
    ['产物属于另一次运行', () => { github.state.artifact.workflow_run.id = 70 }],
    ['下载的压缩包和 GitHub 记录的不一致', () => { writeFileSync(join(directory, 'artifact.zip'), 'other') }],
    ['deb 和校验文件不一致', () => { writeFileSync(join(directory, 'package', DEB), 'other') }],
    ['包里多出文件', () => { writeFileSync(join(directory, 'package', 'latest-linux.yml'), '') }],
    ['目标不是最新正式版', () => { github.state.latest = 'v1.5.7' }],
    ['发布页已有同名但内容不同的文件', () => { github.state.release.assets.push({ id: 5, name: DEB, size: 1, digest: digest('old'), state: 'uploaded' }) }],
  ])('%s时拒绝', async (_name, breakIt) => {
    breakIt()
    await expect(verify()).rejects.toThrow()
  })

  it.each([
    ['runId', '71/../72'],
    ['runAttempt', '0'],
    ['artifactId', 'x'],
    ['sourceSha', 'master'],
    ['releaseTag', 'latest'],
  ])('%s 的格式不对时拒绝', async (name, value) => {
    await expect(verify({ [name]: value })).rejects.toThrow(name)
  })
})

describe('写入', () => {
  it('只加两个文件和一段说明，原有文件不动', async () => {
    const before = structuredClone(github.state.release.assets)
    const { body } = await verify()
    await publish()
    expect(github.writes).toEqual([`upload ${DEB}`, `upload ${DEB}.sha256`, 'edit body'])
    expect(github.state.release.assets.slice(0, before.length)).toEqual(before)
    expect(github.state.release.body).toBe(body)
  })

  it('说明里有中英两份软件改进计划，重复运行不加第二遍', async () => {
    await verify()
    await publish()
    await verify()
    await publish()
    const { body } = github.state.release
    expect(body.split('### 参与软件改进计划')).toHaveLength(2)
    expect(body.split('### Software Improvement Program')).toHaveLength(2)
    expect(body.indexOf('### 参与软件改进计划')).toBeGreaterThan(body.indexOf(digest('deb')))
    expect(body).toContain('docs/guide/faq.zh.md#参与软件改进计划会发送什么')
    expect(body).toContain('docs/guide/faq.en.md#what-does-the-software-improvement-program-send')
    expect(body).not.toMatch(/收集|stats\.orz\.md/)
  })

  it('已经发过时再跑，什么都不写', async () => {
    await verify()
    await publish()
    github.writes.length = 0
    expect((await verify()).uploads).toEqual([])
    await publish()
    expect(github.writes).toEqual([])
  })

  it('改说明时断掉，再跑一次只补上说明', async () => {
    await verify()
    github.failNextBodyEdit()
    await expect(publish()).rejects.toThrow('502')
    github.writes.length = 0
    await publish()
    expect(github.writes).toEqual(['edit body'])
    expect(github.state.release.body.split('## Linux 预览版')).toHaveLength(2)
  })

  it('上传期间发布说明被改过时，改动保留', async () => {
    await verify()
    const { fetcher } = github
    github.fetcher = async (input, init) => {
      if (init?.method === 'POST') github.state.release.body = `${ORIGINAL_BODY}\n\n刚补的一句`
      return fetcher(input, init)
    }
    await publish()
    expect(github.state.release.body).toContain('刚补的一句\n\n---\n\n## Linux 预览版')
  })

  it('Linux 说明后面又补写了内容时，再跑什么都不写', async () => {
    await verify()
    await publish()
    github.state.release.body += '\n\n后来补写的内容'
    github.writes.length = 0
    await publish()
    expect(github.writes).toEqual([])
  })

  it('已有另一段不同的 Linux 说明时拒绝', async () => {
    await verify()
    github.state.release.body += '\n\n## Linux 预览版（Ubuntu 24.04 桌面版，x64）\n\n别的安装包'
    await expect(publish()).rejects.toThrow('已有另一段 Linux 说明')
    expect(github.writes).toEqual([])
  })

  it('核对之后包被换掉时，不上传', async () => {
    await verify()
    writeFileSync(join(directory, 'package', DEB), 'other')
    await expect(publish()).rejects.toThrow()
    expect(github.writes).toEqual([])
  })

  it('读回时发现原有文件变了，判失败', async () => {
    await verify()
    const { fetcher } = github
    github.fetcher = async (input, init) => {
      const response = await fetcher(input, init)
      if (init?.method === 'PATCH') github.state.release.assets[0]!.digest = digest('changed')
      return response
    }
    await expect(publish()).rejects.toThrow()
  })
})

describe('追加 Linux 安装包的工作流', () => {
  const workflow = readFileSync(resolve(import.meta.dirname, '../../.github/workflows/append-linux-release.yml'), 'utf8').replaceAll('\r\n', '\n')
  const [verifyJob, publishJob] = workflow.slice(workflow.indexOf('  verify:\n')).split('\n  publish:\n') as [string, string]

  it('只有写入作业能改发布页，而且默认只演练', () => {
    expect(workflow).toMatch(/^permissions: \{\}$/m)
    expect(workflow).toMatch(/ {6}publish:\n(?: {8}.*\n)*? {8}default: false\n/)
    expect(verifyJob).toContain('contents: read')
    expect(verifyJob).not.toContain('write')
    expect(publishJob).toContain('contents: write')
    expect(publishJob).toContain('needs: verify')
    expect(publishJob).toContain('if: inputs.publish')
  })

  it('动作都钉在完整提交上，输入不直接拼进命令', () => {
    const uses = [...workflow.matchAll(/uses: (\S+)/g)].map(match => match[1])
    expect(uses.length).toBeGreaterThan(0)
    for (const action of uses) expect(action).toMatch(/@[0-9a-f]{40}$/)
    for (const [script] of workflow.matchAll(/run: \|\n(?: {10}.*\n)+|run: (?!\|).*$/gm)) expect(script).not.toContain('${{')
  })
})
