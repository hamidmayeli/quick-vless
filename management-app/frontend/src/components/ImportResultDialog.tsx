import { useState } from 'react'
import { clearImportResult, readImportResult } from '@/services/importResult'
import { ConfirmDialog } from './ConfirmDialog'

/** Shows the result of a backup import after the reload, on whichever page that lands on, until it is acknowledged. */
export function ImportResultDialog() {
  const [message, setMessage] = useState(readImportResult)
  if (!message) return null

  function dismiss() {
    clearImportResult()
    setMessage(null)
  }

  return <ConfirmDialog title="Import finished" message={message} confirmLabel="OK" hideCancel onConfirm={dismiss} onCancel={dismiss} />
}
