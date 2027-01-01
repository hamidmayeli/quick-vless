import { useRef, useState, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import { useConfirm } from '@/hooks/useConfirm'
import { ApiError, backupApi } from '@/services/api'
import { Icon } from '@/components/Icon'
import ui from '@/styles/ui.module.css'
import styles from './BackupPage.module.css'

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

export function BackupPage() {
  const fileInput = useRef<HTMLInputElement>(null)
  const { confirm, confirmDialog } = useConfirm()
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
    if (!file) return
    const confirmed = await confirm({ title: `Import ${file.name}?`, message: IMPORT_WARNING, confirmLabel: 'Import', danger: true })
    if (!confirmed) return

    setBusy('import')
    setError(null)
    try {
      const result = await backupApi.import(file)
      // Swaps the "Importing" overlay for the result; the page behind stays blocked until the reload.
      setBusy(null)
      await confirm({
        title: 'Import finished',
        message: `Imported ${plural(result.users, 'user')}, ${plural(result.admins, 'admin')} and ${plural(result.usage_files, 'day')} of usage.${result.warning ? `\n\nXray did not accept the new config: ${result.warning}` : ''}`,
        confirmLabel: 'OK',
        hideCancel: true,
      })
      // A full load, so nothing from before the import is left. Goes to the login page if this admin isn't in the backup.
      window.location.href = '/users'
    } catch (e) {
      setError(describeImportError(e))
      setBusy(null)
    }
  }

  return (
    <div className={ui.page}>
      {confirmDialog}
      <div className={ui.pageHeader}>
        <div>
          <h2 className={ui.pageTitle}>Backup</h2>
          <p className={`${ui.pageSubtitle} ${styles.intro}`}>
            Move this server to a new one, or keep a copy of its data: users, admins, settings and usage history in one zip.
          </p>
        </div>
      </div>

      {error && (
        <p className={ui.alertError} role="alert">
          <Icon name="alertCircle" size={16} />
          <span className={ui.alertBody}>{error}</span>
        </p>
      )}

      <div className={styles.cards}>
        <section className={`${ui.card} ${styles.card}`} aria-labelledby="export-title">
          <h3 id="export-title" className={ui.cardTitle}>Export</h3>
          <p className={styles.text}>
            Downloads the zip. It contains VPN secrets and password hashes, so keep it safe. Profile folders
            and <code>.env</code> are not included.
          </p>
          <button type="button" className={ui.btnPrimary} onClick={() => void handleExport()} disabled={busy !== null}>
            <Icon name="download" size={15} />
            {busy === 'export' ? 'Exporting…' : 'Export'}
          </button>
        </section>

        <section className={`${ui.card} ${styles.card}`} aria-labelledby="import-title">
          <h3 id="import-title" className={ui.cardTitle}>Import</h3>
          <p className={styles.text}>
            Replaces all data on this server with an exported zip. The profile it uses must exist here. Afterwards,
            check the Profiles page and connect once with a VPN client.
          </p>
          <button type="button" className={ui.btn} onClick={() => fileInput.current?.click()} disabled={busy !== null}>
            <Icon name="upload" size={15} />
            Import
          </button>
          <input ref={fileInput} type="file" accept=".zip,application/zip" hidden aria-label="Backup file" onChange={(event) => void handleFile(event)} />
        </section>
      </div>

      {/* Leaving the page would hide a failed import. In the body, so it covers the navigation even while the page fades in. */}
      {busy === 'import' && createPortal(
        <div className={ui.overlay}>
          <p className={`${ui.modal} ${ui.modalSm} ${styles.importing}`} role="status">
            <span className={ui.spinner} aria-hidden="true" />
            Importing… Keep this page open.
          </p>
        </div>,
        document.body,
      )}
    </div>
  )
}
