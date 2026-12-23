import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { ignoreFailureSync, parseJsonOrUndefined } from '../../src/shared/ignore-failure'
import type { MainGenerationRunHandle, MainGenerationSnapshot } from '../../src/services/generation/generation-runtime'
import type { GenerationKnowledgeSnapshotV2 } from '../../src/shared/generation-knowledge'
import { describeKnowledgeUse } from '../../src/shared/knowledge-use'
import type { BeginGenerationRequest, MaterialDecisionReceipt, VisibleCompositionReceipt } from '../../src/shared/generation-owner-contract'
import type { PrepareReviewRevisionRequest, PreparedReviewRevisionContext, ReviewGenerationCommitRequest,
  RevisionGenerationCommitRequest, ReviewRevisionCommitReceipt, ReviewRevisionContext, ReviewRevisionMaterials, ReviewRevisionRecovery } from '../../src/shared/review-revision-generation'
import { REVIEW_REQUESTS_PER_PURPOSE, reviewWordsPerChapter } from '../../src/shared/review-revision-generation'
import { CURRENT_REVIEW_REPORT_VERSION, findPreviousChapterItems, parseReviewGenerationResult, readReviewReportRule, type StoredReviewReportRule } from '../../src/shared/review-generation-report'
import { buildFrozenReviewReport, parseFollowUpResult } from '../../src/shared/review-follow-up'
import { readReviewProof } from '../../src/shared/review-proof'
import { buildReviewCycleRecheckReport, isNoopRevision, isReviewCycleRecheckVersion, recheckCommitPolicy } from '../../src/shared/review-cycle'
import { buildParagraphRevisionFromSnapshot } from '../../src/shared/paragraph-revision'
import { countDraftUnits } from '../../src/shared/draft-units'
import { assertMateriallyCompleteRevision } from '../../src/shared/refinement-completeness'
import { GenerationRunRepository, textHash, type DurableGenerationRun } from '../repositories/generation-run-repository'
import { ReviewRepository } from '../repositories/review-repository'
import { RevisionRepository } from '../repositories/revision-repository'
import { ReviewCycleRepository } from '../repositories/review-cycle-repository'
import { captureReviewRevisionContext, reviewRevisionRequest, REVIEW_REVISION_OPERATIONS } from './review-revision-context'

type ArtifactRef = ReviewGenerationCommitRequest['artifact']
interface Effect extends StoredReviewReportRule {
  kind: 'review' | 'revision'; id: number; index: number; contentHash: string; contextHash: string
  artifact: ArtifactRef; compositionHash?: string; patchVersion?: 1
}
interface AttemptRow { attempt_id: string; run_id: string; usage_receipt_json: string }
const handleOf = (run: DurableGenerationRun): MainGenerationRunHandle => ({ projectId: run.binding.projectId,
  epoch: run.binding.epoch, rootActionId: run.rootActionId, runId: run.runId })

export class ReviewSourceDeletedError extends Error {
  constructor() { super('GENERATION_REVIEW_SOURCE_DELETED') }
}

export class ReviewRevisionGeneration {
  private readonly contexts = new Map<string, PreparedReviewRevisionContext>()
  constructor(private readonly db: Database.Database, private readonly runs: GenerationRunRepository,
    private readonly scope: { projectId: string; epoch: string }, private readonly assertCurrent: () => void) {}

