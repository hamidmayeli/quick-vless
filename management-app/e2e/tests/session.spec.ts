import { test, expect, type Page, type Route } from '@playwright/test'
import { SUPER_ADMIN, apiLogin, authHeader, createAdmin, createUser, deleteAdmin, deleteUser, expiringToken, openAs, signInThroughForm, uniqueName } from './helpers'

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

  /** Opens the System page with a renewal that stays pending until the returned function is called. */
  async function openWithPendingRenewal(page: Page, respond: (route: Route) => Promise<void>) {
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    let started = false
    await page.route(REFRESH, async (route) => {
      started = true
      await held
      await respond(route)
    })
    await openWithExpiringToken(page, '/system')
    await expect.poll(() => started).toBe(true)
    return async () => {
      const response = page.waitForResponse(REFRESH)
      release()
      await response
      // Gives the app time to act on the answer.
      await page.waitForTimeout(300)
    }
  }

  test('logging out in another tab while the session is being renewed sticks', async ({ page }) => {
    const answer = await openWithPendingRenewal(page, (route) => route.continue())
    await page.evaluate(() => localStorage.removeItem('access_token'))

    await answer()
    expect(await storedToken(page)).toBeNull()
    await page.goto('/users')
    await expect(page).toHaveURL('/login')
  })

  test('logging out gives up on a pending renewal, so that its cookie is not stored later', async ({ page }) => {
    await openWithPendingRenewal(page, (route) => route.continue().catch(() => {}))
    const cancelled = page.waitForEvent('requestfailed', {
      predicate: (request) => request.url().endsWith('/auth/refresh'),
      // Well before the renewal gives up by itself.
      timeout: 3_000,
    })
    await page.getByRole('button', { name: /logout/i }).click()
    await cancelled
    await expect(page).toHaveURL('/login')
  })

  for (const status of [200, 401]) {
    test(`a late answer (${status}) to a renewal leaves a new sign-in in another tab alone`, async ({ page, request }) => {
      const superToken = await apiLogin(request, SUPER_ADMIN)
      const credentials = { username: uniqueName('late-answer'), password: 'admin-pass-123' }
      await createAdmin(request, superToken, credentials.username)
      try {
        const answer = await openWithPendingRenewal(page, (route) =>
          route.fulfill({ status, json: status === 200 ? { access_token: superToken } : {} }))
        // What the other tab does.
        const token = await apiLogin(request, credentials)
        await page.evaluate((value) => localStorage.setItem('access_token', value), token)

        await answer()
        expect(await storedToken(page)).toBe(token)
        await expect(page).not.toHaveURL('/login')
      } finally {
        await deleteAdmin(request, superToken, credentials.username)
      }
    })
  }

  test('a rejected renewal does not matter when another tab has renewed the session', async ({ page, request }) => {
    const answer = await openWithPendingRenewal(page, (route) => route.fulfill({ status: 401 }))
    const renewed = await apiLogin(request, SUPER_ADMIN)
    await page.evaluate((token) => localStorage.setItem('access_token', token), renewed)

    await answer()
    await expect(page.getByRole('group', { name: 'Memory' })).toBeVisible()
    expect(await storedToken(page)).toBe(renewed)
  })
})

