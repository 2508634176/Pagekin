import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const workflow = readFileSync(path.resolve(import.meta.dirname, '../../.github/workflows/linux-x64-cloud-build.yml'), 'utf8').replaceAll('\r\n', '\n')
const position = (name: string) => {
  const index = workflow.indexOf(`- name: ${name}\n`)
  expect(index, `工作流步骤 ${name}`).toBeGreaterThanOrEqual(0)
  return index
}

describe('Linux deb 构建工作流', () => {
  it('只能手动触发，只有读权限，不发布', () => {
    expect(workflow).toMatch(/^on:\n {2}workflow_dispatch:\n\npermissions:\n {2}contents: read\n\n/m)
    expect(workflow.match(/permissions:/g)).toHaveLength(1)
    expect(workflow).not.toMatch(/secrets\.|gh release|GH_TOKEN|GITHUB_TOKEN/)
    expect(workflow).toContain('electron-builder --linux deb --x64 --publish never')
  })

  it('动作都钉在完整提交上', () => {
    const uses = [...workflow.matchAll(/uses: (\S+)/g)].map(match => match[1])
    expect(uses.length).toBeGreaterThan(0)
    for (const action of uses) expect(action).toMatch(/@[0-9a-f]{40}$/)
  })

  it('重跑失败的作业时，上传不会和上一次重名', () => {
    const names = [...workflow.matchAll(/name: (\S+-\$\{\{ github\.sha \}\}\S*)$/gm)].map(match => match[1])
    expect(names).toHaveLength(2)
    for (const name of names) expect(name).toMatch(/-\$\{\{ github\.run_attempt \}\}$/)
  })

  it('安装、启动、写作、卸载都验过之后才上传 deb', () => {
    expect(position('Install, start, write, and uninstall')).toBeGreaterThan(position('Collect the deb and its checksum'))
    expect(position('Upload the verified deb')).toBeGreaterThan(position('Install, start, write, and uninstall'))
    expect(workflow.slice(position('Upload the verified deb'))).not.toContain('if: always()')
    expect(workflow).not.toMatch(/apparmor_restrict_unprivileged_userns|no-sandbox/)
  })
})
