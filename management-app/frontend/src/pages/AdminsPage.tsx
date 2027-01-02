import { useEffect, useState, type FormEvent } from 'react'
import { useAction } from '@/hooks/useAction'
import { useConfirm } from '@/hooks/useConfirm'
import { useAdmins } from '@/hooks/useAdmins'
import { ApiError } from '@/services/api'
import type { Admin } from '@/types'
import { Icon } from '@/components/Icon'
import { Notification } from '@/components/Notification'
import { OutdatedListNotification } from '@/components/OutdatedListNotification'
import ui from '@/styles/ui.module.css'

// Mirrors the backend's username rule.
const USERNAME_PATTERN = /^[A-Za-z0-9._@-]{1,64}$/
const INVALID_USERNAME = 'Use 1–64 letters, digits, or . _ @ -'

function createErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.status === 409) return 'An admin with this username already exists.'
  if (e instanceof ApiError && e.status === 400) return INVALID_USERNAME
  return 'Could not create the admin. Try again.'
}

function initials(name: string) {
  const parts = name.split(/[\s._@-]+/).filter(Boolean)
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase()
}

export function AdminsPage() {
  const { admins, loaded, error, create, remove, retry, retrying, clearError } = useAdmins()
  const { run, error: actionError, clearError: clearActionError } = useAction(admins)
  const confirm = useConfirm()
  const [creating, setCreating] = useState(false)
  const [username, setUsername] = useState('')
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!creating) return
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setCreating(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [creating])

  function openCreate() {
    clearActionError()
    setUsername('')
    setFormError(null)
    setCreating(true)
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault()
    const trimmed = username.trim()
    if (!USERNAME_PATTERN.test(trimmed)) {
      setFormError(INVALID_USERNAME)
      return
    }
    setSaving(true)
    try {
      await create(trimmed)
      setCreating(false)
    } catch (err) {
      setFormError(createErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(admin: Admin) {
    const reassign = admin.user_count > 0
      ? ` Their ${admin.user_count === 1 ? '1 user' : `${admin.user_count} users`} will be reassigned to you.`
      : ''
    const confirmed = await confirm({
      title: `Delete admin ${admin.username}?`,
      message: `They can no longer sign in.${reassign}`,
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!confirmed) return
    await run(`delete ${admin.username}`, () => remove(admin.username), (list) => !list.some((a) => a.username === admin.username))
  }

  // Once there is a list, it stays on screen, also while it loads again or when that fails.
  if (!loaded) {
    return error
      ? <p className={ui.alertError} role="alert"><Icon name="alertCircle" size={16} /><span className={ui.alertBody}>{error}</span></p>
      : <p className={ui.state} role="status"><span className={ui.spinner} />Loading admins…</p>
  }

  const hasOtherAdmins = admins.some((a) => a.role !== 'super_admin')
  const pending = admins.filter((a) => a.status !== 'active').length

  return (
    <div className={ui.page}>
      {actionError && <Notification variant="error" message={actionError} onDismiss={clearActionError} durationMs={0} />}
      {error && <OutdatedListNotification error={error} retrying={retrying} onRetry={retry} onDismiss={clearError} />}
      {creating && (
        <div className={ui.overlay} onClick={() => setCreating(false)} role="presentation">
          <form
            className={`${ui.modal} ${ui.modalSm}`}
            onClick={(event) => event.stopPropagation()}
            onSubmit={handleSave}
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-form-title"
          >
            <div className={ui.modalHeader}>
              <h3 id="admin-form-title" className={ui.modalTitle}>New Admin</h3>
              <button type="button" className={ui.iconBtn} onClick={() => setCreating(false)} aria-label="Close admin form">
                <Icon name="x" />
              </button>
            </div>
            <div className={ui.modalBody}>
              <label className={ui.field}>
                Username
                <input
                  className={ui.input}
                  value={username}
                  autoComplete="off"
                  onChange={(e) => { setUsername(e.target.value); setFormError(null) }}
                  autoFocus
                />
              </label>
              <p className={ui.alertInfo}>
                <Icon name="lock" size={16} />
                <span className={ui.alertBody}>
                  No password is needed. The admin chooses one the first time they sign in.
                  Share the username and ask them to sign in soon.
                </span>
              </p>
              {formError && (
                <p className={ui.alertError} role="alert">
                  <Icon name="alertCircle" size={16} />
                  <span className={ui.alertBody}>{formError}</span>
                </p>
              )}
            </div>
            <div className={ui.modalFooter}>
              <button className={ui.btn} type="button" onClick={() => setCreating(false)}>Cancel</button>
              <button className={ui.btnPrimary} type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </div>
      )}

      <div className={ui.pageHeader}>
        <div>
          <h2 className={ui.pageTitle}>Admins</h2>
          <p className={ui.pageSubtitle}>
            {admins.length === 1 ? '1 admin' : `${admins.length} admins`}
            {pending > 0 && ` · ${pending} waiting for first sign-in`}
          </p>
        </div>
        <button className={`${ui.btnPrimary} ${ui.fabOnMobile}`} onClick={openCreate}>
          <Icon name="plus" />
          <span className={ui.collapseLabel}>Add admin</span>
        </button>
      </div>

      <div className={ui.tablePanel}>
        <div className={ui.tableScroll}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>Username</th>
                <th>Role</th>
                <th>Status</th>
                <th>Users</th>
                <th className={ui.thActions}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {admins.map((a) => (
                <tr key={a.username}>
                  <td data-label="Username" className={ui.cellCardTitle}>
                    <span className={ui.cellPrimary}>
                      <span className={ui.avatar} aria-hidden="true">{initials(a.username)}</span>
                      <span>{a.username}</span>
                    </span>
                  </td>
                  <td data-label="Role">
                    {a.role === 'super_admin'
                      ? <span className={ui.badgeAccent}><Icon name="shield" size={12} />Super admin</span>
                      : <span className={ui.badge}>Admin</span>}
                  </td>
                  <td data-label="Status">
                    {a.status === 'active'
                      ? <span className={ui.badgeSuccess}>Active</span>
                      : <span className={ui.badgeWarning}>Pending first login</span>}
                  </td>
                  <td data-label="Users" className={ui.num}>{a.user_count}</td>
                  <td data-label="Actions" className={ui.cellCardActions}>
                    <div className={ui.cellActions}>
                      {a.role !== 'super_admin' ? (
                        <button
                          type="button"
                          className={`${ui.iconBtn} ${ui.iconBtnDanger}`}
                          onClick={() => void handleDelete(a)}
                          aria-label="Delete"
                          title="Delete"
                        >
                          <Icon name="trash" size={16} />
                        </button>
                      ) : (
                        <span className={ui.muted}>—</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {!hasOtherAdmins && (
        <div className={ui.empty}>
          <span className={ui.emptyIcon}><Icon name="shield" /></span>
          <p>No other admins yet. Add one above.</p>
        </div>
      )}
    </div>
  )
}
