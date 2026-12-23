import { CANONICAL_PROJECT_DIRECTORY } from '../../shared/project-format'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import {
  projectSessionContextFromProject,
  sameProjectSessionContext,
} from '../../shared/project-session-context'
import { resolveWritingLanguage, type WritingLanguage } from '../../shared/writing-language'
import {
  isValidWritingSkillDirectoryName,
  isValidWritingSkillId,
  parseWritingSkillId,
  resolveUniqueLegacyFrontmatterMatch,
  WRITING_SKILL_STAGES,
  writingSkillSupportsLanguage,
  type WritingSkillCompatibilityReason,
  type WritingSkillSource,
  type WritingSkillStage,
} from '../../shared/writing-skills'
import { ipc } from '../ipc-client'
import { skillRegistry, type LoadedSkill } from './skill-registry'
import { currentInterfaceLocale } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import { workflowMainProcessError } from '../workflows/workflow-project-session'
import { authorError, resultFailure } from '../../i18n/app-errors'
import { authorOwned, note } from '../../shared/failure'

interface WritingSkillBindingFile {
  version: 1
  bindings: Partial<Record<WritingSkillStage, string>>
}

export interface FrozenWritingSkill {
  readonly skillId: string
  readonly name: string
  readonly stage: WritingSkillStage
  readonly source: WritingSkillSource
  readonly writingLanguage: WritingLanguage
  readonly content: string
  readonly utf8Bytes: number
}

export type FrozenWritingSkillSnapshot = Readonly<Partial<Record<WritingSkillStage, FrozenWritingSkill>>>

export type WritingSkillBindingEvaluation =
  | {
      readonly status: 'valid'
      readonly boundId: string
      readonly skill: LoadedSkill
      readonly resolvedViaLegacyFrontmatter: boolean
    }
  | {
      readonly status: 'missing'
      readonly boundId: string
    }
  | {
      readonly status: 'ambiguous'
      readonly boundId: string
      readonly candidates: readonly LoadedSkill[]
    }
  | {
      readonly status: 'incompatible'
      readonly boundId: string
      readonly skill: LoadedSkill
      readonly reasons: readonly WritingSkillCompatibilityReason[]
      readonly resolvedViaLegacyFrontmatter: boolean
    }

const EMPTY_BINDINGS: WritingSkillBindingFile = { version: 1, bindings: {} }

function bindingPath(projectPath: string): string {
  return `${projectPath.replace(/[\\/]$/, '')}/${CANONICAL_PROJECT_DIRECTORY}/writing-skills.json`
}

function resolveBindingWritingLanguage(
  projectSession: ProjectSessionContext,
  explicit?: WritingLanguage,
): WritingLanguage | undefined {
  if (explicit) return explicit
  const currentProject = useProjectStore.getState().currentProject
  if (!currentProject) return undefined
  const currentSession = projectSessionContextFromProject(currentProject)
  if (!sameProjectSessionContext(currentSession, projectSession)) return undefined
  return resolveWritingLanguage(currentProject.novelConfig?.writingLanguage)
}

function languageMismatchError(
  stage: WritingSkillStage,
  skill: LoadedSkill,
  writingLanguage: WritingLanguage,
) {
  const skillName = skill.metadata.displayName ?? skill.metadata.name
  const detail = authorOwned(`${stage}: ${skillName} (${skill.writingSkill.metadata.language} -> ${writingLanguage})`)
  return authorError(currentInterfaceLocale(), {
    note: note(
      'Skill 语言与作品不符（{detail}），请重选或清除。',
      'Skill language mismatch ({detail}). Reselect or clear it.',
      'スキルの言語が作品と不一致です（{detail}）。選び直すか解除してください。',
      { detail },
    ),
  })
}

