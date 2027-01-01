import { useCallback, useEffect, useRef, useState } from 'react'
import { useRefreshOnReconnect } from './useRefreshOnReconnect'

/** Loads a list, and again when the user comes back. `fetchList` must be the same function on every render. */
export function useList<T>(fetchList: () => Promise<T[]>, fallbackError: string) {
  const [items, setItems] = useState<T[]>([])
  const [loading, setLoading] = useState(true)
  // Stays true after the first success: from then on there is a list to show, even if a reload fails.
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const lastRequest = useRef(0)
  const lastAnswer = useRef(0)

  const load = useCallback(async () => {
    const request = ++lastRequest.current
    try {
      const data = await fetchList()
      // A slower answer to an earlier request must not replace a newer one.
      if (request < lastAnswer.current) return
      lastAnswer.current = request
      setItems(data)
      setLoaded(true)
      // After a newer request failed, this answer may be out of date: the error stays.
      if (request === lastRequest.current) setError(null)
    } catch (e) {
      if (request === lastRequest.current) setError(e instanceof Error ? e.message : fallbackError)
    } finally {
      if (request === lastRequest.current) setLoading(false)
    }
  }, [fetchList, fallbackError])

  useEffect(() => { void load() }, [load])
  useRefreshOnReconnect(load)

  /** Runs a change and loads the list again. A failure is reported without waiting for that. */
  const change = useCallback(async (action: () => Promise<unknown>) => {
    setLoading(true)
    try {
      await action()
    } catch (e) {
      void load()
      throw e
    }
    await load()
  }, [load])

  /** The error stays until there is an answer. */
  const retry = useCallback(async () => {
    setRetrying(true)
    await load()
    setRetrying(false)
  }, [load])
  const clearError = useCallback(() => setError(null), [])

  return { items, loading, loaded, error, load, change, retry, retrying, clearError }
}
