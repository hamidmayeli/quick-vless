import type { Admin, AdminRole, AuthTokens, Session, SystemInfo, User, UsageRecord, XrayProfilesState } from '@/types'

const BASE = '/api/v1'

/** Error body some endpoints return: `{ error }` or `{ errors: [...] }`. */
export interface ApiErrorBody {
  error?: string
  errors?: string[]
}

export interface AppSettings {
  domain_override: string | null
}

export interface ImportSummary {
  users: number
  admins: number
  usage_files: number
  warning: string | null
}

export class ApiError extends Error {
  readonly status: number
  readonly body: ApiErrorBody | null

  constructor(status: number, statusText: string, body: ApiErrorBody | null = null) {
    super(`${status} ${statusText}`)
    this.status = status
    this.body = body
  }
}

function authHeaders(): HeadersInit {
  const token = localStorage.getItem('access_token')
  return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }
}

function accessTokenExpiresSoon(token: string): boolean {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number }
    return typeof payload.exp !== 'number' || payload.exp * 1000 - Date.now() < 30_000
  } catch {
    return true
  }
}

// The backend emits full claim-type URIs (e.g. ".../claims/name"); the mock API uses short names.
export function sessionFromAccessToken(token: string): Session | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>
    const claim = (name: string) => Object.entries(payload).find(([key]) => key === name || key.endsWith(`/${name}`))?.[1]
    const username = claim('name')
    if (typeof username !== 'string') return null
    const role: AdminRole = claim('role') === 'super_admin' ? 'super_admin' : 'admin'
    return { username, role }
  } catch {
    return null
  }
}

const REFRESH_TIMEOUT_MS = 10_000

/** The session can't be renewed anymore: the user has to sign in again. */
class SessionEndedError extends Error {}

let refreshPromise: Promise<void> | null = null
let refreshController: AbortController | null = null

/** For signing out. Otherwise a late answer could replace the refresh cookie of whoever signs in next. */
export function cancelSessionRenewal() {
  refreshController?.abort()
}

/** Any error but SessionEndedError is temporary: the session may still be fine, so the next request tries again. */
async function refreshAccessToken(): Promise<void> {
  const accessToken = localStorage.getItem('access_token')
  const username = accessToken ? sessionFromAccessToken(accessToken)?.username : null
  if (!username) throw new SessionEndedError('Unauthorized')

  const controller = refreshController = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), REFRESH_TIMEOUT_MS)
  let res: Response
  let tokens: AuthTokens | null
  try {
    res = await fetch(`${BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username }),
      signal: controller.signal,
    })
    tokens = res.ok ? await res.json() as AuthTokens : null
  } catch (e) {
    const timedOut = e instanceof DOMException && e.name === 'TimeoutError'
    throw new Error(`Could not renew your session: the server ${timedOut ? 'did not answer in time' : 'could not be reached'}.`, { cause: e })
  } finally {
    window.clearTimeout(timeout)
  }

  const current = localStorage.getItem('access_token')
  if (current !== accessToken) {
    // Signed out, signed in again, or renewed in another tab while waiting: this answer no longer matters.
    if (current && sessionFromAccessToken(current)?.username === username) return
    throw new Error('You signed out before this could finish.')
  }
  if (res.status === 401) throw new SessionEndedError('Unauthorized')
  if (!tokens) throw new Error(`Could not renew your session: the server had a problem (${res.status}).`)
  localStorage.setItem('access_token', tokens.access_token)
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  const token = localStorage.getItem('access_token')
  if (token && accessTokenExpiresSoon(token) && !path.startsWith('/auth/')) {
    refreshPromise ??= refreshAccessToken().finally(() => { refreshPromise = null })
    try {
      await refreshPromise
    } catch (e) {
      if (e instanceof SessionEndedError) {
        localStorage.removeItem('access_token')
        window.location.href = '/login'
      }
      throw e
    }
  }
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { ...authHeaders(), ...init?.headers } })
  if (res.status === 401) {
    if (localStorage.getItem('access_token')) {
      localStorage.removeItem('access_token')
      window.location.href = '/login'
    }
    throw new Error('Unauthorized')
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null) as ApiErrorBody | null
    throw new ApiError(res.status, res.statusText, body)
  }
  return res
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await send(path, init)
  if (res.status === 204) return undefined as T
  return res.json()
}

export const authApi = {
  login: (username: string, password: string): Promise<AuthTokens> =>
    request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  refresh: (username: string): Promise<AuthTokens> =>
    request('/auth/refresh', {
      method: 'POST',
      credentials: 'same-origin',
      body: JSON.stringify({ username }),
    }),
}

/** For a delete: what is already gone doesn't have to be deleted. */
function ignoreNotFound(e: unknown) {
  if (!(e instanceof ApiError && e.status === 404)) throw e
}

export const usersApi = {
  list: (): Promise<User[]> => request('/users'),

  create: (data: Omit<User, 'id'>): Promise<User> =>
    request('/users', { method: 'POST', body: JSON.stringify(data) }),

  update: (id: string, data: Partial<User>): Promise<User> =>
    request(`/users/${id}`, { method: 'PUT', body: JSON.stringify({ id, ...data }) }),

  remove: (id: string): Promise<void> => request<void>(`/users/${id}`, { method: 'DELETE' }).catch(ignoreNotFound),
}

export const adminsApi = {
  list: (): Promise<Admin[]> => request('/admins'),

  create: (username: string): Promise<Admin> =>
    request('/admins', { method: 'POST', body: JSON.stringify({ username }) }),

  remove: (username: string): Promise<void> =>
    request<void>(`/admins/${encodeURIComponent(username)}`, { method: 'DELETE' }).catch(ignoreNotFound),
}

export const xrayApi = {
  profiles: (): Promise<XrayProfilesState> => request('/xray/profiles'),

  activate: (name: string): Promise<{ active: string }> =>
    request('/xray/active-profile', { method: 'PUT', body: JSON.stringify({ name }) }),

  reapply: (): Promise<{ active: string }> =>
    request('/xray/active-profile/reapply', { method: 'POST' }),
}

let cachedSettings: AppSettings | null = null

export const settingsApi = {
  get: async (): Promise<AppSettings> => {
    const settings = await request<AppSettings>('/settings')
    cachedSettings = settings
    return settings
  },

  getCached: (): AppSettings | null => cachedSettings,

  update: async (domainOverride: string): Promise<AppSettings> => {
    const settings = await request<AppSettings>('/settings', { method: 'PUT', body: JSON.stringify({ domain_override: domainOverride }) })
    cachedSettings = settings
    return settings
  },
}

export const backupApi = {
  export: async (): Promise<{ blob: Blob; filename: string }> => {
    const res = await send('/backup')
    const filename = /filename="?([^";]+)"?/.exec(res.headers.get('Content-Disposition') ?? '')?.[1]
    return { blob: await res.blob(), filename: filename ?? 'easy-xray-backup.zip' }
  },

  import: (file: File): Promise<ImportSummary> =>
    request('/backup', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file }),
}

export const systemApi = {
  get: (range: string) => request<SystemInfo>(`/system?range=${encodeURIComponent(range)}`, { signal: AbortSignal.timeout(30_000) }),
}

export const usageApi = {
  list: (): Promise<UsageRecord[]> => request('/usage'),
}

export const configApi = {
  getByUser: async (userId: string): Promise<string> => {
    const res = await fetch(`${BASE}/config/${userId}`)
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
    const text = await res.text()
    try {
      const parsed = JSON.parse(text) as { url?: string }
      return parsed.url ?? text
    } catch {
      return text
    }
  },
}
