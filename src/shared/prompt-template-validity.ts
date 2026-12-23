import type { WritingLanguage } from './writing-language'

export type ValidPromptTemplate = {
  key: string
  writingLanguage: WritingLanguage
  content: string
  systemRole?: string
  systemSuffix?: string
  taskGuidance?: string
  requiredContextVariables?: string[]
  variables?: Record<string, string>
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function isOptionalStringArray(value: unknown): value is string[] | undefined {
  return value === undefined || (Array.isArray(value) && value.every(item => typeof item === 'string'))
}

function isOptionalStringRecord(value: unknown): value is Record<string, string> | undefined {
  if (value === undefined) return true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every(item => typeof item === 'string')
}

export function isValidPromptTemplate(value: unknown): value is ValidPromptTemplate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const template = value as Record<string, unknown>
  return typeof template.key === 'string' && template.key.length > 0
    && typeof template.content === 'string'
    && (template.writingLanguage === 'zh-CN' || template.writingLanguage === 'en-US')
    && isOptionalString(template.systemRole)
    && isOptionalString(template.systemSuffix)
    && isOptionalString(template.taskGuidance)
    && isOptionalStringArray(template.requiredContextVariables)
    && isOptionalStringRecord(template.variables)
}
