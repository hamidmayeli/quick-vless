import { useEffect, useMemo, useRef, useState } from 'react'
import { useUsers } from '@/hooks/useUsers'
import { useAction } from '@/hooks/useAction'
import { useConfirm } from '@/hooks/useConfirm'
import { useUsage } from '@/hooks/useUsage'
import type { User } from '@/types'
import { formatQuota, parseQuota } from '@/services/quota'
import { addTag, allTags } from '@/services/tags'
import { ApiError, settingsApi } from '@/services/api'
import { ShareAccessModal } from '@/components/ShareAccessModal'
import { Icon } from '@/components/Icon'
import { TagInput } from '@/components/TagInput'
import { Notification } from '@/components/Notification'
import { OutdatedListNotification } from '@/components/OutdatedListNotification'
import { formatBytes } from '@/components/usageData'
import ui from '@/styles/ui.module.css'
import styles from './UsersPage.module.css'

type UserForm = Omit<User, 'id' | 'secret' | 'quota'> & { quota: string }
type StatusFilter = 'all' | 'active' | 'disabled'

const EMPTY_FORM: UserForm = {
  name: '',
  quota: '',
  expiry: null,
  single_connection: false,
  enabled: true,
  tags: [],
}

const QUOTA_PRESETS = ['10GB', '50GB', '100GB']
const EXPIRY_PRESETS = [
  { label: '+30 days', days: 30 },
  { label: '+90 days', days: 90 },
  { label: '+1 year', days: 365 },
]
const EXPIRING_SOON_DAYS = 7
const DAY_MS = 86_400_000

