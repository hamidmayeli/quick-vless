import { test, expect, type Page } from '@playwright/test'
import { SUPER_ADMIN, apiLogin, authHeader, createUser, openAs } from './helpers'

async function loginAndNavigate(page: Page) {
  await openAs(page, SUPER_ADMIN, '/users')
}

test.describe('User management', () => {
  test.beforeEach(async ({ request }) => {
    // The super admin sees every user, so this wipes the whole user list.
    const token = await apiLogin(request, SUPER_ADMIN)
    await request.put('/api/v1/settings', { headers: authHeader(token), data: { domain_override: '' } })
    const usersRes = await request.get('/api/v1/users', { headers: authHeader(token) })
    const users = await usersRes.json()
    for (const user of users) {
      await request.delete(`/api/v1/users/${user.id}`, { headers: authHeader(token) })
    }
  })

  test('super admin sees users grouped by admin', async ({ page, request }) => {
    await createUser(request, await apiLogin(request, SUPER_ADMIN), 'OwnedBySuper')
    await loginAndNavigate(page)

    const ownerGroup = page.locator('tbody').filter({ has: page.getByRole('row', { name: SUPER_ADMIN.username }) })
    await expect(page.getByRole('columnheader', { name: 'Owner' })).toHaveCount(0)
    await expect(ownerGroup.getByRole('cell', { name: 'OwnedBySuper' })).toBeVisible()
  })

  test('users page shows empty state message', async ({ page }) => {
    await loginAndNavigate(page)
    await expect(page.locator('text=No users yet')).toBeVisible()
  })

  test('mobile navigation keeps the super admin pages in the menu', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await loginAndNavigate(page)

    const nav = page.locator('nav')
    await expect(nav).toHaveCSS('position', 'fixed')
    await expect(nav).toHaveCSS('bottom', '0px')
    await expect(nav.getByRole('link')).toHaveText(['Users', 'Usage', 'System'])
    await page.getByRole('button', { name: 'Open menu' }).click()
    await expect(nav.getByRole('button', { name: 'Close menu' })).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('#primary-menu').getByRole('link')).toHaveText(['Admins', 'Profiles', 'Backup'])
    await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible()
    await expect(page.getByTestId('signed-in-as')).toHaveText('admin · Super admin')
    await expect(page.getByRole('button', { name: 'Logout' })).toBeVisible()

    await page.getByRole('link', { name: 'Backup' }).click()
    await expect(page).toHaveURL(/\/backup$/)
    await expect(page.getByRole('button', { name: 'Open menu' })).toHaveAttribute('aria-expanded', 'false')
    await page.getByRole('link', { name: 'Usage' }).click()
    await expect(page).toHaveURL(/\/usage$/)
  })

  test('copies config URLs using the saved domain override', async ({ page, request, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const token = await apiLogin(request, SUPER_ADMIN)
    const user = await createUser(request, token, 'DomainOverrideUser')
    await loginAndNavigate(page)

    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByLabel('Domain override').fill('links.example.com')
    await page.getByRole('button', { name: 'Apply changes' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await page.getByRole('button', { name: 'Share access' }).click()
    await page.getByRole('button', { name: 'Copy link' }).click()

    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(`https://links.example.com/api/v1/config/${user.id}`)
  })

  test('share dialog shows the access details and copies the QR code as an image', async ({ page, request, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const user = await createUser(request, await apiLogin(request, SUPER_ADMIN), 'ShareUser')
    await loginAndNavigate(page)

    await page.getByRole('button', { name: 'Share access' }).click()
    const dialog = page.getByRole('dialog', { name: 'Share access: ShareUser' })
    await expect(dialog.getByRole('img', { name: 'QR code for ShareUser' })).toBeVisible()
    await expect(dialog).toContainText(`/api/v1/config/${user.id}`)

    await dialog.getByRole('button', { name: 'Copy QR' }).click()
    await expect(dialog.getByRole('button', { name: 'Copied!' })).toBeVisible()
    expect(await page.evaluate(async () => (await navigator.clipboard.read())[0].types)).toContain('image/png')

    // Copying must not move keyboard focus out of the dialog, and closing must give it back.
    await dialog.getByRole('button', { name: 'Copy link' }).press('Enter')
    await expect(dialog.getByRole('status')).toHaveText('Link copied')
    await expect(dialog.getByRole('button', { name: 'Copied!' })).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Share access' })).toBeFocused()
  })

  test('share dialog explains why access is blocked and follows changes to the user', async ({ page, request }) => {
    const token = await apiLogin(request, SUPER_ADMIN)
    const res = await request.post('/api/v1/users', {
      headers: authHeader(token),
      data: { name: 'ExpiredUser', quota: null, expiry: '2020-01-01', single_connection: true, enabled: false },
    })
    const user = await res.json()
    await loginAndNavigate(page)

    await page.getByRole('button', { name: 'Share access' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('This user has expired')
    await expect(dialog).toContainText('extend the expiry date and enable them')
    await expect(dialog).toContainText('Opening the link disconnects the device in use')

    await request.delete(`/api/v1/users/${user.id}`, { headers: authHeader(token) })
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(dialog).toHaveCount(0)
  })

  test('applies local settings without writing an unchanged domain override', async ({ page }) => {
    await loginAndNavigate(page)
    let domainUpdates = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/v1/settings') && request.method() === 'PUT') domainUpdates += 1
    })

    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByLabel('Appearance').selectOption('light')
    await page.getByLabel('Time zone').selectOption('UTC')
    await page.getByRole('button', { name: 'Apply changes' }).click()

    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')
    await expect.poll(() => page.evaluate(() => localStorage.getItem('usage-timezone'))).toBe('UTC')
    expect(domainUpdates).toBe(0)
  })

  test('copies with the current domain and warns when the domain override cannot load', async ({ page, request, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const token = await apiLogin(request, SUPER_ADMIN)
    const user = await createUser(request, token, 'DomainOverrideFallbackUser')
    await page.route('**/api/v1/settings', (route) => route.abort())
    await loginAndNavigate(page)

    await page.getByRole('button', { name: 'Share access' }).click()
    await page.getByRole('button', { name: 'Copy link' }).click()

    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(`${new URL(page.url()).origin}/api/v1/config/${user.id}`)
    await expect(page.getByRole('alert')).toContainText('uses the current domain')
  })

  test('refreshes users when the page becomes visible again', async ({ page }) => {
    let userRequests = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/v1/users') && request.method() === 'GET') userRequests += 1
    })

    await loginAndNavigate(page)
    await expect(page.locator('text=No users yet')).toBeVisible()
    const requestsBeforeReconnect = userRequests

    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await expect.poll(() => userRequests).toBeGreaterThan(requestsBeforeReconnect)
  })

  test('add user opens form and creates user', async ({ page }) => {
    await loginAndNavigate(page)

    await page.getByRole('button', { name: /add user/i }).click()
    await expect(page.locator('h3')).toContainText('New User')

    await page.locator('input').first().fill('E2E TestUser')
    await page.getByRole('button', { name: /^save$/i }).click()

    await expect(page.locator('text=E2E TestUser')).toBeVisible()
  })

  test('accepts a human-readable quota and stores bytes', async ({ page }) => {
    await loginAndNavigate(page)

    await page.getByRole('button', { name: /add user/i }).click()
    await page.locator('input').nth(1).fill('10MG')
    await page.locator('input').first().fill('ByteQuotaUser')
    await page.getByRole('button', { name: /^save$/i }).click()

    await expect(page.locator('text=ByteQuotaUser')).toBeVisible()
    await expect(page.locator('text=10 MB')).toBeVisible()
  })

  test('rejects an invalid quota value', async ({ page }) => {
    await loginAndNavigate(page)

    await page.getByRole('button', { name: /add user/i }).click()
    await page.locator('input').nth(1).fill('ten gigabytes')
    await page.getByRole('button', { name: /^save$/i }).click()

    await expect(page.getByText(/enter a quota such as/i)).toBeVisible()
    await expect(page.getByText('New User')).toBeVisible()
  })

  test('edit user updates name', async ({ page }) => {
    await loginAndNavigate(page)

    // Create user via API
    const token = await page.evaluate(() => localStorage.getItem('access_token'))
    await page.request.post('/api/v1/users', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: 'BeforeEdit',
        quota: null,
        expiry: null,
        single_connection: false,
        enabled: false,
      },
    })
    await page.reload()

    await page.getByRole('button', { name: /^edit$/i }).first().click()
    const nameInput = page.locator('input').first()
    await nameInput.clear()
    await nameInput.fill('AfterEdit')
    await page.getByRole('button', { name: /^save$/i }).click()

    await expect(page.locator('text=AfterEdit')).toBeVisible()
  })

  test('enabling and disabling a user keeps their quota and expiry', async ({ page, request }) => {
    const headers = authHeader(await apiLogin(request, SUPER_ADMIN))
    const limits = { quota: 10_737_418_240, expiry: '2030-01-01' }
    await request.post('/api/v1/users', { headers, data: { name: 'Limited', ...limits, single_connection: false, enabled: false } })
    await loginAndNavigate(page)

    await page.getByRole('button', { name: 'Enable', exact: true }).click()
    await page.getByRole('button', { name: 'Disable', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Enable', exact: true })).toBeVisible()
    const [user] = await (await request.get('/api/v1/users', { headers })).json()
    expect(user).toMatchObject({ ...limits, enabled: false })

    // The edit form can still remove them.
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByRole('button', { name: 'Unlimited' }).click()
    await page.getByLabel('Expiry date').fill('')
    await page.getByRole('button', { name: /^save$/i }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const [edited] = await (await request.get('/api/v1/users', { headers })).json()
    expect(edited).toMatchObject({ quota: null, expiry: null })
  })

  test('delete user with confirmation removes it from list', async ({ page }) => {
    await loginAndNavigate(page)

    // Create user via API
    const token = await page.evaluate(() => localStorage.getItem('access_token'))
    await page.request.post('/api/v1/users', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: 'ToDelete',
        quota: null,
        expiry: null,
        single_connection: false,
        enabled: false,
      },
    })
    await page.reload()

    const deleteButton = page.getByRole('button', { name: 'Delete' })
    const dialog = page.getByRole('alertdialog', { name: 'Delete ToDelete?' })
    const cell = page.getByRole('cell', { name: 'ToDelete' })

    // Cancel is focused first, so a stray Enter deletes nothing.
    await deleteButton.click()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)
    await expect(deleteButton).toBeFocused()

    await deleteButton.click()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(cell).toBeVisible()

    await deleteButton.click()
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await expect(cell).toHaveCount(0)
  })

  test('tags can be added, suggested, removed and searched', async ({ page, request }) => {
    const headers = authHeader(await apiLogin(request, SUPER_ADMIN))
    const tagsOf = async (name: string) => {
      const users = await (await request.get('/api/v1/users', { headers })).json() as { name: string; tags: string[] }[]
      return users.find((user) => user.name === name)?.tags
    }
    await request.post('/api/v1/users', { headers, data: { name: 'Alice', single_connection: false, enabled: false, tags: ['VIP', 'family'] } })
    await loginAndNavigate(page)

    await page.getByRole('button', { name: 'Add user' }).click()
    const form = page.getByRole('dialog')
    const input = form.getByLabel('Tags')
    await form.getByLabel('Name').fill('Bob')
    await input.fill('work')
    await input.press('Enter')
    await expect(form.getByRole('button', { name: 'Remove tag work' })).toBeVisible()
    // The spelling that is already in use wins.
    await input.fill('vip')
    await input.press(',')
    await expect(form.getByRole('button', { name: 'Remove tag VIP' })).toBeVisible()
    await form.getByRole('button', { name: 'Add tag family' }).click()
    await form.getByRole('button', { name: 'Remove tag work' }).click()
    // Typed but not added with Enter: saved all the same.
    await input.fill('friends')
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form).toHaveCount(0)
    expect(await tagsOf('Bob')).toEqual(['VIP', 'family', 'friends'])

    const alice = page.getByRole('row', { name: /Alice/ })
    const bob = page.getByRole('row', { name: /Bob/ })
    await expect(bob).toContainText('friends')
    await page.getByLabel('Search users').fill('FRIENDS')
    await expect(alice).toHaveCount(0)
    await expect(bob).toBeVisible()

    await bob.getByRole('button', { name: 'Edit' }).click()
    for (const tag of ['VIP', 'family', 'friends']) await form.getByRole('button', { name: `Remove tag ${tag}` }).click()
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form).toHaveCount(0)
    expect(await tagsOf('Bob')).toEqual([])
  })

  test('a pasted list becomes separate tags', async ({ page, request }) => {
    const headers = authHeader(await apiLogin(request, SUPER_ADMIN))
    await createUser(request, await apiLogin(request, SUPER_ADMIN), 'Alice')
    await loginAndNavigate(page)
    await page.getByRole('button', { name: 'Edit' }).click()
    const form = page.getByRole('dialog')
    const input = form.getByLabel('Tags')
    const longest = 'x'.repeat(30)

    // Like pasting: all at once, and longer than one tag can be.
    await input.focus()
    await page.keyboard.insertText('red, green, light blue, dark blue')
    await expect(form.getByRole('button', { name: /^Remove tag/ })).toHaveText(['red', 'green', 'light blue'])
    await expect(input).toHaveValue('dark blue')
    await input.press('Enter')
    await input.pressSequentially(`${longest}y`)
    await expect(input).toHaveValue(longest)
    await input.press(',')
    await expect(input).toHaveValue('')
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form).toHaveCount(0)

    const [user] = await (await request.get('/api/v1/users', { headers })).json()
    expect(user.tags).toEqual(['red', 'green', 'light blue', 'dark blue', longest])
  })

  test('an emoji that only half fits in a tag is left out', async ({ page, request }) => {
    const headers = authHeader(await apiLogin(request, SUPER_ADMIN))
    await createUser(request, await apiLogin(request, SUPER_ADMIN), 'Alice')
    await loginAndNavigate(page)
    await page.getByRole('button', { name: 'Edit' }).click()
    const form = page.getByRole('dialog')

    await form.getByLabel('Tags').focus()
    // Once as a finished tag, once as the text that is still in the field.
    await page.keyboard.insertText(`${'a'.repeat(29)}🎉,${'b'.repeat(29)}🎉`)
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form).toHaveCount(0)

    const [user] = await (await request.get('/api/v1/users', { headers })).json()
    expect(user.tags).toEqual(['a'.repeat(29), 'b'.repeat(29)])
  })

  test('a user has at most 10 tags', async ({ page, request }) => {
    const headers = authHeader(await apiLogin(request, SUPER_ADMIN))
    const tags = Array.from({ length: 9 }, (_, i) => `tag${i}`)
    await request.post('/api/v1/users', { headers, data: { name: 'Alice', single_connection: false, enabled: false, tags } })
    await loginAndNavigate(page)

    await page.getByRole('button', { name: 'Edit' }).click()
    const input = page.getByRole('dialog').getByLabel('Tags')
    await input.fill('last')
    await input.press('Enter')
    await expect(input).not.toBeEditable()
    // The button is gone after this, so the keyboard continues in the field.
    await page.getByRole('button', { name: 'Remove tag tag0' }).press('Enter')
    await expect(input).toBeEditable()
    await expect(input).toBeFocused()
  })
})
