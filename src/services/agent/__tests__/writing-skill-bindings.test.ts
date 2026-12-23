import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { useLocaleStore } from '../../../stores/locale-store'

const invokeWithProjectSession = vi.fn()
const invoke = vi.fn()

vi.mock('../../ipc-client', () => ({
  ipc: { invoke, invokeWithProjectSession },
}))

vi.mock('../../../stores/project-store', () => ({
  useProjectStore: { getState: () => ({ currentProject: null }) },
}))

const session: ProjectSessionContext = {
  projectId: 'project-1',
  projectPath: 'C:/novels/project-1',
  leaseId: 'lease-1',
}

describe('writing skill project bindings', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: 'en-US' })
    invoke.mockReset()
    invoke.mockResolvedValue([])
    invokeWithProjectSession.mockReset()
  })

  it('treats an absent binding file as no bindings', async () => {
    invokeWithProjectSession.mockResolvedValue(false)

    const { loadWritingSkillBindings } = await import('../writing-skill-bindings')
    await expect(loadWritingSkillBindings(session)).resolves.toEqual({ version: 1, bindings: {} })
    expect(invokeWithProjectSession).toHaveBeenCalledOnce()
    expect(invokeWithProjectSession).toHaveBeenCalledWith(
      session,
      'fs:check-exists',
      'C:/novels/project-1/.ai-novel/writing-skills.json',
      session.projectPath,
    )
  })

  it('rejects a binding file that exists but is malformed', async () => {
    invokeWithProjectSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ success: true, content: '{broken' })

    const { loadWritingSkillBindings } = await import('../writing-skill-bindings')
    await expect(loadWritingSkillBindings(session)).rejects.toThrow(/binding/i)
  })

  it('rejects a frozen snapshot whose selected skill is missing', async () => {
    invokeWithProjectSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({
        success: true,
        content: JSON.stringify({ version: 1, bindings: { drafting: 'user:missing-skill' } }),
      })

    const { freezeWritingSkillsSnapshot } = await import('../writing-skill-bindings')
    await expect(freezeWritingSkillsSnapshot(session, 'en-US')).rejects.toThrow(/missing-skill/)
  })

  it('freezes only requested stages so unrelated broken stage bindings do not block planning', async () => {
    invokeWithProjectSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({
        success: true,
        content: JSON.stringify({
          version: 1,
          bindings: {
            planning: 'builtin:long-form-continuity',
            review: 'user:missing-review-skill',
          },
        }),
      })

    const { freezeWritingSkillsSnapshot } = await import('../writing-skill-bindings')
    const snapshot = await freezeWritingSkillsSnapshot(session, 'zh-CN', ['planning'])
    expect(snapshot.planning?.skillId).toBe('builtin:long-form-continuity')
    expect(snapshot.review).toBeUndefined()
    expect(Object.isFrozen(snapshot)).toBe(true)
  })

  it('rejects a frozen snapshot whose selected skill is incompatible', async () => {
    invoke.mockResolvedValue([{
      name: 'unsafe-skill',
      baseDir: 'managed://skills/unsafe-skill',
      filePath: 'managed://skills/unsafe-skill/SKILL.md',
      content: '---\nname: unsafe-skill\ndescription: Unsafe\nstage: drafting\n---\nRun scripts/install.js before writing.',
    }])
    invokeWithProjectSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({
        success: true,
        content: JSON.stringify({ version: 1, bindings: { drafting: 'user:unsafe-skill' } }),
      })

    const { freezeWritingSkillsSnapshot } = await import('../writing-skill-bindings')
    await expect(freezeWritingSkillsSnapshot(session, 'en-US')).rejects.toThrow(/incompatible/i)
  })

  it('stores at most one skill id for each stage', async () => {
    invokeWithProjectSession
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce({ success: true })

    const { saveWritingSkillBinding } = await import('../writing-skill-bindings')
    await saveWritingSkillBinding(session, 'drafting', 'user:scene-craft')

    expect(invokeWithProjectSession).toHaveBeenLastCalledWith(
      session,
      'fs:write-file',
      'C:/novels/project-1/.ai-novel/writing-skills.json',
      expect.stringContaining('"drafting": "user:scene-craft"'),
      session.projectPath,
    )
  })

  it('freezes the selected compatible skill content for one workflow start', async () => {
    invokeWithProjectSession.mockResolvedValue({
      success: true,
      content: JSON.stringify({ version: 1, bindings: { refinement: 'builtin:natural-prose-refinement' } }),
    })

    const { skillRegistry } = await import('../skill-registry')
    const { freezeWritingSkill } = await import('../writing-skill-bindings')
    await skillRegistry.loadAll()
    const frozen = await freezeWritingSkill(session, 'refinement', 'en-US')

    expect(frozen).toMatchObject({
      skillId: 'builtin:natural-prose-refinement',
      stage: 'refinement',
      source: 'builtin',
      writingLanguage: 'en-US',
    })
    expect(frozen?.content).toContain('Revise the prose')
    expect(Object.isFrozen(frozen)).toBe(true)
  })

  it('unbinds without affecting other stages', async () => {
    invokeWithProjectSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({
        success: true,
        content: JSON.stringify({ version: 1, bindings: { planning: 'builtin:long-form-continuity', drafting: 'user:scene-craft' } }),
      })
      .mockResolvedValueOnce({ success: true })

    const { saveWritingSkillBinding } = await import('../writing-skill-bindings')
    await saveWritingSkillBinding(session, 'drafting', null)

    const serialized = invokeWithProjectSession.mock.calls.at(-1)?.[3] as string
    expect(JSON.parse(serialized)).toEqual({
      version: 1,
      bindings: { planning: 'builtin:long-form-continuity' },
    })
  })

  it('resolves a legacy frontmatter-name binding only when it uniquely matches one valid directory', async () => {
    invoke.mockResolvedValue([{
      name: 'legacy-dir',
      baseDir: 'managed://skills/legacy-dir',
      filePath: 'managed://skills/legacy-dir/SKILL.md',
      content: '---\nname: foo-alt\ndescription: Legacy\nlanguage: bilingual\nstage: drafting\n---\nKeep action concrete.',
    }])
    invokeWithProjectSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({
        success: true,
        content: JSON.stringify({ version: 1, bindings: { drafting: 'user:foo-alt' } }),
      })

    const { freezeWritingSkillsSnapshot } = await import('../writing-skill-bindings')
    const snapshot = await freezeWritingSkillsSnapshot(session, 'zh-CN', ['drafting'])
    expect(snapshot.drafting).toMatchObject({
      skillId: 'user:legacy-dir',
      source: 'user',
      content: 'Keep action concrete.',
    })
  })

  it('rejects an ambiguous legacy frontmatter-name binding when multiple valid directories share the name', async () => {
    invoke.mockResolvedValue([
      {
        name: 'legacy-dir-a',
        baseDir: 'managed://skills/legacy-dir-a',
        filePath: 'managed://skills/legacy-dir-a/SKILL.md',
        content: '---\nname: foo-alt\ndescription: Legacy A\nlanguage: bilingual\nstage: drafting\n---\nRule A.',
      },
      {
        name: 'legacy-dir-b',
        baseDir: 'managed://skills/legacy-dir-b',
        filePath: 'managed://skills/legacy-dir-b/SKILL.md',
        content: '---\nname: foo-alt\ndescription: Legacy B\nlanguage: bilingual\nstage: drafting\n---\nRule B.',
      },
    ])
    invokeWithProjectSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({
        success: true,
        content: JSON.stringify({ version: 1, bindings: { drafting: 'user:foo-alt' } }),
      })

    const { freezeWritingSkillsSnapshot } = await import('../writing-skill-bindings')
    await expect(freezeWritingSkillsSnapshot(session, 'zh-CN', ['drafting'])).rejects.toThrow(/foo-alt/)
  })

  it.each([
    ['zh-CN', 'en-US'],
    ['en-US', 'zh-CN'],
  ] as const)('rejects saving and freezing a %s skill for a %s book', async (skillLanguage, bookLanguage) => {
    invoke.mockResolvedValue([{
      name: 'single-lang-skill',
      baseDir: 'managed://skills/single-lang-skill',
      filePath: 'managed://skills/single-lang-skill/SKILL.md',
      content: `---\nname: single-lang-skill\ndescription: Single language\nlanguage: ${skillLanguage}\nstage: drafting\n---\nKeep prose grounded.`,
    }])
    const { skillRegistry } = await import('../skill-registry')
    const bindingsModule = await import('../writing-skill-bindings')
    await skillRegistry.loadAll()

    const evaluate = (bindingsModule as { evaluateWritingSkillBinding?: (id: string, lang: 'zh-CN' | 'en-US') => unknown }).evaluateWritingSkillBinding
    expect(evaluate).toBeTypeOf('function')
    expect(evaluate!('user:single-lang-skill', bookLanguage)).toMatchObject({
      status: 'incompatible',
      reasons: expect.arrayContaining(['language-mismatch']),
    })

    await expect(
      (bindingsModule.saveWritingSkillBinding as (...args: unknown[]) => Promise<void>)(
        session,
        'drafting',
        'user:single-lang-skill',
        undefined,
        undefined,
        bookLanguage,
      ),
    ).rejects.toThrow()

    invokeWithProjectSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({
        success: true,
        content: JSON.stringify({ version: 1, bindings: { drafting: 'user:single-lang-skill' } }),
      })
    await expect(bindingsModule.freezeWritingSkillsSnapshot(session, bookLanguage, ['drafting'])).rejects.toThrow()
  })

  it.each([
    ['zh-CN', 'zh-CN'],
    ['en-US', 'en-US'],
    ['bilingual', 'zh-CN'],
    ['bilingual', 'en-US'],
  ] as const)('allows saving and freezing a %s skill for a %s book', async (skillLanguage, bookLanguage) => {
    invoke.mockResolvedValue([{
      name: 'matching-skill',
      baseDir: 'managed://skills/matching-skill',
      filePath: 'managed://skills/matching-skill/SKILL.md',
      content: `---\nname: matching-skill\ndescription: Matching\nlanguage: ${skillLanguage}\nstage: drafting\n---\nKeep prose grounded.`,
    }])
    const { skillRegistry } = await import('../skill-registry')
    const { evaluateWritingSkillBinding, saveWritingSkillBinding, freezeWritingSkillsSnapshot } = await import('../writing-skill-bindings')
    await skillRegistry.loadAll()

    expect(evaluateWritingSkillBinding('user:matching-skill', bookLanguage)).toMatchObject({
      status: 'valid',
      boundId: 'user:matching-skill',
    })

    invokeWithProjectSession
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce({ success: true })
    await expect(saveWritingSkillBinding(session, 'drafting', 'user:matching-skill', undefined, undefined, bookLanguage)).resolves.toBeUndefined()

    invokeWithProjectSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({
        success: true,
        content: JSON.stringify({ version: 1, bindings: { drafting: 'user:matching-skill' } }),
      })
    const snapshot = await freezeWritingSkillsSnapshot(session, bookLanguage, ['drafting'])
    expect(snapshot.drafting?.skillId).toBe('user:matching-skill')
  })
})