  private remember(context: ReviewRevisionContext, materials: ReviewRevisionMaterials,
    lineage: Pick<PreparedReviewRevisionContext, 'parentRootActionId' | 'modelId' | 'knowledgeSnapshot'> = {}): PreparedReviewRevisionContext {
    const prepared = { contextId: randomUUID(), context: structuredClone(context), materials: structuredClone(materials), ...lineage }
    if (this.contexts.size >= 64) this.contexts.delete(this.contexts.keys().next().value!)
    this.contexts.set(prepared.contextId, prepared)
    return structuredClone(prepared)
  }
  private recapture(context: ReviewRevisionContext): ReviewRevisionMaterials {
    const current = captureReviewRevisionContext(this.db, reviewRevisionRequest(context), this.scope.projectId, context)
    if (!isDeepStrictEqual(context, current.frozen)) throw new Error('GENERATION_REVIEW_CONTEXT_CHANGED')
    return current.materials
  }
  private proof(run: DurableGenerationRun): { context: ReviewRevisionContext; contextHash: string } {
    const proof = readReviewProof(run.binding.sourceManifest, textHash)
    if (proof.kind === 'absent' || proof.kind === 'unproven' || proof.context.operation !== run.binding.sourceManifest.operation
      || !REVIEW_REVISION_OPERATIONS.includes(proof.context.operation))
      throw new Error('GENERATION_REVIEW_CONTEXT_UNPROVEN')
    return proof
  }
  private context(run: DurableGenerationRun): ReviewRevisionContext {
    return this.proof(run).context
  }
  private attempts(runId?: string): AttemptRow[] {
    return (runId ? this.db.prepare('SELECT attempt_id,run_id,usage_receipt_json FROM generation_attempts WHERE run_id=? ORDER BY rowid').all(runId)
      : this.db.prepare('SELECT attempt_id,run_id,usage_receipt_json FROM generation_attempts ORDER BY rowid').all()) as AttemptRow[]
  }
  assertMutable(runId: string): void {
    if (this.attempts(runId).some(row => JSON.parse(row.usage_receipt_json)?.reviewRevisionEffect))
      throw new Error('GENERATION_REVIEW_ALREADY_SAVED')
  }
  private requireRun(handle: MainGenerationRunHandle): DurableGenerationRun {
    this.assertCurrent()
    const run = this.runs.get(handle.runId)
    if (run.binding.projectId !== this.scope.projectId || !isDeepStrictEqual(handle, handleOf(run))) throw new Error('GENERATION_RUN_IDENTITY_MISMATCH')
    this.context(run)
    return run
  }
  private proveArtifact(run: DurableGenerationRun, reference: ArtifactRef) {
    if (!reference || Object.keys(reference).some(key => !['artifactId', 'revision', 'textHash'].includes(key))) throw new Error('GENERATION_REVIEW_ARTIFACT_INVALID')
    const row = this.db.prepare('SELECT attempt_id,run_id,status FROM generation_artifacts WHERE artifact_id=?').get(reference.artifactId) as { attempt_id: string; run_id: string; status: string } | undefined
    if (!row || row.run_id !== run.runId || row.status === 'discarded') throw new Error('GENERATION_REVIEW_ARTIFACT_INVALID')
    const receipt = this.runs.receipt(row.attempt_id), artifact = receipt.artifact
    if (!artifact || artifact.revision !== reference.revision || artifact.textHash !== reference.textHash
      || textHash(artifact.text) !== reference.textHash || receipt.failureCode || receipt.result?.finishReason !== 'stop'
      || !['settled', 'unknown'].includes(receipt.attempt.status)) throw new Error('GENERATION_REVIEW_ARTIFACT_INVALID')
    return { row, receipt, artifact }
  }
  private reviewBody(run: DurableGenerationRun, reference: ArtifactRef, rule: StoredReviewReportRule): string {
    const reportVersion = rule.reportVersion ?? 1
    const context = this.context(run), { row, artifact } = this.proveArtifact(run, reference)
    if (context.recheck) {
      const attempt = this.attempts(run.runId).find(candidate => candidate.attempt_id === row.attempt_id)
      const receipt = attempt && parseJsonOrUndefined(attempt.usage_receipt_json,
        `Failed to parse review recheck receipt for run ${run.runId}, using current policy`) as { reviewCycleRecheck?: { version?: unknown } } | undefined
      const version = receipt?.reviewCycleRecheck?.version
      const policy = isReviewCycleRecheckVersion(version) ? { ...context.recheck, version } : recheckCommitPolicy(context.recheck)
      const built = buildReviewCycleRecheckReport(artifact.text, context.source.content, policy, context.uiLocale, reportVersion)
      return JSON.stringify({ summary: built.summary, items: built.items }, null, 2)
    }
    return JSON.stringify(buildFrozenReviewReport(context, artifact.text, rule), null, 2)
  }
  private saved(run: DurableGenerationRun): { effect: Effect; receipt: ReviewRevisionCommitReceipt } | undefined {
    const rows = this.attempts(run.runId).filter(row => JSON.parse(row.usage_receipt_json)?.reviewRevisionEffect)
    if (rows.length > 1) throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
    if (!rows[0]) return undefined
    const effect = JSON.parse(rows[0].usage_receipt_json).reviewRevisionEffect as Effect
    const { context, contextHash } = this.proof(run), proof = this.proveArtifact(run, effect.artifact)
    const rule = readReviewReportRule({ ...effect }, Boolean(context.recheck ?? context.followUp))
    if (!rule) throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
    if (proof.row.attempt_id !== rows[0].attempt_id || effect.contextHash !== contextHash
      || effect.kind !== (context.operation === 'review-chapter' ? 'review' : 'revision')) throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
    const row = effect.kind === 'review' ? ReviewRepository.getFull(effect.id, this.db) : RevisionRepository.getFull(effect.id, this.db)
    const index = row && ('reviewIndex' in row ? row.reviewIndex : row.revisionIndex)
    const isPatchRevision = effect.kind === 'revision' && effect.patchVersion === 1
    if (effect.patchVersion !== undefined && !isPatchRevision) throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
    const composition = effect.kind === 'revision' ? this.runs.readVisibleComposition(run.runId) : undefined
    if (isPatchRevision && (effect.compositionHash !== undefined || composition !== null)) throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
    let body: string | undefined
    if (effect.kind === 'review') {
      body = this.reviewBody(run, effect.artifact, rule)
    } else if (isPatchRevision) {
      const snapshot = context.confirmation?.snapshot
      if (context.operation !== 'refine-from-review' || !snapshot) throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
      try {
        const built = buildParagraphRevisionFromSnapshot({
          source: context.source.content,
          rawOutput: proof.artifact.text,
          snapshot,
          wordsPerChapter: reviewWordsPerChapter(context),
          uiLocale: context.uiLocale,
        })
        if (built.kind !== 'patched') throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
        body = built.content
      } catch {
        throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
      }
    } else {
      body = composition?.text.trim()
    }
    if (!row || row.baseDraftId !== context.source.id || index !== effect.index || !isDeepStrictEqual(row.sourceDraft, context.source)
      || effect.contentHash !== textHash(row.content) || row.content !== body
      || effect.kind === 'revision' && !isPatchRevision && (composition?.algorithm !== 'visible-append-v1' || composition.textHash !== effect.compositionHash
        || composition.artifactIds.at(-1) !== effect.artifact.artifactId)) throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
    const revisionStatus = 'status' in row ? row.status as ReviewRevisionCommitReceipt['revisionStatus'] : undefined
    if (revisionStatus && !['pending', 'merged', 'discarded'].includes(revisionStatus)) throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
    const cycle = context.recheck ? ReviewCycleRepository.planRecheck(context.recheck.cycleId, this.db) : undefined
    return { effect, receipt: { success: true, kind: effect.kind, id: row.id, index: effect.index,
      content: row.content, contentHash: effect.contentHash, source: structuredClone(context.source), ...(revisionStatus ? { revisionStatus } : {}),
      ...(context.recheck ? { reviewCycle: { cycleId: context.recheck.cycleId, revisionStatus: 'merge-committed',
        recheckCount: cycle?.disposition === 'completed' ? 1 : 0, disposition: cycle?.disposition ?? 'required' } } : {}) } }
  }
  private assertNotRestoredHistory(rootActionId: string): void {
    if (ReviewCycleRepository.isRestoredHistory(rootActionId, this.scope.projectId, this.db)) throw new Error('GENERATION_REVIEW_RESTORED_HISTORY')
  }
  private parent(context: ReviewRevisionContext): { parentRootActionId?: string; modelId?: string } {
    if (context.recheck) {
      const plan = ReviewCycleRepository.planRecheck(context.recheck.cycleId, this.db)
      const frozenPlan = plan.context && { ...plan.context, version: context.recheck.version }
      if (plan.disposition !== 'required' || !frozenPlan || !isDeepStrictEqual(frozenPlan, context.recheck))
        throw new Error('GENERATION_REVIEW_LINEAGE_UNPROVEN')
      const matching = this.attempts().filter(row => {
        const effect = JSON.parse(row.usage_receipt_json)?.reviewRevisionEffect as Effect | undefined
        return effect?.kind === 'review' && effect.id === plan.reviewId
      })
      if (matching.length !== 1) throw new Error('GENERATION_REVIEW_LINEAGE_UNPROVEN')
      const parentRun = this.runs.get(matching[0]!.run_id)
      this.assertNotRestoredHistory(parentRun.rootActionId)
      if (parentRun.rootActionId !== plan.rootActionId) throw new Error('GENERATION_REVIEW_LINEAGE_UNPROVEN')
      return { parentRootActionId: plan.rootActionId,
        modelId: (parentRun.binding.sourceManifest.modelReceipt as { modelId: string }).modelId }
    }
    if (context.followUp) {
      const merged = ReviewCycleRepository.mergedCycle(context.followUp.cycleId, this.db)
      if (!merged) throw new Error('GENERATION_REVIEW_FOLLOW_UP_UNAVAILABLE')
      this.assertNotRestoredHistory(merged.rootActionId)
    }
    if (!context.confirmation) return {}
    const matching = this.attempts().filter(row => {
      const effect = JSON.parse(row.usage_receipt_json)?.reviewRevisionEffect as Effect | undefined
      return effect?.kind === 'review' && effect.id === context.confirmation!.snapshot.sourceReviewId
    })
    if (matching.length !== 1) throw new Error('GENERATION_REVIEW_LINEAGE_UNPROVEN')
    const run = this.runs.get(matching[0]!.run_id)
    this.assertNotRestoredHistory(run.rootActionId)
    const saved = this.saved(run)
    if (!saved || saved.receipt.kind !== 'review'
      || saved.receipt.contentHash !== context.confirmation.originalReviewContentHash
      || !isDeepStrictEqual(saved.receipt.source, context.source)) throw new Error('GENERATION_REVIEW_LINEAGE_UNPROVEN')
    return { parentRootActionId: run.rootActionId, modelId: (run.binding.sourceManifest.modelReceipt as { modelId: string }).modelId }
  }
  prepare(request: PrepareReviewRevisionRequest): PreparedReviewRevisionContext {
    this.assertCurrent()
    return this.db.transaction(() => {
      const { frozen, materials } = captureReviewRevisionContext(this.db, request, this.scope.projectId)
      return this.remember(frozen, materials, this.parent(frozen))
    })()
  }
  attachKnowledge(contextId: string, knowledgeSnapshot: GenerationKnowledgeSnapshotV2): PreparedReviewRevisionContext {
    this.assertCurrent()
    const prepared = this.contexts.get(contextId)
    if (!prepared) throw new Error('GENERATION_REVIEW_CONTEXT_REQUIRED')
    prepared.knowledgeSnapshot = structuredClone(knowledgeSnapshot)
    return structuredClone(prepared)
  }
  preparedKnowledge(contextId: string): GenerationKnowledgeSnapshotV2 | undefined {
    return structuredClone(this.contexts.get(contextId)?.knowledgeSnapshot)
  }
  isSaved(handle: MainGenerationRunHandle): boolean {
    return this.saved(this.requireRun(handle)) !== undefined
  }
  admit(selection: BeginGenerationRequest): PreparedReviewRevisionContext | undefined {
    this.assertCurrent()
    if (!REVIEW_REVISION_OPERATIONS.includes(selection.operation as ReviewRevisionContext['operation'])) {
      if (selection.reviewRevisionContextId) throw new Error('GENERATION_REVIEW_CONTEXT_INVALID')
      return undefined
    }
    const prepared = selection.reviewRevisionContextId && this.contexts.get(selection.reviewRevisionContextId)
    if (!prepared) throw new Error('GENERATION_REVIEW_CONTEXT_REQUIRED')
    const { context } = prepared, finalized = context.source.status === 'finalized'
    const prompt = context.operation === 'review-chapter' ? 'consistency_check' : context.operation === 'refine-draft' ? 'refine_chapter' : 'refine_from_review'
    if (selection.operation !== context.operation || selection.chapterNumber !== context.source.chapterNumber
      || !isDeepStrictEqual(selection.promptKeys, [prompt]) || !isDeepStrictEqual(selection.skillStages, [context.operation === 'review-chapter' ? 'review' : 'refinement'])
      || selection.outputOverrides !== undefined || selection.batchId !== undefined || selection.continueDirectoryOperationId !== undefined
      || selection.output !== (context.operation === 'refine-draft' ? 'visible-text' : 'structured-data')
      || !isDeepStrictEqual(selection.selectedDraftIds, finalized ? [] : [context.source.id])
      || !isDeepStrictEqual(selection.selectedFinalizedDraftIds, finalized ? [context.source.id] : [])
      || !isDeepStrictEqual(selection.authorInputs, [{ id: 'review-revision-context', text: JSON.stringify(context) }])
      || (prepared.parentRootActionId !== undefined && selection.parentRootActionId !== prepared.parentRootActionId)
      || (prepared.parentRootActionId === undefined && selection.parentRootActionId !== undefined)
      || !context.confirmation && prepared.modelId && selection.modelId !== prepared.modelId) throw new Error('GENERATION_REVIEW_CONTEXT_MISMATCH')
    this.recapture(context)
    if (!isDeepStrictEqual(this.parent(context), prepared.parentRootActionId ? { parentRootActionId: prepared.parentRootActionId, modelId: prepared.modelId } : {}))
      throw new Error('GENERATION_REVIEW_CONTEXT_CHANGED')
    return structuredClone(prepared)
  }
  private assertPrepared(contextId: string, run: DurableGenerationRun): void {
    if (!isDeepStrictEqual(this.contexts.get(contextId)?.context, this.context(run))) throw new Error('GENERATION_REVIEW_CONTEXT_REQUIRED')
  }
  private previousChapters(contextId: string): string[] {
    const { source, history, predecessor } = this.contexts.get(contextId)!.materials
    return [...history, ...(predecessor ? [predecessor] : [])]
      .filter(item => item.chapterNumber === source.chapterNumber - 1).map(item => item.content)
  }
  private record(run: DurableGenerationRun, artifact: ArtifactRef, effect: Omit<Effect, 'artifact' | 'contextHash'>): ReviewRevisionCommitReceipt {
    const proof = this.proveArtifact(run, artifact), row = this.attempts(run.runId).find(row => row.attempt_id === proof.row.attempt_id)!
    const usage = JSON.parse(row.usage_receipt_json)
    this.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify({ ...usage,
      reviewRevisionEffect: { ...effect, artifact, contextHash: this.proof(run).contextHash } }), row.attempt_id)
    return this.saved(run)!.receipt
  }
  commitReview(request: ReviewGenerationCommitRequest, assertSources: (handle: MainGenerationRunHandle) => void): ReviewRevisionCommitReceipt {
    if (!request || Object.keys(request).some(key => !['contextId', 'handle', 'artifact'].includes(key))) throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
    return this.db.transaction(() => {
      const run = this.requireRun(request.handle), context = this.context(run), saved = this.saved(run)
      if (context.operation !== 'review-chapter') throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
      if (saved) {
        if (!isDeepStrictEqual(saved.effect.artifact, request.artifact)) throw new Error('GENERATION_REVIEW_COMMIT_CONFLICT')
        return saved.receipt
      }
      this.assertPrepared(request.contextId, run); assertSources(request.handle)
      const proof = this.proveArtifact(run, request.artifact)
      const previousChapterItems = context.recheck ?? context.followUp ? [] : findPreviousChapterItems(proof.artifact.text, context.source.content,
        this.previousChapters(request.contextId))
      const rule: StoredReviewReportRule = { reportVersion: CURRENT_REVIEW_REPORT_VERSION, ...(previousChapterItems.length ? { previousChapterItems } : {}) }
      const content = this.reviewBody(run, request.artifact, rule)
      const result = ReviewRepository.create({ baseDraftId: context.source.id, content, expectedSource: context.source }, this.db)
      const contentHash = textHash(content)
      const receipt = this.record(run, request.artifact, { kind: 'review', id: result.id, index: result.reviewIndex, contentHash, ...rule })
      if (context.recheck) {
        const policy = recheckCommitPolicy(context.recheck)
        const built = buildReviewCycleRecheckReport(proof.artifact.text, context.source.content, policy, context.uiLocale)
        const findings = built.decisions.filter(decision => decision.status !== 'unknown').map(decision => {
          const item = built.items[decision.reviewItemIndex]!
          const resolved = decision.status === 'resolved'
          return { findingId: decision.findingId, targetId: decision.targetId, reviewItemIndex: decision.reviewItemIndex,
            evidenceHash: textHash(JSON.stringify({ findingId: decision.findingId, targetId: decision.targetId,
              reviewItemIndex: decision.reviewItemIndex, item, resolved })), resolved }
        })
        const attempt = this.attempts(run.runId).find(row => row.attempt_id === proof.row.attempt_id)
        if (!attempt) throw new Error('GENERATION_REVIEW_RECEIPT_INVALID')
        const usage = JSON.parse(attempt.usage_receipt_json)
        this.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify({ ...usage,
          reviewCycleRecheck: { version: policy.version, cycleId: context.recheck.cycleId,
            comparisonVersion: context.recheck.comparisonVersion, mergedHash: context.recheck.mergedHash,
            findingSetHash: context.recheck.findingSetHash, findings } }), attempt.attempt_id)
        ReviewCycleRepository.commitRecheck(context.recheck.cycleId, attempt.attempt_id, this.db)
        return this.saved(run)!.receipt
      }
      ReviewCycleRepository.create({ rootActionId: run.rootActionId, reviewId: result.id, reviewContentHash: contentHash,
        source: { projectId: run.binding.projectId, epoch: run.binding.epoch, sourceId: `draft:${context.source.id}`,
          revision: context.source.version, contentHash: textHash(context.source.content) } }, this.db)
      return receipt
    }).immediate()
  }
  private persistRevision(
    run: DurableGenerationRun,
    context: ReviewRevisionContext,
    artifact: ArtifactRef,
    content: string,
    effectExtra: { patchVersion: 1 } | { compositionHash: string },
  ): ReviewRevisionCommitReceipt {
    const result = RevisionRepository.replacePending({
      baseDraftId: context.source.id,
      revisionType: context.operation === 'refine-from-review' ? 'review-fix' : 'refine',
      ...(context.confirmation ? { reviewSourceId: context.confirmation.reviewSourceId } : {}),
      userPrompt: context.confirmation?.snapshot.authorGuidance ?? context.authorInputs.find(item => item.id === 'user-prompt')?.text ?? '',
      content,
      wordCount: countDraftUnits(content),
      expectedSource: context.source,
    }, this.db)
    const receipt = this.record(run, artifact, {
      kind: 'revision',
      id: result.id,
      index: result.revisionIndex,
      contentHash: textHash(content),
      ...effectExtra,
    })
    if (context.confirmation) {
      const cycle = this.db.prepare('SELECT cycle_id,root_action_id FROM review_cycles WHERE review_id=?')
        .get(context.confirmation.snapshot.sourceReviewId) as { cycle_id: string; root_action_id: string } | undefined
      if (!cycle) throw new Error('REVIEW_CYCLE_INPUT_INVALID')
      ReviewCycleRepository.attachGeneratedRevision({
        cycleId: cycle.cycle_id,
        rootActionId: cycle.root_action_id,
        confirmationReviewId: context.confirmation.reviewSourceId,
        confirmationContentHash: textHash(context.confirmation.content),
        revisionId: result.id,
        revisionContentHash: textHash(content),
      }, this.db)
    }
    return receipt
  }
  commitRevision(request: RevisionGenerationCommitRequest, assertSources: (handle: MainGenerationRunHandle) => void): ReviewRevisionCommitReceipt {
    const isPatchRequest = Boolean(request && 'artifact' in request && request.artifact !== undefined)
    const allowedKeys = isPatchRequest ? ['contextId', 'handle', 'artifact'] : ['contextId', 'handle', 'expectedCompositionHash']
    if (!request || Object.keys(request).some(key => !allowedKeys.includes(key))) throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
    return this.db.transaction(() => {
      const run = this.requireRun(request.handle), context = this.context(run), saved = this.saved(run)
      if (context.operation === 'review-chapter') throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
      if ('artifact' in request) {
        if (context.operation !== 'refine-from-review' || run.binding.sourceManifest.outputContract !== 'structured-data') {
          throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
        }
        if (saved) {
          if (saved.effect.patchVersion !== 1 || !isDeepStrictEqual(saved.effect.artifact, request.artifact)) {
            throw new Error('GENERATION_REVIEW_COMMIT_CONFLICT')
          }
          return saved.receipt
        }
        this.assertPrepared(request.contextId, run); assertSources(request.handle)
        const proof = this.proveArtifact(run, request.artifact)
        const snapshot = context.confirmation?.snapshot
        if (!snapshot) throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
        const built = buildParagraphRevisionFromSnapshot({
          source: context.source.content,
          rawOutput: proof.artifact.text,
          snapshot,
          wordsPerChapter: reviewWordsPerChapter(context),
          uiLocale: context.uiLocale,
        })
        if (built.kind !== 'patched') throw new Error('GENERATION_REVIEW_REVISION_NOOP')
        return this.persistRevision(run, context, request.artifact, built.content, { patchVersion: 1 })
      }
      if (run.binding.sourceManifest.outputContract === 'structured-data') throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
      if (saved) {
        if (saved.effect.patchVersion !== undefined || saved.effect.compositionHash !== request.expectedCompositionHash) {
          throw new Error('GENERATION_REVIEW_COMMIT_CONFLICT')
        }
        return saved.receipt
      }
      this.assertPrepared(request.contextId, run); assertSources(request.handle)
      const composition = this.runs.readVisibleComposition(run.runId)
      if (!composition || composition.algorithm !== 'visible-append-v1' || composition.textHash !== request.expectedCompositionHash)
        throw new Error('GENERATION_REVIEW_COMPOSITION_REQUIRED')
      const artifact = composition.sources.at(-1)!
      this.proveArtifact(run, artifact)
      const content = composition.text.trim()
      if (!content) throw new Error('GENERATION_REVIEW_REVISION_EMPTY')
      assertMateriallyCompleteRevision(context.source.content, content, reviewWordsPerChapter(context), context.uiLocale)
      if (isNoopRevision(context.source.content, content)) throw new Error('GENERATION_REVIEW_REVISION_NOOP')
      return this.persistRevision(run, context, artifact, content, { compositionHash: composition.textHash })
    }).immediate()
  }
  acknowledgeNoop(
    handle: MainGenerationRunHandle,
    snapshot: (run: DurableGenerationRun) => MainGenerationSnapshot | undefined,
    assertSources: (handle: MainGenerationRunHandle) => void,
  ): void {
    const run = this.requireRun(handle), context = this.context(run)
    if (context.operation !== 'refine-from-review' || run.binding.sourceManifest.outputContract !== 'structured-data') {
      throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
    }
    this.assertMutable(run.runId)
    assertSources(handle)
    const latest = snapshot(run)
    const confirmationSnapshot = context.confirmation?.snapshot
    if (!latest || !confirmationSnapshot) throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
    const proof = this.proveArtifact(run, { artifactId: latest.artifactId, revision: latest.revision, textHash: latest.textHash })
    const built = buildParagraphRevisionFromSnapshot({
      source: context.source.content,
      rawOutput: proof.artifact.text,
      snapshot: confirmationSnapshot,
      wordsPerChapter: reviewWordsPerChapter(context),
      uiLocale: context.uiLocale,
    })
    if (built.kind !== 'all-skipped') throw new Error('GENERATION_REVIEW_COMMIT_INVALID')
    this.runs.recordRevisionNoopAcknowledged(run.runId)
  }
  private sourceDeleted(draftId: number): boolean {
    const status = this.db.prepare('SELECT status FROM drafts_all WHERE id=?').pluck().get(draftId) as string | undefined
    return status === undefined
      ? Boolean(this.db.prepare('SELECT 1 FROM chapter_deletion_operations WHERE draft_id=?').get(draftId))
      : status === 'deleted'
  }
  private hasProvableArtifact(run: DurableGenerationRun, reference: ArtifactRef): boolean {
    try {
      this.proveArtifact(run, reference)
      return true
    } catch {
      return false
    }
  }
  private hasFinishedCandidate(
    run: DurableGenerationRun,
    context: ReviewRevisionContext,
    outputContract: 'visible-text' | 'structured-data',
    composition: VisibleCompositionReceipt | undefined,
    lastCompositionFinishReason: string | null,
    latestArtifact: MainGenerationSnapshot | undefined,
    latestArtifactFinishReason: string | null,
  ): boolean {
    if (context.operation === 'review-chapter') {
      if (!latestArtifact || latestArtifactFinishReason !== 'stop') return false
      if (!this.hasProvableArtifact(run, { artifactId: latestArtifact.artifactId, revision: latestArtifact.revision, textHash: latestArtifact.textHash })) return false
      if (context.recheck) return true
      try {
        if (context.followUp) parseFollowUpResult(latestArtifact.text, context.followUp)
        else parseReviewGenerationResult(latestArtifact.text)
        return true
      } catch {
        return false
      }
    }
    if (context.operation === 'refine-from-review' && outputContract === 'structured-data') {
      if (!latestArtifact || latestArtifactFinishReason !== 'stop' || !context.confirmation?.snapshot) return false
      if (!this.hasProvableArtifact(run, { artifactId: latestArtifact.artifactId, revision: latestArtifact.revision, textHash: latestArtifact.textHash })) return false
      try {
        buildParagraphRevisionFromSnapshot({
          source: context.source.content,
          rawOutput: latestArtifact.text,
          snapshot: context.confirmation.snapshot,
          wordsPerChapter: reviewWordsPerChapter(context),
          uiLocale: context.uiLocale,
        })
        return true
      } catch {
        return false
      }
    }
    if (!composition || composition.algorithm !== 'visible-append-v1' || lastCompositionFinishReason !== 'stop') return false
    const lastSource = composition.sources.at(-1)
    if (!lastSource || !this.hasProvableArtifact(run, lastSource)) return false
    const content = composition.text.trim()
    if (!content) return false
    try {
      assertMateriallyCompleteRevision(context.source.content, content, reviewWordsPerChapter(context), context.uiLocale)
      return !isNoopRevision(context.source.content, content)
    } catch {
      return false
    }
  }
  readRecovery(handle: MainGenerationRunHandle, sourcesMatch: (run: DurableGenerationRun, hasFinishedCandidate: boolean) => boolean,
    snapshot: (run: DurableGenerationRun) => MainGenerationSnapshot | undefined): ReviewRevisionRecovery {
    const run = this.requireRun(handle), context = this.context(run)
    if (this.sourceDeleted(context.source.id)) throw new ReviewSourceDeletedError()
    const saved = this.saved(run)?.receipt
    const composition = this.runs.readVisibleComposition(run.runId) ?? undefined, latestArtifact = snapshot(run)
    const attemptMeta = new Map<string, { purpose: string; finishReason: string | null }>()
    const attemptedPurposes: string[] = []
    for (const row of this.attempts(run.runId)) {
      const usage = JSON.parse(row.usage_receipt_json) as { purpose?: unknown; result?: { finishReason?: string | null } }
      const purpose = typeof usage.purpose === 'string' && usage.purpose ? usage.purpose : 'unknown'
      attemptedPurposes.push(purpose)
      attemptMeta.set(row.attempt_id, { purpose, finishReason: usage.result?.finishReason ?? null })
    }
    const lookupArtifactAttempt = (artifactId: string | undefined) => {
      if (!artifactId) return undefined
      const attemptId = this.db.prepare('SELECT attempt_id FROM generation_artifacts WHERE artifact_id=?').pluck().get(artifactId) as string | undefined
      return attemptId ? attemptMeta.get(attemptId) : undefined
    }
    const lastCompositionMeta = lookupArtifactAttempt(composition?.artifactIds.at(-1))
    const latestArtifactMeta = lookupArtifactAttempt(latestArtifact?.artifactId)
    const lastCompositionFinishReason = lastCompositionMeta?.finishReason ?? null
    const latestArtifactFinishReason = latestArtifactMeta?.finishReason ?? null
    const latestArtifactPurpose = latestArtifactMeta?.purpose
    const materialDecision = run.binding.sourceManifest.materialDecision as MaterialDecisionReceipt | undefined
    const outputContract: 'visible-text' | 'structured-data' = run.binding.sourceManifest.outputContract === 'structured-data'
      ? 'structured-data' : 'visible-text'
    const finishedCandidate = Boolean(saved) || this.hasFinishedCandidate(
      run, context, outputContract, composition, lastCompositionFinishReason, latestArtifact, latestArtifactFinishReason,
    )
    const current = ignoreFailureSync(`Failed to check review revision sources for run ${run.runId}, keeping original candidate`, () => sourcesMatch(run, finishedCandidate)) ?? false
    let canResume = current
    let allSkipped = false
    if (!saved && context.operation === 'review-chapter' && latestArtifactFinishReason === 'length'
      && attemptedPurposes.filter(purpose => purpose === 'review-chapter').length >= REVIEW_REQUESTS_PER_PURPOSE
      && !attemptedPurposes.includes('review-chapter-rebuild')) canResume = false
    if (!saved && context.operation === 'refine-from-review' && outputContract === 'structured-data') {
      const primaryCount = attemptedPurposes.filter(purpose => purpose === 'refine-from-review').length
      const rebuildCount = attemptedPurposes.filter(purpose => purpose === 'refine-from-review-rebuild').length
      if (latestArtifact && latestArtifactFinishReason === 'stop') {
        const confirmationSnapshot = context.confirmation?.snapshot
        if (!confirmationSnapshot) {
          canResume = false
        } else {
          try {
            const built = buildParagraphRevisionFromSnapshot({
              source: context.source.content,
              rawOutput: latestArtifact.text,
              snapshot: confirmationSnapshot,
              wordsPerChapter: reviewWordsPerChapter(context),
              uiLocale: context.uiLocale,
            })
            if (built.kind === 'all-skipped') {
              canResume = false
              allSkipped = true
            }
          } catch {
            if (latestArtifactPurpose === 'refine-from-review-rebuild' || rebuildCount >= REVIEW_REQUESTS_PER_PURPOSE) {
              canResume = false
            }
          }
        }
      } else if (latestArtifactFinishReason === 'length') {
        if (attemptedPurposes.includes('refine-from-review-rebuild')) {
          if (rebuildCount >= REVIEW_REQUESTS_PER_PURPOSE) canResume = false
        } else if (primaryCount >= REVIEW_REQUESTS_PER_PURPOSE) {
          canResume = false
        }
      }
    }
    if (!saved && context.operation !== 'review-chapter' && outputContract === 'visible-text' && composition && lastCompositionFinishReason === 'stop') {
      try {
        assertMateriallyCompleteRevision(context.source.content, composition.text, reviewWordsPerChapter(context), context.uiLocale)
        if (isNoopRevision(context.source.content, composition.text.trim())) canResume = false
      } catch { canResume = false }
    }
    return { handle: handleOf(run), context: structuredClone(context), modelId: (run.binding.sourceManifest.modelReceipt as { modelId: string }).modelId,
      sourceStatus: current ? 'current' : 'conflict', canResume, outputContract, ...(allSkipped ? { allSkipped: true as const } : {}), ...(saved ? { saved } : {}),
      ...(canResume && !saved ? this.resumable(run) : {}), ...(composition ? { composition } : {}),
      lastCompositionFinishReason, ...(latestArtifact ? { latestArtifact, latestArtifactFinishReason } : {}), attemptedPurposes,
      ...(materialDecision ? { boundPrompt: { hash: materialDecision.promptHash, dispatched: this.runs.hasNonCancelledAttempt(run.runId) } } : {}) }
  }
  private resumable(run: DurableGenerationRun): Pick<ReviewRevisionRecovery, 'contextId' | 'materials' | 'knowledgeSnapshot' | 'knowledgeUse'> {
    const context = this.context(run), { knowledgeSnapshot, materialDecision } = run.binding.sourceManifest as {
      knowledgeSnapshot?: GenerationKnowledgeSnapshotV2; materialDecision?: MaterialDecisionReceipt }
    const prepared = this.remember(context, this.recapture(context), { ...this.parent(context), ...(knowledgeSnapshot ? { knowledgeSnapshot: structuredClone(knowledgeSnapshot) } : {}) })
    return { contextId: prepared.contextId, materials: prepared.materials, ...(knowledgeSnapshot ? { knowledgeSnapshot: prepared.knowledgeSnapshot } : {}),
      ...(knowledgeSnapshot && materialDecision ? { knowledgeUse: describeKnowledgeUse(knowledgeSnapshot, materialDecision) } : {}) }
  }
  close(): void { this.contexts.clear() }
}
