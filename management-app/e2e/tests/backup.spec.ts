import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { SUPER_ADMIN, apiLogin, authHeader, createActiveAdmin, createUser, deleteAdmin, deleteUser, openAs, uniqueName } from './helpers'

test.describe('Backup', () => {
  test('export, then import, brings back the exported users and signs out', async ({ page, request }) => {
    const token = await apiLogin(request, SUPER_ADMIN)
    const name = uniqueName('backup-user')
    const { id } = await createUser(request, token, name)

    await openAs(page, SUPER_ADMIN, '/users')
    await page.getByRole('button', { name: 'Settings' }).first().click()
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export' }).click()
    const download = await downloading
    expect(download.suggestedFilename()).toMatch(/^easy-xray-backup-\d{8}-\d{6}\.zip$/)
    const zip = await readFile(await download.path())

    await deleteUser(request, token, id)
    page.on('dialog', (dialog) => dialog.accept())
    await page.getByLabel('Backup file').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: zip })

    await expect(page).toHaveURL('/login')
    const newToken = await apiLogin(request, SUPER_ADMIN)
    const users = await (await request.get('/api/v1/users', { headers: authHeader(newToken) })).json() as { id: string }[]
    expect(users.map((u) => u.id)).toContain(id)
    await deleteUser(request, newToken, id)
  })

  test('a file that is not a backup is refused', async ({ page }) => {
    await openAs(page, SUPER_ADMIN, '/users')
    await page.getByRole('button', { name: 'Settings' }).first().click()
    page.on('dialog', (dialog) => dialog.accept())
    await page.getByLabel('Backup file').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('nope') })

    await expect(page.getByRole('alert')).toContainText('not a valid zip')
    await expect(page).toHaveURL('/users')
  })

  test('the dialog stays open while importing, so a failure is seen', async ({ page }) => {
    await openAs(page, SUPER_ADMIN, '/users')
    await page.getByRole('button', { name: 'Settings' }).first().click()
    page.on('dialog', (dialog) => dialog.accept())
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route('**/api/v1/backup', async (route) => { await held; await route.continue() })
    await page.getByLabel('Backup file').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('nope') })

    await expect(page.getByRole('button', { name: 'Importing…' })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.mouse.click(5, 5)
    await expect(page.getByRole('button', { name: 'Close settings' })).toBeDisabled()
    release()

    await expect(page.getByRole('alert')).toContainText('not a valid zip')
  })

  test('a normal admin has no backup controls', async ({ page, request }) => {
    const superToken = await apiLogin(request, SUPER_ADMIN)
    const credentials = await createActiveAdmin(request, superToken, uniqueName('backup-admin'))
    const token = await openAs(page, credentials, '/users')

    await page.getByRole('button', { name: 'Settings' }).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Export' })).toHaveCount(0)
    expect((await request.get('/api/v1/backup', { headers: authHeader(token) })).status()).toBe(403)

    await deleteAdmin(request, superToken, credentials.username)
  })
})