test.describe('Actions that fail because the session could not be renewed', () => {
  /** The next renewal fails once, so the action isn't sent but the reload after it works. */
  async function failNextRenewal(page: Page) {
    await page.route(REFRESH, (route) => route.fulfill({ status: 503 }), { times: 1 })
    const token = expiringToken((await storedToken(page))!)
    await page.evaluate((at) => localStorage.setItem('access_token', at), token)
  }

  test('deleting, disabling or enabling a user says that it failed', async ({ page, request }) => {
    const superToken = await apiLogin(request, SUPER_ADMIN)
    const name = uniqueName('stays')
    const { id } = await createUser(request, superToken, name)
    try {
      await openAs(page, SUPER_ADMIN, '/users')
      const row = page.getByRole('row', { name: new RegExp(name) })

      await row.getByRole('button', { name: 'Delete' }).click()
      await failNextRenewal(page)
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
      await expect(page.getByRole('alert')).toContainText(`Could not delete ${name}. Try again.`)
      await expect(row).toBeVisible()
      await page.getByRole('button', { name: 'Dismiss notification' }).click()
      await expect(page.getByRole('alert')).toHaveCount(0)

      await failNextRenewal(page)
      await row.getByRole('button', { name: 'Enable' }).click()
      await expect(page.getByRole('alert')).toContainText(`Could not enable ${name}. Try again.`)

      // The message goes away once it works.
      await row.getByRole('button', { name: 'Enable' }).click()
      await expect(row.getByRole('button', { name: 'Disable' })).toBeVisible()
      await expect(page.getByRole('alert')).toHaveCount(0)

      await failNextRenewal(page)
      await row.getByRole('button', { name: 'Disable' }).click()
      await expect(page.getByRole('alert')).toContainText(`Could not disable ${name}. Try again.`)
    } finally {
      await deleteUser(request, superToken, id)
    }
  })

  test('deleting an admin says that it failed', async ({ page, request }) => {
    const superToken = await apiLogin(request, SUPER_ADMIN)
    const username = uniqueName('stays')
    await createAdmin(request, superToken, username)
    try {
      await openAs(page, SUPER_ADMIN, '/admins')
      await page.getByRole('row', { name: new RegExp(username) }).getByRole('button', { name: /delete/i }).click()
      await failNextRenewal(page)
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()

      await expect(page.getByRole('alert')).toContainText(`Could not delete ${username}. Try again.`)
      const admins = await (await request.get('/api/v1/admins', { headers: authHeader(superToken) })).json()
      expect(admins.map((admin: { username: string }) => admin.username)).toContain(username)
    } finally {
      await deleteAdmin(request, superToken, username)
    }
  })

  test('a failure shows before the list has been loaded again', async ({ page, request }) => {
    const superToken = await apiLogin(request, SUPER_ADMIN)
    const name = uniqueName('no-wait')
    const { id } = await createUser(request, superToken, name)
    try {
      await openAs(page, SUPER_ADMIN, '/users')
      const row = page.getByRole('row', { name: new RegExp(name) })
      await expect(row).toBeVisible()
      await page.route('**/api/v1/users/*', (route) => route.fulfill({ status: 500 }))
      await page.route('**/api/v1/users', () => { /* never answered */ })
      await row.getByRole('button', { name: 'Enable' }).click()
      await expect(page.getByRole('alert')).toContainText(`Could not enable ${name}. Try again.`)
    } finally {
      await deleteUser(request, superToken, id)
    }
  })

  test('on a phone, the message does not cover forms, the menu or dialogs', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 740 })
    const superToken = await apiLogin(request, SUPER_ADMIN)
    const name = uniqueName('phone')
    const { id } = await createUser(request, superToken, name)
    try {
      await openAs(page, SUPER_ADMIN, '/users')
      const row = page.getByRole('row', { name: new RegExp(name) })
      const form = page.getByRole('dialog')
      const message = page.getByText(`Could not enable ${name}. Try again.`)
      let release = () => {}
      const held = new Promise<void>((resolve) => { release = resolve })
      let updates = 0
      await page.route('**/api/v1/users/*', async (route) => {
        // The second one is still on its way when the form opens.
        if (++updates === 2) await held
        await route.fulfill({ status: 500 })
      }, { times: 2 })

      await row.getByRole('button', { name: 'Enable' }).click()
      await expect(message).toBeVisible()
      await row.getByRole('button', { name: 'Edit' }).click()
      await expect(form).toBeVisible()
      await expect(message).toHaveCount(0)
      await page.getByRole('button', { name: 'Close user form' }).click()
      await expect(form).toHaveCount(0)
      await expect(message).toHaveCount(0)

      await row.getByRole('button', { name: 'Enable' }).click()
      await row.getByRole('button', { name: 'Edit' }).click()
      const answer = page.waitForResponse((r) => r.request().method() === 'PUT')
      release()
      await answer
      await expect(message).toHaveCount(1)
      // Fails when something covers them.
      await form.getByLabel('Enabled').click({ trial: true, timeout: 3_000 })
      await form.getByRole('button', { name: /^save$/i }).click({ trial: true, timeout: 3_000 })
      await page.getByRole('button', { name: 'Close user form' }).click()
      await expect(message).toBeVisible()

      await page.getByRole('button', { name: 'Open menu' }).click()
      await page.getByRole('button', { name: 'Settings' }).click()
      await page.getByLabel(/domain override/i).click({ trial: true, timeout: 3_000 })
    } finally {
      await deleteUser(request, superToken, id)
    }
  })

  test('says nothing when the user was deleted but the answer got lost', async ({ page, request }) => {
    const superToken = await apiLogin(request, SUPER_ADMIN)
    const name = uniqueName('lost-answer')
    const { id } = await createUser(request, superToken, name)
    try {
      await openAs(page, SUPER_ADMIN, '/users')
      await page.route('**/api/v1/users/*', async (route) => {
        await route.fetch()
        await route.abort('connectionreset')
      })
      const row = page.getByRole('row', { name: new RegExp(name) })
      await row.getByRole('button', { name: 'Delete' }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()

      await expect(row).toHaveCount(0)
      await expect(page.getByRole('alert')).toHaveCount(0)
    } finally {
      await deleteUser(request, superToken, id)
    }
  })

  test('deleting an admin who is already gone removes them from the list', async ({ page, request }) => {
    const superToken = await apiLogin(request, SUPER_ADMIN)
    const username = uniqueName('gone')
    await createAdmin(request, superToken, username)
    try {
      await openAs(page, SUPER_ADMIN, '/admins')
      const row = page.getByRole('row', { name: new RegExp(username) })
      await row.getByRole('button', { name: /delete/i }).click()
      await deleteAdmin(request, superToken, username)
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()

      await expect(row).toHaveCount(0)
      await expect(page.getByRole('alert')).toHaveCount(0)
    } finally {
      await deleteAdmin(request, superToken, username)
    }
  })
})
