import { useCallback, useState } from 'react'
import { ConfirmDialog, type ConfirmOptions } from '@/components/ConfirmDialog'

/**
 * An awaitable confirm(). Render `confirmDialog` somewhere in the page, then:
 * `if (!await confirm({ title, message, confirmLabel })) return`
 */
export function useConfirm() {
  const [pending, setPending] = useState<{ options: ConfirmOptions; resolve: (confirmed: boolean) => void } | null>(null)

  const confirm = useCallback(
    (options: ConfirmOptions) => new Promise<boolean>((resolve) => setPending({ options, resolve })),
    [],
  )

  function settle(confirmed: boolean) {
    pending?.resolve(confirmed)
    setPending(null)
  }

  const confirmDialog = pending && (
    <ConfirmDialog {...pending.options} onConfirm={() => settle(true)} onCancel={() => settle(false)} />
  )

  return { confirm, confirmDialog }
}
