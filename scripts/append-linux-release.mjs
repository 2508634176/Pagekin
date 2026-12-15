import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const QUALIFICATION_WORKFLOW = '.github/workflows/linux-x64-cloud-build.yml'
const RECORD = 'linux-release.json'
const SECTION_HEADING = '## Linux 预览版（Ubuntu 24.04 桌面版，x64）'
const GUIDE = 'https://github.com/EthanYoQ/Pagekin/blob/master/docs/guide'
const INPUT_FORMATS = {
  runId: /^[1-9]\d*$/,
  runAttempt: /^[1-9]\d*$/,
  artifactId: /^[1-9]\d*$/,
  sourceSha: /^[0-9a-f]{40}$/,
  releaseTag: /^v\d+\.\d+\.\d+$/,
}

const digestOf = file => `sha256:${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`
const isOurs = (record, name) => record.files.some(file => file.name === name)

function connect({ repository, token, fetcher = fetch }) {
  const request = async (url, { method = 'GET', headers = {}, body } = {}) => {
    const response = await fetcher(url, { method, body, headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, ...headers } })
    if (!response.ok) throw new Error(`GitHub 返回 ${response.status}：${method} ${new URL(url).pathname}`)
    return response.json()
  }
  return { request, repo: (route = '', options) => request(`https://api.github.com/repos/${repository}${route}`, options) }
}

async function readRelease({ repo }, tag) {
  const [release, latest, commit] = await Promise.all([repo(`/releases/tags/${tag}`), repo('/releases/latest'), repo(`/commits/tags/${tag}`)])
  assert.equal(latest.tag_name, tag, '只能追加到最新正式版')
  assert.equal(release.draft || release.prerelease, false, '目标不是已发布的正式版')
  return { release, tagSha: commit.sha }
}

function linuxSection({ tag, tagSha, sourceSha, runUrl, files }) {
  const [deb] = files
  return `${SECTION_HEADING}

Linux 版还在预览。下载 ${deb.name}，按[安装指南](${GUIDE}/install.zh.md)安装。安装包未签名。Linux 版没有应用内更新，有新版时请到本页下载，覆盖安装。

The Linux build is a preview for Ubuntu 24.04 Desktop (x64). Download ${deb.name} and follow the [installation guide](${GUIDE}/install.en.md). The package is unsigned. There are no in-app updates on Linux. Download new versions from this page and install them over the old one.

The Linux package is built from its own commit, which can differ from the commit of the ${tag} tag.

- Linux source: ${sourceSha}
- ${tag} tag: ${tagSha}

Linux qualification run: ${runUrl}

Linux verified assets:
${files.map(({ name, digest }) => `- ${name}: ${digest}`).join('\n')}

### 参与软件改进计划

书童有一个自愿参加的软件改进计划，只在中文界面询问，点「参与」或自己在设置里打开后才开始。参与后每周匿名发送一次功能使用情况，用来决定增强哪些功能、去掉哪些功能。另含版本、系统、章数区间等少量概况，以及新用户的首次配置和写作进度。不发送写作内容、书名、提示词、文件路径和 API Key。完整清单和退出方法见[常见问题](${GUIDE}/faq.zh.md#参与软件改进计划会发送什么)，源码公开，可以自己核对。Windows 和 macOS 的 1.5.6 里，这一项叫「匿名使用统计」。

### Software Improvement Program

Pagekin has a voluntary Software Improvement Program. Only the Chinese interface asks, and it starts only after you select "参与" (Join) or turn it on yourself in Settings. After you join, Pagekin sends your feature usage anonymously once a week, to help decide which features to improve and which to remove. It also sends a few general facts, such as the version, the system, and a chapter-count range, plus progress through setup and first writing for new users. It does not send your writing, book titles, prompts, file paths, or API keys. The [FAQ](${GUIDE}/faq.en.md#what-does-the-software-improvement-program-send) has the full list and how to leave. The source code is public, so you can check it yourself. In 1.5.6 for Windows and macOS, this item is called "匿名使用统计" (Anonymous usage statistics).`
}

function planAppend(release, record) {
  const uploads = record.files.filter(({ name, size, digest }) => {
    const existing = release.assets.find(asset => asset.name === name)
    if (!existing) return true
    assert.deepEqual({ state: existing.state, size: existing.size, digest: existing.digest }, { state: 'uploaded', size, digest }, `发布页已有不同的 ${name}`)
    return false
  })
  const section = linuxSection(record)
  if (release.body.includes(section)) return { uploads, body: release.body }
  assert.equal(release.body.includes(SECTION_HEADING), false, '发布说明里已有另一段 Linux 说明')
  return { uploads, body: `${release.body}\n\n---\n\n${section}` }
}

