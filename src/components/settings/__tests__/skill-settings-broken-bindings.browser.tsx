import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { InstalledWritingSkillBundle, WritingSkillStage } from '../../../shared/writing-skills'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import SkillSettings from '../SkillSettings'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface MockUserSkillEntry {
  name: string
  baseDir: string
  filePath: string
  content: string
  bundle?: InstalledWritingSkillBundle
}

const PROJECT_PATH = 'C:/novels/broken-skill-project'
const BINDING_FILE = `${PROJECT_PATH}/.ai-novel/writing-skills.json`

let root: Root | undefined
let container: HTMLDivElement | undefined
const invoke = vi.fn()
const originalProjectState = useProjectStore.getState()
const originalLocaleState = useLocaleStore.getState()

function setupScenario(options: {
  locale?: 'zh-CN' | 'en-US' | 'ja-JP'
  writingLanguage?: 'zh-CN' | 'en-US'
  userSkills?: MockUserSkillEntry[]
  bindings?: Partial<Record<WritingSkillStage, string>>
}) {
  let persistedBindings: Partial<Record<WritingSkillStage, string>> = { ...(options.bindings ?? {}) }
  const userSkills = options.userSkills ?? []

  invoke.mockReset()
  invoke.mockImplementation(async (channel: string, target?: string, content?: string) => {
    if (channel === 'skills:list-user') return userSkills
    if (channel === 'fs:list-dir') return []
    if (channel === 'fs:check-exists') return target === BINDING_FILE
    if (channel === 'fs:read-file' && target === BINDING_FILE) {
      return { success: true, content: JSON.stringify({ version: 1, bindings: persistedBindings }) }
    }
    if (channel === 'fs:write-file' && target === BINDING_FILE && typeof content === 'string') {
      persistedBindings = (JSON.parse(content) as { bindings: Partial<Record<WritingSkillStage, string>> }).bindings
      return { success: true }
    }
    if (channel === 'skills:uninstall-user') return { success: true }
    if (channel === 'config:set') return { success: true }
    throw new Error(`Unexpected IPC channel ${channel}`)
  })

  useLocaleStore.setState({ locale: options.locale ?? 'zh-CN' })
  useProjectStore.setState({
    currentProject: {
      id: 'broken-skill-project',
      name: 'Broken skill project',
      path: PROJECT_PATH,
      sessionLease: 'broken-skill-lease',
      novelConfig: { writingLanguage: options.writingLanguage ?? 'zh-CN' },
    } as never,
  })

  return {
    getBindings: () => persistedBindings,
  }
}

async function mountSettings() {
  if (root) {
    await act(async () => root?.unmount())
  }
  if (!container) {
    container = document.createElement('div')
    document.body.append(container)
  }
  root = createRoot(container)
  await act(async () => root?.render(<SkillSettings />))
  await act(async () => {
    await vi.waitFor(() => expect(container?.querySelector('option[value^="builtin:"]')).not.toBeNull())
  })
}

beforeEach(() => {
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: () => () => {}, once: () => {}, send: () => {} },
  })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  useProjectStore.setState(originalProjectState)
  useLocaleStore.setState(originalLocaleState)
  vi.restoreAllMocks()
})

