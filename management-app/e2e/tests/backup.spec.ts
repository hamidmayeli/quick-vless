import { readFile } from 'node:fs/promises'
import { test, expect, type Page } from '@playwright/test'
import { SUPER_ADMIN, apiLogin, authHeader, createActiveAdmin, createUser, deleteAdmin, deleteUser, openAs, uniqueName } from './helpers'

/** Starts an import that answers, without changing the server, once the returned function is called. */
async function startHeldImport(page: Page) {
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v1/backup', async (route) => {
    await held
    await route.fulfill({ json: { users: 2, admins: 1, usage_files: 0, warning: 'test warning' } })
  })
  await page.getByLabel('Backup file').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('x') })
  await page.getByRole('alertdialog', { name: 'Import backup.zip?' }).getByRole('button', { name: 'Import' }).click()
  return release
}

test.describe('Backup', () => {
  test('export, then import, brings back the exported users and stays signed in', async ({ page, request }) => {
    const token = await apiLogin(request, SUPER_ADMIN)
    const name = uniqueName('backup-user')
    const { id } = await createUser(request, token, name)

    await openAs(page, SUPER_ADMIN, '/users')
    await page.getByRole('link', { name: 'Backup' }).click()
    await expect(page).toHaveURL('/backup')
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export' }).click()
    const download = await downloading
    expect(download.suggestedFilename()).toMatch(/^easy-xray-backup-\d{8}-\d{6}\.zip$/)
    const zip = await readFile(await download.path())

    await deleteUser(request, token, id)
    await page.getByLabel('Backup file').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: zip })
    await page.getByRole('alertdialog', { name: 'Import backup.zip?' }).getByRole('button', { name: 'Import' }).click()
    await page.getByRole('alertdialog', { name: 'Import finished' }).getByRole('button', { name: 'OK' }).click()

    await expect(page.getByText(name).first()).toBeVisible()
    await expect(page).toHaveURL('/users')
    await deleteUser(request, token, id)
  })

  test('a file that is not a backup is refused', async ({ page }) => {
    await openAs(page, SUPER_ADMIN, '/backup')
    await page.getByLabel('Backup file').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('nope') })
    await page.getByRole('alertdialog', { name: 'Import backup.zip?' }).getByRole('button', { name: 'Import' }).click()

    await expect(page.getByRole('alert')).toContainText('not a valid zip')
    await expect(page).toHaveURL('/backup')
  })

  test('the page cannot be left while importing, so a failure is seen', async ({ page }) => {
    await openAs(page, SUPER_ADMIN, '/backup')
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route('**/api/v1/backup', async (route) => { await held; await route.continue() })
    await page.getByLabel('Backup file').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('nope') })
    await page.getByRole('alertdialog', { name: 'Import backup.zip?' }).getByRole('button', { name: 'Import' }).click()

    await expect(page.getByText('Importing…')).toBeVisible()
    // The overlay covers the navigation, so a click on it goes nowhere.
    const link = (await page.getByRole('link', { name: 'Users' }).boundingBox())!
    await page.mouse.click(link.x + link.width / 2, link.y + link.height / 2)
    await expect(page).toHaveURL('/backup')
    release()

    await expect(page.getByRole('alert')).toContainText('not a valid zip')
  })

  test('going back during an import still reloads the app and shows the result', async ({ page }) => {
    await openAs(page, SUPER_ADMIN, '/users')
    await page.getByRole('link', { name: 'Backup' }).click()
    const release = await startHeldImport(page)
    await expect(page.getByText('Importing…')).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL('/users')
    await page.evaluate(() => { document.documentElement.dataset.beforeReload = 'true' })
    release()

    const result = page.getByRole('alertdialog', { name: 'Import finished' })
    await expect(result).toContainText('Xray did not accept the new config: test warning')
    await expect(page.locator('html')).not.toHaveAttribute('data-before-reload')
  })

  test('the import result only closes when acknowledged', async ({ page }) => {
    await openAs(page, SUPER_ADMIN, '/backup')
    const release = await startHeldImport(page)
    release()
    const result = page.getByRole('alertdialog', { name: 'Import finished' })
    await expect(result).toBeVisible()
    // Clicks right after opening are ignored in every dialog, which would hide a failure here.
    await page.waitForTimeout(600)

    await page.mouse.click(5, 5)
    await expect(result).toBeVisible()

    // Selecting the text and letting go outside the dialog.
    const text = (await result.getByText('Imported 2 users').boundingBox())!
    await page.mouse.move(text.x + 5, text.y + 5)
    await page.mouse.down()
    await page.mouse.move(5, 5)
    await page.mouse.up()
    await expect(result).toBeVisible()

    await result.getByRole('button', { name: 'OK' }).click()
    await expect(result).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible()
    await expect(result).toHaveCount(0)
  })

  test('a normal admin has no Backup page', async ({ page, request }) => {
    const superToken = await apiLogin(request, SUPER_ADMIN)
    const credentials = await createActiveAdmin(request, superToken, uniqueName('backup-admin'))
    const token = await openAs(page, credentials, '/users')

    await expect(page.getByRole('link', { name: 'Backup' })).toHaveCount(0)
    await page.goto('/backup')
    await expect(page).toHaveURL('/users')
    expect((await request.get('/api/v1/backup', { headers: authHeader(token) })).status()).toBe(403)

    await deleteAdmin(request, superToken, credentials.username)
  })
})
