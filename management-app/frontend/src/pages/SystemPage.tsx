import { useState } from 'react'
import { Icon, type IconName } from '@/components/Icon'
import { SectionNav } from '@/components/SectionNav'
import { SystemChart } from '@/components/SystemChart'
import { BYTES_PER_GB, formatBytes } from '@/components/usageData'
import { useSystem } from '@/hooks/useSystem'
import { getTimeZone, useTimeZone } from '@/settings/timezone'
import type { SystemCertificate } from '@/types'
import ui from '@/styles/ui.module.css'
import styles from './SystemPage.module.css'

const SECTIONS = {
  overview: { id: 'system-overview', label: 'Overview' },
  cpu: { id: 'system-cpu', label: 'CPU' },
  memory: { id: 'system-memory', label: 'Memory' },
  disk: { id: 'system-disk', label: 'Disk' },
  network: { id: 'system-network', label: 'Network' },
}
const SECTION_LIST = Object.values(SECTIONS)

const DAY_MS = 86_400_000
/** From here on the meter turns red. */
const ALMOST_FULL = 90
/** Let's Encrypt certificates are renewed 30 days before they expire, so fewer than 14 means renewal is failing. */
const CERTIFICATE_WARNING_DAYS = 14

function formatPercent(value: number) {
  return `${Math.round(value)}%`
}

function formatSpeed(bytesPerSecond: number) {
  const mbps = (bytesPerSecond * 8) / 1_000_000
  if (mbps < 0.01) return '0 Mbps'
  return `${mbps.toFixed(mbps >= 10 ? 0 : mbps >= 1 ? 1 : 2)} Mbps`
}

function formatAxisGb(bytes: number) {
  const gb = bytes / BYTES_PER_GB
  return `${gb >= 10 || gb === 0 ? gb.toFixed(0) : gb.toFixed(1)} GB`
}

