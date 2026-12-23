import type { IpcMainInvokeEvent, WebContents } from 'electron'
import type Database from 'better-sqlite3'
import type { BeginGenerationRequest, GenerationOwnerChannels } from '../../src/shared/generation-owner-contract'
import type { CharacterProposalChannels } from '../../src/shared/character-proposal'
import type { FinalizedCharacterGenerationChannels } from '../../src/shared/finalized-character-generation'
import type { ReviewRevisionGenerationInvokeChannels } from '../../src/shared/review-revision-generation'
import type { ImportGenerationChannels } from '../../src/shared/import-generation'
import type { EditorInlineGenerationChannels } from '../../src/shared/editor-inline-generation'
import type { FinalizationGenerationChannels } from '../../src/shared/finalization-generation'
import type { GraphGenerationChannels } from '../../src/shared/graph-generation'
import type { LegacyRosterGenerationChannels } from '../../src/shared/legacy-roster-generation'
import { generationOutputContract } from '../../src/shared/generation-owner-contract'
import type { ModelProfile, ProjectSessionContext } from '../../src/shared/ipc-channels'
import { isProjectSessionContext } from '../../src/shared/project-session-context'
import { getBuiltinPromptTemplate } from '../../src/services/builtin-prompt-templates'
import { readBuiltinWritingSkill } from '../../src/shared/builtin-writing-skills'
import { PlotTreeInputLimitError, PlotTreeSourceError, PlotTreeSourceLimitError } from '../../src/shared/plot-tree-generation-pure'
import { getProjectDb, getCurrentProjectPath, onProjectDatabaseBeforeClose } from '../database'
import { getGlobalDataRoot } from '../services/app-data-locator'
import { getProjectDataRoot } from '../services/project-data-locator'
import { projectAccess, ProjectSessionStaleError } from '../services/project-access'
import { ModelExecutionLeaseRegistry } from '../services/model-execution-lease'
import { createMainGenerationOwner } from '../services/main-generation-owner'
import { readMainGenerationPolicy, TaskBudgetPreflightError } from '../services/main-generation-plan'
import { buildGenerationSourceBinding, GenerationPromptInvalidError, rebuildGenerationSourceBinding } from '../services/generation-source-binding'
import { errorStackFrames } from '../services/error-stack-frames'
import { readPortableCurrentAuthority } from '../services/portable-current-authority'
import { FinalizationRepository } from '../repositories/finalization-repository'
import type { MainGenerationRunHandle } from '../../src/services/generation/generation-runtime'
import type { BlueprintRangeCommitReceipt } from '../repositories/blueprint-repository'
import { knowledgeLanesCurrent, type GenerationKnowledgeSnapshot } from '../../src/shared/generation-knowledge'
import { reviewKnowledgeQuery } from '../../src/shared/knowledge-query'
import type { KnowledgeRequest } from '../knowledge-base'
import { withKnowledgeSourceGate } from '../services/knowledge-source-gate'
import { captureGenerationKnowledge } from '../services/generation-knowledge-capture'
import { getEmbeddingConfig, getRerankConfig } from './kb-controller'
import { handle } from '../ipc/handle'
import { recordWriting } from '../services/writing-stats-ledger'

type Owner = ReturnType<typeof createMainGenerationOwner>
type OwnerChannels = LegacyRosterGenerationChannels & GraphGenerationChannels & GenerationOwnerChannels & CharacterProposalChannels & FinalizedCharacterGenerationChannels & ReviewRevisionGenerationInvokeChannels & ImportGenerationChannels & EditorInlineGenerationChannels & FinalizationGenerationChannels
interface OwnerEntry {
  owner: Owner
  session: ProjectSessionContext
  subscribers: Set<WebContents>
  subscriberDisposers: Map<WebContents, () => void>
}
export interface ActiveGenerationRunSummary {
  projectId: string
  epoch: string
  runId: string
  operation: string
  status: string
  inFlight: boolean
}
const owners = new Map<Database.Database, OwnerEntry>()
const ownerSessions = new WeakMap<Owner, ProjectSessionContext>()

