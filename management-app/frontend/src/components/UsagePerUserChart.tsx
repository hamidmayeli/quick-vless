import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts'
import type { UsageRecord, UserUsageSummary } from '@/types'
import { AXIS_TICK, BYTES_PER_GB, TOOLTIP_PROPS } from './usageData'
import ui from '@/styles/ui.module.css'
import styles from '../pages/UsagePage.module.css'

const ROW_HEIGHT = 34

export function UsagePerUserChart({ summaries, records }: { summaries: UserUsageSummary[]; records: UsageRecord[] }) {
  const userTotals = new Map<string, number>()
  records.forEach((record) => userTotals.set(record.user_id, (userTotals.get(record.user_id) ?? 0) + record.total))
  const chartData = summaries
    .map((summary) => {
      const usedGb = (userTotals.get(summary.userId) ?? 0) / BYTES_PER_GB
      return {
        name: summary.name,
        used: Math.round(usedGb * 100) / 100,
        pct: summary.quotaGb ? Math.min(100, Math.round((usedGb / summary.quotaGb) * 100)) : null,
      }
    })
    .sort((a, b) => b.used - a.used)
  const nearQuota = chartData.some((entry) => entry.pct != null && entry.pct >= 90)

  return (
    <section className={`${ui.card} ${styles.chartCard}`}>
      <div className={ui.cardHeader}>
        <div>
          <h3 className={ui.cardTitle}>Data used per user</h3>
          <p className={ui.cardSubtitle}>GB in this period, highest first</p>
        </div>
        {nearQuota && (
          <span className={styles.legendNote}>
            <span className={styles.legendSwatch} style={{ background: 'var(--danger)' }} />
            ≥ 90% of quota
          </span>
        )}
      </div>
      {chartData.length === 0 ? <p className={styles.empty}>No users yet</p> : (
        <div className={styles.scrollY}>
          <ResponsiveContainer width="100%" height={Math.max(180, chartData.length * ROW_HEIGHT + 32)}>
            <BarChart data={chartData} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }} barCategoryGap={8}>
              <CartesianGrid strokeDasharray="3 4" stroke="var(--border)" horizontal={false} />
              <XAxis type="number" unit=" GB" tick={AXIS_TICK} tickLine={false} axisLine={false} />
              <YAxis type="category" dataKey="name" tick={{ ...AXIS_TICK, fill: 'var(--text-muted)' }} width={110} tickLine={false} axisLine={false} />
              <Tooltip
                {...TOOLTIP_PROPS}
                cursor={{ fill: 'var(--surface-raised)', opacity: 0.6 }}
                formatter={(value, _, item) => [
                  `${Number(value ?? 0).toFixed(2)} GB${item.payload.pct != null ? ` · ${item.payload.pct}% of quota` : ''}`,
                  'Used',
                ]}
              />
              <Bar dataKey="used" radius={[0, 4, 4, 0]} maxBarSize={22}>
                {chartData.map((entry) => (
                  <Cell key={entry.name} fill={entry.pct != null && entry.pct >= 90 ? 'var(--danger)' : 'var(--series-1)'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  )
}
