import { useCallback, useState, type ReactNode } from 'react'
import { ConfirmContext } from '@/hooks/useConfirm'
import { ConfirmDialog, type ConfirmOptions } from './ConfirmDialog'

interface Pending { options: ConfirmOptions; settle: (confirmed: boolean) => void }

/** Shows the useConfirm dialog above the pages, so a page switching to its loading or error state doesn't remove it. */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null)

  const ask = useCallback((options: ConfirmOptions, signal: AbortSignal) => new Promise<boolean>((resolve) => {
    const request: Pending = {
      options,
      settle: (confirmed) => {
        resolve(confirmed)
        setPending((current) => (current === request ? null : current))
      },
    }
    signal.addEventListener('abort', () => request.settle(false))
    setPending(request)
  }), [])

  return (
    <ConfirmContext value={ask}>
      {children}
      {pending && (
        <ConfirmDialog {...pending.options} onConfirm={() => pending.settle(true)} onCancel={() => pending.settle(false)} />
      )}
    </ConfirmContext>
  )
}