function isSubscriberAlive(subscriber: WebContents): boolean {
  if (subscriber.isDestroyed()) return false
  if ('mainFrame' in subscriber) {
    try {
      const frame = subscriber.mainFrame as { isDestroyed?: () => boolean } | null | undefined
      if (!frame || typeof frame.isDestroyed === 'function' && frame.isDestroyed()) return false
    } catch {
      return false
    }
  }
  return true
}

function detachSubscriber(subscribers: Set<WebContents>, subscriberDisposers: Map<WebContents, () => void>, subscriber: WebContents): void {
  const dispose = subscriberDisposers.get(subscriber)
  if (dispose) {
    dispose()
  } else {
    subscribers.delete(subscriber)
  }
}

function subscribeRenderer(entry: OwnerEntry, sender: WebContents): void {
  if (!isSubscriberAlive(sender) || entry.subscribers.has(sender)) return
  entry.subscribers.add(sender)
  const dispose = () => {
    entry.subscribers.delete(sender)
    entry.subscriberDisposers.delete(sender)
    if (typeof sender.off === 'function') {
      sender.off('destroyed', dispose)
      sender.off('render-process-gone', dispose)
    } else if (typeof sender.removeListener === 'function') {
      sender.removeListener('destroyed', dispose)
      sender.removeListener('render-process-gone', dispose)
    }
  }
  entry.subscriberDisposers.set(sender, dispose)
  if (typeof sender.once === 'function') {
    sender.once('destroyed', dispose)
    sender.once('render-process-gone', dispose)
  } else if (typeof sender.on === 'function') {
    sender.on('destroyed', dispose)
    sender.on('render-process-gone', dispose)
  }
}

function disposeEntrySubscribers(entry: OwnerEntry): void {
  for (const dispose of [...entry.subscriberDisposers.values()]) dispose()
  entry.subscribers.clear()
}

export function activeGenerationRunSummaries(): ActiveGenerationRunSummary[] {
  const summaries: ActiveGenerationRunSummary[] = []
  for (const entry of owners.values()) {
    for (const run of entry.owner.activeRunSummaries()) {
      summaries.push({
        projectId: entry.session.projectId,
        epoch: entry.session.leaseId,
        ...run,
      })
    }
  }
  return summaries
}
export function hasActiveGenerationForModel(modelId: string): boolean {
  for (const entry of owners.values()) {
    if (entry.owner.hasActiveRunForModel(modelId)) return true
  }
  return false
}
export function hasInFlightGenerationForModel(modelId: string): boolean {
  for (const entry of owners.values()) {
    if (entry.owner.hasInFlightRunForModel(modelId)) return true
  }
  return false
}
export function assertGenerationSourcesCurrent(handle: MainGenerationRunHandle, blueprintRange?: { startChapter: number; endChapter: number }): void {
  const database = getProjectDb()
  const entry = database && owners.get(database)
  if (!entry) throw new Error('GENERATION_OWNER_REQUIRED')
  entry.owner.assertSourcesCurrent(handle, blueprintRange)
}
export function assertGenerationSynopsisCommit(handle: MainGenerationRunHandle, synopsis: string, expected: import('../repositories/project-core-repository').ProjectCoreSynopsisExpected): boolean {
  const database = getProjectDb(), entry = database && owners.get(database)
  if (!entry || !database?.inTransaction) throw new Error('GENERATION_OWNER_REQUIRED')
  return entry.owner.assertSynopsisCommit(handle, synopsis, expected)
}
export function recordGenerationPlotOutlineCommit(handle: MainGenerationRunHandle): void {
  const database = getProjectDb(), entry = database && owners.get(database)
  if (!entry || !database?.inTransaction) throw new Error('GENERATION_OWNER_REQUIRED')
  entry.owner.recordPlotOutlineCommit(handle)
}
export function commitGenerationPlotOutlineAuthorEdit(request: import('../repositories/project-core-repository').ProjectCoreSynopsisCommitRequest) {
  const database = getProjectDb(), entry = database && owners.get(database)
  if (!entry || !database?.inTransaction) throw new Error('GENERATION_OWNER_REQUIRED')
  return entry.owner.commitPlotOutlineAuthorEdit(request)
}
export function commitGenerationBlueprintAuthorEdit(request: import('../repositories/blueprint-repository').BlueprintRangeCommitRequest) {
  const database = getProjectDb(), entry = database && owners.get(database)
  if (!entry || !database?.inTransaction) throw new Error('GENERATION_OWNER_REQUIRED')
  return entry.owner.commitBlueprintAuthorEdit(request)
}
export function recordGenerationDirectoryCommit(handle: MainGenerationRunHandle, requestedRange: { startChapter: number; endChapter: number }, receipt: BlueprintRangeCommitReceipt) {
  const database = getProjectDb(), entry = database && owners.get(database)
  if (!entry || !database?.inTransaction) throw new Error('GENERATION_DIRECTORY_TRANSACTION_REQUIRED')
  return entry.owner.recordDirectoryCommit(handle, requestedRange, receipt)
}
export function withGenerationAgentChildEffect<T>(handle: MainGenerationRunHandle, effect: () => T): T {
  const database = getProjectDb(), entry = database && owners.get(database)
  if (!entry || !database?.inTransaction) throw new Error('GENERATION_OWNER_REQUIRED')
  return entry.owner.withAgentChildEffect(handle, effect)
}
let currentSessionOwner: (() => Owner) | undefined
export function openCurrentGenerationOwner(): void {
  currentSessionOwner?.()
}
export function assertImportGenerationSourcesCurrent(handle: MainGenerationRunHandle, slot?: import('../../src/shared/import-generation').ImportGenerationSlot, allowLegacyStyle = false): void {
  const database = getProjectDb(), entry = database && owners.get(database)
  if (!entry || !database?.inTransaction) throw new Error('GENERATION_OWNER_REQUIRED')
  entry.owner.assertImportGenerationSources(handle, slot, allowLegacyStyle)
}

