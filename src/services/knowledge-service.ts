import { ipc } from './ipc-client'
import { failureText, resultFailure } from '../i18n/app-errors'
import { requireIpcSuccess } from './ipc-result'
import { AuthorError, authorOwned, note, type Failure } from '../shared/failure'
import { currentInterfaceLocale } from '../stores/locale-store'
import type {
  AppFailure,
  ProjectSessionContext,
  KnowledgeRebuildProgress,
} from '../shared/ipc-channels'
import type { KnowledgeDocumentRole } from '../shared/knowledge-document-role'
import type { KnowledgeSearchHit } from '../shared/knowledge-ranking'
import type { PlanningImportConflict, PlanningReplacement } from '../shared/planning-import'

export interface PlanningMaterial {
  fileName: string
  text: string
}

export class KnowledgeBaseServiceError extends AuthorError {
  constructor(failure: Failure) {
    super(failure, failureText(currentInterfaceLocale(), failure))
    this.name = 'KnowledgeBaseServiceError'
  }
}

export function unwrapKnowledgeValue<T>(result: T | AppFailure): T {
  if (
    typeof result === 'object' &&
    result !== null &&
    'success' in result &&
    result.success === false &&
    ('errorCode' in result || 'failure' in result)
  ) {
    throw new KnowledgeBaseServiceError(resultFailure(result) ?? { code: result.errorCode })
  }
  return result as T
}

export interface KBDocument {
  id: string
  fileName: string
  importedAt: string
  chunkCount: number
  filePath: string
  role: KnowledgeDocumentRole
  finalizedChapter?: number
  stale?: true
}

export type SearchResult = KnowledgeSearchHit

export interface KBStatsData {
  documentCount: number
  totalChunks: number
  vectorDimension: number
}

export interface VectorRebuildStatus {
  embeddingConfigured: boolean
  canRebuild: boolean
  totalChunks: number
  vectorlessCount: number
  activeVectorDimension: number
  resumable?: true
  rebuilding?: KnowledgeRebuildProgress
}

export async function listDocuments(expectedProjectPath: string): Promise<KBDocument[]> {
  return unwrapKnowledgeValue(await ipc.invoke('kb:list-documents', expectedProjectPath))
}

export async function getStats(expectedProjectPath: string): Promise<KBStatsData> {
  return unwrapKnowledgeValue(await ipc.invoke('kb:stats', expectedProjectPath))
}

export async function loadKBData(expectedProjectPath: string): Promise<{ documents: KBDocument[]; stats: KBStatsData }> {
  const [documentsResult, statsResult] = await Promise.all([
    ipc.invoke('kb:list-documents', expectedProjectPath),
    ipc.invoke('kb:stats', expectedProjectPath),
  ])
  return {
    documents: unwrapKnowledgeValue(documentsResult),
    stats: unwrapKnowledgeValue(statsResult),
  }
}

export async function getVectorRebuildStatus(expectedProjectPath: string): Promise<VectorRebuildStatus> {
  return unwrapKnowledgeValue(await ipc.invoke('kb:get-vector-rebuild-status', expectedProjectPath))
}

export async function searchKB(query: string, topK: number, expectedProjectPath: string): Promise<SearchResult[]> {
  return unwrapKnowledgeValue(await ipc.invoke('kb:search', query, topK, expectedProjectPath))
}

export async function backfillVectors(expectedProjectPath: string): Promise<{ success: boolean; processed: number; failed: number; error?: string }> {
  return ipc.invoke('kb:backfill-vectors', expectedProjectPath) as Promise<{ success: boolean; processed: number; failed: number; error?: string }>
}

export async function clearKnowledgeBase(expectedProjectPath: string): Promise<{ success: boolean; error?: string }> {
  return ipc.invoke('kb:clear-all', expectedProjectPath)
}

export async function selectPlanningMaterials(): Promise<PlanningMaterial[]> {
  const grants = await ipc.invoke('dialog:select-knowledge-files')
  if (!grants) return []
  const materials: PlanningMaterial[] = []
  for (const grant of grants) {
    const result = requireIpcSuccess(await ipc.invoke('fs:grant-read-file', grant.grantId),
      note('读不了「{file}」，请重新选择。', 'Could not read “{file}”. Choose it again.', '「{file}」を読み込めませんでした。もう一度選んでください。', { file: authorOwned(grant.displayName) }))
    materials.push({ fileName: grant.displayName, text: result.content })
  }
  return materials
}

export async function planningImportConflicts(
  projectSession: ProjectSessionContext,
  materials: PlanningMaterial[],
): Promise<PlanningImportConflict[]> {
  return unwrapKnowledgeValue(await ipc.invokeWithProjectSession(
    projectSession,
    'kb:planning-import-conflicts',
    materials,
    projectSession.projectPath,
  ))
}

export async function importPlanningMaterial(
  projectSession: ProjectSessionContext,
  material: PlanningMaterial,
  importId: string,
  replaces: readonly PlanningReplacement[] = [],
) {
  return ipc.invokeWithProjectSession(
    projectSession,
    'kb:import-planning-text',
    material.text,
    material.fileName,
    projectSession.projectPath,
    replaces,
    importId,
  )
}

export async function cancelPlanningImport(projectSession: ProjectSessionContext, importId: string): Promise<void> {
  await ipc.invokeWithProjectSession(projectSession, 'kb:cancel-planning-import', projectSession.projectPath, importId)
}
