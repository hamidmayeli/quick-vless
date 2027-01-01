import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { SUPER_ADMIN, apiLogin, authHeader, createActiveAdmin, createUser, deleteAdmin, deleteUser, openAs, uniqueName } from './helpers'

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
