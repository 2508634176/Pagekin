import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { projectLegacyQualificationBundle } from '../../.release/scripts/project-legacy-qualification.mjs'
import { canonicalPnpmLockfileSha256 } from '../canonical-pnpm-lockfile-hash.mjs'
import { ACCEPTANCE_PROFILES, finalizeReleaseEvidence, initializeReleaseEvidence, QUALIFICATION_WORKFLOWS, verifyQualificationBundle } from '../release-evidence-v2.mjs'
import { repoSourceFiles } from '../../test/helpers/repo-source-files'
import { listTemporaryDirectory } from '../../test/helpers/temporary-directory'
import { recordQualificationCommands, windowsAcceptanceReceipt } from './release-evidence-v2-fixtures'

const repositoryRoot = path.resolve(import.meta.dirname, '..', '..')
const windowsWorkflow = '.github/workflows/windows-cloud-build-test.yml'
const version = (JSON.parse(readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8')) as { version: string }).version
const installer = `ai-novel-writer-setup-${version}.exe`
const windowsIt = process.platform === 'win32' ? it : it.skip
const roots: string[] = []

interface WorkflowStep { name: string, condition: string, pwsh: boolean, run: string }

function workflowSteps(workflow: string): WorkflowStep[] {
  const source = readFileSync(path.join(repositoryRoot, workflow), 'utf8').replaceAll('\r\n', '\n')
  return source.split(/^ {2}(?=[\w-]+:\n)/mu).flatMap(job => {
    const [header, ...steps] = job.split(/^ {6}- /mu)
    const defaultShell = /^ {4}defaults:\n {6}run:\n {8}shell: (\S+)$/mu.exec(header)?.[1]
      ?? (/^ {4}runs-on: windows-/mu.test(header) ? 'pwsh' : 'bash')
    return steps.map(step => {
      const field = (name: string) => new RegExp(`^(?: {8})?${name}: (.*)$`, 'mu').exec(step)?.[1] ?? ''
      const block = /^ {8}run: \|\n((?: {10}.*\n|\n)*)/mu.exec(`${step}\n`)?.[1]
      return {
        name: field('name'),
        condition: field('if'),
        pwsh: (field('shell') || defaultShell) === 'pwsh',
        run: block === undefined ? field('run') : block.replace(/^ {10}/gmu, ''),
      }
    })
  })
}

function nativeCallCount(script: string) {
  return [...script.matchAll(/(?:^|[;|({=])\s*(?:&\s*)?(?:node|pnpm|npm|npx|git|gh|powershell|pwsh|cmd)(?:\.exe|\.cmd)?\s/gimu)].length
}

function namedStep(name: string) {
  const step = workflowSteps(windowsWorkflow).find(candidate => candidate.name === name)
  if (!step) throw new Error(`Missing workflow step: ${name}`)
  return step
}

function runStep(step: WorkflowStep, { cwd, env, inputs }: { cwd: string, env: Record<string, string>, inputs: Record<string, string> }) {
  const body = step.run.replace(/\$\{\{ inputs\.(\w+) \}\}/gu, (_, name: string) => inputs[name])
  expect(body).not.toContain('${{')
  const script = path.join(env.RUNNER_TEMP, 'step.ps1')
  writeFileSync(script, `$ErrorActionPreference = 'stop'\n${body}\nif ((Test-Path -LiteralPath variable:\\LASTEXITCODE)) { exit $LASTEXITCODE }\n`)
  return spawnSync('pwsh', ['-NoProfile', '-command', `. '${script}'`], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })
}

function writeJson(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

function workspace() {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'qualification-steps-')))
  roots.push(root)
  const cwd = path.join(root, 'checkout')
  const runnerTemp = path.join(root, 'temp')
  mkdirSync(runnerTemp, { recursive: true })
  for (const file of ['package.json', 'pnpm-lock.yaml', '.release/release-profile.json', '.release/scripts', 'scripts/release-evidence-v2.mjs', 'scripts/canonical-pnpm-lockfile-hash.mjs']) {
    cpSync(path.join(repositoryRoot, file), path.join(cwd, file), { recursive: true })
  }
  return { cwd, runnerTemp }
}

const run = { id: '303', attempt: '1', actor: 'release-operator', event: 'workflow_dispatch', repository: 'EthanYoQ/Pagekin' }
const commit = 'c'.repeat(40)

function builtRelease() {
  const { cwd, runnerTemp } = workspace()
  const evidenceRoot = path.join(runnerTemp, 'evidence')
  const commonRoot = path.join(runnerTemp, 'windows-qualified')
  const releaseRoot = path.join(cwd, 'release', version)
  initializeReleaseEvidence({
    platform: 'windows', evidenceRoot, repository: run.repository, commit, runId: run.id, runAttempt: run.attempt,
    runnerLabel: 'windows-2022', imageOS: 'win22', imageVersion: '20261207.389',
    workflowPath: QUALIFICATION_WORKFLOWS.windows.path, workflowName: QUALIFICATION_WORKFLOWS.windows.name,
    actor: run.actor, event: run.event, dispatchInputs: {}, root: cwd,
    expectedNodeVersion: process.versions.node, expectedPnpmVersion: '11.11.0',
  })
  recordQualificationCommands(evidenceRoot, 'windows', cwd)
  const frozen = spawnSync(process.execPath, [
    '.release/scripts/freeze-release-contract.mjs', '--repository', run.repository, '--expected-sha', commit,
    '--tag', `v${version}`, '--version', version, '--profile', '.release/release-profile.json', '--output-root', commonRoot,
    '--platform', 'windows', '--run-id', run.id, '--run-attempt', run.attempt,
    '--workflow', QUALIFICATION_WORKFLOWS.windows.path, '--actor', run.actor, '--event', run.event,
  ], { cwd, encoding: 'utf8' })
  expect(frozen.status, frozen.stderr).toBe(0)

  mkdirSync(path.join(releaseRoot, 'win-unpacked'), { recursive: true })
  for (const file of [installer, `${installer}.blockmap`, 'latest.yml', 'builder-debug.yml', 'win-unpacked/app.exe']) {
    writeFileSync(path.join(releaseRoot, file), `${file} bytes`)
  }
  for (const kind of ['packaged-vector-smoke', 'packaged-official-homepage-smoke']) {
    writeJson(path.join(releaseRoot, 'qualification', `${kind}.json`), { schemaVersion: 1, kind })
  }
  for (const file of ACCEPTANCE_PROFILES.windows) {
    const name = path.posix.basename(file, '.json')
    writeJson(path.join(evidenceRoot, 'acceptance', `${name}.json`), windowsAcceptanceReceipt(releaseRoot, version, name))
  }
  return { cwd, runnerTemp, evidenceRoot, commonRoot, releaseRoot }
}

function runFinalize(built: ReturnType<typeof builtRelease>, env: Record<string, string> = {}) {
  return runStep(namedStep('Finalize Windows release evidence'), {
    cwd: built.cwd,
    env: {
      RUNNER_TEMP: built.runnerTemp,
      AI_NOVEL_RELEASE_EVIDENCE_ROOT: built.evidenceRoot,
      AI_NOVEL_COMMON_EVIDENCE_ROOT: built.commonRoot,
      GITHUB_REPOSITORY: run.repository,
      GITHUB_RUN_ID: run.id,
      GITHUB_RUN_ATTEMPT: run.attempt,
      GITHUB_ACTOR: run.actor,
      GITHUB_EVENT_NAME: run.event,
      ...env,
    },
    inputs: { release_version: version, expected_sha: commit, profile_path: '.release/release-profile.json' },
  })
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Windows qualification steps', () => {
  windowsIt('verifies the exact bundle and publishes evidence when packaging leaves extra files behind', () => {
    const built = builtRelease()
    const result = runFinalize(built)

    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toMatchObject({
      platform: 'windows',
      releaseFiles: [installer, `${installer}.blockmap`, 'latest.yml'],
    })
    expect(listTemporaryDirectory(path.join(built.commonRoot, 'release-bundle')).map(entry => entry.name).sort())
      .toEqual([installer, `${installer}.blockmap`, 'latest.yml'].sort())
  }, 120_000)

  windowsIt('fails the finalize step when bundle verification rejects the run identity', () => {
    const built = builtRelease()
    const result = runFinalize(built, { GITHUB_RUN_ATTEMPT: '2' })

    expect(result.stderr).toContain('run attempt does not match')
    expect(result.status).not.toBe(0)
    expect(existsSync(path.join(built.commonRoot, 'release-bundle'))).toBe(false)
  }, 120_000)

  windowsIt('fails the initialize step when release evidence cannot be initialized', () => {
    const { cwd, runnerTemp } = workspace()
    const git = (...argumentsList: string[]) => {
      const result = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...argumentsList], { cwd, encoding: 'utf8' })
      expect(result.status, result.stderr).toBe(0)
      return result.stdout.trim()
    }
    git('init', '--quiet')
    git('add', 'package.json', '.release/release-profile.json')
    git('commit', '--quiet', '--no-verify', '-m', 'fixture')
    writeJson(path.join(runnerTemp, `ai-novel-release-evidence-${run.id}`, 'release-contract.json'), {})
    const step = namedStep('Initialize frozen Windows release evidence')
    const result = runStep({ ...step, run: step.run.replaceAll('22.23.1', process.versions.node) }, {
      cwd,
      env: {
        RUNNER_TEMP: runnerTemp,
        GITHUB_ENV: path.join(runnerTemp, 'github.env'),
        EXPECTED_SHA: git('rev-parse', 'HEAD'),
        RELEASE_TAG: `v${version}`,
        RELEASE_VERSION: version,
        PROFILE_PATH: '.release/release-profile.json',
        GITHUB_REPOSITORY: run.repository,
        GITHUB_RUN_ID: run.id,
        GITHUB_RUN_ATTEMPT: run.attempt,
        GITHUB_ACTOR: run.actor,
        GITHUB_EVENT_NAME: run.event,
        ImageOS: 'win22',
        ImageVersion: '20261207.389',
      },
      inputs: {},
    })

    expect(result.stderr).toContain('Release evidence has already been initialized')
    expect(result.status).not.toBe(0)
  }, 120_000)

  it('rejects a projected bundle that gains one extra file', () => {
    const { cwd, evidenceRoot, releaseRoot, runnerTemp } = builtRelease()
    finalizeReleaseEvidence({ platform: 'windows', evidenceRoot, releaseRoot })
    const outputRoot = path.join(runnerTemp, 'projected')
    projectLegacyQualificationBundle({ platform: 'windows', version, sourceRoot: releaseRoot, outputRoot, profilePath: path.join(cwd, '.release', 'release-profile.json') })
    const verify = () => verifyQualificationBundle({
      platform: 'windows', bundleRoot: outputRoot, expectedCommit: commit, version, expectedRunAttempt: 1,
      expectedLockfileSha256: canonicalPnpmLockfileSha256(path.join(cwd, 'pnpm-lock.yaml')),
    })

    expect(verify().releaseFiles).toEqual([installer, `${installer}.blockmap`, 'latest.yml'])
    writeFileSync(path.join(outputRoot, 'unexpected.txt'), 'unexpected')
    expect(verify).toThrow('Qualification bundle file set is not exact')
  }, 120_000)

  it('stops every multi-command pwsh step at its first failing command', () => {
    const stopOnFailure = '$PSNativeCommandUseErrorActionPreference = $true'
    const multiCommand = repoSourceFiles('.github/workflows')
      .flatMap(workflowSteps)
      .filter(step => step.pwsh && step.condition !== '${{ failure() }}' && nativeCallCount(step.run) > 1)

    expect(nativeCallCount('node.exe first.mjs\n$value = & Node second.mjs\n')).toBe(2)
    expect(multiCommand.map(step => step.name)).toEqual(expect.arrayContaining([
      'Initialize frozen Windows release evidence',
      'Finalize Windows release evidence',
    ]))
    for (const step of multiCommand) expect(step.run.split('\n')[0], step.name).toBe(stopOnFailure)
  })
})
