import { test, expect } from '@playwright/test'
import { SUPER_ADMIN, apiLogin, createActiveAdmin, deleteAdmin, openAs, uniqueName } from './helpers'

const PHONE = { width: 390, height: 844 }

test.describe('System page', () => {
  test('super admin sees the current readings, the charts, and can change the period', async ({ page }) => {
    await openAs(page, SUPER_ADMIN, '/users')
    await page.getByRole('link', { name: 'System' }).click()
    await expect(page).toHaveURL('/system')

    await expect(page.getByRole('group', { name: 'CPU' })).toContainText('%')
    await expect(page.getByRole('group', { name: 'Memory' })).toContainText(/of .+ [GM]B/)
    await expect(page.getByRole('group', { name: 'Disk' })).toContainText(/of .+ [GM]B/)
    // Needs the host's counters: in CI they are mounted like in docker-compose.yaml.
    await expect(page.getByRole('group', { name: 'Network' })).toContainText('Mbps')
    await expect(page.getByRole('region', { name: 'Status' })).toContainText('fixture-reality')
    for (const name of ['CPU usage', 'Memory usage', 'Disk usage', 'Network speed'])
      await expect(page.getByRole('region', { name }).locator('.recharts-surface').first()).toBeVisible()

    const period = page.getByRole('group', { name: 'Period' })
    await expect(period.getByRole('button')).toHaveText(['15m', '1h', '6h', '12h', '1d', '3d', '7d'])
    const response = page.waitForResponse((r) => r.url().endsWith('/system?range=7d'))
    await period.getByRole('button', { name: '7d' }).click()
    expect((await (await response).json()).points).toHaveLength(84)
    await expect(period.getByRole('button', { name: '7d' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('section drawer scrolls to the chosen chart', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openAs(page, SUPER_ADMIN, '/system')
    const drawer = page.getByRole('navigation', { name: 'Page sections' })
    await drawer.getByRole('button', { name: 'Show page sections' }).click()
    await expect(drawer.getByRole('link')).toHaveText(['Overview', 'CPU', 'Memory', 'Disk', 'Network'])

    const network = page.getByRole('region', { name: 'Network speed' })
    await expect(network).not.toBeInViewport()
    await drawer.getByRole('link', { name: 'Network' }).click()
    await expect(network).toBeInViewport()
    await expect(network).toBeFocused()
    await expect(drawer.getByRole('button', { name: 'Show page sections' })).toHaveAttribute('aria-expanded', 'false')
  })

  test('on a phone, System is in the bottom bar next to Usage', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openAs(page, SUPER_ADMIN, '/system')
    const nav = page.getByRole('navigation', { name: 'Primary' })
    await expect(nav.getByRole('link')).toHaveText(['Users', 'Usage', 'System'])
    await nav.getByRole('button', { name: 'Open menu' }).click()
    await expect(nav.locator('#primary-menu').getByRole('link')).toHaveText(['Admins', 'Profiles', 'Backup'])

    await expect(page.getByRole('region', { name: 'Network speed' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width)
  })

  test('says how to enable the network readings when the server has an old compose file', async ({ page }) => {
    await page.route('**/api/v1/system?*', async (route) => {
      const response = await route.fetch()
      const body = await response.json()
      await route.fulfill({
        response,
        json: {
          ...body,
          network_available: false,
          current: body.current && { ...body.current, received_bytes: null, sent_bytes: null },
          received_total: 0,
          sent_total: 0,
          points: body.points.map((point: object) => ({ ...point, received_avg: null, received_max: null, sent_avg: null, sent_max: null })),
        },
      })
    })
    await openAs(page, SUPER_ADMIN, '/system')
    await expect(page.getByRole('group', { name: 'Network' })).toContainText('--upgrade')
    const chart = page.getByRole('region', { name: 'Network speed' })
    await expect(chart).toContainText('--upgrade')
    await expect(chart).not.toContainText('0 MB')
  })

  test('waits for a slow answer, but asks again when coming back to the page', async ({ page }) => {
    await page.clock.install()
    await openAs(page, SUPER_ADMIN, '/users')
    const held: (() => void)[] = []
    await page.route('**/api/v1/system?*', async (route) => {
      await new Promise<void>((resolve) => held.push(resolve))
      // Fails for a request the page no longer waits for.
      await route.continue().catch(() => {})
    })
    await page.getByRole('link', { name: 'System' }).click()
    await expect.poll(() => held.length).toBe(1)

    // A refresh is due, but the first answer is still on its way.
    await page.clock.runFor(20_000)
    await page.waitForTimeout(300)
    expect(held).toHaveLength(1)

    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => held.length).toBe(2)
    held[1]()
    await expect(page.getByRole('group', { name: 'Memory' })).toBeVisible()

    await page.clock.runFor(15_000)
    await expect.poll(() => held.length).toBe(3)
    held.forEach((release) => release())
  })

  test('other admins have no System page', async ({ page, request }) => {
    const superToken = await apiLogin(request, SUPER_ADMIN)
    const username = uniqueName('system-admin')
    const admin = await createActiveAdmin(request, superToken, username)
    try {
      await openAs(page, admin, '/users')
      await expect(page.getByRole('link', { name: 'Usage' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'System' })).toHaveCount(0)
      await page.goto('/system')
      await expect(page).toHaveURL('/users')
    } finally {
      await deleteAdmin(request, superToken, username)
    }
  })
})
