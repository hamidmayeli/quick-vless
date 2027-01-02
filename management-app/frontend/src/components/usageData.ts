import type { UsageRecord } from '@/types'
import { parseDateTimeLocal as parseTimeZoneDateTime } from '@/settings/timezone'

/** Base hues defined in index.css (validated for CVD separation in both themes). */
const BASE_HUES = 8
/** Each hue comes in three tones (base, lighter, darker), giving 24 distinct colors. */
export const SERIES_SLOTS = BASE_HUES * 3
/** Line style per tone, so similar colors stay distinguishable on line charts. */
const TONE_DASH = [undefined, '7 3', '2 3']

/** Color for the series at a fixed slot index; anything past the last slot folds into neutral "other". */
export function seriesColor(slot: number) {
  return slot >= 0 && slot < SERIES_SLOTS ? `var(--series-${slot + 1})` : 'var(--series-other)'
}

/** Ordinal ramp for week-over-week bars: index 0 (current week) is the strongest step. */
export function weekColor(weeksAgo: number) {
  return `var(--week-${Math.min(weeksAgo, 5)})`
}

export interface SeriesStyle { color: string; dash: string | undefined; slotted: boolean }
export type UserColors = Map<string, SeriesStyle>

/**
 * Assigns each user a stable color slot by all-time usage, so the heaviest users get the base hues
 * and a user keeps the same color on every chart regardless of period or selection. Pass only the users that are
 * shown: there aren't enough colors for everyone.
 */
export function buildUserColors(summaries: { userId: string; name: string; totalBytes: number }[]): UserColors {
  const ranked = [...summaries].sort((a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name))
  return new Map(ranked.map((summary, index) => {
    const slotted = index < SERIES_SLOTS
    return [summary.userId, {
      color: seriesColor(index),
      dash: slotted ? TONE_DASH[Math.floor(index / BASE_HUES)] : '8 3 2 3',
      slotted,
    }]
  }))
}

export const AXIS_TICK = { fill: 'var(--text-faint)', fontSize: 11 }

export const TOOLTIP_PROPS = {
  contentStyle: {
    background: 'var(--surface)',
    border: '1px solid var(--border)',
    borderRadius: 12,
    boxShadow: 'var(--shadow-md)',
    color: 'var(--text)',
    fontSize: 12.5,
    padding: '8px 12px',
  },
  labelStyle: { color: 'var(--text-subtle)', fontWeight: 600, marginBottom: 4 },
  itemStyle: { color: 'var(--text)', padding: '1px 0' },
} as const

export const BYTES_PER_GB = 1_073_741_824
export type UsageGrouping = 'none' | 'hourly' | 'daily'
export interface UsagePeriod { from: string; to: string }

export function formatBytes(value: number) {
  if (value < BYTES_PER_GB) return `${(value / (1024 * 1024)).toFixed(0)} MB`
  return `${(value / BYTES_PER_GB).toFixed(2)} GB`
}

export function filterRecordsByPeriod(records: UsageRecord[], period: UsagePeriod, timeZone?: string) {
  const from = period.from ? parseTimeZoneDateTime(period.from, timeZone) : Number.NEGATIVE_INFINITY
  // A period is in whole minutes, and the last one is part of it.
  const end = period.to ? parseTimeZoneDateTime(period.to, timeZone) + 60_000 : Number.POSITIVE_INFINITY
  return records.filter((record) => {
    const timestamp = Date.parse(record.date)
    return timestamp >= from && timestamp < end
  })
}

export function buildUsageData(records: UsageRecord[], grouping: UsageGrouping, timeZone?: string) {
  if (records.length === 0) return []

  const sortedRecords = [...records].sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
  const points = new Map<string, Record<string, string | number>>()

  const dayFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })

  const hourFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  })

  const noneFmt = new Intl.DateTimeFormat(undefined, {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  })

  for (const record of sortedRecords) {
    const recordDate = new Date(record.date)
    const timestamp = recordDate.getTime()
    let bucket: string
    let label: string

    if (grouping === 'daily') {
      bucket = dayFmt.format(recordDate)
      label = bucket
    } else if (grouping === 'hourly') {
      bucket = hourFmt.format(recordDate)
      label = bucket.replace(',', '') + ':00'
    } else {
      bucket = String(timestamp)
      label = noneFmt.format(recordDate)
    }

    const point = points.get(bucket) ?? {
      timestamp,
      label,
      all: 0,
    }
    point.all = Number(point.all) + record.total
    point[record.user_id] = Number(point[record.user_id] ?? 0) + record.total
    points.set(bucket, point)
  }

  return [...points.values()]
}

export function buildWeeklyData(records: UsageRecord[], anchor: number, timeZone?: string) {
  if (!anchor || records.length === 0) return []
  const rangeStart = anchor - 30 * 86_400_000

  const dayFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const weekdayFmt = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'short' })

  const dayTotals = new Map<string, number>()
  for (const record of records) {
    const timestamp = Date.parse(record.date)
    if (timestamp < rangeStart || timestamp > anchor) continue
    const key = dayFmt.format(new Date(record.date))
    dayTotals.set(key, (dayTotals.get(key) ?? 0) + record.total)
  }
  if (dayTotals.size === 0) return []

  const anchorDayKey = dayFmt.format(new Date(anchor))
  const [y, m, d] = anchorDayKey.split('-').map(Number)
  const anchorCalTime = Date.UTC(y, m - 1, d)
  const dayOfWeek = new Date(anchorCalTime).getUTCDay()
  const monOffset = (dayOfWeek + 6) % 7
  const currentWeekMondayCal = anchorCalTime - monOffset * 86_400_000
  const rangeStartDayKey = dayFmt.format(new Date(rangeStart))
  const [startY, startM, startD] = rangeStartDayKey.split('-').map(Number)
  const rangeStartCalTime = Date.UTC(startY, startM - 1, startD)
  const rangeStartDayOfWeek = new Date(rangeStartCalTime).getUTCDay()
  const rangeStartMondayCal = rangeStartCalTime - ((rangeStartDayOfWeek + 6) % 7) * 86_400_000
  const weekCount = Math.floor((currentWeekMondayCal - rangeStartMondayCal) / (7 * 86_400_000)) + 1

  return Array.from({ length: 7 }, (_, dayIndex) => {
    const dayCal = currentWeekMondayCal + dayIndex * 86_400_000
    const point: Record<string, string | number> = {
      label: weekdayFmt.format(new Date(dayCal)),
    }
    for (let weekIndex = 0; weekIndex < weekCount; weekIndex += 1) {
      const targetDayCal = currentWeekMondayCal - weekIndex * 7 * 86_400_000 + dayIndex * 86_400_000
      const targetDayKey = new Date(targetDayCal).toISOString().slice(0, 10)
      point[`week${weekIndex}`] = dayTotals.get(targetDayKey) ?? 0
    }
    return point
  })
}