function createMockToken(username = 'admin') {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(
    JSON.stringify({
      name: username,
      sub: username,
      // Like the real backend's first login, "admin" is the super admin.
      role: username === 'admin' ? 'super_admin' : 'admin',
      exp: Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60,
      iat: Math.floor(Date.now() / 1000),
    })
  ).toString('base64url')
  const signature = 'mock-signature'

  return `${header}.${payload}.${signature}`
}

function usernameFromRequest(req) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '')
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).name
  } catch {
    return undefined
  }
}

// Xray profiles, kept in memory. Switching only flips the active flag; nothing restarts.
const xrayProfiles = {
  mode: 'profiles',
  active: 'vless-reality',
  applied: true,
  last_error: null,
  profiles: [
    {
      name: 'my-profile',
      valid: false,
      errors: ['client-config.template still contains YOUR_CF_DOMAIN: run install.sh with --cf-domain.'],
      inbounds: [{ tag: 'my-in', network: 'grpc', security: 'tls', port: '443', flow: '' }],
    },
    {
      name: 'vless-cf-ws',
      valid: true,
      errors: [],
      inbounds: [{ tag: 'vless-cf', network: 'ws', security: 'tls', port: '443', flow: '' }],
    },
    {
      name: 'vless-cf-xhttp',
      valid: true,
      errors: [],
      inbounds: [{ tag: 'vless-xhttp', network: 'xhttp', security: 'tls', port: '443', flow: 'xtls-rprx-vision' }],
    },
    {
      name: 'vless-reality',
      valid: true,
      errors: [],
      inbounds: [{ tag: 'vless-in', network: 'tcp', security: 'reality', port: '443', flow: 'xtls-rprx-vision' }],
    },
  ],
}

let domainOverride = null

function xrayProfilesState() {
  return {
    ...xrayProfiles,
    profiles: xrayProfiles.profiles.map((p) => ({ ...p, active: p.name === xrayProfiles.active })),
  }
}

function activateXrayProfile(res, name) {
  const profile = xrayProfiles.profiles.find((p) => p.name === name)
  if (!profile) return res.status(404).end()
  if (!profile.valid) return res.status(400).json({ errors: profile.errors })
  xrayProfiles.active = name
  return res.json({ active: name })
}

// Made-up system information: a daily rhythm with some noise, and half an hour when the app was down.
const SYSTEM_RANGES = { '15m': [900, 15], '1h': [3600, 60], '6h': [21600, 300], '12h': [43200, 600], '1d': [86400, 900], '3d': [259200, 3600], '7d': [604800, 7200] }

function systemInfo(range) {
  const [seconds, bucket] = SYSTEM_RANGES[range]
  const now = Math.floor(Date.now() / 1000)
  const GB = 1024 ** 3
  const noise = (t, seed) => Math.abs(Math.sin(t * 12.9898 + seed) * 43758.5453) % 1
  const at = (time) => {
    const busy = 0.5 + 0.5 * Math.sin((time / 86400) * 2 * Math.PI)
    const cpu = 8 + 30 * busy + 8 * noise(time, 1)
    const memory = Math.round((0.9 + 0.4 * busy + 0.05 * noise(time, 2)) * GB)
    const received = (1 + 5 * busy + noise(time, 3)) * 1e6
    return {
      time,
      cpu_avg: cpu,
      cpu_max: Math.min(100, cpu * (1.3 + noise(time, 4))),
      memory_avg: memory,
      memory_max: Math.round(memory * 1.06),
      disk_used: Math.round((8 + (time % 604800) / 604800) * GB),
      received_avg: received,
      received_max: received * (1.4 + noise(time, 5)),
      sent_avg: received * 1.03,
      sent_max: received * (1.45 + noise(time, 6)),
    }
  }
  const last = now - (now % bucket)
  const points = Array.from({ length: seconds / bucket }, (_, i) => at(last - seconds + (i + 1) * bucket)).map((p) =>
    now - p.time > 9000 && now - p.time < 10800
      ? Object.fromEntries(Object.keys(p).map((key) => [key, key === 'time' ? p.time : null]))
      : p)
  const current = at(now - (now % 15))
  const total = points.reduce((sum, p) => sum + (p.received_avg ?? 0) * bucket, 0)
  return {
    range,
    bucket_seconds: bucket,
    ranges: Object.keys(SYSTEM_RANGES),
    current: {
      time: current.time, seconds: 15, cpu_percent: current.cpu_avg,
      memory_used: current.memory_avg, memory_total: 2 * GB, disk_used: current.disk_used, disk_total: 25 * GB,
      received_bytes: Math.round(current.received_avg * 15), sent_bytes: Math.round(current.sent_avg * 15),
    },
    host: { uptime_seconds: 41 * 86400, cores: 2, load: 0.31 },
    xray: {
      running: true,
      profile: xrayProfiles.active,
      certificate: xrayProfiles.active === 'vless-reality' ? null : { expires_at: new Date(Date.now() + 62.5 * 86400000).toISOString() },
    },
    network_available: true,
    received_total: Math.round(total),
    sent_total: Math.round(total * 1.03),
    points,
  }
}

