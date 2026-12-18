import { ignoreFailure } from '../../shared/ignore-failure'
import { ipc } from '../../services/ipc-client'
import { confirmationSourceReviewId, parseHumanConfirmedReviewSnapshot } from '../../shared/human-confirmed-review'
import type { ExpectedDraftSource, ProjectSessionContext } from '../../shared/ipc-channels'
import { getActiveProjectSessionContext, sameProjectSessionContext } from '../../shared/project-session-context'
import type { ChapterFacts } from './stage-progress'
import { useStageStore } from './stage-store'

interface DraftIdentity {
  id: number
  chapterNumber: number
  version: number
  status: string
  content: string
}

export function isRevisionSourceCurrent(source: ExpectedDraftSource | null | undefined, draft: DraftIdentity): boolean {
  if (!source) return false
  return source.id === draft.id
    && source.chapterNumber === draft.chapterNumber
    && source.version === draft.version
    && source.status === draft.status
    && source.content === draft.content
}

function followUpCycleIdOf(content: string | undefined): string | null {
  try {
    const cycleId = (JSON.parse(content ?? '') as { followUp?: { cycleId?: unknown } } | null)?.followUp?.cycleId
    return typeof cycleId === 'string' && cycleId.trim() ? cycleId : null
  } catch { return null }
}

async function readLatestReview(reviews: readonly { id: number; reviewIndex: number; createdAt: string }[], session: ProjectSessionContext) {
  const latest = [...reviews].sort((a, b) => a.reviewIndex - b.reviewIndex).at(-1)
  if (!latest) return null
  const full = await ipc.invokeWithProjectSession(session, 'db:review-get-full', latest.id, session.projectPath)
  const cycleReviewId = confirmationSourceReviewId(parseHumanConfirmedReviewSnapshot(full?.content ?? ''), latest.id)
  const [sourceFull, cycle] = await Promise.all([
    cycleReviewId === latest.id
      ? full
      : ignoreFailure('review source unavailable', () =>
        ipc.invokeWithProjectSession(session, 'db:review-get-full', cycleReviewId, session.projectPath)),
    ignoreFailure('review cycle unavailable', () =>
      ipc.invokeWithProjectSession(session, 'db:review-cycle-get', cycleReviewId, session.projectPath)),
  ])
  const followUpCycleId = followUpCycleIdOf(sourceFull?.content)
  return { createdAt: latest.createdAt, cycleStatus: cycle?.revisionStatus ?? null, ...(followUpCycleId ? { followUpCycleId } : {}) }
}

async function readMergedCycleId(reviewSourceId: number | null | undefined, session: ProjectSessionContext): Promise<string | null> {
  if (!reviewSourceId) return null
  const confirmation = await ignoreFailure('merged review source unavailable', () =>
    ipc.invokeWithProjectSession(session, 'db:review-get-full', reviewSourceId, session.projectPath))
  const cycleReviewId = confirmationSourceReviewId(parseHumanConfirmedReviewSnapshot(confirmation?.content ?? ''), reviewSourceId)
  const cycle = await ignoreFailure('merged review cycle unavailable', () =>
    ipc.invokeWithProjectSession(session, 'db:review-cycle-get', cycleReviewId, session.projectPath))
  return cycle?.revisionStatus === 'merge-committed' ? cycle.cycleId : null
}

async function readChapterFacts(draftId: number, session: ProjectSessionContext): Promise<ChapterFacts> {
  const path = session.projectPath
  const [revisions, reviews] = await Promise.all([
    ipc.invokeWithProjectSession(session, 'db:revision-list', draftId, path),
    ipc.invokeWithProjectSession(session, 'db:review-list', draftId, path),
  ])
  const pending = revisions.filter(revision => revision.status === 'pending')
  const merged = revisions
    .filter(revision => revision.status === 'merged')
    .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : (a.revisionIndex ?? a.id) - (b.revisionIndex ?? b.id)))
  const lastMerged = merged.at(-1) ?? null
  const [draft, sources, latestReview, lastMergedCycleId] = await Promise.all([
    pending.length > 0 ? ipc.invokeWithProjectSession(session, 'db:draft-get-full', draftId, path) : null,
    Promise.all(pending.map(revision => ipc.invokeWithProjectSession(session, 'db:revision-get-full', revision.id, path))),
    readLatestReview(reviews, session),
    readMergedCycleId(lastMerged?.reviewSourceId, session),
  ])
  const current = draft ? pending.filter((_, index) => isRevisionSourceCurrent(sources[index]?.sourceDraft, draft)) : []
  return {
    mergeable: current.map(revision => revision.id),
    stale: pending.flatMap((revision, index) => current.includes(revision) ? []
      : [{ id: revision.id, reason: sources[index]?.sourceDraft ? 'edited' as const : 'unsourced' as const }]),
    latestReview,
    lastMergedAt: lastMerged?.updatedAt ?? null,
    lastMergedCycleId,
  }
}

let sequence = 0
const latestRequest = new Map<number, number>()

export async function refreshChapterFacts(drafts: readonly { id: number }[], session: ProjectSessionContext): Promise<void> {
  const requests = drafts.map(draft => {
    const request = ++sequence
    latestRequest.set(draft.id, request)
    return { id: draft.id, request }
  })
  const results = await Promise.all(requests.map(({ id }) =>
    ignoreFailure(`chapter facts unavailable for draft ${id}`, () => readChapterFacts(id, session))))
  if (!sameProjectSessionContext(session, getActiveProjectSessionContext())) return
  useStageStore.setState(state => {
    const byDraft = state.chapterFacts && sameProjectSessionContext(state.chapterFacts.session, session) ? { ...state.chapterFacts.byDraft } : {}
    requests.forEach(({ id, request }, index) => {
      const facts = results[index]
      if (facts && (latestRequest.get(id) === request || !(id in byDraft))) byDraft[id] = facts
    })
    return { chapterFacts: { session, byDraft } }
  })
}
