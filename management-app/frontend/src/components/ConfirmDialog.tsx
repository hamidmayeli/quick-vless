import { useId, useLayoutEffect, useRef, type MouseEvent } from 'react'
import ui from '@/styles/ui.module.css'
import styles from './ConfirmDialog.module.css'

export interface ConfirmOptions {
  title: string
  /** Blank lines start a new paragraph. */
  message: string
  confirmLabel: string
  /** Red confirm button, for actions that destroy data. */
  danger?: boolean
  /** Only the confirm button, for a message that just needs acknowledging. Clicking outside doesn't close it. */
  hideCancel?: boolean
}

// The second half of a double click on the button that opened the dialog lands on the backdrop.
const DOUBLE_CLICK_MS = 500

interface ConfirmDialogProps extends ConfirmOptions {
  onConfirm: () => void
  onCancel: () => void
}

/** Replaces the browser's confirm() and alert(). Use it through useConfirm. */
export function ConfirmDialog({ title, message, confirmLabel, danger, hideCancel, onConfirm, onCancel }: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  const openedAt = useRef(0)
  const pressedBackdrop = useRef(false)

  // showModal() keeps focus inside, blocks the page behind and starts on Cancel. close() gives focus back,
  // but only while the dialog is still in the document, hence a layout effect.
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    openedAt.current = performance.now()
    return () => dialog.close()
  }, [])

  // The content covers the whole dialog, so an event on the element itself is on the backdrop. The press must start
  // there too: selecting text and letting go outside also counts as a click on the dialog.
  function handleClick(event: MouseEvent) {
    const onBackdrop = event.target === event.currentTarget && pressedBackdrop.current
    if (onBackdrop && !hideCancel && event.timeStamp - openedAt.current > DOUBLE_CLICK_MS) onCancel()
  }

  return (
    <dialog
      ref={ref}
      className={`${ui.modal} ${ui.modalSm} ${styles.dialog}`}
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-message`}
      onCancel={onCancel}
      onPointerDown={(event) => { pressedBackdrop.current = event.target === event.currentTarget }}
      onClick={handleClick}
    >
      <div className={ui.modalHeader}>
        <h3 id={`${id}-title`} className={`${ui.modalTitle} ${styles.title}`}>{title}</h3>
      </div>
      <div className={ui.modalBody}>
        <p id={`${id}-message`} className={styles.message}>{message}</p>
      </div>
      <div className={ui.modalFooter}>
        {!hideCancel && <button type="button" className={ui.btn} onClick={onCancel}>Cancel</button>}
        <button type="button" className={danger ? ui.btnDanger : ui.btnPrimary} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  )
}
