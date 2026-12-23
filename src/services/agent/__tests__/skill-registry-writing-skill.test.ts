import { createHash } from 'node:crypto'
import { getBuiltinWritingSkills, readBuiltinWritingSkill } from '../../../shared/builtin-writing-skills'
import { inspectWritingSkillMarkdown } from '../../../shared/writing-skills'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shown } from '../../../i18n/__tests__/shown-locale'

const invoke = vi.fn()

vi.mock('../../ipc-client', () => ({ ipc: { invoke } }))
vi.mock('../../../stores/project-store', () => ({
  useProjectStore: { getState: () => ({ currentProject: null }) },
}))

describe('writing skill registry identity and tool exposure', () => {
  beforeEach(() => invoke.mockReset())

  it('uses the shared frontmatter parser so quoted names produce bindable ids without quotes', async () => {
    invoke.mockResolvedValue([{
      name: 'quoted-skill',
      baseDir: 'managed://skills/quoted-skill',
      filePath: 'managed://skills/quoted-skill/SKILL.md',
      content: '---\nname: "quoted-skill"\ndescription: "Quoted metadata"\nstage: "drafting"\n---\nUse concrete action.',
    }])

    const { skillRegistry } = await import('../skill-registry')
    await skillRegistry.loadAll()

    expect(skillRegistry.getById('user:quoted-skill')).toMatchObject({
      metadata: { name: 'quoted-skill', description: 'Quoted metadata' },
    })
    expect(skillRegistry.getById('user:"quoted-skill"')).toBeUndefined()
  })

  it('loads a user folder skill as one bindable prompt with its cited references merged', async () => {
    invoke.mockResolvedValue([{
      name: 'scene-voice',
      baseDir: 'managed://skills/scene-voice',
      filePath: 'managed://skills/scene-voice/SKILL.md',
      content: '---\nname: scene-voice\ndescription: Voice\n---\nFollow references/voice.md.',
      bundle: { status: 'intact', files: [{ path: 'references/voice.md', content: 'Stay in close third person.' }] },
    }])

    const { skillRegistry } = await import('../skill-registry')
    await skillRegistry.loadAll()

    const skill = skillRegistry.getById('user:scene-voice')
    expect(skill?.writingSkill).toMatchObject({ compatible: true, bundledFiles: ['references/voice.md'] })
    expect(skill?.content).toContain('Stay in close third person.')
  })

  it('lists a user skill whose installed reference files were damaged as unbindable', async () => {
    invoke.mockResolvedValue([{
      name: 'scene-voice',
      baseDir: 'managed://skills/scene-voice',
      filePath: 'managed://skills/scene-voice/SKILL.md',
      content: '---\nname: scene-voice\ndescription: Voice\n---\nFollow references/voice.md.',
      bundle: { status: 'damaged' },
    }])

    const { skillRegistry } = await import('../skill-registry')
    await skillRegistry.loadAll()

    expect(skillRegistry.getById('user:scene-voice')?.writingSkill).toMatchObject({ compatible: false, reasons: expect.arrayContaining(['bundle-damaged']) })
  })

  it('serializes atomic reloads without exposing a cleared or partial registry', async () => {
    const deferred = <T,>() => {
      let resolve!: (value: T) => void
      const promise = new Promise<T>(next => { resolve = next })
      return { promise, resolve }
    }
    const firstUserRead = deferred<unknown[]>()
    const secondUserRead = deferred<unknown[]>()
    const { parseSkillMd, skillRegistry } = await import('../skill-registry')
    const previous = parseSkillMd(
      '---\nname: previous-user-skill\ndescription: Previous\nstage: drafting\n---\nKeep prior content.',
      'previous-user-skill',
      'user',
      'managed://skills/previous-user-skill',
      'managed://skills/previous-user-skill/SKILL.md',
    )!
    skillRegistry.clear()
    skillRegistry.register(previous)
    invoke
      .mockReturnValueOnce(firstUserRead.promise)
      .mockReturnValueOnce(secondUserRead.promise)

    const firstLoad = skillRegistry.loadAll()
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce())
    const secondLoad = skillRegistry.loadAll()

    expect(invoke).toHaveBeenCalledOnce()
    expect(skillRegistry.getById('user:previous-user-skill')).toBe(previous)

    firstUserRead.resolve([])
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2))
    secondUserRead.resolve([])
    await Promise.all([firstLoad, secondLoad])
    expect(skillRegistry.getById('builtin:long-form-continuity')).toBeDefined()
  })

  it('keeps same-named skills by stable id and does not expose external skills as legacy tools', async () => {
    invoke.mockResolvedValue([
      {
        name: 'writing-coach',
        baseDir: 'managed://skills/writing-coach',
        filePath: 'managed://skills/writing-coach/SKILL.md',
        content: '---\nname: writing-coach\ndescription: User writing coach\nstage: refinement\n---\nUse concrete prose.',
      },
      {
        name: 'scene-craft',
        baseDir: 'managed://skills/scene-craft',
        filePath: 'managed://skills/scene-craft/SKILL.md',
        content: '---\nname: scene-craft\ndescription: Scene craft\nstage: drafting\n---\nUse concrete action.',
      },
    ])

    const { skillRegistry } = await import('../skill-registry')
    const { toolRegistry } = await import('../tool-registry')
    await skillRegistry.loadAll()

    expect(skillRegistry.getById('builtin:writing-coach')?.source).toBe('builtin')
    expect(skillRegistry.getById('user:writing-coach')?.source).toBe('user')
    expect(toolRegistry.get('skill__scene-craft')).toBeUndefined()
  })

  it('keeps every real built-in Skill in the English tool catalog and execution without Chinese copy', async () => {
    invoke.mockResolvedValue([])
    const { skillRegistry } = await import('../skill-registry')
    const { toolRegistry } = await import('../tool-registry')
    await skillRegistry.loadAll()

    const builtins = skillRegistry.listBySource('builtin')
    const prompt = toolRegistry.generateToolPrompt('en-US', tool => tool.source === 'skill')

    expect(builtins.length).toBeGreaterThan(2)
    expect(prompt).toContain('Reviews a chapter for plot logic')
    for (const skill of builtins) {
      const tool = toolRegistry.get(`skill__${skill.metadata.name}`)
      expect(prompt).toContain(`skill__${skill.metadata.name}`)
      expect(tool, skill.metadata.name).toBeDefined()
      const result = await tool!.execute({ args: 'Chapter 1' }, {
        projectSession: null,
        selectedModelId: 'model-a',
        uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'),
        writingLanguage: 'en-US',
      })
      expect(`${result.content}\n${result.error ?? ''}`, skill.metadata.name)
        .not.toMatch(/[\u3400-\u9fff]/u)
    }
    expect(prompt).not.toMatch(/[\u3400-\u9fff]/u)
  })

  it('uses directory names as unique external skill ids even when frontmatter names differ or collide', async () => {
    invoke.mockResolvedValue([
      {
        name: 'legacy-foo',
        baseDir: 'managed://skills/legacy-foo',
        filePath: 'managed://skills/legacy-foo/SKILL.md',
        content: '---\nname: foo-alt\ndescription: First alt\nstage: drafting\n---\nUse concrete beats.',
      },
      {
        name: 'legacy-bar',
        baseDir: 'managed://skills/legacy-bar',
        filePath: 'managed://skills/legacy-bar/SKILL.md',
        content: '---\nname: foo-alt\ndescription: Second alt\nstage: drafting\n---\nKeep pacing tight.',
      },
    ])

    const { skillRegistry } = await import('../skill-registry')
    await skillRegistry.loadAll()

    expect(skillRegistry.getById('user:legacy-foo')).toMatchObject({
      directoryName: 'legacy-foo',
      skillId: 'user:legacy-foo',
      metadata: { name: 'foo-alt', description: 'First alt' },
    })
    expect(skillRegistry.getById('user:legacy-bar')).toMatchObject({
      directoryName: 'legacy-bar',
      skillId: 'user:legacy-bar',
      metadata: { name: 'foo-alt', description: 'Second alt' },
    })
    expect(skillRegistry.getById('user:foo-alt')).toBeUndefined()
  })

  it('marks external skills with invalid directory names incompatible without forming bindable ids', async () => {
    invoke.mockResolvedValue([
      {
        name: '中文技能',
        baseDir: 'managed://skills/中文技能',
        filePath: 'managed://skills/中文技能/SKILL.md',
        content: '---\nname: valid-frontmatter\ndescription: Non-ASCII folder\nstage: drafting\n---\nKeep action concrete.',
      },
      {
        name: 'my skill',
        baseDir: 'managed://skills/my skill',
        filePath: 'managed://skills/my skill/SKILL.md',
        content: '---\nname: space-folder\ndescription: Spaced folder\nstage: drafting\n---\nKeep action concrete.',
      },
    ])

    const { skillRegistry } = await import('../skill-registry')
    await skillRegistry.loadAll()

    const userSkills = skillRegistry.listBySource('user')
    expect(userSkills).toHaveLength(2)
    for (const dir of ['中文技能', 'my skill']) {
      const skill = userSkills.find(entry => entry.directoryName === dir)
      expect(skill, dir).toBeDefined()
      expect(skill?.writingSkill.compatible).toBe(false)
      expect(skill?.writingSkill.reasons).toContain('invalid-directory-name')
      expect(skill?.skillId).not.toMatch(/^(?:builtin|user|project):/u)
    }
    expect(skillRegistry.getById('user:valid-frontmatter')).toBeUndefined()
    expect(skillRegistry.getById('user:space-folder')).toBeUndefined()
  })

})


