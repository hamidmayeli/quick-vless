import { useRef, useState, type ChangeEvent } from 'react'
import { ApiError, backupApi } from '@/services/api'
import { Icon } from './Icon'
import ui from '@/styles/ui.module.css'
import styles from './SettingsModal.module.css'

const IMPORT_WARNING =
  'All current users, admins, settings and usage history will be replaced. Admins who are not in the backup are signed out, and passwords change to the ones in the backup.\n\nIf the backup uses another profile, Xray restarts and connections drop for a few seconds.'

function describeImportError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.body?.error) return e.body.error
    if (e.status === 413) return 'The file is too large.'
  }
  return 'The import failed. Check the server logs.'
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

interface BackupSectionProps {
  /** Lets the dialog stay open while an import runs: its result must be seen. */
  onImportingChange: (importing: boolean) => void
}

export function BackupSection({ onImportingChange }: BackupSectionProps) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<'export' | 'import' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function handleExport() {
    setBusy('export')
    setError(null)
    try {
      const { blob, filename } = await backupApi.export()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      // Some browsers start the download after click() returns.
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch {
      setError('The export failed. Try again.')
    } finally {
      setBusy(null)
    }
  }

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // Cleared so that choosing the same file again fires another change event.
    event.target.value = ''
    if (!file || !confirm(`Import ${file.name}?\n\n${IMPORT_WARNING}`)) return

    setBusy('import')
    onImportingChange(true)
    setError(null)
    try {
      const result = await backupApi.import(file)
      alert(`Imported ${plural(result.users, 'user')}, ${plural(result.admins, 'admin')} and ${plural(result.usage_files, 'day')} of usage.${result.warning ? ` ${result.warning}` : ''}`)
      // Loads the imported data. Goes to the login page if this admin isn't in the backup.
      window.location.reload()
    } catch (e) {
      setError(describeImportError(e))
      setBusy(null)
      onImportingChange(false)
    }
  }

  return (
    <div className={styles.backup} role="group" aria-label="Backup">
      <span className={styles.settingLabel}>Backup</span>
      <span className={ui.fieldHint}>
        Users, admins, settings and usage history in one zip. It contains VPN secrets and password hashes, so keep it safe.
      </span>
      <div className={styles.backupActions}>
        <button type="button" className={ui.btn} onClick={() => void handleExport()} disabled={busy !== null}>
          <Icon name="download" size={15} />
          {busy === 'export' ? 'Exporting…' : 'Export'}
        </button>
        <button type="button" className={ui.btn} onClick={() => fileInput.current?.click()} disabled={busy !== null}>
          <Icon name="upload" size={15} />
          {busy === 'import' ? 'Importing…' : 'Import'}
        </button>
        <input ref={fileInput} type="file" accept=".zip,application/zip" hidden aria-label="Backup file" onChange={(event) => void handleFile(event)} />
      </div>
      {error && (
        <p className={ui.alertError} role="alert">
          <Icon name="alertCircle" size={16} />
          <span className={ui.alertBody}>{error}</span>
        </p>
      )}
    </div>
  )
}
