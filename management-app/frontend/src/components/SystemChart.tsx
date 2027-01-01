import type { ReactNode } from 'react'
import { ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts'
import type { SystemPoint } from '@/types'
import { AXIS_TICK, TOOLTIP_PROPS } from './usageData'
import ui from '@/styles/ui.module.css'
import styles from '../pages/SystemPage.module.css'

export interface SystemSeries {
  key: Exclude<keyof SystemPoint, 'time'>
  name: string
  color: string
  /** Peaks are a thin dashed line in the color of the average they belong to. */
  peak?: boolean
  filled?: boolean
}

interface SystemChartProps {
  id: string
  title: string
  subtitle: string
  points: SystemPoint[]
  series: SystemSeries[]
  max?: number
  format: (value: number) => string
  formatAxis?: (value: number) => string
  formatTime: (time: number) => string
  formatTooltipTime: (time: number) => string
  emptyText?: ReactNode
  children?: ReactNode
}

export function SystemChart({ id, title, subtitle, points, series, max, format, formatAxis = format, formatTime, formatTooltipTime, emptyText = 'No readings in this period', children }: SystemChartProps) {
  const hasData = points.some((point) => series.some(({ key }) => point[key] !== null))

  // A reading with gaps on both sides has no line to draw, so it gets a dot.
  function dotFor({ key, color }: SystemSeries) {
    return function IsolatedDot({ cx, cy, index }: { cx?: number; cy?: number; index?: number }) {
      const i = index ?? -1
      const isolated = points[i]?.[key] != null && points[i - 1]?.[key] == null && points[i + 1]?.[key] == null
      return isolated && cx != null && cy != null
        ? <circle key={`${key}-${i}`} cx={cx} cy={cy} r={2.5} fill={color} />
        : <g key={`${key}-${i}`} />
    }
  }

  return (
    <section id={id} tabIndex={-1} className={`${ui.card} ${styles.chartCard} ${styles.section}`} aria-label={title}>
      <div className={ui.cardHeader}>
        <div>
          <h3 className={ui.cardTitle}>{title}</h3>
          <p className={ui.cardSubtitle}>{subtitle}</p>
        </div>
      </div>
      {!hasData ? <p className={styles.empty}>{emptyText}</p> : (
        <ResponsiveContainer width="100%" height={220}>
          <ComposedChart data={points} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 4" stroke="var(--border)" vertical={false} />
            <XAxis dataKey="time" tickFormatter={formatTime} tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: 'var(--border)' }} minTickGap={32} />
            <YAxis domain={[0, max ?? 'auto']} ticks={max ? [0, max / 4, max / 2, (3 * max) / 4, max] : undefined} tick={AXIS_TICK} tickFormatter={formatAxis} width={68} tickLine={false} axisLine={false} />
            <Tooltip
              {...TOOLTIP_PROPS}
              cursor={{ stroke: 'var(--border-strong)' }}
              labelFormatter={(time) => formatTooltipTime(Number(time))}
              formatter={(value, name) => [format(Number(value)), name]}
            />
            {series.length > 1 && <Legend verticalAlign="top" align="right" height={32} iconType="plainline" itemSorter={null} formatter={(name) => <span className={styles.legendText}>{name}</span>} wrapperStyle={{ fontSize: 12 }} />}
            {series.map((item) => item.filled
              ? <Area key={item.key} type="linear" dataKey={item.key} name={item.name} stroke={item.color} strokeWidth={2} fill={item.color} fillOpacity={0.12} dot={dotFor(item)} isAnimationActive={false} />
              : <Line key={item.key} type="linear" dataKey={item.key} name={item.name} stroke={item.color} strokeWidth={item.peak ? 1.25 : 2} strokeDasharray={item.peak ? '4 3' : undefined} dot={dotFor(item)} isAnimationActive={false} />)}
          </ComposedChart>
        </ResponsiveContainer>
      )}
      {children}
    </section>
  )
}