const GENERATION_ERROR_CODE = /^(?:GENERATION|ROOT_BUDGET|ARTIFACT|MAIN|CHARACTER|FINALIZED_CHARACTER|LEGACY_ROSTER)_[A-Z_]+$/u
const MODEL_SETUP_CODES: ReadonlySet<string> = new Set(['MODEL_NOT_FOUND', 'MODEL_ENDPOINT_INVALID', 'MODEL_OUTPUT_LIMIT_INVALID', 'LLM_MODEL_CONFIG_CORRUPT'])
const DIAGNOSTIC_MESSAGE_LIMIT = 200

export function generationIpcErrorCode(channel: string, error: unknown): string {
  if (error instanceof TaskBudgetPreflightError) return error.message
  if (error instanceof GenerationPromptInvalidError) return `${error.message}:${error.file}`
  if (error instanceof PlotTreeSourceError || error instanceof PlotTreeSourceLimitError || error instanceof PlotTreeInputLimitError) return error.code
  if (error instanceof ProjectSessionStaleError) {
    console.warn('[generation] stale project session rejected', { channel })
    return 'GENERATION_PROJECT_SESSION_STALE'
  }
  if (error instanceof Error && (error.message === 'SOURCE_DRAFT_CHANGED' || MODEL_SETUP_CODES.has(error.message) || GENERATION_ERROR_CODE.test(error.message))) return error.message
  console.error('[generation] unmapped failure', {
    channel,
    name: error instanceof Error ? error.name : typeof error,
    message: (error instanceof Error ? error.message : String(error)).slice(0, DIAGNOSTIC_MESSAGE_LIMIT),
    stack: error instanceof Error ? errorStackFrames(error, 7) : undefined,
  })
  return 'GENERATION_REQUEST_FAILED'
}

