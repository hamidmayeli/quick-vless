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
})
