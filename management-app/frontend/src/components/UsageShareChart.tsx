import { PieChart, Pie, Tooltip, ResponsiveContainer, Cell } from 'recharts'
import type { UserUsageSummary } from '@/types'
import { formatBytes, TOOLTIP_PROPS } from './usageData'
import ui from '@/styles/ui.module.css'
import styles from '../pages/UsagePage.module.css'
import { UsageSummaryCards } from './UsageSummaryCards'

type UserColors = Map<string, { color: string; slotted: boolean }>

export function UsageShareChart({ summaries, colors }: { summaries: UserUsageSummary[]; colors: UserColors }) {
  const withUsage = summaries
    .filter((summary) => summary.totalBytes > 0)
    .sort((a, b) => b.totalBytes - a.totalBytes)
  // Users without their own color slot fold into a single neutral "Other" slice.
  const named = withUsage.filter((summary) => colors.get(summary.userId)?.slotted)
  const rest = withUsage.filter((summary) => !colors.get(summary.userId)?.slotted)
  const pieData = [
    ...named.map((summary) => ({ name: summary.name, value: summary.totalBytes, fill: colors.get(summary.userId)!.color })),
    ...(rest.length > 0
      ? [{ name: `Other (${rest.length})`, value: rest.reduce((sum, summary) => sum + summary.totalBytes, 0), fill: 'var(--series-other)' }]
      : []),
  ]
  const totalBytes = withUsage.reduce((sum, summary) => sum + summary.totalBytes, 0)

  return (
    <section className={`${ui.card} ${styles.chartCard}`}>
      <div className={ui.cardHeader}>
        <div>
          <h3 className={ui.cardTitle}>Usage share by user</h3>
          <p className={ui.cardSubtitle}>All recorded traffic, with quota progress</p>
        </div>
      </div>
      <div className={styles.shareLayout}>
        <div className={styles.pieWrap}>
          {pieData.length === 0 ? (
            <p className={styles.empty}>No usage data available</p>
          ) : (
            <>
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie
                    data={pieData}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={66}
                    outerRadius={96}
                    paddingAngle={pieData.length > 1 ? 2 : 0}
                    stroke="var(--surface)"
                    strokeWidth={2}
                    isAnimationActive={false}
                  >
                    {pieData.map((entry) => <Cell key={entry.name} fill={entry.fill} />)}
                  </Pie>
                  <Tooltip
                    {...TOOLTIP_PROPS}
                    formatter={(value, name) => [
                      `${formatBytes(Number(value))} · ${Math.round((Number(value) / totalBytes) * 100)}%`,
                      name,
                    ]}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className={styles.pieCenter} aria-hidden="true">
                <strong>{formatBytes(totalBytes)}</strong>
                <span>total</span>
              </div>
            </>
          )}
        </div>
        <div className={styles.cardsWrap}>
          <UsageSummaryCards summaries={summaries} colors={colors} />
        </div>
      </div>
    </section>
  )
}
