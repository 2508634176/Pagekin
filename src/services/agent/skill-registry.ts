import { getBuiltinWritingSkills } from '../../shared/builtin-writing-skills'
import { CANONICAL_PROJECT_DIRECTORY } from '../../shared/project-format'

import { ipc } from '../ipc-client'
import { ignoreFailure } from '../../shared/ignore-failure'
import { useProjectStore } from '../../stores/project-store'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import {
  projectSessionContextFromProject,
  sameProjectSessionContext,
} from '../../shared/project-session-context'
import type { WritingLanguage } from '../../shared/writing-language'
import {
  inspectInstalledWritingSkill,
  inspectWritingSkillMarkdown,
  isValidWritingSkillDirectoryName,
  type InstalledWritingSkillBundle,
  type WritingSkillInspection,
  type WritingSkillSource,
} from '../../shared/writing-skills'

export type SkillSource = WritingSkillSource

export interface SkillMetadata {
  name: string
  displayName?: string
  description: string
  whenToUse?: string
  version?: string
  allowedTools?: string[]
  argumentHint?: string
  userInvocable?: boolean
}

export interface LoadedSkill {
  metadata: SkillMetadata
  directoryName: string
  content: string
  source: SkillSource
  baseDir: string
  filePath: string
  projectSession?: ProjectSessionContext
  skillId: string
  writingSkill: WritingSkillInspection
  localizedContent?: Partial<Record<WritingLanguage, string>>
}

function isMissingProjectSkillDirectory(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined
  if (code === 'ENOENT' || code === 'SECURE_FS_NOT_FOUND') return true
  const message = error instanceof Error ? error.message : ''
  return /(?:^|:\s)(?:SECURE_FS_NOT_FOUND|PROJECT_FILE_NOT_FOUND$|ENOENT: no such file or directory(?:,|$))/.test(message)
}

class SkillRegistryImpl {
  private skills: Map<string, LoadedSkill> = new Map()
  private loadTail: Promise<void> = Promise.resolve()

  register(skill: LoadedSkill): void {
    this.skills.set(skill.skillId, skill)
  }

  getById(skillId: string): LoadedSkill | undefined {
    return this.skills.get(skillId)
  }

  listAll(): LoadedSkill[] {
    return Array.from(this.skills.values())
  }

  listBySource(source: SkillSource): LoadedSkill[] {
    return this.listAll().filter(s => s.source === source)
  }

  get size(): number {
    return this.skills.size
  }

  clear(): void {
    this.skills.clear()
  }

  private async loadUserSkills(target: Map<string, LoadedSkill>): Promise<number> {
    let count = 0
    await ignoreFailure('user skills unavailable', async () => {
      const entries = await ipc.invoke('skills:list-user')
      for (const entry of entries) {
        const skill = parseSkillMd(entry.content, entry.name, 'user', entry.baseDir, entry.filePath, undefined, entry.bundle)
        if (!skill) continue
        target.set(skill.skillId, skill)
        count++
      }
    })
    return count
  }

  private async loadProjectSkills(
    dir: string,
    projectPath: string,
    projectSession: ProjectSessionContext,
    target: Map<string, LoadedSkill>,
  ): Promise<number> {
    let count = 0
    const exists = await ipc.invokeWithProjectSession(
      projectSession,
      'fs:check-exists',
      dir,
      projectPath,
    )
    if (
      !sameProjectSessionContext(
        projectSession,
        projectSessionContextFromProject(useProjectStore.getState().currentProject),
      )
    ) return count
    if (!exists) return count

    let entries
    try {
      entries = await ipc.invokeWithProjectSession(
        projectSession,
        'fs:list-dir',
        dir,
        projectPath,
      )
    } catch (error) {
      if (isMissingProjectSkillDirectory(error)) return count
      throw error
    }
    if (
      !sameProjectSessionContext(
        projectSession,
        projectSessionContextFromProject(useProjectStore.getState().currentProject),
      )
    ) return count
    for (const entry of entries) {
      if (
        !sameProjectSessionContext(
          projectSession,
          projectSessionContextFromProject(useProjectStore.getState().currentProject),
        )
      ) return count
      if (!entry.isDir) continue

      const skillFile = `${entry.path}/SKILL.md`
      const outcome = await ignoreFailure(`project skill unavailable: ${skillFile}`, async () => {
        const result = await ipc.invokeWithProjectSession(
          projectSession,
          'fs:read-file',
          skillFile,
          projectPath,
        )
        if (
          !sameProjectSessionContext(
            projectSession,
            projectSessionContextFromProject(useProjectStore.getState().currentProject),
          )
        ) return 'project-changed'
        if (!result.success) return

        const skill = parseSkillMd(
          result.content,
          entry.name,
          'project',
          entry.path,
          skillFile,
          projectSession,
        )
        if (skill) {
          target.set(skill.skillId, skill)
          count++
        }
      })
      if (outcome === 'project-changed') return count
    }
    return count
  }

