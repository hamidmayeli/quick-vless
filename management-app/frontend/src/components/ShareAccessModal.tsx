import { useEffect, useRef, useState } from 'react'
import { QRCodeCanvas } from 'qrcode.react'
import type { User } from '@/types'
import { settingsApi } from '@/services/api'
import { copyCanvasToClipboard, copyTextToClipboard } from '@/services/clipboard'
import { formatQuota } from '@/services/quota'
import { Icon } from './Icon'
import { formatBytes } from './usageData'
import ui from '@/styles/ui.module.css'
import styles from './ShareAccessModal.module.css'

interface ShareAccessModalProps {
  user: User
  usedBytes: number | undefined
  onClose: () => void
}

type CopyTarget = 'link' | 'qr'

const originFor = (domainOverride: string | null | undefined) =>
  domainOverride ? `https://${domainOverride}` : window.location.origin

export function ShareAccessModal({ user, usedBytes, onClose }: ShareAccessModalProps) {
  // Null until the domain override is known, so a link with the wrong host is never shown as final.
  const [origin, setOrigin] = useState<string | null>(() => {
    const settings = settingsApi.getCached()
    return settings && originFor(settings.domain_override)
  })
  const [usedFallback, setUsedFallback] = useState(false)
  const [copied, setCopied] = useState<CopyTarget | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const link = origin && `${origin}/api/v1/config/${user.id}`

  useEffect(() => {
    if (origin !== null) return
    let active = true
    settingsApi.get()
      .then((settings) => { if (active) setOrigin(originFor(settings.domain_override)) })
      .catch(() => {
        if (!active) return
        setOrigin(originFor(null))
        setUsedFallback(true)
      })
    return () => { active = false }
  }, [origin])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  async function copy(target: CopyTarget) {
    setCopyError(null)
    try {
      if (target === 'link') await copyTextToClipboard(link!)
      else await copyCanvasToClipboard(canvasRef.current!)
      setCopied(target)
    } catch {
      setCopied(null)
      setCopyError(target === 'link'
        ? 'Could not copy the link. Select it above and copy it by hand.'
        : 'This browser could not copy the QR code. Take a screenshot of it instead.')
    }
  }

  return (
    <div className={ui.overlay} onClick={onClose} role="presentation">
      <div
        className={`${ui.modal} ${ui.modalSm}`}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-dialog-title"
      >
        <div className={ui.modalHeader}>
          <h3 id="share-dialog-title" className={ui.modalTitle}>Share access: {user.name}</h3>
          <button type="button" className={ui.iconBtn} onClick={onClose} aria-label="Close share dialog" autoFocus>
            <Icon name="x" />
          </button>
        </div>

        <div className={ui.modalBody}>
          {!user.enabled && (
            <p className={ui.alertWarning}>
              <Icon name="alert" size={16} />
              <span className={ui.alertBody}>This user is disabled. The link won&apos;t work until you enable them.</span>
            </p>
          )}
          {usedFallback && (
            <p className={ui.alertWarning} role="alert">
              <Icon name="alert" size={16} />
              <span className={ui.alertBody}>The domain override could not be loaded. This link uses the current domain.</span>
            </p>
          )}

          <div className={styles.qr}>
            {link ? (
              // Drawn larger than shown so a copied image stays sharp; the margin is the quiet zone scanners need.
              <QRCodeCanvas
                ref={canvasRef}
                value={link}
                size={600}
                marginSize={4}
                style={{ width: '100%', height: '100%' }}
                role="img"
                aria-label={`QR code for ${user.name}`}
              />
            ) : <span className={ui.spinner} />}
          </div>
          <p className={styles.hint}>
            Scan this in a VLESS app, or send the link. Anyone who has it can use this connection.
          </p>
          <code className={styles.link}>{link ?? 'Loading link…'}</code>

          <div className={styles.actions}>
            <button type="button" className={ui.btnPrimary} disabled={!link} onClick={() => void copy('link')}>
              {copied === 'link' ? 'Copied!' : 'Copy link'}
            </button>
            <button type="button" className={ui.btn} disabled={!link} onClick={() => void copy('qr')}>
              {copied === 'qr' ? 'Copied!' : 'Copy QR'}
            </button>
          </div>
          {copyError && (
            <p className={ui.alertError} role="alert">
              <Icon name="alertCircle" size={16} />
              <span className={ui.alertBody}>{copyError}</span>
            </p>
          )}

          <dl className={styles.details}>
            <dt>Data used</dt>
            <dd>{formatBytes(usedBytes ?? 0)}{user.quota == null ? ', no limit' : ` of ${formatQuota(user.quota)}`}</dd>
            <dt>Devices</dt>
            <dd>{user.single_connection ? 'One at a time' : 'Any number'}</dd>
            <dt>Expires</dt>
            <dd>{user.expiry ?? 'Never'}</dd>
          </dl>
        </div>
      </div>
    </div>
  )
}