describe('skill settings broken bindings (#1419)', () => {
  it('shows a disabled placeholder, missing-skill reason, and one-click clear for a deleted bound skill', async () => {
    const state = setupScenario({
      locale: 'zh-CN',
      bindings: { drafting: 'user:deleted-style', planning: 'builtin:long-form-continuity' },
    })
    await mountSettings()

    const drafting = container!.querySelector<HTMLSelectElement>('select[aria-label="章节正文 Skill"]')!
    expect(drafting.value).toBe('user:deleted-style')
    const placeholder = drafting.querySelector<HTMLOptionElement>('option[value="user:deleted-style"]')
    expect(placeholder).not.toBeNull()
    expect(placeholder?.disabled).toBe(true)

    const alert = page.getByRole('alert', { name: '章节正文失效绑定' })
    await expect.element(alert).toBeVisible()
    await expect.element(alert.getByText(/user:deleted-style/u)).toBeVisible()

    await act(async () => alert.getByRole('button', { name: '清除失效绑定' }).click())

    await vi.waitFor(() => expect(drafting.value).toBe(''))
    expect(drafting.querySelector('option[value="user:deleted-style"]')).toBeNull()
    expect(page.getByRole('alert', { name: '章节正文失效绑定' }).query()).toBeNull()
    expect(state.getBindings()).toEqual({ planning: 'builtin:long-form-continuity' })
  })

  it('shows the damaged-bundle reason and clears a damaged bound skill', async () => {
    const state = setupScenario({
      locale: 'zh-CN',
      bindings: { review: 'user:damaged-voice' },
      userSkills: [{
        name: 'damaged-voice',
        baseDir: 'managed://skills/damaged-voice',
        filePath: 'managed://skills/damaged-voice/SKILL.md',
        content: '---\nname: damaged-voice\ndescription: Damaged bundle\n---\nFollow references/voice.md.',
        bundle: { status: 'damaged' },
      }],
    })
    await mountSettings()

    const review = container!.querySelector<HTMLSelectElement>('select[aria-label="AI 审稿 Skill"]')!
    expect(review.value).toBe('user:damaged-voice')
    expect(review.selectedOptions[0]?.disabled).toBe(true)

    const alert = page.getByRole('alert', { name: 'AI 审稿失效绑定' })
    await expect.element(alert).toBeVisible()
    await expect.element(alert.getByText(/安装的附带文件缺失或已被改动/u)).toBeVisible()

    await act(async () => alert.getByRole('button', { name: '清除失效绑定' }).click())
    await vi.waitFor(() => expect(review.value).toBe(''))
    expect(state.getBindings()).toEqual({})
  })

  it.each([
    ['relative-reference', '---\nname: bad-ref\n---\nRead references/missing.md before writing.', /引用了未随 Skill 提供的文件/u],
    ['script-dependency', '---\nname: bad-script\n---\nRun scripts/check.py before writing.', /依赖脚本/u],
    ['hook-dependency', '---\nname: bad-hook\n---\nInstall hooks/pre.sh before writing.', /依赖 hook/u],
    ['subagent-dependency', '---\nname: bad-sub\n---\nDelegate to a subagent for review.', /依赖子代理/u],
    ['tool-dependency', '---\nname: bad-tool\n---\nUse the read_file tool before writing.', /依赖工具调用/u],
    ['content-too-large', `---\nname: bad-size\n---\n${'a'.repeat(65 * 1024)}`, /内容超过 64 KiB/u],
  ] as const)('surfaces compatibility reason %s for an incompatible bound skill', async (reasonKey, content, pattern) => {
    const dirName = `incompat-${reasonKey}`
    setupScenario({
      locale: 'zh-CN',
      bindings: { planning: `user:${dirName}` },
      userSkills: [{
        name: dirName,
        baseDir: `managed://skills/${dirName}`,
        filePath: `managed://skills/${dirName}/SKILL.md`,
        content,
      }],
    })
    await mountSettings()

    const planning = container!.querySelector<HTMLSelectElement>('select[aria-label="设定与规划 Skill"]')!
    expect(planning.value).toBe(`user:${dirName}`)
    expect(planning.selectedOptions[0]?.disabled).toBe(true)

    const alert = page.getByRole('alert', { name: '设定与规划失效绑定' })
    await expect.element(alert).toBeVisible()
    await expect.element(alert.getByText(pattern)).toBeVisible()
  })

  it('diagnoses an invalid directory name bound via legacy frontmatter name', async () => {
    const state = setupScenario({
      locale: 'zh-CN',
      bindings: { drafting: 'user:bad-dir-skill' },
      userSkills: [{
        name: 'bad dir',
        baseDir: 'managed://skills/bad dir',
        filePath: 'managed://skills/bad dir/SKILL.md',
        content: '---\nname: bad-dir-skill\ndescription: Invalid directory\n---\nKeep prose concrete.',
      }],
    })
    await mountSettings()

    const drafting = container!.querySelector<HTMLSelectElement>('select[aria-label="章节正文 Skill"]')!
    expect(drafting.value).toBe('user:bad-dir-skill')
    expect(drafting.selectedOptions[0]?.disabled).toBe(true)

    const alert = page.getByRole('alert', { name: '章节正文失效绑定' })
    await expect.element(alert).toBeVisible()
    await expect.element(alert.getByText(/目录名包含不支持的字符/u)).toBeVisible()

    await act(async () => alert.getByRole('button', { name: '清除失效绑定' }).click())
    await vi.waitFor(() => expect(drafting.value).toBe(''))
    expect(state.getBindings()).toEqual({})
  })

  it('excludes mismatched-language skills from selectable options and flags an existing language-mismatched binding', async () => {
    const state = setupScenario({
      locale: 'en-US',
      writingLanguage: 'zh-CN',
      bindings: { refinement: 'user:english-only' },
      userSkills: [{
        name: 'english-only',
        baseDir: 'managed://skills/english-only',
        filePath: 'managed://skills/english-only/SKILL.md',
        content: '---\nname: english-only\ndescription: English prose polish\nlanguage: en-US\n---\nPolish English prose.',
      }],
    })
    await mountSettings()

    const planning = container!.querySelector<HTMLSelectElement>('select[aria-label="Planning skill"]')!
    expect(planning.querySelector('option[value="user:english-only"]')).toBeNull()

    const refinement = container!.querySelector<HTMLSelectElement>('select[aria-label="Revision and pre-final polish skill"]')!
    expect(refinement.value).toBe('user:english-only')
    expect(refinement.selectedOptions[0]?.disabled).toBe(true)

    const alert = page.getByRole('alert', { name: 'Revision and pre-final polish invalid binding' })
    await expect.element(alert).toBeVisible()
    await expect.element(alert.getByText(/target language does not match/u)).toBeVisible()

    await act(async () => alert.getByRole('button', { name: 'Clear invalid binding' }).click())
    await vi.waitFor(() => expect(refinement.value).toBe(''))
    expect(state.getBindings()).toEqual({})
  })

  it('flags an ambiguous legacy frontmatter-name binding and lists conflicting directories', async () => {
    setupScenario({
      locale: 'zh-CN',
      bindings: { drafting: 'user:shared-alias' },
      userSkills: [
        {
          name: 'dir-alpha',
          baseDir: 'managed://skills/dir-alpha',
          filePath: 'managed://skills/dir-alpha/SKILL.md',
          content: '---\nname: shared-alias\nlanguage: bilingual\n---\nRule alpha.',
        },
        {
          name: 'dir-beta',
          baseDir: 'managed://skills/dir-beta',
          filePath: 'managed://skills/dir-beta/SKILL.md',
          content: '---\nname: shared-alias\nlanguage: bilingual\n---\nRule beta.',
        },
      ],
    })
    await mountSettings()

    const drafting = container!.querySelector<HTMLSelectElement>('select[aria-label="章节正文 Skill"]')!
    expect(drafting.value).toBe('user:shared-alias')
    expect(drafting.selectedOptions[0]?.disabled).toBe(true)

    const alert = page.getByRole('alert', { name: '章节正文失效绑定' })
    await expect.element(alert).toBeVisible()
    await expect.element(alert.getByText(/dir-alpha/u)).toBeVisible()
    await expect.element(alert.getByText(/dir-beta/u)).toBeVisible()
  })

  it('clears a legacy frontmatter-name binding when uninstalling its resolved user skill directory without touching exact-directory bindings', async () => {
    const state = setupScenario({
      locale: 'en-US',
      bindings: {
        drafting: 'user:frontmatter-alias',
        planning: 'builtin:long-form-continuity',
      },
      userSkills: [{
        name: 'legacy-dir',
        baseDir: 'managed://skills/legacy-dir',
        filePath: 'managed://skills/legacy-dir/SKILL.md',
        content: '---\nname: frontmatter-alias\ndescription: Legacy alias skill\nlanguage: bilingual\n---\nKeep prose grounded.',
      }],
    })
    await mountSettings()

    const drafting = container!.querySelector<HTMLSelectElement>('select[aria-label="Chapter drafting skill"]')!
    expect(drafting.value).toBe('user:legacy-dir')

    await act(async () => page.getByRole('button', { name: 'Uninstall frontmatter-alias' }).click())
    await act(async () => page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click())

    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('skills:uninstall-user', 'legacy-dir'))
    expect(state.getBindings()).toEqual({ planning: 'builtin:long-form-continuity' })
  })

  it('does not clear an exact-directory binding when uninstalling another directory that shares its frontmatter name', async () => {
    const state = setupScenario({
      locale: 'en-US',
      bindings: {
        drafting: 'user:shared-name',
      },
      userSkills: [
        {
          name: 'shared-name',
          baseDir: 'managed://skills/shared-name',
          filePath: 'managed://skills/shared-name/SKILL.md',
          content: '---\nname: shared-name\ndescription: Exact directory skill\nlanguage: bilingual\n---\nExact rule.',
        },
        {
          name: 'other-dir',
          baseDir: 'managed://skills/other-dir',
          filePath: 'managed://skills/other-dir/SKILL.md',
          content: '---\nname: shared-name\ndescription: Other directory skill\nlanguage: bilingual\n---\nOther rule.',
        },
      ],
    })
    await mountSettings()

    const uninstallButtons = container!.querySelectorAll<HTMLButtonElement>('button[aria-label="Uninstall shared-name"]')
    expect(uninstallButtons).toHaveLength(2)
    await act(async () => uninstallButtons[1].click())
    await act(async () => page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click())

    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('skills:uninstall-user', 'other-dir'))
    expect(state.getBindings()).toEqual({ drafting: 'user:shared-name' })
  })
})
