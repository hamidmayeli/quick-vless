import { Notification } from './Notification'

interface OutdatedListNotificationProps {
  error: string
  retrying: boolean
  onRetry: () => void
  onDismiss: () => void
}

/** For a list that is on screen but couldn't be loaded again. Not inside the page, where it may be scrolled out of view. */
export function OutdatedListNotification({ error, retrying, onRetry, onDismiss }: OutdatedListNotificationProps) {
  return (
    <Notification
      variant="warning"
      title="This list may be out of date"
      message={`Loading it again failed: ${error}`}
      action={{ label: retrying ? 'Retrying…' : 'Retry', onClick: () => { if (!retrying) onRetry() } }}
      onDismiss={onDismiss}
      durationMs={0}
    />
  )
}
