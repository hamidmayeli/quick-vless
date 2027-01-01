import { Notification } from './Notification'

interface OutdatedListNotificationProps {
  error: string
  onRetry: () => void
  onDismiss: () => void
}

/** For a list that is on screen but couldn't be loaded again. Not inside the page, where it may be scrolled out of view. */
export function OutdatedListNotification({ error, onRetry, onDismiss }: OutdatedListNotificationProps) {
  return (
    <Notification
      variant="warning"
      title="This list may be out of date"
      message={`Loading it again failed: ${error}`}
      action={{ label: 'Retry', onClick: onRetry }}
      onDismiss={onDismiss}
      durationMs={0}
    />
  )
}
