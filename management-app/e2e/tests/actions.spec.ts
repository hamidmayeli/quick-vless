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
    const dismiss = page.getByRole('button', { name: 'Dismiss notification' })
    await expect(dismiss).toBeVisible()
    // Before the page, so that the keyboard reaches it without going through the whole list.
    await expect(page.getByRole('button').first()).toHaveAccessibleName('Dismiss notification')
    await dismiss.focus()

    const reload = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/users'))
    release()
    await reload
    await expect(page.getByRole('alert')).toHaveCount(2)
    await expect(dismiss).toBeFocused()
    // The last known list is still there, next to the error.
    await expect(row(page)).toBeVisible()
  })
})