function localDateString(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function daysUntil(expiry: string) {
  const [year, month, day] = expiry.split('-').map(Number)
  const now = new Date()
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((Date.UTC(year, month - 1, day) - today) / DAY_MS)
}

function initials(name: string) {
  const parts = name.trim().split(/[\s._@-]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase()
}

function ExpiryCell({ expiry }: { expiry: string | null }) {
  if (!expiry) return <span className={ui.muted}>Never</span>
  const days = daysUntil(expiry)
  return (
    <span className={styles.expiry}>
      <span className={ui.num}>{expiry}</span>
      {days < 0 && <span className={ui.badgeDanger}>Expired</span>}
      {days === 0 && <span className={ui.badgeWarning}>Today</span>}
      {days > 0 && days <= EXPIRING_SOON_DAYS && <span className={ui.badgeWarning}>in {days} {days === 1 ? 'day' : 'days'}</span>}
    </span>
  )
}

function QuotaCell({ quota, usedBytes }: { quota: number | null; usedBytes: number | undefined }) {
  const pct = quota && usedBytes != null ? Math.min(100, (usedBytes / quota) * 100) : null
  return (
    <div className={styles.quota}>
      <span className={styles.quotaLine}>
        <span className={ui.num}>{formatQuota(quota)}</span>
        {usedBytes != null && <span className={styles.quotaUsed}>{formatBytes(usedBytes)} used</span>}
      </span>
      {pct != null && (
        <span className={styles.meter} title={`${Math.round(pct)}% of quota used`}>
          <span className={pct >= 90 ? styles.meterHot : ''} style={{ width: `${Math.max(pct, 2)}%` }} />
        </span>
      )}
    </div>
  )
}

function formFor(user: User): UserForm {
  return {
    name: user.name,
    quota: user.quota == null ? '' : formatQuota(user.quota),
    expiry: user.expiry,
    single_connection: user.single_connection,
    enabled: user.enabled,
    tags: user.tags,
  }
}

/**
 * Only what was changed in the form: the rest may have changed on the server since the list was loaded. And what is in
 * `alsoSend`, even if it was changed back.
 */
function changesTo(user: User, form: UserForm, alsoSend: ReadonlySet<string>): Partial<User> {
  const before = formFor(user)
  const send = (field: keyof UserForm) => JSON.stringify(form[field]) !== JSON.stringify(before[field]) || alsoSend.has(field)
  const changes: Partial<User> = {}
  if (send('name')) changes.name = form.name
  // The form shows a rounded quota.
  if (send('quota')) changes.quota = form.quota === before.quota ? user.quota : parseQuota(form.quota)
  if (send('expiry')) changes.expiry = form.expiry
  if (send('single_connection')) changes.single_connection = form.single_connection
  if (send('enabled')) changes.enabled = form.enabled
  if (send('tags')) changes.tags = form.tags
  return changes
}

interface UsersPageProps {
  // The super admin sees every admin's users, so show who created each one.
  showOwner: boolean
}

export function UsersPage({ showOwner }: UsersPageProps) {
  const { users, loaded, error, create, update, remove, toggle, retry, retrying, clearError } = useUsers()
  const { run, error: actionError, clearError: clearActionError } = useAction(users)
  const confirm = useConfirm()
  const { summaries, loaded: usageLoaded } = useUsage(users)
  const [editing, setEditing] = useState<User | null>(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState<UserForm>(EMPTY_FORM)
  const [tagDraft, setTagDraft] = useState('')
  // Sent in a save that failed, so the server may have them anyway.
  const maybeSaved = useRef(new Set<string>())
  const [saving, setSaving] = useState(false)
  const [sharingId, setSharingId] = useState<string | null>(null)
  const shareButtonRef = useRef<HTMLButtonElement>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  // Looked up on every render, so the dialog follows refreshes and closes if the user is deleted.
  const sharing = users.find((user) => user.id === sharingId)
  const formOpen = creating || editing !== null

  const usedBytesById = useMemo(
    () => new Map(usageLoaded ? summaries.map((summary) => [summary.userId, summary.totalBytes]) : []),
    [summaries, usageLoaded],
  )

  const counts = useMemo(() => {
    const active = users.filter((user) => user.enabled).length
    const expiringSoon = users.filter((user) => {
      if (!user.expiry) return false
      const days = daysUntil(user.expiry)
      return days >= 0 && days <= EXPIRING_SOON_DAYS
    }).length
    const owners = new Set(users.map((user) => user.created_by ?? 'Unknown admin')).size
    return { total: users.length, active, disabled: users.length - active, expiringSoon, owners }
  }, [users])

  const knownTags = useMemo(() => allTags(users), [users])

  const filteredUsers = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return users.filter((user) => {
      if (statusFilter === 'active' && !user.enabled) return false
      if (statusFilter === 'disabled' && user.enabled) return false
      if (!needle) return true
      return user.name.toLowerCase().includes(needle)
        || user.tags.some((tag) => tag.toLowerCase().includes(needle))
        || (showOwner && (user.created_by ?? '').toLowerCase().includes(needle))
    })
  }, [users, query, statusFilter, showOwner])

  const userGroups: { owner: string | null; users: User[] }[] = showOwner
    ? [...filteredUsers.reduce((groups, user) => {
        const owner = user.created_by?.toUpperCase() ?? 'Unknown admin'
        const group = groups.get(owner) ?? []
        group.push(user)
        groups.set(owner, group)
        return groups
      }, new Map<string, User[]>())]
        .sort(([ownerA], [ownerB]) => ownerA.localeCompare(ownerB))
        .map(([owner, groupedUsers]) => ({ owner, users: groupedUsers }))
    : [{ owner: null, users: filteredUsers }]

  useEffect(() => {
    void settingsApi.get().catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!formOpen) return

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setEditing(null)
        setCreating(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [formOpen])

  function openCreate() {
    clearActionError()
    setForm(EMPTY_FORM)
    setTagDraft('')
    setFormError(null)
    setCreating(true)
    setEditing(null)
  }

  function openEdit(user: User) {
    clearActionError()
    maybeSaved.current = new Set()
    setEditing(user)
    setForm(formFor(user))
    setTagDraft('')
    setFormError(null)
    setCreating(false)
  }

  function openShare(userId: string, button: HTMLButtonElement) {
    clearActionError()
    shareButtonRef.current = button
    setSharingId(userId)
  }

  function closeShare() {
    setSharingId(null)
    shareButtonRef.current?.focus()
  }

  function closeForm() { setEditing(null); setCreating(false) }

  async function handleSave() {
    const quota = parseQuota(form.quota)
    if (form.quota.trim() && quota == null) {
      setFormError('Enter a quota such as 10GB, 500MB, or 1TB.')
      return
    }
    // A tag that was typed but not added with Enter counts too.
    const complete = { ...form, tags: addTag(form.tags, tagDraft, knownTags) }
    setForm(complete)
    setTagDraft('')
    const sent = maybeSaved.current
    const changes = editing ? changesTo(editing, complete, sent) : {}
    setSaving(true)
    try {
      if (creating) await create({ ...complete, quota })
      else if (editing) await update(editing.id, changes)
      closeForm()
    } catch (e) {
      const refused = e instanceof ApiError && e.status < 500
      if (!refused) Object.keys(changes).forEach((field) => sent.add(field))
      setFormError(creating && !refused
        ? 'Could not save the user. The user may have been added anyway. Close this form and check the list before you try again.'
        : 'Could not save the user. Try again.')
    } finally {
      setSaving(false)
    }
  }

  async function handleToggle(user: User) {
    await run(`${user.enabled ? 'disable' : 'enable'} ${user.name}`, () => toggle(user),
      (list) => list.find((u) => u.id === user.id)?.enabled !== user.enabled)
  }

  async function handleDelete(user: User) {
    const confirmed = await confirm({
      title: `Delete ${user.name}?`,
      message: "They lose access, and this can't be undone.",
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!confirmed) return
    await run(`delete ${user.name}`, () => remove(user.id), (list) => !list.some((u) => u.id === user.id))
  }

  // Once there is a list, it stays on screen, also while it loads again or when that fails.
  if (!loaded) {
    return error
      ? <p className={ui.alertError} role="alert"><Icon name="alertCircle" size={16} /><span className={ui.alertBody}>{error}</span></p>
      : <p className={ui.state} role="status"><span className={ui.spinner} />Loading users…</p>
  }

  const statusOptions: { value: StatusFilter; label: string; count: number }[] = [
    { value: 'all', label: 'All', count: counts.total },
    { value: 'active', label: 'Active', count: counts.active },
    { value: 'disabled', label: 'Disabled', count: counts.disabled },
  ]

  return (
    <div className={ui.page}>
      {actionError && <Notification variant="error" message={actionError} onDismiss={clearActionError} durationMs={0} />}
      {error && <OutdatedListNotification error={error} retrying={retrying} onRetry={retry} onDismiss={clearError} />}
      {formOpen && (
        <div className={ui.overlay} onClick={closeForm} role="presentation">
          <form
            className={ui.modal}
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => { event.preventDefault(); void handleSave() }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="user-form-title"
          >
            <div className={ui.modalHeader}>
              <div>
                <h3 id="user-form-title" className={ui.modalTitle}>
                  {creating ? 'New User' : `Edit — ${editing?.name}`}
                </h3>
                <p className={ui.cardSubtitle}>
                  {creating ? 'You can share access right after saving.' : 'Changes apply to the next connection.'}
                </p>
              </div>
              <button type="button" className={ui.iconBtn} onClick={closeForm} aria-label="Close user form">
                <Icon name="x" />
              </button>
            </div>
            <div className={ui.modalBody}>
              <div className={ui.formGrid}>
                <label className={`${ui.field} ${ui.formGridFull}`}>
                  Name
                  <input
                    className={ui.input}
                    value={form.name}
                    placeholder="e.g. alice-phone"
                    autoFocus
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </label>
                <div className={ui.field}>
                  <label className={ui.field}>
                    Quota
                    <input className={ui.input} type="text" inputMode="text" value={form.quota} placeholder="Unlimited (e.g. 25GB)"
                      onChange={(e) => { setForm({ ...form, quota: e.target.value }); setFormError(null) }} />
                  </label>
                  <div className={ui.quickPicks}>
                    {QUOTA_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className={`${ui.quickPick} ${parseQuota(form.quota) === parseQuota(preset) ? ui.quickPickActive : ''}`}
                        onClick={() => { setForm({ ...form, quota: preset }); setFormError(null) }}
                      >
                        {preset.replace('GB', ' GB')}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`${ui.quickPick} ${!form.quota.trim() ? ui.quickPickActive : ''}`}
                      onClick={() => { setForm({ ...form, quota: '' }); setFormError(null) }}
                    >
                      Unlimited
                    </button>
                  </div>
                </div>
                <div className={ui.field}>
                  <label className={ui.field}>
                    Expiry date
                    <input className={ui.input} type="date" value={form.expiry ?? ''}
                      onChange={(e) => setForm({ ...form, expiry: e.target.value || null })} />
                  </label>
                  <div className={ui.quickPicks}>
                    {EXPIRY_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className={ui.quickPick}
                        onClick={() => setForm({ ...form, expiry: localDateString(new Date(Date.now() + preset.days * DAY_MS)) })}
                      >
                        {preset.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`${ui.quickPick} ${form.expiry == null ? ui.quickPickActive : ''}`}
                      onClick={() => setForm({ ...form, expiry: null })}
                    >
                      Never
                    </button>
                  </div>
                </div>
                <div className={ui.formGridFull}>
                  <TagInput
                    tags={form.tags}
                    known={knownTags}
                    draft={tagDraft}
                    onChange={(tags, draft) => { setForm({ ...form, tags }); setTagDraft(draft) }}
                  />
                </div>
                <label className={`${ui.switchField} ${ui.formGridFull}`}>
                  <span className={ui.switchText}>
                    Single connection
                    <span className={ui.fieldHint}>Kick the old session when the user reconnects.</span>
                  </span>
                  <input className={ui.switch} type="checkbox" checked={form.single_connection} onChange={(e) => setForm({ ...form, single_connection: e.target.checked })} />
                </label>
                <label className={`${ui.switchField} ${ui.formGridFull}`}>
                  <span className={ui.switchText}>
                    Enabled
                    <span className={ui.fieldHint}>Disabled users can&apos;t connect.</span>
                  </span>
                  <input className={ui.switch} type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
                </label>
              </div>
              {formError && (
                <p className={ui.alertError} role="alert">
                  <Icon name="alertCircle" size={16} />
                  <span className={ui.alertBody}>{formError}</span>
                </p>
              )}
            </div>
            <div className={ui.modalFooter}>
              <button className={ui.btn} type="button" onClick={closeForm}>Cancel</button>
              <button className={ui.btnPrimary} type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </div>
      )}

      <div className={ui.pageHeader}>
        <div>
          <h2 className={ui.pageTitle}>Users</h2>
          <p className={ui.pageSubtitle}>
            {counts.total === 1 ? '1 user' : `${counts.total} users`}
            {showOwner && counts.total > 0 && ` across ${counts.owners === 1 ? '1 admin' : `${counts.owners} admins`}`}
            {counts.total > 0 && ` · ${counts.active} active`}
          </p>
        </div>
        <button className={`${ui.btnPrimary} ${ui.fabOnMobile}`} onClick={openCreate}>
          <Icon name="plus" />
          <span className={ui.collapseLabel}>Add user</span>
        </button>
      </div>

      {users.length === 0 ? (
        <div className={ui.empty}>
          <span className={ui.emptyIcon}><Icon name="users" /></span>
          <p>No users yet. Add one above.</p>
        </div>
      ) : (
        <>
          <div className={ui.stats}>
            <div className={ui.stat}>
              <span className={ui.statLabel}><Icon name="users" size={15} />Total users</span>
              <span className={ui.statValue}>{counts.total}</span>
            </div>
            <div className={ui.stat}>
              <span className={`${ui.statLabel} ${ui.toneSuccess}`}><Icon name="check" size={15} />Enabled</span>
              <span className={ui.statValue}>{counts.active}</span>
            </div>
            <div className={ui.stat}>
              <span className={`${ui.statLabel} ${ui.toneDanger}`}><Icon name="pause" size={15} />Disabled</span>
              <span className={ui.statValue}>{counts.disabled}</span>
            </div>
            <div className={ui.stat}>
              <span className={`${ui.statLabel} ${ui.toneWarning}`}><Icon name="calendar" size={15} />Expiring soon</span>
              <span className={ui.statValue}>{counts.expiringSoon}</span>
              <span className={ui.statMeta}>within {EXPIRING_SOON_DAYS} days</span>
            </div>
          </div>

          <div className={styles.toolbar}>
            <div className={ui.searchBox}>
              <Icon name="search" size={16} />
              <input
                className={ui.input}
                type="search"
                placeholder={showOwner ? 'Search users, tags or admins…' : 'Search users or tags…'}
                aria-label="Search users"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className={ui.segmented} role="group" aria-label="Filter by status">
              {statusOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`${ui.segment} ${statusFilter === option.value ? ui.segmentActive : ''}`}
                  aria-pressed={statusFilter === option.value}
                  onClick={() => setStatusFilter(option.value)}
                >
                  {option.label}
                  <span className={ui.segmentCount}>{option.count}</span>
                </button>
              ))}
            </div>
          </div>

          {filteredUsers.length === 0 ? (
            <div className={ui.empty}>
              <span className={ui.emptyIcon}><Icon name="search" /></span>
              <p>No users match the current filters.</p>
              <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={() => { setQuery(''); setStatusFilter('all') }}>
                Clear filters
              </button>
            </div>
          ) : (
            <div className={ui.tablePanel}>
              <div className={ui.tableScroll}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Quota</th>
                      <th>Expiry</th>
                      <th>Single conn.</th>
                      <th>Status</th>
                      <th className={ui.thActions}>Actions</th>
                    </tr>
                  </thead>
                  {userGroups.map(({ owner, users: groupedUsers }) => (
                    <tbody key={owner ?? 'all-users'}>
                      {owner !== null && (
                        <tr className={ui.groupRow}>
                          <th scope="rowgroup" colSpan={6}>
                            {owner}
                            <span className={ui.badge}>{groupedUsers.length === 1 ? '1 user' : `${groupedUsers.length} users`}</span>
                          </th>
                        </tr>
                      )}
                      {groupedUsers.map((u) => (
                        <tr key={u.id} className={!u.enabled ? ui.rowDisabled : ''}>
                          <td data-label="Name" className={ui.cellCardTitle}>
                            <span className={ui.cellPrimary}>
                              <span className={ui.avatar} aria-hidden="true">{initials(u.name)}</span>
                              <span className={styles.nameAndTags}>
                                <span>{u.name}</span>
                                {u.tags.length > 0 && (
                                  <span className={styles.tags}>
                                    {u.tags.map((tag) => <span key={tag} className={ui.badge}>{tag}</span>)}
                                  </span>
                                )}
                              </span>
                            </span>
                          </td>
                          <td data-label="Quota"><QuotaCell quota={u.quota} usedBytes={usedBytesById.get(u.id)} /></td>
                          <td data-label="Expiry"><ExpiryCell expiry={u.expiry} /></td>
                          <td data-label="Single conn.">{u.single_connection ? 'Yes' : 'No'}</td>
                          <td data-label="Status">
                            <span className={u.enabled ? ui.badgeSuccess : ui.badgeDanger}>
                              {u.enabled ? 'Active' : 'Disabled'}
                            </span>
                          </td>
                          <td data-label="Actions" className={ui.cellCardActions}>
                            <div className={ui.cellActions}>
                              <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={(event) => openShare(u.id, event.currentTarget)}>
                                <Icon name="qrCode" size={15} />
                                Share access
                              </button>
                              <button type="button" className={ui.iconBtn} onClick={() => openEdit(u)} aria-label="Edit" title="Edit">
                                <Icon name="pencil" size={16} />
                              </button>
                              <button
                                type="button"
                                className={ui.iconBtn}
                                onClick={() => void handleToggle(u)}
                                aria-label={u.enabled ? 'Disable' : 'Enable'}
                                title={u.enabled ? 'Disable' : 'Enable'}
                              >
                                <Icon name={u.enabled ? 'pause' : 'play'} size={16} />
                              </button>
                              <button
                                type="button"
                                className={`${ui.iconBtn} ${ui.iconBtnDanger}`}
                                onClick={() => void handleDelete(u)}
                                aria-label="Delete"
                                title="Delete"
                              >
                                <Icon name="trash" size={16} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  ))}
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {sharing && (
        <ShareAccessModal user={sharing} usedBytes={usedBytesById.get(sharing.id)} onClose={closeShare} />
      )}
    </div>
  )
}