it('pure builtin data keeps all seven skills bilingual, self-contained, and under 8192 bytes', async () => {
  invoke.mockResolvedValue([])
  const { skillRegistry } = await import('../skill-registry')
  await skillRegistry.loadAll()
  const data = getBuiltinWritingSkills()
  expect(data).toHaveLength(7)
  const legacyToolPattern = /\b(?:read_drafts|read_architecture|read_project_state|read_characters|list_chapters)\b/u
  for (const entry of data) {
    expect(entry.writingSkill?.compatible, entry.metadata.name).toBe(true)
    expect(entry.writingSkill?.reasons, entry.metadata.name).toEqual([])
    expect(skillRegistry.getById(`builtin:${entry.metadata.name}`)).toMatchObject({
      directoryName: entry.metadata.name,
      skillId: `builtin:${entry.metadata.name}`,
    })
    for (const language of ['zh-CN', 'en-US'] as const) {
      const raw = readBuiltinWritingSkill(entry.metadata.name, language)
      expect(raw, `${entry.metadata.name}:${language}`).toBeDefined()
      const inspected = inspectWritingSkillMarkdown(raw!)
      expect(inspected.metadata).toEqual(entry.writingSkill!.metadata)
      expect(inspected.content).toBe(entry.localizedContent?.[language] ?? entry.content)
      expect(inspected.compatible, `${entry.metadata.name}:${language}`).toBe(true)
      expect(inspected.reasons, `${entry.metadata.name}:${language}`).toEqual([])
      expect(inspected.utf8Bytes, `${entry.metadata.name}:${language}`).toBeLessThan(8192)
      expect(inspected.content, `${entry.metadata.name}:${language}`).not.toMatch(legacyToolPattern)
      if (language === 'en-US') {
        expect(inspected.content, entry.metadata.name).not.toMatch(/[\u3400-\u9fff]/u)
      }
    }
  }
  data[0].content = '被修改的副本'
  expect(getBuiltinWritingSkills()[0].content).not.toBe(data[0].content)
  expect(readBuiltinWritingSkill('不存在', 'zh-CN')).toBeUndefined()
})