export function evaluateWritingSkillBinding(
  skillId: string,
  writingLanguage: WritingLanguage,
  skills: readonly LoadedSkill[] = skillRegistry.listAll(),
): WritingSkillBindingEvaluation {
  const parsed = parseWritingSkillId(skillId)
  if (!parsed) return { status: 'missing', boundId: skillId }

  let skill = skills.find(candidate => candidate.skillId === skillId)
  let resolvedViaLegacyFrontmatter = false
  if (!skill) {
    if (parsed.source === 'builtin') return { status: 'missing', boundId: skillId }
    const candidates = skills.filter(
      candidate => candidate.source === parsed.source && isValidWritingSkillDirectoryName(candidate.directoryName),
    )
    const legacy = resolveUniqueLegacyFrontmatterMatch(candidates, candidate => candidate.metadata.name, parsed.name)
    if (legacy.status === 'ambiguous') {
      return { status: 'ambiguous', boundId: skillId, candidates: legacy.matches }
    }
    if (legacy.status === 'missing') {
      return { status: 'missing', boundId: skillId }
    }
    skill = legacy.item
    resolvedViaLegacyFrontmatter = true
  }

  const reasons = new Set<WritingSkillCompatibilityReason>(skill.writingSkill.reasons)
  if (!writingSkillSupportsLanguage(skill.writingSkill.metadata.language, writingLanguage)) {
    reasons.add('language-mismatch')
  }
  if (!skill.writingSkill.compatible || reasons.size > 0) {
    return {
      status: 'incompatible',
      boundId: skillId,
      skill,
      reasons: [...reasons],
      resolvedViaLegacyFrontmatter,
    }
  }
  return {
    status: 'valid',
    boundId: skillId,
    skill,
    resolvedViaLegacyFrontmatter,
  }
}

function parseBindings(value: unknown): WritingSkillBindingFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw authorError(currentInterfaceLocale(), { note: note('写作 Skill 绑定文件已损坏', 'The writing Skill binding file is damaged.', '執筆スキルの割り当てファイルが壊れています。') })
  }
  const candidate = value as { version?: unknown; bindings?: unknown }
  if (candidate.version !== 1 || !candidate.bindings || typeof candidate.bindings !== 'object') {
    throw authorError(currentInterfaceLocale(), { note: note('写作 Skill 绑定文件已损坏', 'The writing Skill binding file is damaged.', '執筆スキルの割り当てファイルが壊れています。') })
  }
  const bindings: Partial<Record<WritingSkillStage, string>> = {}
  for (const stage of WRITING_SKILL_STAGES) {
    const skillId = (candidate.bindings as Record<string, unknown>)[stage]
    if (skillId === undefined) continue
    if (typeof skillId !== 'string' || !isValidWritingSkillId(skillId)) {
      throw authorError(currentInterfaceLocale(), { note: note('写作 Skill 绑定无效：{stage}', 'Invalid writing Skill binding: {stage}', '{stage} の執筆スキルの割り当てが無効です。', { stage: authorOwned(stage) }) })
    }
    bindings[stage] = skillId
  }
  return { version: 1, bindings }
}

export async function loadWritingSkillBindings(
  projectSession: ProjectSessionContext,
): Promise<WritingSkillBindingFile> {
  const path = bindingPath(projectSession.projectPath)
  let exists: boolean
  try {
    exists = await ipc.invokeWithProjectSession(
      projectSession,
      'fs:check-exists',
      path,
      projectSession.projectPath,
    )
  } catch (error) {
    if (error instanceof ReferenceError && error.message === 'window is not defined') {
      return EMPTY_BINDINGS
    }
    throw error
  }
  if (!exists) return EMPTY_BINDINGS
  const result = await ipc.invokeWithProjectSession(
    projectSession,
    'fs:read-file',
    path,
    projectSession.projectPath,
  )
  if (!result.success) {
    throw workflowMainProcessError(currentInterfaceLocale(), resultFailure(result), '无法读取写作 Skill 绑定', 'Could not read the writing Skill bindings.', '執筆スキルの割り当てを読み込めませんでした。')
  }
  try {
    return parseBindings(JSON.parse(result.content))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw authorError(currentInterfaceLocale(), { note: note('写作 Skill 绑定文件已损坏', 'The writing Skill binding file is damaged.', '執筆スキルの割り当てファイルが壊れています。') })
  }
}

function requireBoundSkill(
  stage: WritingSkillStage,
  skillId: string,
  writingLanguage: WritingLanguage,
): LoadedSkill {
  const evaluation = evaluateWritingSkillBinding(skillId, writingLanguage)
  if (evaluation.status === 'valid') return evaluation.skill
  if (evaluation.status === 'incompatible' && evaluation.reasons.includes('language-mismatch')) {
    throw languageMismatchError(stage, evaluation.skill, writingLanguage)
  }
  const ownedSkillId = authorOwned(skillId)
  if (evaluation.status === 'missing') {
    throw authorError(currentInterfaceLocale(), { note: note('写作 Skill 绑定目标不存在：{skillId}', 'The bound writing Skill is missing: {skillId}', '割り当てた執筆スキル「{skillId}」が見つかりません。', { skillId: ownedSkillId }) })
  }
  if (evaluation.status === 'ambiguous') {
    throw authorError(currentInterfaceLocale(), { note: note('写作 Skill 绑定目标存在重名歧义：{skillId}', 'The bound writing Skill matches multiple directories: {skillId}', '割り当てた執筆スキル「{skillId}」は複数のフォルダーに一致するため特定できません。', { skillId: ownedSkillId }) })
  }
  throw authorError(currentInterfaceLocale(), { note: note('写作 Skill 绑定目标不兼容：{skillId}', 'The bound writing Skill is incompatible with this book: {skillId}', '割り当てた執筆スキル「{skillId}」はこの作品では使えません。', { skillId: ownedSkillId }) })
}

