import { test, expect } from '@playwright/test'
import { SUPER_ADMIN, apiLogin, authHeader, openAs } from './helpers'

test.describe('Usage page', () => {
  test('usage page uses the available width on large screens', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 })
    await openAs(page, SUPER_ADMIN, '/usage')

    await expect.poll(() => page.locator('main').evaluate((main) => main.getBoundingClientRect().width))
      .toBeGreaterThan(1200)
  })

  test('usage page renders with no data', async ({ page }) => {
    await openAs(page, SUPER_ADMIN, '/usage')
    await expect(page.locator('h2')).toContainText(/usage/i)
  })

  test('usage shows user summary cards after data is available', async ({ page }) => {
    const access_token = await apiLogin(page.request, SUPER_ADMIN)

    // Create a user
    const userRes = await page.request.post('/api/v1/users', {
      headers: authHeader(access_token),
      data: {
        name: 'UsageTestUser',
        quota: 100 * 1024 * 1024 * 1024,
        expiry: null,
        single_connection: false,
        enabled: false,
      },
    })
    await userRes.json()

    await openAs(page, SUPER_ADMIN, '/usage')
    await expect(page.locator('span').filter({ hasText: 'UsageTestUser' }).first()).toBeVisible()
  })

  test('section drawer is hidden until opened and scrolls to the chosen chart', async ({ page }) => {
    await page.setViewportSize({ width: 399, height: 855 })
    await openAs(page, SUPER_ADMIN, '/usage')

    const link = page.getByRole('link', { name: 'Usage by user', exact: true })
    const heading = page.getByRole('heading', { name: 'Usage by user', exact: true })
    await expect(page.getByRole('button', { name: 'Show page sections' })).toBeVisible()
    await expect(link).toBeHidden()
    await expect(heading).not.toBeInViewport()

    await page.getByRole('button', { name: 'Show page sections' }).click()
    await link.click()

    await expect(heading).toBeInViewport()
    await expect(link).toBeHidden()
  })

  test.describe('filtered by tag', () => {
    const GB = 1024 ** 3
    const HOUR = 3_600_000
    // The page shows periods in whole minutes.
    const now = Math.floor(Date.now() / 60_000) * 60_000
    const user = (id: string, tags: string[], created_by = 'admin') =>
      ({ id, name: id, quota: null, expiry: null, single_connection: false, enabled: true, created_by, tags })
    const record = (user_id: string, gb: number, hoursAgo: number) =>
      ({ user_id, date: new Date(now - hoursAgo * HOUR).toISOString(), uplink: 0, downlink: gb * GB, total: gb * GB })

    test.beforeEach(async ({ page }) => {
      await page.route('**/api/v1/users', (route) => route.fulfill({
        json: [user('alice', ['family', 'VIP']), user('bob', ['work'], 'other'), user('carol', ['vip']), user('dave', [])],
      }))
      await page.route('**/api/v1/usage', (route) => route.fulfill({
        // Dave has the latest record. Alice's older one is only in the last 24 hours of her own records, not of all.
        json: [record('alice', 1, 2), record('alice', 32, 25), record('bob', 2, 2), record('carol', 4, 2), record('dave', 8, 0)],
      }))
      await openAs(page, SUPER_ADMIN, '/usage')
    })

    test('every chart and total follows the selected tags', async ({ page }) => {
      const filter = page.getByRole('group', { name: 'Tags' })
      const tag = (name: string) => filter.getByRole('button', { name, exact: true })
      const section = (name: string) => page.getByRole('region', { name, exact: true })
      const main = page.locator('main')
      const expectUsers = async (shown: string[], total: string, allTime: string) => {
        await expect(main).toContainText(`Total traffic${total}`)
        await expect(main).toContainText(`Active users${shown.length} / ${shown.length}`)
        await expect(section('All users')).toContainText(`${total} in this period`)
        await expect(section('Usage share by user')).toContainText(`${allTime}total`)
        for (const name of ['alice', 'bob', 'carol', 'dave']) {
          const count = shown.includes(name) ? 1 : 0
          await expect(section('Usage share by user').getByRole('listitem').filter({ hasText: name })).toHaveCount(count)
          await expect(section('Data used per user').getByText(name, { exact: true })).toHaveCount(count)
          await expect(section('Usage by user').getByRole('checkbox', { name })).toHaveCount(count)
        }
      }

      // One button for both spellings of VIP.
      await expect(filter.getByRole('button')).toHaveText(['All', 'family', 'VIP', 'work', 'Untagged'])
      await expect(tag('All')).toHaveAttribute('aria-pressed', 'true')
      await expectUsers(['alice', 'bob', 'carol', 'dave'], '15.00 GB', '47.00 GB')

      await tag('VIP').click()
      await expect(tag('All')).toHaveAttribute('aria-pressed', 'false')
      await expectUsers(['alice', 'carol'], '5.00 GB', '37.00 GB')
      // Any of the selected tags is enough.
      await tag('work').click()
      await expectUsers(['alice', 'bob', 'carol'], '7.00 GB', '39.00 GB')
      await tag('VIP').click()
      await expectUsers(['bob'], '2.00 GB', '2.00 GB')
      // Only the admins of the users that are shown.
      await expect(section('All users').locator('.recharts-legend-item')).toHaveText([/Selected users/, /other/])

      await tag('work').click()
      await expect(tag('All')).toHaveAttribute('aria-pressed', 'true')
      await tag('Untagged').click()
      await expectUsers(['dave'], '8.00 GB', '8.00 GB')
      await tag('All').click()
      await expectUsers(['alice', 'bob', 'carol', 'dave'], '15.00 GB', '47.00 GB')
    })

    test('the weekly comparison follows the selected tags', async ({ page }) => {
      const weekly = page.getByRole('region', { name: 'Weekly comparison' })
      const highest = () => weekly.locator('.recharts-yAxis-tick-labels text').last().textContent()
      await expect.poll(async () => parseFloat(await highest() ?? '')).toBeGreaterThan(10)
      await page.getByRole('group', { name: 'Tags' }).getByRole('button', { name: 'work' }).click()
      await expect.poll(async () => parseFloat(await highest() ?? '')).toBeLessThan(10)
    })

    test('choosing other tags resets the selected users', async ({ page }) => {
      const chart = page.getByRole('region', { name: 'Usage by user', exact: true })
      await chart.getByRole('checkbox', { name: 'bob' }).uncheck()
      await page.getByRole('button', { name: 'work', exact: true }).click()
      await expect(chart.getByRole('checkbox', { name: 'bob' })).toBeChecked()
    })
  })

  test('the newest record counts, also when it is not on a whole minute', async ({ page }) => {
    const date = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 30_500).toISOString()
    await page.route('**/api/v1/users', (route) => route.fulfill({
      json: [{ id: 'alice', name: 'alice', quota: null, expiry: null, single_connection: false, enabled: true, tags: [] }],
    }))
    await page.route('**/api/v1/usage', (route) => route.fulfill({
      json: [{ user_id: 'alice', date, uplink: 0, downlink: 1024 ** 3, total: 1024 ** 3 }],
    }))
    await openAs(page, SUPER_ADMIN, '/usage')

    for (const period of ['24 hours', '7 days', '30 days', 'Custom']) {
      await page.getByRole('button', { name: period, exact: true }).click()
      await expect(page.locator('main')).toContainText('Total traffic1.00 GB')
    }
  })

  test('there is no tag filter when nobody has tags', async ({ page }) => {
    await page.route('**/api/v1/users', (route) => route.fulfill({ json: [] }))
    await openAs(page, SUPER_ADMIN, '/usage')
    await expect(page.getByRole('group', { name: 'Period' })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Tags' })).toHaveCount(0)
  })
})
