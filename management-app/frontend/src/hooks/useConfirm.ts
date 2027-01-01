import { createContext, useCallback, useContext, useEffect, useRef } from 'react'
import type { ConfirmOptions } from '@/components/ConfirmDialog'

/** Provided by ConfirmProvider. Resolves to false when the signal aborts. */
export const ConfirmContext = createContext<(options: ConfirmOptions, signal: AbortSignal) => Promise<boolean>>(() => {
  throw new Error('useConfirm needs a ConfirmProvider')
})

/** An awaitable confirm(): `if (!await confirm({ title, message, confirmLabel })) return` */
export function useConfirm() {
  const ask = useContext(ConfirmContext)
  const request = useRef<AbortController | null>(null)

  // Leaving the page that asked cancels the question, so it can't be answered from another page.
  useEffect(() => () => request.current?.abort(), [])

  return useCallback((options: ConfirmOptions) => {
    request.current = new AbortController()
    return ask(options, request.current.signal)
  }, [ask])
}
