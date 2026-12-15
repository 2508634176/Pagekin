import { useCallback, useEffect, useRef, useState } from 'react'
import { waitUntilChapterProcessed } from '../../../services/chapter-processing'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'

export function useProcessingWait() {
  const [waitingFor, setWaitingFor] = useState<number | null>(null)
  const current = useRef<AbortController | null>(null)

  const cancel = useCallback(() => {
    current.current?.abort()
    current.current = null
    setWaitingFor(null)
  }, [])

  useEffect(() => () => current.current?.abort(), [])

  const waitFor = useCallback(async (session: ProjectSessionContext, chapterNumber: number) => {
    current.current?.abort()
    const own = new AbortController()
    current.current = own
    setWaitingFor(chapterNumber)
    const processed = await waitUntilChapterProcessed(session, chapterNumber, own.signal)
    if (current.current === own) {
      current.current = null
      setWaitingFor(null)
    }
    return processed
  }, [])

  return { waitingFor, waitFor, cancel }
}