export function registerGenerationController(options: {
  modelExecutionLeases: ModelExecutionLeaseRegistry
  loadModel: (id: string) => ModelProfile | null
  rememberContextWindow: (model: ModelProfile, windowTokens: number) => void
  flushDeferredAutoProbes?: () => void
}) {
  const flushDeferred = () => {
    try {
      options.flushDeferredAutoProbes?.()
    } catch {
      return
    }
  }
  onProjectDatabaseBeforeClose(({ database }) => {
    const entry = owners.get(database)
    if (entry) { disposeEntrySubscribers(entry); entry.owner.suspendForProjectClose(); owners.delete(database); flushDeferred() }
  })
  const sessionOwner = (session: ProjectSessionContext) => {
    projectAccess.assertCurrentProjectContext(session, getCurrentProjectPath())
    const database = getProjectDb()
    if (!database) throw new Error('GENERATION_DATABASE_NOT_READY')
    let entry = owners.get(database)
    if (entry && (entry.session.projectId !== session.projectId || entry.session.leaseId !== session.leaseId)) {
      disposeEntrySubscribers(entry)
      entry.owner.suspendForProjectClose()
      owners.delete(database)
      entry = undefined
    }
    if (!entry) {
      const captured = Object.freeze({ ...session })
      const subscribers = new Set<WebContents>()
      const subscriberDisposers = new Map<WebContents, () => void>()
      const broadcast = (channel: 'generation:snapshot' | 'generation:reasoning', payload: unknown) => {
        for (const subscriber of [...subscribers]) {
          if (!isSubscriberAlive(subscriber)) {
            detachSubscriber(subscribers, subscriberDisposers, subscriber)
            continue
          }
          try {
            subscriber.send(channel, payload)
          } catch {
            detachSubscriber(subscribers, subscriberDisposers, subscriber)
          }
        }
      }
      const sourceDependencies = { db: database, projectStorageRoot: getProjectDataRoot(captured.projectPath),
        globalDataRoot: getGlobalDataRoot(), readBuiltinSkill: readBuiltinWritingSkill,
        readBuiltinPrompt: (key: string, language: 'zh-CN' | 'en-US') => {
          const template = getBuiltinPromptTemplate(key, language)
          if (!template) throw new Error('GENERATION_BUILTIN_PROMPT_MISSING')
          return JSON.stringify(template)
        } }
      const owner = createMainGenerationOwner({ database, projectId: captured.projectId, epoch: captured.leaseId,
        assertCurrent: () => { projectAccess.assertCurrentProjectContext(captured, getCurrentProjectPath());
          if (getProjectDb() !== database) throw new Error('GENERATION_DATABASE_CHANGED') },
        leases: options.modelExecutionLeases, loadModel: options.loadModel, rememberContextWindow: options.rememberContextWindow,
        transferOrigin: () => readPortableCurrentAuthority({ database, projectStorageRoot: sourceDependencies.projectStorageRoot,
          projectId: captured.projectId })?.originProjectId,
        buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(sourceDependencies, { ...selection,
          projectId: captured.projectId, epoch: captured.leaseId, modelReceipt, policy, outputContract: generationOutputContract(selection) }).binding,
        rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(sourceDependencies, previous, captured.leaseId,
          modelReceipt, readMainGenerationPolicy(previous.sourceManifest.policy)).binding,
        onSnapshot: snapshot => {
          broadcast('generation:snapshot', snapshot)
          if (snapshot.status !== 'running') flushDeferred()
        },
        onRunIdle: flushDeferred,
        onReasoning: reasoning => broadcast('generation:reasoning', reasoning),
      })
      entry = { owner, session: captured, subscribers, subscriberDisposers }
      ownerSessions.set(owner, captured)
      owners.set(database, entry)
    }
    return entry
  }
  const authorizedOwner = (session: ProjectSessionContext, event: IpcMainInvokeEvent) => {
    const entry = sessionOwner(session)
    subscribeRenderer(entry, event.sender)
    return entry.owner
  }
  currentSessionOwner = () => {
    const active = projectAccess.captureCurrentSession()
    if (!active) throw new Error('PROJECT_SESSION_REQUIRED')
    return sessionOwner({ projectId: active.projectId, projectPath: active.rootPath, leaseId: active.leaseId }).owner
  }
  const guardKnowledge = async <T>(owner: Owner, snapshot: GenerationKnowledgeSnapshot | undefined, operation: () => T | Promise<T>): Promise<T> => {
    if (!snapshot || snapshot.version === 2 && snapshot.outcome?.kind === 'unavailable') return operation()
    const session = ownerSessions.get(owner)!
    const projectStorageRoot = getProjectDataRoot(session.projectPath)
    return withKnowledgeSourceGate(projectStorageRoot, async () => {
      const { verifyGenerationKnowledge } = await import('../services/generation-knowledge-source')
      const documents = await verifyGenerationKnowledge({ projectStorageRoot, snapshot })
      projectAccess.assertCurrentProjectContext(session, getCurrentProjectPath())
      if (snapshot.version === 2 && !knowledgeLanesCurrent(snapshot, documents ?? [], FinalizationRepository.knowledgeDocumentChapters())) throw new Error('GENERATION_KNOWLEDGE_SOURCE_STALE')
      return operation()
    })
  }
  const guardRunKnowledge = <T>(owner: Owner, handle: MainGenerationRunHandle, operation: () => T | Promise<T>) => guardKnowledge(owner, owner.knowledgeInPrompt(handle), operation)
  const readActionContext = (owner: Owner, handle: MainGenerationRunHandle) => {
    const context = owner.readContext(handle)
    if (context.draftSave.kind === 'changed') throw new Error('GENERATION_DRAFT_RECEIPT_INVALID')
    return context
  }
  function register<C extends keyof OwnerChannels>(channel: C, arity: number,
    handler: (owner: Owner, ...args: OwnerChannels[C]['args']) => OwnerChannels[C]['return'] | Promise<OwnerChannels[C]['return']>) {
    handle(channel, async (event, ...raw: unknown[]) => {
      try {
        const session = raw.pop()
        if (!isProjectSessionContext(session) || raw.length !== arity && !(channel === 'generation:compose-visible' && raw.length === 3)) throw new Error('GENERATION_PROJECT_SESSION_REQUIRED')
        const result = await handler(authorizedOwner(session, event), ...raw as OwnerChannels[C]['args'])
        projectAccess.assertCurrentProjectContext(session, getCurrentProjectPath())
        return result
      } catch (error) {
        throw new Error(generationIpcErrorCode(channel, error))
      }
    })
  }
  const admitPrepared = <T>(owner: Owner, { preparationId, reviewRevisionContextId }: BeginGenerationRequest, admit: () => T) => {
    const draftKnowledge = preparationId ? owner.preparedKnowledge(preparationId) : undefined
    const reviewKnowledge = reviewRevisionContextId ? owner.preparedReviewKnowledge(reviewRevisionContextId) : undefined
    return guardKnowledge(owner, draftKnowledge ?? reviewKnowledge, admit)
  }
  const captureKnowledge = (owner: Owner, purpose: KnowledgeRequest['purpose'], query: KnowledgeRequest['query']) =>
    captureGenerationKnowledge({ projectPath: ownerSessions.get(owner)!.projectPath, purpose, query,
      linkedChapters: FinalizationRepository.knowledgeDocumentChapters(), embedding: getEmbeddingConfig(), rerank: getRerankConfig() })
  const commitUnlessKnowledgeChanged = <T>(owner: Owner, run: MainGenerationRunHandle, commit: () => T) =>
    owner.isReviewRevisionSaved(run) ? commit() : guardRunKnowledge(owner, run, commit)
  register('generation:prepare-draft-context', 1, async (owner, request) => {
    const baseline = owner.draftPreparationBinding(request)
    const knowledge = await captureKnowledge(owner, { kind: 'chapter-draft', chapterNumber: request.chapterNumber }, request.query)
    return guardKnowledge(owner, knowledge, () => owner.prepareDraftContext(request, knowledge, baseline))
  })
  register('generation:begin', 1, (owner, request) => {
    if (request.operation === 'chapter-draft' && !request.preparationId) throw new Error('GENERATION_DRAFT_PREPARATION_REQUIRED')
    if (request.operation === 'chapter-draft' && !request.materialDecision) throw new Error('GENERATION_MATERIAL_DECISION_REQUIRED')
    if (request.operation !== 'chapter-draft' && request.materialDecision) throw new Error('GENERATION_MATERIAL_DECISION_INVALID')
    return admitPrepared(owner, request, () => owner.begin(request))
  })
  register('generation:bind-material-decision', 1, (owner, request) =>
    owner.bindMaterialDecision(request.handle, request.materialDecision))
  register('character-proposal:stage', 1, (owner, request) => {
    if (request.source?.kind === 'legacy-roster-generation') throw new Error('GENERATION_LEGACY_ADMISSION_REQUIRED')
    return owner.characterProposals.stage(request.source)
  })
  register('character-proposal:read', 1, (owner, request) => owner.characterProposals.read(request.proposalBatchId))
  register('character-proposal:list-pending-finalized', 0, owner => owner.characterProposals.listPendingFinalized())
  register('character-proposal:read-pending-finalized', 1, (owner, request) => owner.characterProposals.readPendingFinalized(request.proposalBatchId))
  register('character-proposal:approve', 1, (owner, request) => owner.approveCharacterProposal(request))
  register('character-proposal:cancel', 1, (owner, request) => owner.characterProposals.cancel(request))
  register('character-identity:read', 0, owner => owner.characterProposals.identitySnapshot())
  register('finalized-character:read-context', 1, (owner, request) => owner.readFinalizedCharacterContext(request.draftId))
  register('finalized-character:commit', 1, (owner, request) => owner.commitFinalizedCharacterStates(request))
  register('finalized-character:list-state-candidates', 0, owner => owner.listPendingFinalizedCharacterStateCandidates())
  register('finalized-character:read-state-candidate', 1, (owner, request) => owner.readPendingFinalizedCharacterStateCandidate(request))
  register('finalized-character:decide-state-candidate', 1, (owner, request) => owner.decideFinalizedCharacterStateCandidate(request))
  register('finalized-character:list-relation-candidates', 0, owner => owner.listPendingFinalizedRelationCandidates())
  register('finalized-character:decide-relation-candidate', 1, (owner, request) => owner.decideFinalizedRelationCandidate(request))
  register('finalization-generation:read', 1, (owner, request) => owner.readFinalizationGeneration(request))
  register('finalization-generation:begin', 1, (owner, request) => owner.beginFinalizationGeneration(request))
  register('finalization-generation:execute', 1, (owner, request) => owner.executeFinalizationGeneration(request))
  register('finalization-generation:commit', 1, (owner, request) => owner.commitFinalizationGeneration(request))
  register('finalization-generation:cancel', 1, (owner, request) => owner.cancelFinalizationGeneration(request))
  register('graph-generation:begin', 1, (owner, request) => owner.beginGraphGeneration(request))
  register('graph-generation:read', 1, (owner, request) => owner.readGraphGeneration(request))
  register('graph-generation:latest-continuity', 0, owner => owner.readLatestContinuityCheck())
  register('graph-generation:suggestions', 1, (owner, request) => owner.listContinuitySuggestions(request))
  register('graph-generation:state-findings', 0, owner => owner.listStateFindings())
  register('graph-generation:decide-suggestion', 1, (owner, request) => owner.decideContinuitySuggestion(request))
  register('graph-generation:execute', 1, (owner, request) => owner.executeGraphGeneration(request))
  register('graph-generation:confirm', 1, (owner, request) => owner.confirmGraphGeneration(request))
  register('graph-generation:cancel', 1, (owner, request) => owner.cancelGraphGeneration(request))
  register('legacy-roster:read-source', 0, owner => owner.readLegacyRosterSource())
  register('legacy-roster:adopt-existing', 1, (owner, request) => owner.adoptLegacyCards(request))
  register('legacy-roster:begin', 1, (owner, request) => owner.beginLegacyRosterGeneration(request))
  register('legacy-roster:read', 1, (owner, request) => owner.readLegacyRosterGeneration(request))
  register('legacy-roster:execute', 1, (owner, request) => owner.executeLegacyRosterGeneration(request))
  register('legacy-roster:stage', 1, (owner, request) => owner.stageLegacyRosterGeneration(request))
  register('legacy-roster:cancel', 1, (owner, request) => owner.cancelLegacyRosterGeneration(request))
  register('review-revision:prepare', 1, async (owner, request) => {
    const prepared = owner.prepareReviewRevision(request)
    const query = reviewKnowledgeQuery(prepared.materials)
    if (!query) return prepared
    const knowledge = await captureKnowledge(owner, { kind: request.operation === 'review-chapter' ? 'review' : 'revision',
      chapterNumber: prepared.context.source.chapterNumber }, query)
    return guardKnowledge(owner, knowledge, () => owner.attachReviewKnowledge(prepared.contextId, knowledge))
  })
  register('review-revision:commit-review', 1, (owner, request) =>
    commitUnlessKnowledgeChanged(owner, request.handle, () => owner.commitReview(request)))
  register('review-revision:commit-revision', 1, (owner, request) =>
    commitUnlessKnowledgeChanged(owner, request.handle, () => owner.commitRevision(request)))
  register('review-revision:read-recovery', 1, (owner, request) => owner.readReviewRevisionRecovery(request.handle))
  register('review-revision:acknowledge-noop', 1, (owner, request) => owner.acknowledgeReviewRevisionNoop(request.handle))
  register('import-generation:read', 1, (owner, request) => owner.readImportGeneration(request.slot, typeof request.runId === 'string' ? request.runId : undefined))
  register('import-generation:execute', 1, (owner, request) => owner.executeImportGeneration(request))
  register('editor-inline:begin', 1, (owner, request) => owner.beginEditorInline(request))
  register('editor-inline:read-recovery', 1, (owner, request) => owner.readEditorInlineRecovery(request.handle))
  register('editor-inline:execute', 1, (owner, request) => owner.executeEditorInline(request.handle))
  register('editor-inline:cancel', 1, (owner, request) => owner.cancelEditorInline(request.handle))
  register('editor-inline:delivered', 1, (owner, request) => owner.acknowledgeEditorInline(request.handle))
  register('generation:execute', 1, async (owner, request) => {
    readActionContext(owner, request.handle)
    const started = await guardRunKnowledge(owner, request.handle, () => ({ result: owner.execute(request) }))
    return started.result
  })
  register('generation:retry-draft-short-outline', 1, async (owner, request) => {
    readActionContext(owner, request.handle)
    const started = await guardRunKnowledge(owner, request.handle, () => ({ result: owner.retryDraftShortOutline(request) }))
    return started.result
  })
  register('generation:read', 1, (owner, handle) => owner.read(handle))
  register('generation:compose-visible', 4, (owner, handle, ids, hash, algorithm) => owner.composeVisible(handle, ids, hash, algorithm))
  register('generation:commit-draft', 1, async (owner, request) => {
    const context = readActionContext(owner, request.handle)
    const receipt = context.draftSave.kind === 'current' ? owner.commitDraft(request)
      : await guardRunKnowledge(owner, request.handle, () => owner.commitDraft(request))
    if (context.draftSave.kind === 'absent') recordWriting({ kind: 'ai-draft', key: `${request.handle.projectId}:run:${request.handle.runId}`, content: receipt.content })
    return receipt
  })
  register('generation:read-context', 1, (owner, request) => owner.readContext(request.handle))
  register('generation:begin-batch', 1, (owner, request) => owner.beginBatch(request))
  register('generation:read-batch', 1, (owner, request) => owner.readBatch(request.batchId))
  register('generation:list-batches', 0, owner => owner.listBatches())
  register('generation:list-recovery', 0, owner => owner.listRecovery())
  register('generation:find-blueprint-recovery', 0, owner => owner.findBlueprintRecovery())
  register('generation:set-recovery-abandoned', 1, (owner, request) => owner.setRecoveryAbandoned(request))
  register('generation:switch-batch-model', 1, (owner, request) => owner.switchBatchModel(request))
  register('generation:confirm-batch-finalization', 1, (owner, request) => owner.confirmBatchFinalization(request))
  register('generation:read-visible-composition', 1, (owner, handle) => owner.readVisibleComposition(handle))
  register('generation:list', 1, (owner, operations) => owner.list(operations))
  register('generation:list-directory-progress', 0, owner => owner.listDirectoryProgress())
  register('generation:pause', 1, (owner, handle) => owner.pause(handle))
  register('generation:cancel', 1, (owner, handle) => owner.cancel(handle))
  register('generation:resume', 1, (owner, handle) => {
    readActionContext(owner, handle)
    return guardRunKnowledge(owner, handle, () => owner.resume(handle))
  })
  register('generation:restart', 2, (owner, handle, request) => {
    if (request.operation === 'chapter-draft' && !request.preparationId) throw new Error('GENERATION_DRAFT_PREPARATION_REQUIRED')
    if (request.operation === 'chapter-draft' && !request.materialDecision) throw new Error('GENERATION_MATERIAL_DECISION_REQUIRED')
    if (request.operation !== 'chapter-draft' && request.materialDecision) throw new Error('GENERATION_MATERIAL_DECISION_INVALID')
    return admitPrepared(owner, request, () => owner.restart(handle, request))
  })
  register('generation:discard-candidate', 2, (owner, handle, artifactId) => owner.discardCandidate(handle, artifactId))
}
