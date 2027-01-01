import { useState } from 'react'
import { useConfirm } from '@/hooks/useConfirm'
import { useXrayProfiles } from '@/hooks/useXrayProfiles'
import { ApiError } from '@/services/api'
import type { XrayProfile } from '@/types'
import { Icon } from '@/components/Icon'
import ui from '@/styles/ui.module.css'
import styles from './ProfilesPage.module.css'

const SWITCH_WARNING =
  'Xray restarts and active connections drop for a few seconds. Users must refresh their config URL to get the new link.'

function describeError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.body?.errors?.length) return e.body.errors.join(' ')
    if (e.body?.error) return e.body.error
    if (e.status === 404) return 'That profile no longer exists. Reload the page.'
  }
  return 'The switch failed. Try again.'
}

export function ProfilesPage() {
  const { state, loading, error, activate, reapply } = useXrayProfiles()
  const { confirm, confirmDialog } = useConfirm()
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function run(name: string, action: () => Promise<void>, success: string) {
    setBusy(name)
    setActionError(null)
    setNotice(null)
    try {
      await action()
      setNotice(success)
    } catch (e) {
      setActionError(describeError(e))
    } finally {
      setBusy(null)
    }
  }

  async function handleActivate(profile: XrayProfile) {
    if (!await confirm({ title: `Activate ${profile.name}?`, message: SWITCH_WARNING, confirmLabel: 'Activate' })) return
    await run(profile.name, () => activate(profile.name),
      `${profile.name} is now active. Users must refresh their config URL to get the new link.`)
  }

  async function handleReapply(name: string) {
    await run(name, reapply, `${name} was re-applied.`)
  }

  if (loading && !state) return <p className={ui.state} role="status"><span className={ui.spinner} />Loading profiles…</p>
  if (error || !state) {
    return <p className={ui.alertError} role="alert"><Icon name="alertCircle" size={16} /><span className={ui.alertBody}>{error ?? 'Failed to load profiles'}</span></p>
  }

  return (
    <div className={ui.page}>
      {confirmDialog}
      <div className={ui.pageHeader}>
        <div>
          <h2 className={ui.pageTitle}>Profiles</h2>
          <p className={`${ui.pageSubtitle} ${styles.intro}`}>
            A profile is a way of serving VPN users, such as REALITY, or XHTTP through Cloudflare. Each one is a
            folder in <code>xray/</code> on the server. One profile is active at a time, and every user&apos;s config
            URL returns its link.
          </p>
        </div>
      </div>

      {state.mode === 'legacy' && (
        <p className={ui.alertWarning} role="status">
          <Icon name="alert" size={16} />
          <span className={ui.alertBody}>Profiles are not enabled on this server. Run <code>install.sh --upgrade</code> to enable them.</span>
        </p>
      )}
      {state.last_error && (
        <p className={ui.alertError} role="alert">
          <Icon name="alertCircle" size={16} />
          <span className={ui.alertBody}>{state.last_error}</span>
        </p>
      )}
      {state.applied === false && state.active && (
        <div className={ui.alertWarning} role="status">
          <Icon name="alert" size={16} />
          <span className={ui.alertBody}>Xray is not running the selected profile yet.</span>
          <button className={`${ui.btn} ${ui.btnSm}`} onClick={() => void handleReapply(state.active!)} disabled={busy !== null}>
            <Icon name="refresh" size={14} />
            Re-apply
          </button>
        </div>
      )}
      {actionError && (
        <p className={ui.alertError} role="alert">
          <Icon name="alertCircle" size={16} />
          <span className={ui.alertBody}>{actionError}</span>
        </p>
      )}
      {notice && (
        <p className={ui.alertSuccess} role="status">
          <Icon name="check" size={16} />
          <span className={ui.alertBody}>{notice}</span>
        </p>
      )}
      {busy && (
        <p className={ui.alertInfo} role="status">
          <span className={ui.spinner} aria-hidden="true" />
          <span className={ui.alertBody}>Switching to {busy}… Xray restarts, so this can take up to a minute.</span>
        </p>
      )}

      <div className={styles.list}>
        {state.profiles.map((p) => (
          <section
            key={p.name}
            className={`${styles.card} ${p.active ? styles.cardActive : ''} ${!p.valid ? styles.cardInvalid : ''}`}
            aria-label={p.name}
          >
            <div className={styles.cardHeader}>
              <span className={styles.cardIcon} aria-hidden="true"><Icon name={p.active ? 'zap' : 'server'} size={18} /></span>
              <h3 className={styles.name}>{p.name}</h3>
              {p.active && <span className={ui.badgeSuccess}>Active</span>}
              {!p.valid && <span className={ui.badgeDanger}>Needs attention</span>}
            </div>
            {p.inbounds.length > 0 && (
              <ul className={styles.inbounds}>
                {p.inbounds.map((i) => (
                  <li key={i.tag} className={styles.inbound}>
                    <span className={styles.inboundTag}>{i.tag}<span className={styles.visuallyHidden}>: </span></span>
                    <span className={styles.inboundMeta}>
                      <span className={styles.transport}>{i.network} + {i.security}{i.flow ? ` · ${i.flow}` : ''}</span>
                      {i.port && <span className={styles.chip}>port {i.port}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {p.errors.length > 0 && (
              <ul className={styles.errors}>
                {p.errors.map((e) => <li key={e}>{e}</li>)}
              </ul>
            )}
            <div className={styles.actions}>
              {p.active ? (
                <button className={ui.btn} onClick={() => void handleReapply(p.name)} disabled={busy !== null || !p.valid}>
                  <Icon name="refresh" size={15} />
                  Re-apply
                </button>
              ) : (
                <button className={ui.btnPrimary} onClick={() => void handleActivate(p)} disabled={busy !== null || !p.valid}>
                  {busy === p.name ? 'Switching…' : 'Activate'}
                </button>
              )}
            </div>
          </section>
        ))}
      </div>

      {state.mode === 'profiles' && state.profiles.length === 0 && (
        <div className={ui.empty}>
          <span className={ui.emptyIcon}><Icon name="layers" /></span>
          <p>No profiles found on the server.</p>
        </div>
      )}
    </div>
  )
}
