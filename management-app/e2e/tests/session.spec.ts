import { test, expect, type Page } from '@playwright/test'
import { SUPER_ADMIN, apiLogin, expiringToken } from './helpers'

const REFRESH = '**/api/v1/auth/refresh'

/** Opens `path` with an access token that has to be renewed first. */
async function openWithExpiringToken(page: Page, path: string): Promise<string> {
  const token = expiringToken(await apiLogin(page.request, SUPER_ADMIN))
  await page.goto('/login')
  await page.evaluate((at) => localStorage.setItem('access_token', at), token)
  await page.goto(path)
  return token
}

const storedToken = (page: Page) => page.evaluate(() => localStorage.getItem('access_token'))

/** What the app does when the user comes back to it: load again. */
const comeBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))

async function expectRecovery(page: Page, expired: string) {
  await comeBack(page)
  await expect(page.getByRole('group', { name: 'Memory' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page).toHaveURL('/system')
  expect(await storedToken(page)).not.toBe(expired)
}

test.describe('Session renewal', () => {
  test('gives up when the server does not answer, and the next request tries again', async ({ page }) => {
    await page.route(REFRESH, () => { /* never answered */ })
    const token = await openWithExpiringToken(page, '/system')

    await expect(page.getByRole('alert')).toContainText('Could not renew your session: the server did not answer in time.', { timeout: 14_000 })
    await expect(page).toHaveURL('/system')
    expect(await storedToken(page)).toBe(token)

    await page.unroute(REFRESH)
    await expectRecovery(page, token)
  })

  test('a network error keeps the user signed in, and the next request tries again', async ({ page }) => {
    await page.route(REFRESH, (route) => route.abort('connectionfailed'))
    const token = await openWithExpiringToken(page, '/system')

    await expect(page.getByRole('alert')).toContainText('Could not renew your session: the server could not be reached.')
    await expect(page).toHaveURL('/system')
    expect(await storedToken(page)).toBe(token)

    await page.unroute(REFRESH)
    await expectRecovery(page, token)
  })

  test('a server error keeps the user signed in, and the next request tries again', async ({ page }) => {
    await page.route(REFRESH, (route) => route.fulfill({ status: 503, body: 'Service Unavailable' }))
    const token = await openWithExpiringToken(page, '/system')

    await expect(page.getByRole('alert')).toContainText('Could not renew your session: the server had a problem (503).')
    await expect(page).toHaveURL('/system')
    expect(await storedToken(page)).toBe(token)

    await page.unroute(REFRESH)
    await expectRecovery(page, token)
  })

  test('recovers when the server renewed the session but its answer got lost', async ({ page, context }) => {
    let lost = 0
    await page.route(REFRESH, async (route) => {
      const before = await context.cookies()
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      // route.fetch() stores the new cookie, which a browser that never got the answer doesn't have.
      await context.addCookies(before)
      lost++
      await route.abort('connectionreset')
    }, { times: 1 })
    const token = await openWithExpiringToken(page, '/system')

    await expect(page.getByRole('alert')).toContainText('Could not renew your session')
    expect(lost).toBe(1)
    await expectRecovery(page, token)
  })

  test('a rejected renewal signs the user out', async ({ page, context }) => {
    await page.route(REFRESH, async (route) => {
      await context.clearCookies()
      await route.continue({ headers: { ...route.request().headers(), cookie: '' } })
    })
    const answer = page.waitForResponse(REFRESH)
    await openWithExpiringToken(page, '/system')

    expect((await answer).status()).toBe(401)
    await expect(page).toHaveURL('/login')
    expect(await storedToken(page)).toBeNull()
  })

  test('an unreadable session signs the user out without asking the server', async ({ page }) => {
    let renewals = 0
    await page.route(REFRESH, (route) => { renewals++; return route.continue() })
    await page.goto('/login')
    await page.evaluate(() => localStorage.setItem('access_token', 'damaged'))
    await page.goto('/users')

    await expect(page).toHaveURL('/login')
    expect(await storedToken(page)).toBeNull()
    expect(renewals).toBe(0)
  })

  test('requests made at the same time share one renewal', async ({ page }) => {
    let renewals = 0
    const requests = new Set<string>()
    page.on('request', (request) => {
      const { pathname } = new URL(request.url())
      if (pathname.startsWith('/api/v1/') && !pathname.startsWith('/api/v1/auth/')) requests.add(pathname)
    })
    await page.route(REFRESH, (route) => { renewals++; return route.continue() })
    await openWithExpiringToken(page, '/usage')

    await expect.poll(() => [...requests]).toEqual(expect.arrayContaining(['/api/v1/users', '/api/v1/usage']))
    await expect(page.getByRole('heading', { name: 'Usage Report' })).toBeVisible()
    expect(renewals).toBe(1)
  })
})
