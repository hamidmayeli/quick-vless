import { useCallback, useState } from 'react'
import { ApiError } from '@/services/api'

interface Failure<T> {
  description: string
  /** The server itself failed, possibly halfway: it saves a user before it updates Xray. */
  serverFailed: boolean
  happened: (items: T[]) => boolean
}

/** Runs actions on a list and remembers the last one that failed, because the list alone doesn't show that. */
export function useAction<T>(items: T[]) {
  const [failure, setFailure] = useState<Failure<T> | null>(null)

  /** `happened` tells from the list whether the action worked after all, e.g. when only the answer got lost. */
  const run = useCallback(async (description: string, action: () => Promise<void>, happened: (items: T[]) => boolean) => {
    setFailure(null)
    try {
      await action()
    } catch (e) {
      setFailure({ description, serverFailed: e instanceof ApiError && e.status >= 500, happened })
    }
  }, [])

  const clearError = useCallback(() => setFailure(null), [])

  let error: string | null = null
  if (failure) {
    if (!failure.happened(items)) error = `Could not ${failure.description}. Try again.`
    else if (failure.serverFailed) error = `The server could not ${failure.description} completely. Check the server's log.`
    // For good, so that it doesn't come back when the list changes again.
    else setFailure(null)
  }

  return { run, error, clearError }
}
