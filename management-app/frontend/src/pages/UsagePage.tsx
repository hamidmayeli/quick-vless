import { useState, useMemo } from 'react'
import { useUsers } from '@/hooks/useUsers'
import { useUsage } from '@/hooks/useUsage'
import { useAuth } from '@/hooks/useAuth'
import { UsagePerUserChart } from '@/components/UsagePerUserChart'
import { UsageShareChart } from '@/components/UsageShareChart'
import { AggregateUsageChart } from '@/components/AggregateUsageChart'
import { UserUsageChart } from '@/components/UserUsageChart'
import { WeeklyComparisonChart } from '@/components/WeeklyComparisonChart'
import { SectionNav } from '@/components/SectionNav'
import { Icon } from '@/components/Icon'
import { allTags, tagKey } from '@/services/tags'
import { formatDateTimeLocal, getTimeZone, TIMEZONE_OPTIONS, useTimeZone } from '@/settings/timezone'
import { buildUserColors, filterRecordsByPeriod, formatBytes, type UsageGrouping, type UsagePeriod } from '@/components/usageData'
import ui from '@/styles/ui.module.css'
import styles from './UsagePage.module.css'

type PeriodPreset = '24h' | '7d' | '30d' | 'custom'

const PERIOD_PRESETS: { value: Exclude<PeriodPreset, 'custom'>; label: string; milliseconds: number }[] = [
  { value: '24h', label: '24 hours', milliseconds: 24 * 60 * 60 * 1000 },
  { value: '7d', label: '7 days', milliseconds: 7 * 24 * 60 * 60 * 1000 },
  { value: '30d', label: '30 days', milliseconds: 30 * 24 * 60 * 60 * 1000 },
]

const GROUPING_OPTIONS: { value: UsageGrouping; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
]

/** Selects users without tags. Not a possible tag. */
const UNTAGGED = ''

const SECTIONS = {
  overview: { id: 'usage-overview', label: 'Overview' },
  allUsers: { id: 'usage-all-users', label: 'All users' },
  share: { id: 'usage-share', label: 'Usage share by user' },
  perUser: { id: 'usage-per-user', label: 'Data used per user' },
  byUser: { id: 'usage-by-user', label: 'Usage by user' },
  weekly: { id: 'usage-weekly', label: 'Weekly comparison' },
}
const SECTION_LIST = Object.values(SECTIONS)