// Note: the mock does not scope users or usage per admin — every admin sees all mock data.
module.exports = function (req, res, next) {
  if (req.url === '/v1/settings' && req.method === 'GET') {
    return res.json({ domain_override: domainOverride })
  }
  if (req.url === '/v1/settings' && req.method === 'PUT') {
    const requestedDomain = String(req.body?.domain_override || '').trim()
    if (requestedDomain) {
      let parsed
      try {
        parsed = new URL(`https://${requestedDomain}`)
      } catch {
        return res.status(400).json({ error: 'Enter a hostname, optionally with a port, without a scheme or path.' })
      }
      if (!parsed.hostname || parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) {
        return res.status(400).json({ error: 'Enter a hostname, optionally with a port, without a scheme or path.' })
      }
      domainOverride = parsed.host
    } else {
      domainOverride = null
    }
    return res.json({ domain_override: domainOverride })
  }
  // Backups: the export is an empty zip and an import changes nothing.
  if (req.url === '/v1/backup' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', 'attachment; filename=easy-xray-backup-mock.zip')
    return res.end(Buffer.concat([Buffer.from('PK\x05\x06', 'latin1'), Buffer.alloc(18)]))
  }
  if (req.url === '/v1/backup' && req.method === 'POST') {
    return res.json({ users: 0, admins: 1, usage_files: 0, warning: null })
  }
  if (req.method === 'GET' && req.url.startsWith('/v1/system')) {
    const range = new URL(req.url, 'http://mock').searchParams.get('range') || '1h'
    if (!SYSTEM_RANGES[range]) return res.status(400).json({ error: 'Unknown range.' })
    return res.json(systemInfo(range))
  }
  if (req.method === 'GET' && req.url === '/v1/xray/profiles') {
    return res.json(xrayProfilesState())
  }
  if (req.method === 'PUT' && req.url === '/v1/xray/active-profile') {
    return activateXrayProfile(res, req.body?.name)
  }
  if (req.method === 'POST' && req.url === '/v1/xray/active-profile/reapply') {
    return activateXrayProfile(res, xrayProfiles.active)
  }
  if (req.method === 'POST' && req.url === '/v1/auth/login') {
    const username = req.body?.username || 'admin'
    return res.json({
      access_token: createMockToken(username),
    })
  }
  if (req.method === 'POST' && req.url === '/v1/auth/refresh') {
    const username = req.body?.username || 'admin'
    return res.json({
      access_token: createMockToken(username),
    })
  }
  if (req.method === 'POST' && req.url === '/v1/admins') {
    // The faker keys records by "id"; use the username so DELETE /admins/:username works.
    // A duplicate username makes the faker answer 400 rather than the backend's 409.
    const username = String(req.body?.username || '').trim()
    req.body = { id: username, username, role: 'admin', status: 'pending', user_count: 0 }
  }
  if (req.method === 'POST' && req.url === '/v1/users') {
    req.body = { ...req.body, created_by: usernameFromRequest(req) || 'admin' }
  }
  next()
}
