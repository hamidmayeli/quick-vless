import { registerSW } from 'virtual:pwa-register'

const CHECK_INTERVAL_MS = 5 * 60_000

let promptVisible = false
let newVersionInstalled = false
let registration: ServiceWorkerRegistration | null = null
const listeners = new Set<() => void>()

function setPromptVisible(visible: boolean) {
  promptVisible = visible
  listeners.forEach((listener) => listener())
}

export function subscribeToPwaUpdates(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function hasPwaUpdate() {
  return promptVisible
}

/** Hides the notification until the next new version. */
export function dismissPwaUpdate() {
  setPromptVisible(false)
}

export function checkForPwaUpdate() {
  void registration?.update().catch(() => undefined)
}

function publishUpdateAvailable() {
  newVersionInstalled = true
  setPromptVisible(true)
}

function announceWhenInstalled(worker: ServiceWorker) {
  if (worker.state === 'installed') return publishUpdateAvailable()
  worker.addEventListener('statechange', () => {
    if (worker.state === 'installed') publishUpdateAvailable()
  })
}

// The plugin's onNeedRefresh isn't used: it reports only the first updates of a page's lifetime,
// and none on a page without a controlling worker (after a hard reload).
async function watchForUpdates(current: ServiceWorkerRegistration) {
  let known: ServiceWorker | null = null
  if (navigator.serviceWorker.controller) {
    // The page came from the controlling worker's cache, so any other worker is newer.
    const newer = current.installing ?? current.waiting
    if (newer) announceWhenInstalled(newer)
    known = newer
  } else {
    // The page came straight from the server, so the worker the server offers now has the same version.
    await current.update().catch(() => undefined)
    known = current.installing ?? current.waiting ?? current.active
  }

  current.addEventListener('updatefound', () => {
    const worker = current.installing
    if (!worker || worker === known) return
    known = worker
    announceWhenInstalled(worker)
  })
  registration = current
  window.setInterval(checkForPwaUpdate, CHECK_INTERVAL_MS)
}

registerSW({
  immediate: true,
  onRegisteredSW: (_serviceWorkerUrl, current) => {
    if (!current) return
    void watchForUpdates(current)
    // Another tab installed the new version: this one can't keep running the old code.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (newVersionInstalled) window.location.reload()
    })
  },
})

export function applyPwaUpdate() {
  const waiting = registration?.waiting
  // Without a page to control, the new worker activates by itself. Only this page is still old.
  if (!waiting) return window.location.reload()
  waiting.addEventListener('statechange', () => {
    if (waiting.state === 'activated') window.location.reload()
  })
  waiting.postMessage({ type: 'SKIP_WAITING' })
}
