import type { UserUsageSummary } from '@/types'
import styles from '../pages/UsagePage.module.css'

type UserColors = Map<string, { color: string; slotted: boolean }>

export function UsageSummaryCards({ summaries, colors }: { summaries: UserUsageSummary[]; colors: UserColors }) {
  const sorted = [...summaries].sort((a, b) => b.totalBytes - a.totalBytes)
  return (
    <ul className={styles.summaryList}>
      {sorted.map((summary) => {
        const pct = summary.quotaGb ? Math.min(100, Math.round((summary.totalGb / summary.quotaGb) * 100)) : null
        return (
          <li key={summary.userId} className={styles.summaryItem}>
            <span className={styles.userDot} style={{ backgroundColor: colors.get(summary.userId)?.color ?? 'var(--series-other)' }} />
            <span className={styles.userName} title={summary.name}>{summary.name}</span>
            <span className={styles.usedLabel}>{summary.totalGb.toFixed(2)} GB</span>
            {pct != null ? (
              <>
                <span className={styles.progressTrack} aria-hidden="true">
                  <span
                    className={styles.progressBar}
                    style={{ width: `${Math.max(pct, 2)}%`, background: pct >= 90 ? 'var(--danger)' : 'var(--accent-solid)' }}
                  />
                </span>
                <span className={`${styles.quota} ${pct >= 90 ? styles.quotaHot : ''}`}>{pct}% of {summary.quotaGb} GB</span>
              </>
            ) : (
              <span className={styles.quota}>Unlimited</span>
            )}
          </li>
        )
      })}
    </ul>
  )
}
