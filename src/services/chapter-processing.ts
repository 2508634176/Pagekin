import { isProjectSessionCurrent } from '../components/project-session-gate'
import type { InterfaceLocale } from '../i18n/types'
import { authorOwned, note, type AuthorNote } from '../shared/failure'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import { sameProjectPathKey } from '../shared/project-session-context'
import { useProjectStore } from '../stores/project-store'
import { useWorkflowStore, workflowResourceKey, type WorkflowRun } from '../stores/workflow-store'
import { getChapterFinalizeScope, getFailedStepLabels, readPostProcessStatus } from './workflows/workflow-utils'

const holdsChapter = (run: WorkflowRun, projectPath: string, chapterNumber: number) =>
  sameProjectPathKey(run.projectPath, projectPath) && Boolean(run.resourceKeys?.includes(workflowResourceKey('chapter', chapterNumber)))

export function isChapterProcessing(projectPath: string, chapterNumber: number): boolean {
  return useWorkflowStore.getState().activeRuns.some(run => holdsChapter(run, projectPath, chapterNumber))
}

export type ProcessingEnd = 'processed' | 'failed' | 'cancelled' | 'stopped'

export function waitUntilChapterProcessed(session: ProjectSessionContext, chapterNumber: number, signal: AbortSignal): Promise<ProcessingEnd> {
  return new Promise(resolve => {
    let settled = false
    const holders = new Set<string>()
    const stops: (() => void)[] = []
    const settle = (end: ProcessingEnd) => {
      if (settled) return
      settled = true
      stops.forEach(stop => stop())
      resolve(end)
    }
    const check = () => {
      if (signal.aborted || !isProjectSessionCurrent(session)) return settle('stopped')
      const { activeRuns, history } = useWorkflowStore.getState()
      const active = activeRuns.filter(run => holdsChapter(run, session.projectPath, chapterNumber))
      active.forEach(run => holders.add(run.id))
      if (active.length > 0) return
      const ended = history.filter(run => holders.has(run.id))
      if (ended.some(run => run.status === 'cancelled')) settle('cancelled')
      else settle(ended.some(run => run.status === 'failed') ? 'failed' : 'processed')
    }
    const abort = () => settle('stopped')
    signal.addEventListener('abort', abort)
    stops.push(
      () => signal.removeEventListener('abort', abort),
      useWorkflowStore.subscribe(check),
      useProjectStore.subscribe(check),
    )
    check()
  })
}

export const cancelledProcessingNote = (chapterNumber: number): AuthorNote => note(
  '第 {chapterNumber} 章的整理已取消，没有自动开写；仍要写就再点一次。',
  'Processing for Chapter {chapterNumber} was cancelled, so writing did not start. Click again to write anyway.',
  '第{chapterNumber}章の整理が取り消されたため、執筆は始めていません。書く場合はもう一度押してください。',
  { chapterNumber },
)

export async function unfinishedProcessingNote(session: ProjectSessionContext, chapterNumber: number, runFailed: boolean): Promise<AuthorNote | null> {
  const status = await readPostProcessStatus(session.projectPath, getChapterFinalizeScope(chapterNumber), session)
  if (status && !status.allCriticalPassed) return null
  const failed = status ? Object.values(status.steps).some(step => !step.ok) : false
  if (failed && status) {
    const labels = (locale: InterfaceLocale) => authorOwned(getFailedStepLabels(status, locale).map(label => `• ${label}`).join('\n'))
    return note(
      '第 {chapterNumber} 章有整理没完成，没有自动开写；仍要写就再点一次：\n{zhLabels}',
      'Chapter {chapterNumber} was not fully processed, so writing did not start. Click again to write anyway:\n{enLabels}',
      '第{chapterNumber}章の整理が終わらなかったため、執筆は始めていません。書く場合はもう一度押してください：\n{jaLabels}',
      { chapterNumber, zhLabels: labels('zh-CN'), enLabels: labels('en-US'), jaLabels: labels('ja-JP') },
    )
  }
  if (!runFailed) return null
  return note(
    '第 {chapterNumber} 章的整理没跑完，没有自动开写；仍要写就再点一次。',
    'Processing for Chapter {chapterNumber} did not finish, so writing did not start. Click again to write anyway.',
    '第{chapterNumber}章の整理が最後まで終わらなかったため、執筆は始めていません。書く場合はもう一度押してください。',
    { chapterNumber },
  )
}
