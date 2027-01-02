import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './Icon'
import styles from './Notification.module.css'

export type NotificationVariant = 'info' | 'success' | 'warning' | 'error'

const ICONS: Record<NotificationVariant, IconName> = {
  info: 'info',
  success: 'check',
  warning: 'alert',
  error: 'alertCircle',
}

// Shared by all notifications, so that they line up instead of covering each other. Before the page's content, so
// that there is no long list between the start of the page and a notification.
const stack = document.createElement('div')
stack.className = styles.stack
document.body.prepend(stack)

interface NotificationProps {
  variant: NotificationVariant
  message: string
  title?: string
  action?: { label: string; onClick: () => void }
  onDismiss: () => void
  durationMs?: number
}

export function Notification({ variant, message, title, action, onDismiss, durationMs = 6000 }: NotificationProps) {
  useEffect(() => {
    if (durationMs <= 0) return
    const timeout = window.setTimeout(onDismiss, durationMs)
    return () => window.clearTimeout(timeout)
  }, [durationMs, onDismiss])

  return createPortal(
    <div
      className={`${styles.notification} ${styles[variant]}`}
      role={variant === 'warning' || variant === 'error' ? 'alert' : 'status'}
      aria-live={variant === 'warning' || variant === 'error' ? 'assertive' : 'polite'}
    >
      <span className={styles.icon}><Icon name={ICONS[variant]} size={18} /></span>
      <div className={styles.content}>
        {title && <strong className={styles.title}>{title}</strong>}
        <p className={styles.message}>{message}</p>
        {action && <button className={styles.action} type="button" onClick={action.onClick}>{action.label}</button>}
      </div>
      <button className={styles.dismiss} type="button" onClick={onDismiss} aria-label="Dismiss notification">
        <Icon name="x" size={16} />
      </button>
    </div>,
    stack,
  )
}
