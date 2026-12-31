import { useEffect, useState } from 'react'
import { getStoredTimeZone, setStoredTimeZone, TIMEZONE_OPTIONS, type TimeZoneSetting } from '@/settings/timezone'
import { getThemePreference, setThemePreference, type ThemePreference } from '@/settings/theme'
import { settingsApi } from '@/services/api'
import { BackupSection } from './BackupSection'
import { Icon } from './Icon'
import ui from '@/styles/ui.module.css'
import styles from './SettingsModal.module.css'

interface SettingsModalProps {
  isSuperAdmin: boolean
  onClose: () => void
}

export function SettingsModal({ isSuperAdmin, onClose }: SettingsModalProps) {
  const [theme, setTheme] = useState<ThemePreference>(getThemePreference)
  const [timeZone, setTimeZone] = useState<TimeZoneSetting>(getStoredTimeZone)
  const [domainOverride, setDomainOverride] = useState('')
  const [savedDomainOverride, setSavedDomainOverride] = useState('')
  const [domainLoaded, setDomainLoaded] = useState(false)
  const [applyingChanges, setApplyingChanges] = useState(false)
  const [importing, setImporting] = useState(false)
  const [domainError, setDomainError] = useState<string | null>(null)

  useEffect(() => {
    if (!isSuperAdmin) return
    void settingsApi.get().then((settings) => {
      const savedDomain = settings.domain_override ?? ''
      setDomainOverride(savedDomain)
      setSavedDomainOverride(savedDomain)
      setDomainLoaded(true)
    })
      .catch(() => setDomainError('Could not load the domain override setting.'))
  }, [isSuperAdmin])

  async function applyChanges() {
    setApplyingChanges(true)
    setDomainError(null)
    try {
      const normalizedDomain = domainOverride.trim()
      if (isSuperAdmin && domainLoaded && normalizedDomain !== savedDomainOverride) {
        const settings = await settingsApi.update(normalizedDomain)
        const savedDomain = settings.domain_override ?? ''
        setDomainOverride(savedDomain)
        setSavedDomainOverride(savedDomain)
      }
      setThemePreference(theme)
      setStoredTimeZone(timeZone)
      onClose()
    } catch (error) {
      setDomainError(error instanceof Error ? error.message : 'Could not save the domain override.')
    } finally {
      setApplyingChanges(false)
    }
  }

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !importing) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose, importing])

  return (
    <div className={ui.overlay} onClick={importing ? undefined : onClose} role="presentation">
      <div
        className={`${ui.modal} ${ui.modalSm}`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
      >
        <div className={ui.modalHeader}>
          <div>
            <h3 id="settings-dialog-title" className={ui.modalTitle}>Settings</h3>
            <p className={ui.cardSubtitle}>Preferences for this device{isSuperAdmin ? ' and server-wide options' : ''}.</p>
          </div>
          <button type="button" className={ui.iconBtn} onClick={onClose} disabled={importing} aria-label="Close settings">
            <Icon name="x" />
          </button>
        </div>

        <div className={ui.modalBody}>
          <label className={styles.setting}>
            <span className={styles.settingIcon} aria-hidden="true"><Icon name="sun" size={16} /></span>
            <span className={styles.settingText}>
              <span className={styles.settingLabel}>Appearance</span>
              <span className={ui.fieldHint}>Choose a theme or follow your device setting.</span>
            </span>
            <select
              className={`${ui.select} ${styles.settingControl}`}
              value={theme}
              onChange={(event) => setTheme(event.target.value as ThemePreference)}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>

          <label className={styles.setting}>
            <span className={styles.settingIcon} aria-hidden="true"><Icon name="clock" size={16} /></span>
            <span className={styles.settingText}>
              <span className={styles.settingLabel}>Time zone</span>
              <span className={ui.fieldHint}>Choose the time zone used for usage reports and date filters.</span>
            </span>
            <select
              className={`${ui.select} ${styles.settingControl}`}
              value={timeZone}
              onChange={(event) => setTimeZone(event.target.value as TimeZoneSetting)}
            >
              {TIMEZONE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          {isSuperAdmin && (
            <div className={styles.serverSection}>
              <span className={styles.sectionLabel}>Server</span>
              <label className={ui.field}>
                Domain override
                <input
                  className={ui.input}
                  type="text"
                  inputMode="url"
                  autoComplete="url"
                  placeholder="vpn.example.com"
                  value={domainOverride}
                  disabled={!domainLoaded || applyingChanges}
                  onChange={(event) => { setDomainOverride(event.target.value); setDomainError(null) }}
                />
                <span className={ui.fieldHint}>Config links will use this host. Leave blank to use the current domain.</span>
              </label>
              {domainError && (
                <p className={ui.alertError} role="alert">
                  <Icon name="alertCircle" size={16} />
                  <span className={ui.alertBody}>{domainError}</span>
                </p>
              )}
              <BackupSection onImportingChange={setImporting} />
            </div>
          )}
        </div>

        <div className={ui.modalFooter}>
          <button type="button" className={ui.btn} onClick={onClose} disabled={importing}>Cancel</button>
          <button
            type="button"
            className={ui.btnPrimary}
            onClick={() => void applyChanges()}
            disabled={applyingChanges || importing || (isSuperAdmin && !domainLoaded)}
          >
            {applyingChanges ? 'Applying…' : 'Apply changes'}
          </button>
        </div>
      </div>
    </div>
  )
}