function formatUptime(seconds: number) {
  const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`
  if (seconds < 3_600) return plural(Math.floor(seconds / 60), 'minute')
  if (seconds < 172_800) return plural(Math.floor(seconds / 3_600), 'hour')
  return plural(Math.floor(seconds / 86_400), 'day')
}

function describeCertificate({ expires_at }: SystemCertificate, now: number) {
  if (!expires_at) return { text: 'Could not be read', tone: ui.toneWarning }
  const days = Math.floor((Date.parse(expires_at) - now) / DAY_MS)
  if (days < 0) return { text: 'Expired', tone: ui.toneDanger }
  return {
    text: days === 0 ? 'Expires today' : `Expires in ${days} ${days === 1 ? 'day' : 'days'}`,
    tone: days < CERTIFICATE_WARNING_DAYS ? ui.toneWarning : '',
  }
}

const ENABLE_NETWORK = <>Run the installer with <code className={styles.command}>--upgrade</code> to enable this</>

function MeterTile({ label, icon, value, percent, meta }: { label: string; icon: IconName; value: string; percent: number; meta: string }) {
  const full = percent >= ALMOST_FULL
  return (
    <div className={ui.stat} role="group" aria-label={label}>
      <span className={ui.statLabel}><Icon name={icon} size={15} />{label}</span>
      <span className={ui.statValue}>{value}</span>
      <div className={styles.meter} aria-hidden="true">
        <div className={`${styles.meterFill} ${full ? styles.meterFull : ''}`} style={{ width: `${Math.min(percent, 100)}%` }} />
      </div>
      <span className={ui.statMeta}>{full ? 'Almost full · ' : ''}{meta}</span>
    </div>
  )
}

export function SystemPage() {
  const [range, setRange] = useState('1h')
  const { info, error } = useSystem(range)
  const [timeZoneSetting] = useTimeZone()
  const timeZone = getTimeZone(timeZoneSetting)

  const errorMessage = error && (
    <p className={ui.alertError} role="alert">
      <Icon name="alertCircle" size={16} />
      <span className={ui.alertBody}>Could not load system information: {error}</span>
    </p>
  )
  if (!info) {
    return errorMessage || <p className={ui.state} role="status"><span className={ui.spinner} />Loading system information…</p>
  }

  const { current, host, xray, points } = info
  const spansDays = /d$/.test(info.range)
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' })
  const dayAndTime = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const exact = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const chartProps = {
    points,
    formatTime: (value: number) => (spansDays ? dayAndTime : time).format(value * 1000),
    formatTooltipTime: (value: number) => exact.format(value * 1000),
  }
  // With one sample per point, the peak is the same as the average.
  const hasPeaks = points.length > 1 && info.bucket_seconds > 15
  const withPeaks = hasPeaks ? 'Average and peak' : 'Every reading'
  const now = (points.at(-1)?.time ?? 0) * 1000
  const certificate = xray.certificate && describeCertificate(xray.certificate, now)
  const speed = current && current.seconds > 0 && current.received_bytes !== null && current.sent_bytes !== null
    ? { received: current.received_bytes / current.seconds, sent: current.sent_bytes / current.seconds }
    : null

  const hasNetworkHistory = points.some((point) => point.received_avg !== null)

  return (
    <div className={ui.page}>
      {/* First, so keyboard users reach it before the charts it skips. */}
      <SectionNav items={SECTION_LIST} />
      <div id={SECTIONS.overview.id} role="region" aria-label={SECTIONS.overview.label} tabIndex={-1} className={`${ui.pageHeader} ${styles.section}`}>
        <div>
          <h2 className={ui.pageTitle}>System</h2>
          <p className={ui.pageSubtitle}>{current ? `Last reading at ${exact.format(current.time * 1000)}` : 'Waiting for the first reading'}</p>
        </div>
      </div>

      {errorMessage}

      <div className={ui.stats}>
        {current && (
          <>
            {current.cpu_percent !== null && (
              <MeterTile label="CPU" icon="activity" value={formatPercent(current.cpu_percent)} percent={current.cpu_percent}
                meta={host ? `${host.cores} ${host.cores === 1 ? 'core' : 'cores'}` : 'of all cores'} />
            )}
            <MeterTile label="Memory" icon="layers" value={formatBytes(current.memory_used)}
              percent={(100 * current.memory_used) / current.memory_total} meta={`of ${formatBytes(current.memory_total)}`} />
            {current.disk_used !== null && current.disk_total !== null && (
              <MeterTile label="Disk" icon="archive" value={formatBytes(current.disk_used)}
                percent={(100 * current.disk_used) / current.disk_total} meta={`of ${formatBytes(current.disk_total)}`} />
            )}
          </>
        )}
        <div className={ui.stat} role="group" aria-label="Network">
          <span className={ui.statLabel}><Icon name="globe" size={15} />Network</span>
          {speed ? (
            <>
              <span className={`${ui.statValue} ${styles.rates}`}><span>↓ {formatSpeed(speed.received)}</span><span>↑ {formatSpeed(speed.sent)}</span></span>
              <span className={ui.statMeta}>into and out of the server</span>
            </>
          ) : (
            <>
              <span className={ui.statValue}>—</span>
              <span className={ui.statMeta}>
                {info.network_available ? 'No reading yet' : ENABLE_NETWORK}
              </span>
            </>
          )}
        </div>
      </div>

      <section className={ui.card} aria-label="Status">
        <dl className={styles.details}>
          {host && <div><dt>Server running for</dt><dd>{formatUptime(host.uptime_seconds)}</dd></div>}
          {host && <div><dt>Load (1 minute)</dt><dd>{host.load.toFixed(2)}</dd></div>}
          <div>
            <dt>Xray</dt>
            <dd><span className={xray.running ? ui.toneSuccess : ui.toneDanger}>{xray.running ? 'Running' : 'Not responding'}</span></dd>
          </div>
          {xray.profile && <div><dt>Active profile</dt><dd>{xray.profile}</dd></div>}
          {certificate && <div><dt>Certificate</dt><dd><span className={certificate.tone}>{certificate.text}</span></dd></div>}
        </dl>
      </section>

      <div className={`${ui.segmented} ${styles.ranges}`} role="group" aria-label="Period">
        {info.ranges.map((name) => (
          <button
            key={name}
            type="button"
            className={`${ui.segment} ${range === name ? ui.segmentActive : ''}`}
            aria-pressed={range === name}
            onClick={() => setRange(name)}
          >
            {name}
          </button>
        ))}
      </div>

      <div className={styles.chartGrid}>
        <SystemChart {...chartProps} id={SECTIONS.cpu.id} title="CPU usage" subtitle={`${withPeaks}, of all cores`} max={100} format={formatPercent} series={[
          { key: 'cpu_avg', name: 'Average', color: 'var(--series-1)', filled: true },
          ...(hasPeaks ? [{ key: 'cpu_max', name: 'Peak', color: 'var(--series-1)', peak: true } as const] : []),
        ]} />
        <SystemChart {...chartProps} id={SECTIONS.memory.id} title="Memory usage" subtitle={`${withPeaks}, without reclaimable cache`} max={current?.memory_total} format={formatBytes} formatAxis={formatAxisGb} series={[
          { key: 'memory_avg', name: 'Average', color: 'var(--series-1)', filled: true },
          ...(hasPeaks ? [{ key: 'memory_max', name: 'Peak', color: 'var(--series-1)', peak: true } as const] : []),
        ]} />
        <SystemChart {...chartProps} id={SECTIONS.disk.id} title="Disk usage" subtitle="The disk easy-xray is installed on" max={current?.disk_total ?? undefined} format={formatBytes} formatAxis={formatAxisGb} series={[
          { key: 'disk_used', name: 'Used', color: 'var(--series-1)', filled: true },
        ]} />
        <SystemChart
          {...chartProps}
          id={SECTIONS.network.id}
          title="Network speed"
          subtitle={hasNetworkHistory
            ? `Total: ↓ ${formatBytes(info.received_total)} · ↑ ${formatBytes(info.sent_total)}`
            : 'Download and upload'}
          emptyText={info.network_available ? undefined : ENABLE_NETWORK}
          format={formatSpeed}
          series={[
            { key: 'received_avg', name: 'Download', color: 'var(--series-1)' },
            ...(hasPeaks ? [{ key: 'received_max', name: 'Download peak', color: 'var(--series-1)', peak: true } as const] : []),
            { key: 'sent_avg', name: 'Upload', color: 'var(--series-2)' },
            ...(hasPeaks ? [{ key: 'sent_max', name: 'Upload peak', color: 'var(--series-2)', peak: true } as const] : []),
          ]}
        >
          {hasNetworkHistory && (
            <p className={styles.note}>
              VPN traffic passes through the server twice: in from one side and out to the other. Download and upload
              are therefore similar, and together about double the Usage page.
            </p>
          )}
        </SystemChart>
      </div>
    </div>
  )
}
