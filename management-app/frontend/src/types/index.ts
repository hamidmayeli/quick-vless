export interface User {
  id: string
  name: string
  secret?: string
  quota: number | null
  expiry: string | null
  single_connection: boolean
  enabled: boolean
  created_by?: string | null
  tags: string[]
}

export type AdminRole = 'super_admin' | 'admin'

export interface Session {
  username: string
  role: AdminRole
}

export interface Admin {
  username: string
  role: AdminRole
  status: 'pending' | 'active'
  user_count: number
}

export interface XrayInbound {
  tag: string
  network: string
  security: string
  port: string | null
  flow: string
}

export interface XrayProfile {
  name: string
  active: boolean
  valid: boolean
  errors: string[]
  inbounds: XrayInbound[]
}

export interface XrayProfilesState {
  mode: 'profiles' | 'legacy'
  active: string | null
  /** Whether Xray runs the generated config; null when the server can't tell. */
  applied: boolean | null
  last_error: string | null
  profiles: XrayProfile[]
}

export interface AuthTokens {
  access_token: string
}

export interface UsageRecord {
  user_id: string
  date: string
  uplink: number
  downlink: number
  total: number
}

export interface UserUsageSummary {
  userId: string
  name: string
  totalBytes: number
  totalGb: number
  quotaGb: number | null
  records: UsageRecord[]
}

export interface ConfigResponse {
  id: string
  url: string
}

/** Host resources at one moment. CPU and network cover the `seconds` before it. */
export interface SystemSample {
  time: number
  seconds: number
  cpu_percent: number | null
  memory_used: number
  memory_total: number
  disk_used: number | null
  disk_total: number | null
  received_bytes: number | null
  sent_bytes: number | null
}

/** One chart point. Values are null where nothing was sampled. Network is in bytes per second. */
export interface SystemPoint {
  time: number
  cpu_avg: number | null
  cpu_max: number | null
  memory_avg: number | null
  memory_max: number | null
  disk_used: number | null
  received_avg: number | null
  received_max: number | null
  sent_avg: number | null
  sent_max: number | null
}

/** `expires_at` is null when the certificate could not be read. */
export interface SystemCertificate { expires_at: string | null }

export interface SystemInfo {
  range: string
  bucket_seconds: number
  ranges: string[]
  current: SystemSample | null
  host: { uptime_seconds: number; cores: number; load: number } | null
  xray: { running: boolean; profile: string | null; certificate: SystemCertificate | null }
  network_available: boolean
  received_total: number
  sent_total: number
  points: SystemPoint[]
}
