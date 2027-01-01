import { useCallback, useEffect, useRef, useState } from 'react'
import { systemApi } from '@/services/api'
import type { SystemInfo } from '@/types'
import { useRefreshOnReconnect } from './useRefreshOnReconnect'

/** The server takes a new sample this often. */
const REFRESH_MS = 15_000

function describeError(e: unknown) {
  if (e instanceof DOMException && e.name === 'TimeoutError') return 'the server did not answer in time.'
  return e instanceof Error ? e.message : 'unknown error'
}

export function useSystem(range: string) {
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lastRequest = useRef(0)
  const loading = useRef<{ range: string; since: number } | null>(null)

  /** Waits for an answer that is still on its way, unless it has taken longer than `patience`. */
  const load = useCallback(async (patience = Number.POSITIVE_INFINITY) => {
    if (loading.current?.range === range && Date.now() - loading.current.since < patience) return
    loading.current = { range, since: Date.now() }
    const request = ++lastRequest.current
    try {
      const result = await systemApi.get(range)
      // A slower answer for the previous period must not replace the current one.
      if (request !== lastRequest.current) return
      setInfo(result)
      setError(null)
    } catch (e) {
      if (request === lastRequest.current) setError(describeError(e))
    } finally {
      if (request === lastRequest.current) loading.current = null
    }
  }, [range])

  useEffect(() => {
    void load()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])
  // A phone that wakes up may be waiting on a connection that no longer exists.
  const reconnect = useCallback(() => load(REFRESH_MS), [load])
  useRefreshOnReconnect(reconnect)

  return { info, error }
}
