import { ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Brush, Legend } from 'recharts'
import type { UsageRecord, User } from '@/types'
import { AXIS_TICK, buildUsageData, formatBytes, seriesColor, TOOLTIP_PROPS, type UsageGrouping } from './usageData'
import ui from '@/styles/ui.module.css'
import styles from '../pages/UsagePage.module.css'

interface AggregateUsageChartProps { records: UsageRecord[]; users: User[]; isSuperAdmin: boolean; grouping: UsageGrouping; timeZone?: string; title: string }

const GROUPING_LABEL: Record<UsageGrouping, string> = {
  none: 'Every sample',
  hourly: 'Traffic per hour',
  daily: 'Traffic per day',
}

export function AggregateUsageChart({ records, users, isSuperAdmin, grouping, timeZone, title }: AggregateUsageChartProps) {
  const usageData = buildUsageData(records, grouping, timeZone)
  const ownerByUserId = new Map(users.map((user) => [user.id, (user.created_by ?? 'Unknown admin').toLowerCase()]))
  const adminSeries = isSuperAdmin
    ? [...new Set(ownerByUserId.values())].sort((a, b) => a.localeCompare(b)).map((owner) => ({
        owner,
        key: `admin:${owner}`,
      }))
    : []
  const adminUsageData = adminSeries.length > 0
    ? buildUsageData(records.flatMap((record) => {
        const owner = ownerByUserId.get(record.user_id)
        return owner ? [{ ...record, user_id: `admin:${owner}` }] : []
      }), grouping, timeZone)
    : []
  const adminUsageByTimestamp = new Map(adminUsageData.map((point) => [String(point.timestamp), point]))
  const chartData = usageData.map((point) => {
    const adminPoint = adminUsageByTimestamp.get(String(point.timestamp))
    return {
      ...point,
      ...Object.fromEntries(adminSeries.map(({ key }) => [key, Number(adminPoint?.[key] ?? 0)])),
    }
  })
  const totalBytes = records.reduce((acc, rec) => acc + rec.total, 0)

  return (
    <section className={`${ui.card} ${styles.chartCard}`}>
      <div className={ui.cardHeader}>
        <div>
          <h3 className={ui.cardTitle}>{title}</h3>
          <p className={ui.cardSubtitle}>{GROUPING_LABEL[grouping]} · {formatBytes(totalBytes)} in this period</p>
        </div>
      </div>
      {usageData.length === 0 ? <p className={styles.empty}>No usage data available</p> : (
        <ResponsiveContainer width="100%" height={300}>
          <ComposedChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
            <defs>
              <linearGradient id="usage-all-fill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.32} />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 4" stroke="var(--border)" vertical={false} />
            <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: 'var(--border)' }} minTickGap={24} />
            <YAxis tick={AXIS_TICK} tickFormatter={formatBytes} width={68} tickLine={false} axisLine={false} />
            <Tooltip
              {...TOOLTIP_PROPS}
              cursor={{ stroke: 'var(--border-strong)' }}
              formatter={(value, name) => [
                formatBytes(Number(value)),
                adminSeries.find((series) => series.owner === name)?.owner ?? title,
              ]} />
            {adminSeries.length > 0 && <Legend verticalAlign="top" align="right" height={32} iconType="plainline" wrapperStyle={{ fontSize: 12, color: 'var(--text-muted)' }} />}
            <Area
              type="monotone"
              dataKey="all"
              name={title}
              stroke="var(--accent)"
              strokeWidth={2}
              fill="url(#usage-all-fill)"
              dot={false}
              activeDot={{ r: 5, stroke: 'var(--surface)', strokeWidth: 2 }}
            />
            {adminSeries.map(({ key, owner }, index) => (
              <Line
                key={key}
                type="monotone"
                dataKey={key}
                name={owner}
                stroke={seriesColor(index)}
                strokeWidth={2}
                strokeDasharray="6 4"
                dot={false}
                activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }}
              />
            ))}
            <Brush dataKey="label" height={26} stroke="var(--border-strong)" fill="var(--surface-alt)" travellerWidth={10} />
          </ComposedChart>
        </ResponsiveContainer>
      )}
    </section>
  )
}
