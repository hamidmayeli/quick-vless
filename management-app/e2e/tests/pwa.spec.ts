import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, type Page } from '@playwright/test'

const APP_URL = process.env.BASE_URL ?? 'http://localhost:8080'

// Playwright can't intercept service worker updates, so a proxy in front of the app plays the deployments.
let proxy: Server
let url: string
let version: string

/** Makes the server offer a new service worker, as after a deployment. */
function deploy(newVersion: string) {
  version = newVersion
}

test.beforeEach(async () => {
  version = 'v1'
  proxy = createServer(async (request, response) => {
    try {
      const upstream = await fetch(APP_URL + request.url)
      const body = Buffer.from(await upstream.arrayBuffer())
      response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('Content-Type') ?? 'text/plain' })
      response.end(request.url === '/sw.js' ? `${body.toString()}\n// ${version}` : body)
    } catch {
      response.writeHead(502).end()
    }
  })
  await new Promise<void>((resolve) => { proxy.listen(0, 'localhost', resolve) })
  url = `http://localhost:${(proxy.address() as AddressInfo).port}/login`
})

test.afterEach(() => {
  proxy.closeAllConnections()
  proxy.close()
})

/** Opens the app for the first time. The service worker is installed but doesn't control the page yet. */
async function firstVisit(page: Page) {
  await page.goto(url)
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  // Registration has to finish in the page too, before it can see an update.
  await page.waitForLoadState('networkidle')
}

const isControlled = (page: Page) => page.evaluate(() => navigator.serviceWorker.controller !== null)
const focus = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })

test.describe('Update notification', () => {
  test('appears for a new version, and Refresh installs it', async ({ page }) => {
    await firstVisit(page)
    await page.reload()
    expect(await isControlled(page)).toBe(true)
    await page.waitForLoadState('networkidle')
    await expect(page.getByText('Update available')).toHaveCount(0)

    deploy('v2')
    await focus(page)
    await expect(page.getByText('Update available')).toBeVisible()

    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Refresh' }).click()])
    await page.waitForLoadState('networkidle')
    await expect(page.getByText('Update available')).toHaveCount(0)
  })

  test('appears again for the next version after it was dismissed', async ({ page }) => {
    await firstVisit(page)
    await page.reload()
    await page.waitForLoadState('networkidle')

    for (const next of ['v2', 'v3', 'v4']) {
      deploy(next)
      await focus(page)
      await expect(page.getByText('Update available')).toBeVisible()
      await page.getByRole('button', { name: 'Dismiss notification' }).click()
      await expect(page.getByText('Update available')).toHaveCount(0)
    }
  })

  test('works on a first visit', async ({ page }) => {
    await firstVisit(page)
    expect(await isControlled(page)).toBe(false)
    await expect(page.getByText('Update available')).toHaveCount(0)

    deploy('v2')
    await focus(page)
    await expect(page.getByText('Update available')).toBeVisible()
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Refresh' }).click()])
  })

  test('works after a hard reload', async ({ page, context }) => {
    await firstVisit(page)
    await page.reload()
    const devtools = await context.newCDPSession(page)
    await Promise.all([page.waitForEvent('load'), devtools.send('Page.reload', { ignoreCache: true })])
    expect(await isControlled(page)).toBe(false)
    await page.waitForLoadState('networkidle')
    await expect(page.getByText('Update available')).toHaveCount(0)

    deploy('v2')
    await focus(page)
    await expect(page.getByText('Update available')).toBeVisible()
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Refresh' }).click()])
  })

  test('Refresh in one tab also reloads the others', async ({ page, context }) => {
    await firstVisit(page)
    await page.reload()
    const other = await context.newPage()
    await other.goto(url)
    await other.waitForLoadState('networkidle')
    await page.waitForLoadState('networkidle')

    deploy('v2')
    await focus(page)
    await expect(page.getByText('Update available')).toBeVisible()
    await expect(other.getByText('Update available')).toBeVisible()
    await Promise.all([
      page.waitForEvent('load'),
      other.waitForEvent('load'),
      page.getByRole('button', { name: 'Refresh' }).click(),
    ])
  })

  test('does not appear when a hard reload already loaded the new version', async ({ page, context }) => {
    await firstVisit(page)
    await page.reload()
    await page.waitForLoadState('networkidle')
    deploy('v2')
    const devtools = await context.newCDPSession(page)
    await Promise.all([page.waitForEvent('load'), devtools.send('Page.reload', { ignoreCache: true })])

    await page.waitForTimeout(1500)
    await expect(page.getByText('Update available')).toHaveCount(0)
  })

  test('stays usable next to an error message', async ({ page }) => {
    await firstVisit(page)
    // The proxy only plays deployments, so the API is faked here.
    const user = { id: '1', name: 'alice', quota: null, expiry: null, single_connection: false, enabled: false, created_by: 'admin', tags: [] }
    await page.route('**/api/v1/**', (route) => {
      if (route.request().method() !== 'GET') return route.fulfill({ status: 500 })
      const { pathname } = new URL(route.request().url())
      return route.fulfill({ json: pathname.endsWith('/users') ? [user] : pathname.endsWith('/usage') ? [] : { domain_override: null } })
    })
    await page.evaluate(() => {
      const claims = { name: 'admin', role: 'super_admin', exp: Math.floor(Date.now() / 1000) + 3600 }
      localStorage.setItem('access_token', `x.${btoa(JSON.stringify(claims))}.x`)
    })
    await page.goto(url.replace('/login', '/users'))
    await page.waitForLoadState('networkidle')

    deploy('v2')
    await focus(page)
    await expect(page.getByText('Update available')).toBeVisible()
    await page.getByRole('button', { name: 'Enable' }).click()
    await expect(page.getByText('Could not enable alice. Try again.')).toBeVisible()

    // Fails when something covers the button.
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Refresh' }).click({ timeout: 3_000 })])
  })
})
