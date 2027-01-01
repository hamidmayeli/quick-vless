import { useCallback, useEffect, useRef, useState } from 'react'
import { systemApi } from '@/services/api'
import type { SystemInfo } from '@/types'
import { useRefreshOnReconnect } from './useRefreshOnReconnect'

/** The server takes a new sample this often. */
const REFRESH_MS = 15_000

export function useSystem(range: string) {
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lastRequest = useRef(0)
  const loadingRange = useRef<string | null>(null)

  const load = useCallback(async () => {
    // On a slow connection, wait for the answer instead of asking again.
    if (loadingRange.current === range) return
    loadingRange.current = range
    const request = ++lastRequest.current
    try {
      const result = await systemApi.get(range)
      // A slower answer for the previous period must not replace the current one.
      if (request !== lastRequest.current) return
      setInfo(result)
      setError(null)
    } catch (e) {
      if (request === lastRequest.current) setError(e instanceof Error ? e.message : 'Failed to load system information')
    } finally {
      if (request === lastRequest.current) loadingRange.current = null
    }
  }, [range])

  useEffect(() => {
    void load()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])
  useRefreshOnReconnect(load)

  return { info, error }
}
