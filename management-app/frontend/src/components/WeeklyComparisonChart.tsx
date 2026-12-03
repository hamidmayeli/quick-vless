import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts'
import type { UsageRecord } from '@/types'
import { AXIS_TICK, buildWeeklyData, formatBytes, TOOLTIP_PROPS, weekColor } from './usageData'
import ui from '@/styles/ui.module.css'
import styles from '../pages/UsagePage.module.css'

function weekName(weeksAgo: number) {
  if (weeksAgo === 0) return 'Current week'
  if (weeksAgo === 1) return 'Last week'
  return `${weeksAgo} weeks ago`
}

export function WeeklyComparisonChart({ records, anchor, timeZone }: { records: UsageRecord[]; anchor: number; timeZone?: string }) {
  const weeklyData = anchor ? buildWeeklyData(records, anchor, timeZone) : []
  const weekKeys = weeklyData.length > 0
    ? Object.keys(weeklyData[0]).filter((key) => key.startsWith('week'))
    : []
  return (
    <section className={`${ui.card} ${styles.chartCard}`}>
      <div className={ui.cardHeader}>
        <div>
          <h3 className={ui.cardTitle}>Weekly comparison</h3>
          <p className={ui.cardSubtitle}>Daily totals for each weekday over the last 30 days</p>
        </div>
      </div>

      {weeklyData.length === 0 ? <p className={styles.empty}>No usage data available</p> : (
        <ResponsiveContainer width="100%" height={300}>
          <BarChart data={weeklyData} margin={{ top: 4, right: 8, left: 0, bottom: 4 }} barCategoryGap="18%" barGap={2}>
            <CartesianGrid strokeDasharray="3 4" stroke="var(--border)" vertical={false} />
            <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: 'var(--border)' }} />
            <YAxis tick={AXIS_TICK} tickFormatter={formatBytes} width={68} tickLine={false} axisLine={false} />
            <Tooltip
              {...TOOLTIP_PROPS}
              cursor={{ fill: 'var(--surface-raised)', opacity: 0.6 }}
              formatter={(value, name) => [formatBytes(Number(value)), name]} />
            <Legend verticalAlign="top" align="right" height={32} iconType="circle" iconSize={9} wrapperStyle={{ fontSize: 12, color: 'var(--text-muted)' }} />
            {weekKeys.map((key, index) => (
              <Bar key={key} dataKey={key} name={weekName(index)} fill={weekColor(index)} radius={[4, 4, 0, 0]} maxBarSize={28} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      )}
    </section>
  )
}
