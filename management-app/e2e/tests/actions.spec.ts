import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { SUPER_ADMIN, apiLogin, authHeader, createUser, deleteUser, openAs, uniqueName } from './helpers'

const LIST = '**/api/v1/users'
const ONE = '**/api/v1/users/*'

/** What the app does when the user comes back to it: load again. */
const comeBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))

test.describe('Messages about failed actions', () => {
  let token: string
  let name: string
  let id: string

  const row = (page: Page) => page.getByRole('row', { name: new RegExp(name) })
  const button = (page: Page, label: string) => row(page).getByRole('button', { name: label, exact: true })
  const setEnabled = (request: APIRequestContext, enabled: boolean) =>
    request.put(`/api/v1/users/${id}`, { headers: authHeader(token), data: { enabled } })

  test.beforeEach(async ({ page, request }) => {
    token = await apiLogin(request, SUPER_ADMIN)
    name = uniqueName('action')
    id = (await createUser(request, token, name)).id
    await openAs(page, SUPER_ADMIN, '/users')
    await expect(row(page)).toBeVisible()
  })

  test.afterEach(async ({ request }) => { await deleteUser(request, token, id) })

  for (const action of ['disable', 'delete']) {
    test(`says so when the server saved a ${action} but could not finish it`, async ({ page, request }) => {
      await setEnabled(request, true)
      await comeBack(page)
      await expect(button(page, 'Disable')).toBeVisible()
      // As when Xray's config can't be written.
      await page.route(ONE, async (route) => {
        await route.fetch()
        await route.fulfill({ status: 500 })
      })

      if (action === 'disable') {
        await button(page, 'Disable').click()
        await expect(button(page, 'Enable')).toBeVisible()
      } else {
        await button(page, 'Delete').click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
        await expect(row(page)).toHaveCount(0)
      }
      await expect(page.getByRole('alert')).toContainText(`The server could not ${action} ${name} completely. Check the server's log.`)
    })
  }

  test('a message that no longer applies does not come back', async ({ page, request }) => {
    await page.route(ONE, async (route) => {
      await route.fetch()
      await route.abort('connectionreset')
    })
    await button(page, 'Enable').click()
    await expect(button(page, 'Disable')).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)

    await setEnabled(request, false)
    await comeBack(page)
    await expect(button(page, 'Enable')).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  for (const late of ['answer', 'failure']) {
    test(`a late ${late} does not replace a newer list`, async ({ page }) => {
      let release = () => {}
      const held = new Promise<void>((resolve) => { release = resolve })
      await page.route(ONE, (route) => route.fulfill({ status: 500 }), { times: 1 })
      let delivered = false
      await page.route(LIST, async (route) => {
        const response = await route.fetch()
        await held
        await (late === 'answer' ? route.fulfill({ response }) : route.abort('connectionreset'))
        delivered = true
      }, { times: 1 })

      await button(page, 'Enable').click()
      await expect(page.getByRole('alert')).toBeVisible()
      await button(page, 'Enable').click()
      await expect(button(page, 'Disable')).toBeVisible()

      release()
      await expect.poll(() => delivered).toBe(true)
      await page.waitForTimeout(300)
      await expect(button(page, 'Disable')).toBeVisible()
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  }

  test('a form stays open when the list cannot be loaded', async ({ page }) => {
    await button(page, 'Edit').click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Name').fill('typed by hand')
    await page.route(ONE, (route) => route.abort('connectionfailed'))
    await page.route(LIST, (route) => route.abort('connectionfailed'))
    const reload = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/users'))
    await form.getByRole('button', { name: /^save$/i }).click()
    await reload

    await expect(form).toContainText('Could not save the user. Try again.')
    await page.waitForTimeout(300)
    await expect(form.getByLabel('Name')).toHaveValue('typed by hand')
  })

  test('the message appears once and keeps keyboard focus when the list cannot be loaded', async ({ page }) => {
    await page.route(ONE, (route) => route.fulfill({ status: 500 }))
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route(LIST, async (route) => {
      await held
      await route.abort('connectionfailed')
    })
    await button(page, 'Enable').click()
    const dismiss = page.getByRole('alert').filter({ hasText: 'Could not enable' }).getByRole('button', { name: 'Dismiss notification' })
    await expect(dismiss).toBeVisible()
    // Before the page, so that the keyboard reaches it without going through the whole list.
    await expect(page.getByRole('button').first()).toHaveAccessibleName('Dismiss notification')
    await dismiss.focus()

    const reload = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/users'))
    release()
    await reload
    await expect(page.getByRole('alert')).toHaveCount(2)
    await expect(dismiss).toBeFocused()
    // The last known list is still there.
    await expect(row(page)).toBeVisible()
  })

  const stored = async (request: APIRequestContext) => {
    const users = await (await request.get('/api/v1/users', { headers: authHeader(token) })).json() as { id: string; name: string }[]
    return users.filter((user) => user.id === id || user.name === name)
  }
  const outdated = (page: Page) => page.getByRole('alert').filter({ hasText: 'This list may be out of date' })
  async function save(page: Page) {
    await page.getByRole('dialog').getByRole('button', { name: /^save$/i }).click()
  }

  test('editing from an outdated list keeps what was saved before', async ({ page, request }) => {
    await page.route(LIST, (route) => route.abort('connectionfailed'))
    await button(page, 'Edit').click()
    await page.getByRole('dialog').getByRole('button', { name: '50 GB' }).click()
    await save(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(outdated(page)).toBeVisible()
    await expect(row(page)).toContainText('Unlimited')

    await button(page, 'Edit').click()
    await page.getByRole('dialog').getByLabel('Name').fill(`${name}-renamed`)
    await save(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await stored(request)).toMatchObject([{ name: `${name}-renamed`, quota: 50 * 1024 ** 3 }])
  })

  test('an outdated list is pointed out where it can be seen, and can be loaded again', async ({ page, request }) => {
    const others: { id: string }[] = []
    try {
      for (let i = 0; i < 15; i++) others.push(await createUser(request, token, uniqueName('aaa')))
      await page.setViewportSize({ width: 390, height: 740 })
      await comeBack(page)
      await expect(page.getByRole('row', { name: /aaa-/ })).toHaveCount(15)
      await button(page, 'Delete').scrollIntoViewIfNeeded()
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await page.route(LIST, (route) => route.abort('connectionfailed'))
      await button(page, 'Delete').click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()

      await expect(outdated(page)).toBeInViewport()
      await page.unroute(LIST)
      await outdated(page).getByRole('button', { name: 'Retry' }).click()
      await expect(row(page)).toHaveCount(0)
      await expect(page.getByRole('alert')).toHaveCount(0)
    } finally {
      for (const user of others) await deleteUser(request, token, user.id)
    }
  })

  test('says to check the list when a new user may have been added anyway', async ({ page, request }) => {
    const newName = uniqueName('maybe')
    try {
      await page.route(LIST, async (route) => {
        if (route.request().method() !== 'POST') return route.continue()
        await route.fetch()
        await route.fulfill({ status: 500 })
      })
      await page.getByRole('button', { name: /add user/i }).click()
      await page.getByRole('dialog').getByLabel('Name').fill(newName)
      await save(page)
      await expect(page.getByRole('dialog')).toContainText('The user may have been added anyway. Close this form and check the list before you try again.')
      await page.getByRole('button', { name: 'Close user form' }).click()
      await expect(page.getByRole('row', { name: new RegExp(newName) })).toBeVisible()
    } finally {
      const users = await (await request.get('/api/v1/users', { headers: authHeader(token) })).json() as { id: string; name: string }[]
      for (const user of users.filter((u) => u.name === newName)) await deleteUser(request, token, user.id)
    }
  })

  test('a slow first answer is used when a newer request failed', async ({ page }) => {
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    let requests = 0
    await page.route(LIST, async (route) => {
      if (++requests > 1) return route.abort('connectionfailed')
      await held
      await route.continue()
    })
    await page.reload()
    await expect.poll(() => requests).toBe(1)
    await comeBack(page)
    await expect(page.getByRole('alert')).toBeVisible()
    release()
    await expect(row(page)).toBeVisible()
  })

  for (const failure of ['server error', 'lost answer']) {
    test(`changes put back after a failed save (${failure}) are sent`, async ({ page, request }) => {
      await setEnabled(request, true)
      await comeBack(page)
      await expect(button(page, 'Disable')).toBeVisible()
      await button(page, 'Edit').click()
      const form = page.getByRole('dialog')
      // Saved, but the browser is told otherwise.
      await page.route(ONE, async (route) => {
        await route.fetch()
        await (failure === 'server error' ? route.fulfill({ status: 500 }) : route.abort('connectionreset'))
      }, { times: 1 })
      await form.getByRole('button', { name: '50 GB' }).click()
      await form.getByLabel('Enabled').click()
      await save(page)
      await expect(form).toContainText('Could not save the user. Try again.')

      await form.getByRole('button', { name: 'Unlimited' }).click()
      await form.getByLabel('Enabled').click()
      await save(page)
      await expect(form).toHaveCount(0)
      expect(await stored(request)).toMatchObject([{ quota: null, enabled: true }])
    })
  }

  test('Retry keeps the message and keyboard focus until there is an answer', async ({ page }) => {
    await page.route(LIST, (route) => route.abort('connectionfailed'), { times: 1 })
    await comeBack(page)
    await expect(outdated(page)).toBeVisible()
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route(LIST, async (route) => {
      await held
      await route.abort('connectionfailed')
    }, { times: 1 })

    const retry = outdated(page).getByRole('button', { name: 'Retry' })
    await retry.click()
    await expect(outdated(page).getByRole('button', { name: 'Retrying…' })).toBeFocused()
    release()
    await expect(retry).toBeFocused()
    await retry.click()
    await expect(outdated(page)).toHaveCount(0)
  })
})
