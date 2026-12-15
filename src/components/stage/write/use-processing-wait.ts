import { useCallback, useEffect, useRef, useState } from 'react'
import { unfinishedProcessingNote, waitUntilChapterProcessed } from '../../../services/chapter-processing'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import type { AuthorNote } from '../../../shared/failure'

export type ProcessingWait = { signal: AbortSignal } | { unfinished: AuthorNote } | null

export function useProcessingWait() {
  const [waitingFor, setWaitingFor] = useState<number | null>(null)
  const current = useRef<AbortController | null>(null)
  const mounted = useRef(true)

  const cancel = useCallback(() => {
    current.current?.abort()
    current.current = null
    setWaitingFor(null)
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      current.current?.abort()
    }
  }, [])

  const waitFor = useCallback(async (session: ProjectSessionContext, chapterNumber: number): Promise<ProcessingWait> => {
    if (!mounted.current) return null
    current.current?.abort()
    const own = new AbortController()
    current.current = own
    setWaitingFor(chapterNumber)
    const end = await waitUntilChapterProcessed(session, chapterNumber, own.signal)
    const unfinished = end === 'stopped' ? null : await unfinishedProcessingNote(session, chapterNumber, end === 'failed')
    if (current.current === own) setWaitingFor(null)
    if (end === 'stopped' || own.signal.aborted) return null
    return unfinished ? { unfinished } : { signal: own.signal }
  }, [])

  return { waitingFor, waitFor, cancel }
}