export async function verifyLinuxPackage({ repository, token, fetcher, inputs, archive, packageDirectory }) {
  for (const [name, format] of Object.entries(INPUT_FORMATS)) assert.match(inputs[name] ?? '', format, `${name} 格式不对`)
  const { runId, runAttempt, artifactId, sourceSha, releaseTag: tag } = inputs
  const github = connect({ repository, token, fetcher })
  const version = tag.slice(1)

  const run = await github.repo(`/actions/runs/${runId}/attempts/${runAttempt}`)
  assert.deepEqual(
    { path: run.path, event: run.event, status: run.status, conclusion: run.conclusion, sha: run.head_sha },
    { path: QUALIFICATION_WORKFLOW, event: 'workflow_dispatch', status: 'completed', conclusion: 'success', sha: sourceSha }, '资格运行对不上')

  const { default_branch: branch } = await github.repo()
  const { status } = await github.repo(`/compare/${sourceSha}...${branch}`)
  assert.ok(['ahead', 'identical'].includes(status), `源提交不在 ${branch} 上`)

  const artifact = await github.repo(`/actions/artifacts/${artifactId}`)
  assert.deepEqual(
    { name: artifact.name, run: artifact.workflow_run.id, sha: artifact.workflow_run.head_sha, digest: artifact.digest },
    { name: `ai-novel-writer-linux-x64-${version}-${sourceSha}-${runAttempt}`, run: Number(runId), sha: sourceSha, digest: digestOf(archive) }, '产物对不上')

  const deb = `ai-novel-writer-linux-x64-${version}.deb`
  const names = [deb, `${deb}.sha256`]
  assert.deepEqual(fs.readdirSync(packageDirectory).filter(name => name !== RECORD).sort(), names, '包里的文件对不上')
  const files = names.map(name => ({ name, size: fs.statSync(path.join(packageDirectory, name)).size, digest: digestOf(path.join(packageDirectory, name)) }))
  assert.equal(fs.readFileSync(path.join(packageDirectory, names[1]), 'utf8'), `${files[0].digest.slice('sha256:'.length)}  ${deb}\n`, 'deb 和校验文件不一致')

  const { release, tagSha } = await readRelease(github, tag)
  const record = { tag, tagSha, sourceSha, runUrl: run.html_url, files }
  const { uploads, body } = planAppend(release, record)
  fs.writeFileSync(path.join(packageDirectory, RECORD), `${JSON.stringify(record, null, 2)}\n`)
  return { uploads: uploads.map(({ name }) => name), body, record }
}

export async function publishLinuxPackage({ repository, token, fetcher, packageDirectory }) {
  const github = connect({ repository, token, fetcher })
  const record = JSON.parse(fs.readFileSync(path.join(packageDirectory, RECORD), 'utf8'))
  for (const { name, digest } of record.files) assert.equal(digestOf(path.join(packageDirectory, name)), digest, `${name} 和核对时不一致`)

  const before = await readRelease(github, record.tag)
  assert.equal(before.tagSha, record.tagSha, '标签在核对后变了')
  const { uploads } = planAppend(before.release, record)
  for (const { name } of uploads) {
    const url = new URL(before.release.upload_url.replace(/\{.*$/, ''))
    url.searchParams.set('name', name)
    await github.request(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(path.join(packageDirectory, name)) })
  }
  const uploaded = await readRelease(github, record.tag)
  const { body } = planAppend(uploaded.release, record)
  if (body !== uploaded.release.body) await github.repo(`/releases/${before.release.id}`, { method: 'PATCH', body: JSON.stringify({ body }) })

  const after = await readRelease(github, record.tag)
  const original = ({ release }) => release.assets.filter(({ name }) => !isOurs(record, name)).map(({ id, name, size, digest }) => ({ id, name, size, digest }))
  assert.deepEqual(original(after), original(before), '原有文件变了')
  assert.equal(after.tagSha, before.tagSha, '标签变了')
  assert.equal(after.release.body, body, '发布说明和预期不一致')
  assert.deepEqual(planAppend(after.release, record).uploads, [], '发布页缺少 Linux 文件')
  return { uploaded: uploads.map(({ name }) => name), assets: after.release.assets.map(({ name, size, digest }) => ({ name, size, digest })) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: { archive: { type: 'string' }, package: { type: 'string' } } })
  const { GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token, RUN_ID: runId, RUN_ATTEMPT: runAttempt, ARTIFACT_ID: artifactId, SOURCE_SHA: sourceSha, RELEASE_TAG: releaseTag } = process.env
  const common = { repository, token, packageDirectory: values.package }
  if (command === 'verify') {
    const { uploads, body, record } = await verifyLinuxPackage({ ...common, archive: values.archive, inputs: { runId, runAttempt, artifactId, sourceSha, releaseTag } })
    console.log(`核对通过。要上传：${uploads.join('、') || '无，已经在发布页'}\n${JSON.stringify(record, null, 2)}\n\n追加后的发布说明：\n${body}`)
  } else {
    assert.equal(command, 'publish', '命令只有 verify 和 publish')
    console.log(JSON.stringify(await publishLinuxPackage(common), null, 2))
  }
}
