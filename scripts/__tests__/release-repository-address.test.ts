import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const FORMER_REPOSITORY_ADDRESS = /(?:EthanYoQ\/|\brepo["']?\s*(?::|=|-eq)\s*["']?)AI-Novel-Writer\b/i

function releaseFiles() {
  return execFileSync('git', [
    'ls-files', '-z', '--',
    'electron-builder.json5', 'package.json', '.release', '.github', 'scripts', 'electron', 'src',
    ':(exclude).release/notes', ':(exclude,glob)**/__tests__/**',
  ], { encoding: 'utf8' }).split('\0').filter(Boolean)
}

describe('repository address used by releases and update checks', () => {
  it.each([
    '"repo": "AI-Novel-Writer",',
    "repo: 'AI-Novel-Writer',",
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
    const offenders = files.flatMap(file => readFileSync(file, 'utf8').split('\n')
      .flatMap((line, index) => FORMER_REPOSITORY_ADDRESS.test(line) ? [`${file}:${index + 1}`] : []))
    expect(offenders).toEqual([])
  })
})
