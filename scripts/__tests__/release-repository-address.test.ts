import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT, repoSourceFiles } from '../../test/helpers/repo-source-files'

const FORMER_REPOSITORY_ADDRESS = /(?:EthanYoQ\/|\brepo["']?\s*(?::|=|-eq)\s*["']?)AI-Novel-Writer\b/i

function releaseFiles() {
  return ['electron-builder.json5', 'package.json', ...['.release', '.github', 'scripts', 'electron', 'src'].flatMap(repoSourceFiles)]
    .filter(file => !file.startsWith('.release/notes/') && !file.includes('/__tests__/'))
}

describe('repository address used by releases and update checks', () => {
  it.each([
    '"repo": "AI-Novel-Writer",',
    "repo: 'AI-Novel-Writer',",
    "repo:\n  'AI-Novel-Writer',",
    "$plan.officialRepository.repo -eq 'AI-Novel-Writer'",
    'https://api.github.com/repos/EthanYoQ/AI-Novel-Writer/releases/latest',
  ])('recognizes the former address in %s', (source) => {
    expect(source).toMatch(FORMER_REPOSITORY_ADDRESS)
  })

  it.each([
    'https://github.com/EthanYoQ/Pagekin/releases/download/v0.2.5/AI-Novel-Writer-0.2.5-windows-x64.zip',
    "'User-Agent': 'AI-Novel-Writer',",
    'com.ai-novel-writer.app',
  ])('leaves the legacy identity in %s alone', (source) => {
    expect(source).not.toMatch(FORMER_REPOSITORY_ADDRESS)
  })

  it('never points a release file at the former repository name', () => {
    const files = releaseFiles()
    expect(files).toEqual(expect.arrayContaining([
      'electron-builder.json5',
      'electron/services/github-release-update-backend.ts',
      'scripts/windows-in-app-update-e2e.ps1',
      '.github/workflows/windows-in-app-update-e2e.yml',
    ]))
    const offenders = files.filter(file => FORMER_REPOSITORY_ADDRESS.test(readFileSync(join(REPO_ROOT, file), 'utf8')))
    expect(offenders).toEqual([])
  })
})
