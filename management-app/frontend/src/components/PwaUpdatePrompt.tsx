import { useEffect, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { Notification } from '@/components/Notification'
import { applyPwaUpdate, checkForPwaUpdate, dismissPwaUpdate, hasPwaUpdate, subscribeToPwaUpdates } from '@/services/pwaUpdates'

export function PwaUpdatePrompt() {
  const { pathname } = useLocation()
  const updateAvailable = useSyncExternalStore(subscribeToPwaUpdates, hasPwaUpdate, () => false)

  useEffect(() => {
    const checkWhenVisible = () => {
      if (document.visibilityState === 'visible') checkForPwaUpdate()
    }

    checkForPwaUpdate()
    window.addEventListener('focus', checkForPwaUpdate)
    document.addEventListener('visibilitychange', checkWhenVisible)
    return () => {
      window.removeEventListener('focus', checkForPwaUpdate)
      document.removeEventListener('visibilitychange', checkWhenVisible)
    }
  }, [pathname])

  if (!updateAvailable) return null

  return (
    <Notification
      variant="info"
      title="Update available"
      message="A new version is ready. Refresh to install it."
      action={{ label: 'Refresh', onClick: applyPwaUpdate }}
      onDismiss={dismissPwaUpdate}
      durationMs={0}
    />
  )
}