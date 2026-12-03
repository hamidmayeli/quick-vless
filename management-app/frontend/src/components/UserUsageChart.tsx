import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Brush } from 'recharts'
import type { UsageRecord, UserUsageSummary } from '@/types'
import { AXIS_TICK, buildUsageData, formatBytes, TOOLTIP_PROPS, type UsageGrouping } from './usageData'
import ui from '@/styles/ui.module.css'
import styles from '../pages/UsagePage.module.css'

type UserColors = Map<string, { color: string; slotted: boolean }>

interface UserUsageChartProps {
  records: UsageRecord[]
  summaries: UserUsageSummary[]
  colors: UserColors
  grouping: UsageGrouping
  timeZone?: string
  selectedUserIds: string[] | null
  onSelectedUserIdsChange: (userIds: string[] | null) => void
}

export function UserUsageChart({ records, summaries, colors, grouping, timeZone, selectedUserIds, onSelectedUserIdsChange }: UserUsageChartProps) {
  const usageData = buildUsageData(records, grouping, timeZone)
  const selectedIds = selectedUserIds ?? summaries.map((summary) => summary.userId)
  const colorOf = (userId: string) => colors.get(userId) ?? { color: 'var(--series-other)', slotted: false }

  return (
    <section className={`${ui.card} ${styles.chartCard}`}>
      <div className={ui.cardHeader}>
        <div>
          <h3 className={ui.cardTitle}>Usage by user</h3>
          <p className={ui.cardSubtitle}>Pick users to compare. Users without their own color are dashed.</p>
        </div>
      </div>
      <div className={styles.chips}>
        <label className={`${styles.chip} ${selectedUserIds === null ? styles.chipOn : ''}`}>
          <input
            type="checkbox"
            className={styles.chipCheck}
            style={{ color: 'var(--text-muted)' }}
            checked={selectedUserIds === null}
            onChange={(event) => onSelectedUserIdsChange(event.target.checked ? null : [])}
          />
          All users
        </label>
        {summaries.map((summary) => {
          const checked = selectedUserIds === null || selectedUserIds.includes(summary.userId)
          return (
            <label key={summary.userId} className={`${styles.chip} ${checked ? styles.chipOn : ''}`}>
              <input
                type="checkbox"
                className={styles.chipCheck}
                style={{ color: colorOf(summary.userId).color }}
                checked={checked}
                onChange={(event) => {
                  const current = selectedUserIds ?? summaries.map((item) => item.userId)
                  const next = event.target.checked
                    ? [...current, summary.userId]
                    : current.filter((id) => id !== summary.userId)
                  onSelectedUserIdsChange(next.length === summaries.length ? null : next)
                }}
              />
              {summary.name}
            </label>
          )
        })}
      </div>
      {usageData.length === 0 || selectedIds.length === 0 ? (
        <p className={styles.empty}>{selectedIds.length === 0 ? 'Select at least one user' : 'No usage data available'}</p>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <LineChart data={usageData} margin={{ top: 8, right: 8, left: 0, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 4" stroke="var(--border)" vertical={false} />
            <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: 'var(--border)' }} minTickGap={24} />
            <YAxis tick={AXIS_TICK} tickFormatter={formatBytes} width={68} tickLine={false} axisLine={false} />
            <Tooltip
              {...TOOLTIP_PROPS}
              cursor={{ stroke: 'var(--border-strong)' }}
              itemSorter={(item) => -Number(item.value ?? 0)}
              formatter={(value, name) => [
                formatBytes(Number(value)),
                summaries.find((summary) => summary.userId === name)?.name ?? name,
              ]}
            />
            {summaries
              .filter((summary) => selectedIds.includes(summary.userId))
              .map((summary) => {
                const { color, slotted } = colorOf(summary.userId)
                return (
                  <Line
                    key={summary.userId}
                    type="monotone"
                    dataKey={summary.userId}
                    name={summary.userId}
                    stroke={color}
                    strokeWidth={2}
                    strokeDasharray={slotted ? undefined : '5 4'}
                    dot={false}
                    activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }}
                  />
                )
              })}
            <Brush dataKey="label" height={26} stroke="var(--border-strong)" fill="var(--surface-alt)" travellerWidth={10} />
          </LineChart>
        </ResponsiveContainer>
      )}
    </section>
  )
}