export function UsagePage() {
  const { users: everyone, loading: usersLoading } = useUsers()
  const { summaries: everySummary, loading: usageLoading, error } = useUsage(everyone)
  const { isSuperAdmin } = useAuth()
  const [selectedUserIds, setSelectedUserIds] = useState<string[] | null>(null)
  const [grouping, setGrouping] = useState<UsageGrouping>('hourly')
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('24h')
  const [customPeriod, setCustomPeriod] = useState<UsagePeriod | null>(null)
  const [timeZoneSetting] = useTimeZone()
  const timeZone = useMemo(() => getTimeZone(timeZoneSetting), [timeZoneSetting])

  const tagOptions = useMemo(() => {
    const tags = allTags(everyone).map((tag) => ({ key: tagKey(tag), label: tag }))
    return tags.length > 0 && everyone.some((user) => user.tags.length === 0) ? [...tags, { key: UNTAGGED, label: 'Untagged' }] : tags
  }, [everyone])
  const [chosenTags, setChosenTags] = useState<string[]>([])
  // A tag may be gone after the users were loaded again.
  const selectedTags = useMemo(
    () => chosenTags.filter((key) => tagOptions.some((option) => option.key === key)),
    [chosenTags, tagOptions],
  )
  const users = useMemo(() => {
    if (selectedTags.length === 0) return everyone
    return everyone.filter((user) => user.tags.length === 0
      ? selectedTags.includes(UNTAGGED)
      : user.tags.some((tag) => selectedTags.includes(tagKey(tag))))
  }, [everyone, selectedTags])
  const summaries = useMemo(() => {
    const ids = new Set(users.map((user) => user.id))
    return everySummary.filter((summary) => ids.has(summary.userId))
  }, [everySummary, users])

  const records = useMemo(() => summaries.flatMap((summary) => summary.records), [summaries])
  // From every user, so that the period stays the same whatever tags are selected.
  const anchor = useMemo(
    () => everySummary.flatMap((summary) => summary.records).reduce((latest, record) => Math.max(latest, Date.parse(record.date)), 0),
    [everySummary],
  )
  const colors = useMemo(() => buildUserColors(summaries), [summaries])

  const selectedPreset = PERIOD_PRESETS.find((preset) => preset.value === periodPreset)
  const period = useMemo<UsagePeriod>(() => {
    if (periodPreset === 'custom' && customPeriod) {
      return customPeriod
    }
    return {
      from: selectedPreset && anchor ? formatDateTimeLocal(anchor - selectedPreset.milliseconds, timeZone) : '',
      to: selectedPreset && anchor ? formatDateTimeLocal(anchor, timeZone) : '',
    }
  }, [periodPreset, customPeriod, selectedPreset, anchor, timeZone])

  const chartRecords = useMemo(() => filterRecordsByPeriod(records, period, timeZone), [records, period, timeZone])

  const kpis = useMemo(() => {
    let total = 0
    const activeUsers = new Set<string>()
    for (const record of chartRecords) {
      total += record.total
      if (record.total > 0) activeUsers.add(record.user_id)
    }
    return { total, activeUsers: activeUsers.size }
  }, [chartRecords])

  if (usersLoading || usageLoading) return <p className={ui.state} role="status"><span className={ui.spinner} />Loading usage data…</p>
  if (error) return <p className={ui.alertError} role="alert"><Icon name="alertCircle" size={16} /><span className={ui.alertBody}>{error}</span></p>

  const selectPreset = (preset: PeriodPreset) => {
    if (preset === 'custom') setCustomPeriod(period)
    setPeriodPreset(preset)
  }

  const selectTags = (keys: string[]) => {
    setChosenTags(keys)
    // Otherwise users that are hidden now would stay selected.
    setSelectedUserIds(null)
  }

  const periodLabel = selectedPreset ? `Last ${selectedPreset.label}` : 'Custom range'
  const timeZoneLabel = timeZoneSetting === 'browser'
    ? 'browser time zone'
    : `${TIMEZONE_OPTIONS.find((option) => option.value === timeZoneSetting)?.label ?? timeZoneSetting} time`

  return (
    <div className={ui.page}>
      {/* First, so keyboard users reach it before the charts it skips. */}
      <SectionNav items={SECTION_LIST} />
      <div id={SECTIONS.overview.id} role="region" aria-label={SECTIONS.overview.label} tabIndex={-1} className={`${ui.pageHeader} ${styles.sectionTop}`}>
        <div>
          <h2 className={ui.pageTitle}>Usage Report</h2>
          <p className={ui.pageSubtitle}>{periodLabel} · times shown in {timeZoneLabel}</p>
        </div>
      </div>

      <div className={styles.filterBar}>
        <div className={styles.filterGroup}>
          <span className={styles.filterLabel} id="usage-period-label">Period</span>
          <div className={ui.segmented} role="group" aria-labelledby="usage-period-label">
            {PERIOD_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                className={`${ui.segment} ${periodPreset === preset.value ? ui.segmentActive : ''}`}
                aria-pressed={periodPreset === preset.value}
                onClick={() => selectPreset(preset.value)}
              >
                {preset.label}
              </button>
            ))}
            <button
              type="button"
              className={`${ui.segment} ${periodPreset === 'custom' ? ui.segmentActive : ''}`}
              aria-pressed={periodPreset === 'custom'}
              onClick={() => selectPreset('custom')}
            >
              Custom
            </button>
          </div>
        </div>

        {periodPreset === 'custom' && (
          <div className={styles.customRange}>
            <label className={styles.dateField}>
              <span>From</span>
              <input
                className={ui.input}
                type="datetime-local"
                value={period.from}
                max={period.to || undefined}
                onChange={(event) => {
                  setCustomPeriod((current) => ({ ...(current ?? period), from: event.target.value }))
                }}
              />
            </label>
            <label className={styles.dateField}>
              <span>To</span>
              <input
                className={ui.input}
                type="datetime-local"
                value={period.to}
                min={period.from || undefined}
                onChange={(event) => {
                  setCustomPeriod((current) => ({ ...(current ?? period), to: event.target.value }))
                }}
              />
            </label>
            <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={() => setCustomPeriod({ from: '', to: '' })}>
              Clear
            </button>
          </div>
        )}

        <div className={`${styles.filterGroup} ${styles.filterGroupEnd}`}>
          <span className={styles.filterLabel} id="usage-grouping-label">Group by</span>
          <div className={ui.segmented} role="group" aria-labelledby="usage-grouping-label">
            {GROUPING_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`${ui.segment} ${grouping === option.value ? ui.segmentActive : ''}`}
                aria-pressed={grouping === option.value}
                onClick={() => setGrouping(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        {tagOptions.length > 0 && (
          <div className={`${styles.filterGroup} ${styles.filterGroupFull}`}>
            <span className={styles.filterLabel} id="usage-tags-label">Tags</span>
            <div className={ui.quickPicks} role="group" aria-labelledby="usage-tags-label">
              <button
                type="button"
                className={`${ui.quickPick} ${selectedTags.length === 0 ? ui.quickPickActive : ''}`}
                aria-pressed={selectedTags.length === 0}
                onClick={() => selectTags([])}
              >
                All
              </button>
              {tagOptions.map(({ key, label }) => {
                const selected = selectedTags.includes(key)
                return (
                  <button
                    key={key}
                    type="button"
                    className={`${ui.quickPick} ${selected ? ui.quickPickActive : ''}`}
                    aria-pressed={selected}
                    onClick={() => selectTags(selected ? selectedTags.filter((other) => other !== key) : [...selectedTags, key])}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>

      <div className={ui.stats}>
        <div className={ui.stat}>
          <span className={ui.statLabel}><Icon name="activity" size={15} />Total traffic</span>
          <span className={ui.statValue}>{formatBytes(kpis.total)}</span>
          <span className={ui.statMeta}>{chartRecords.length === 0 ? 'No records in this period' : periodLabel.toLowerCase()}</span>
        </div>
        <div className={ui.stat}>
          <span className={ui.statLabel}><Icon name="user" size={15} />Active users</span>
          <span className={ui.statValue}>{kpis.activeUsers} / {users.length}</span>
          <span className={ui.statMeta}>had traffic in this period</span>
        </div>
      </div>

      <div id={SECTIONS.allUsers.id} role="region" aria-label={SECTIONS.allUsers.label} tabIndex={-1} className={styles.section}>
        <AggregateUsageChart records={chartRecords} users={users} isSuperAdmin={isSuperAdmin} grouping={grouping} timeZone={timeZone} title={selectedTags.length > 0 ? 'Selected users' : 'All users'} />
      </div>
      <div className={styles.reportGrid}>
        <div id={SECTIONS.share.id} role="region" aria-label={SECTIONS.share.label} tabIndex={-1} className={styles.section}>
          <UsageShareChart summaries={summaries} colors={colors} />
        </div>
        <div id={SECTIONS.perUser.id} role="region" aria-label={SECTIONS.perUser.label} tabIndex={-1} className={styles.section}>
          <UsagePerUserChart summaries={summaries} records={chartRecords} />
        </div>
      </div>
      <div id={SECTIONS.byUser.id} role="region" aria-label={SECTIONS.byUser.label} tabIndex={-1} className={styles.section}>
        <UserUsageChart
          records={chartRecords}
          summaries={summaries}
          colors={colors}
          grouping={grouping}
          timeZone={timeZone}
          selectedUserIds={selectedUserIds}
          onSelectedUserIdsChange={setSelectedUserIds}
        />
      </div>
      <div id={SECTIONS.weekly.id} role="region" aria-label={SECTIONS.weekly.label} tabIndex={-1} className={styles.section}>
        <WeeklyComparisonChart records={records} anchor={anchor} timeZone={timeZone} />
      </div>
    </div>
  )
}
