import { useCallback, useState } from 'react'

interface Failure<T> {
  message: string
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
    } catch {
      setFailure({ message: `Could not ${description}. Try again.`, happened })
    }
  }, [])

  const clearError = useCallback(() => setFailure(null), [])

  return { run, error: failure && !failure.happened(items) ? failure.message : null, clearError }
}