  loadAll(): Promise<void> {
    const load = this.loadTail.then(() => this.loadAllAtomic())
    this.loadTail = load.catch(() => undefined)
    return load
  }

  private async loadAllAtomic(): Promise<void> {
    const projectSession = projectSessionContextFromProject(
      useProjectStore.getState().currentProject,
    )
    const staged = new Map<string, LoadedSkill>()

    registerBuiltinSkills({ register: skill => staged.set(skill.skillId, skill) })

    const userCount = await this.loadUserSkills(staged)
    if (userCount > 0) {
      console.log(`[Skills] 加载了 ${userCount} 个用户 Skill`)
    }

    if (
      ipc.isElectron
      && projectSession
      && sameProjectSessionContext(
        projectSession,
        projectSessionContextFromProject(useProjectStore.getState().currentProject),
      )
    ) {
      const projectSkillsDir = `${projectSession.projectPath}/${CANONICAL_PROJECT_DIRECTORY}/skills`
      const projectCount = await this.loadProjectSkills(
        projectSkillsDir,
        projectSession.projectPath,
        projectSession,
        staged,
      ).catch((error: unknown) => {
        this.skills = staged
        throw error
      })
      if (projectCount > 0) {
        console.log(`[Skills] 加载了 ${projectCount} 个项目 Skill`)
      }
    }

    this.skills = staged

    console.log(`[Skills] 共加载 ${this.size} 个 Skill`)
  }
}

export const skillRegistry = new SkillRegistryImpl()

export function parseSkillMd(
  raw: string,
  directoryName: string,
  source: SkillSource,
  baseDir: string,
  filePath: string,
  projectSession?: ProjectSessionContext,
  bundle: InstalledWritingSkillBundle = { status: 'none' },
): LoadedSkill | null {
  const rawWritingSkill = inspectInstalledWritingSkill(raw, bundle, directoryName)
  const validDirectoryName = source === 'builtin' || isValidWritingSkillDirectoryName(directoryName)
  const writingSkill: WritingSkillInspection = validDirectoryName
    ? rawWritingSkill
    : {
        ...rawWritingSkill,
        compatible: false,
        reasons: rawWritingSkill.reasons.includes('invalid-directory-name')
          ? rawWritingSkill.reasons
          : [...rawWritingSkill.reasons, 'invalid-directory-name'],
      }
  const inspectedName = writingSkill.metadata.name === 'unnamed-writing-skill'
    ? directoryName
    : writingSkill.metadata.name
  const metadata: SkillMetadata = {
    name: inspectedName,
    displayName: writingSkill.metadata.displayName,
    description: writingSkill.metadata.description || `Skill: ${directoryName}`,
    version: writingSkill.metadata.version,
    userInvocable: true,
  }
  const skillId = validDirectoryName
    ? `${source}:${directoryName}`
    : `invalid:${source}:${encodeURIComponent(directoryName)}`

  return {
    metadata,
    directoryName,
    content: writingSkill.content,
    source,
    baseDir,
    filePath,
    projectSession,
    skillId,
    writingSkill,
  }
}

function registerBuiltinSkills(registry: Pick<SkillRegistryImpl, 'register'>): void {
  const builtins = getBuiltinWritingSkills()

  for (const { metadata, content, writingSkill, localizedContent } of builtins) {
    const inspected = writingSkill ?? inspectWritingSkillMarkdown(`---\nname: ${metadata.name}\ndescription: ${metadata.description}\n---\n${content}`)
    registry.register({
      metadata,
      directoryName: metadata.name,
      content,
      source: 'builtin',
      baseDir: '',
      filePath: `builtin://${metadata.name}`,
      skillId: `builtin:${metadata.name}`,
      writingSkill: inspected,
      localizedContent,
    })
  }
}