export async function saveWritingSkillBinding(
  projectSession: ProjectSessionContext,
  stage: WritingSkillStage,
  skillId: string | null,
  signal?: AbortSignal,
  markSideEffectStarted?: () => void,
  writingLanguage?: WritingLanguage,
): Promise<void> {
  if (!WRITING_SKILL_STAGES.includes(stage)) throw new Error('Invalid writing skill stage')
  if (skillId !== null) {
    if (!isValidWritingSkillId(skillId)) {
      throw new Error('Invalid writing skill identifier')
    }
    const targetLanguage = resolveBindingWritingLanguage(projectSession, writingLanguage)
    if (targetLanguage) {
      const evaluation = evaluateWritingSkillBinding(skillId, targetLanguage)
      if (evaluation.status === 'ambiguous') {
        throw new Error('Ambiguous writing skill identifier cannot be bound to a workflow stage')
      }
      if (evaluation.status === 'incompatible') {
        if (evaluation.reasons.includes('language-mismatch')) {
          throw languageMismatchError(stage, evaluation.skill, targetLanguage)
        }
        throw new Error('Incompatible writing skills cannot be bound to a workflow stage')
      }
    } else {
      const skill = skillRegistry.getById(skillId)
      if (skill && !skill.writingSkill.compatible) {
        throw new Error('Incompatible writing skills cannot be bound to a workflow stage')
      }
    }
  }
  const current = await loadWritingSkillBindings(projectSession)
  if (signal?.aborted) throw new Error('Writing skill binding was cancelled before commit')
  const bindings = { ...current.bindings }
  if (skillId) bindings[stage] = skillId
  else delete bindings[stage]
  markSideEffectStarted?.()
  const result = await ipc.invokeWithProjectSession(
    projectSession,
    'fs:write-file',
    bindingPath(projectSession.projectPath),
    `${JSON.stringify({ version: 1, bindings }, null, 2)}\n`,
    projectSession.projectPath,
  )
  if (!result.success) {
    const failure = resultFailure(result)
    throw failure ? authorError(currentInterfaceLocale(), failure) : new Error('Could not save writing skill bindings')
  }
}

export async function freezeWritingSkill(
  projectSession: ProjectSessionContext,
  stage: WritingSkillStage,
  writingLanguage: WritingLanguage,
): Promise<FrozenWritingSkill | null> {
  const { bindings } = await loadWritingSkillBindings(projectSession)
  const boundId = bindings[stage]
  if (!boundId) return null
  const skill = requireBoundSkill(stage, boundId, writingLanguage)
  const content = skill.localizedContent?.[writingLanguage] ?? skill.content
  return Object.freeze({
    skillId: skill.skillId,
    name: skill.metadata.displayName ?? skill.metadata.name,
    stage,
    source: skill.source,
    writingLanguage,
    content,
    utf8Bytes: new TextEncoder().encode(content).byteLength,
  })
}

export async function freezeWritingSkillsSnapshot(
  projectSession: ProjectSessionContext,
  writingLanguage: WritingLanguage,
  stages: readonly WritingSkillStage[] = WRITING_SKILL_STAGES,
): Promise<FrozenWritingSkillSnapshot> {
  await skillRegistry.loadAll()
  const { bindings } = await loadWritingSkillBindings(projectSession)
  const snapshot: Partial<Record<WritingSkillStage, FrozenWritingSkill>> = {}
  for (const stage of stages) {
    const boundId = bindings[stage]
    if (!boundId) continue
    const skill = requireBoundSkill(stage, boundId, writingLanguage)
    const content = skill.localizedContent?.[writingLanguage] ?? skill.content
    snapshot[stage] = Object.freeze({
      skillId: skill.skillId,
      name: skill.metadata.displayName ?? skill.metadata.name,
      stage,
      source: skill.source,
      writingLanguage,
      content,
      utf8Bytes: new TextEncoder().encode(content).byteLength,
    })
  }
  return Object.freeze(snapshot)
}
