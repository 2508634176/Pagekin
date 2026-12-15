import { useCallback, useEffect, useRef, useState } from 'react'
import { cancelledProcessingNote, unfinishedProcessingNote, waitUntilChapterProcessed } from '../services/chapter-processing'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import type { AuthorNote } from '../shared/failure'
import type { LocalizedText } from '../i18n/core'

const unlessAborted = <T,>(work: Promise<T>, signal: AbortSignal) => new Promise<T | null>((resolve, reject) => {
  if (signal.aborted) return resolve(null)
  const abort = () => resolve(null)
  signal.addEventListener('abort', abort, { once: true })
  work.then(
    value => { signal.removeEventListener('abort', abort); resolve(value) },
    error => { signal.removeEventListener('abort', abort); reject(error) },
  )
})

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
    if (end === 'stopped') {
      if (current.current === own) setWaitingFor(null)
      return null
    }
    let unfinished: AuthorNote | null = cancelledProcessingNote(chapterNumber)
    if (end !== 'cancelled') unfinished = await unlessAborted(unfinishedProcessingNote(session, chapterNumber, end === 'failed'), own.signal)
    if (current.current === own) setWaitingFor(null)
    if (own.signal.aborted) return null
    return unfinished ? { unfinished } : { signal: own.signal }
  }, [])

  return { waitingFor, waitFor, cancel }
}

export const queuedWriteHint = (text: LocalizedText, chapterNumber: number) => text(
  `第 ${chapterNumber} 章整理完就开始写`,
  `Starts once Chapter ${chapterNumber} is processed`,
  `第${chapterNumber}章の整理が終わると執筆を始めます`,
)
