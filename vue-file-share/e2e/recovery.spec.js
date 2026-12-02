import { expect, test } from '@playwright/test'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'

const turnstileScript = `
  const widgets = new Map(); let id = 0;
  window.turnstile = {
    render(container, options) {
      const key = String(++id);
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = 'Test verification';
      button.dataset.testid = 'turnstile-verify';
      button.onclick = () => options.callback('browser-test-token-' + key);
      container.appendChild(button); widgets.set(key, container); return key;
    },
    remove(key) { widgets.get(key)?.replaceChildren(); widgets.delete(key); },
    reset() {},
  };
  const callback = new URL(document.currentScript.src).searchParams.get('onload');
  window[callback]();
`

async function fixture(page, { registration = true, role = null } = {}) {
  const state = { registration, configured: true, uploads: [], calls: [], failedPickup: false }
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === 'http://127.0.0.1:5174'
      ? route.continue()
      : route.abort(),
  )
  await page.route('https://challenges.cloudflare.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: turnstileScript }),
  )
  await page.route('https://placehold.co/**', (route) => route.abort())
  if (role)
    await page.addInitScript((role) => {
      localStorage.setItem('token', 'local-browser-test-session')
      localStorage.setItem('user', JSON.stringify({ username: 'alice', name: 'Alice', role }))
    }, role)
  const apiOrigin = new URL(process.env.E2E_API_BASE_URL || 'http://localhost:8787').origin
  await page.route(
    (url) => url.pathname.startsWith('/api/') || url.origin === apiOrigin,
    async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const path = url.pathname.replace(/^\/api/, '')
      const data = request.headers()['content-type']?.includes('application/json')
        ? request.postDataJSON()
        : null
      state.calls.push({
        path,
        method: request.method(),
        data,
        headers: request.headers(),
        search: url.search,
      })
      let body
      let status = 200
      if (path === '/public-config') body = { registrationEnabled: state.registration }
      else if (path === '/admin/settings') {
        if (request.method() === 'POST') state.registration = data.registration_enabled === 'true'
        body = { registration_enabled: state.registration ? 'true' : 'false' }
      } else if (path === '/admin/private-token') {
        if (request.method() === 'POST') state.configured = !!data.token
        body = { configured: state.configured, ok: true }
      } else if (path === '/admin/audit')
        body = { auditEvents: [], pagination: { page: 1, total: 0, totalPages: 0, limit: 50 } }
      else if (path === '/user/stats')
        body = {
          stats: { total_files: state.uploads.length },
          recentActivity: [],
          expiredFiles: [],
        }
      else if (path === '/myfiles') body = { files: state.uploads, page: 1, limit: 10 }
      else if (path === '/upload-limits')
        body = { maxFileSize: 104857600, maxFilesPerUpload: 10, maxTotalSizePerUpload: 524288000 }
      else if (path === '/upload') {
        const n = state.uploads.length + 1
        const token = 'uploaded-' + n
        const code = 'ABCD234' + n
        state.uploads.push({
          token,
          file: 'file' + n + '.txt',
          pickupCode: code,
          fileSize: 5,
          remainingDownloads: 5,
          downloads: 0,
          createdAt: new Date().toISOString(),
        })
        body = { link: 'http://127.0.0.1:5174/r/' + token, pickupCode: code }
      } else if (path === '/pickup') {
        status = state.failedPickup ? 429 : 200
        body = state.failedPickup
          ? { error: 'Too many attempts' }
          : { valid: true, downloadToken: 'test-file' }
      } else if (path.startsWith('/public-status/'))
        body = {
          valid: true,
          fileName: 'hello.txt',
          fileSize: 5,
          downloadCount: 0,
          remainingDownloads: 5,
          neverExpires: true,
        }
      else if (path.startsWith('/r/')) {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain',
          headers: {
            'X-File-Name': 'hello.txt',
            'Content-Length': '5',
            'Access-Control-Expose-Headers': 'X-File-Name, Content-Length',
          },
          body: 'hello',
        })
        return
      } else if (path === '/auth/login') {
        status = 401
        body = { error: 'Invalid credentials' }
      } else {
        status = 404
        body = { error: 'Unhandled fixture route: ' + path }
      }
      await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )
  return { state, errors }
}

test('closed registration hides entry points and rejects a direct register route', async ({
  page,
}) => {
  const { errors } = await fixture(page, { registration: false })
  await page.goto('/')
  await expect(page.getByText('Public registration is currently closed.')).toBeVisible()
  await expect(page.locator('a[href="/register"]')).toHaveCount(0)
  await page.goto('/register')
  await expect(page).toHaveURL('http://127.0.0.1:5174/')
  await expect(page.getByLabel('Pickup code / 取件码')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('home-closed.png'), fullPage: true })
  expect(errors).toEqual([])
})

test('pickup uses a normalized code and a separate challenge for downloading', async ({ page }) => {
  const { state, errors } = await fixture(page)
  await page.goto('/')
  await page.getByLabel('Pickup code / 取件码').fill('abcd2345')
  const retrieve = page.getByRole('button', { name: 'Retrieve file / 取件' })
  await expect(retrieve).toBeDisabled()
  await page.getByTestId('turnstile-verify').click()
  await retrieve.click()
  await expect(page).toHaveURL(/\/r\/test-file$/)
  await expect(page.getByText('hello.txt')).toBeVisible()
  const pickup = state.calls.find((c) => c.path === '/pickup')
  expect(pickup.data.code).toBe('ABCD2345')
  const download = page.getByRole('button', { name: 'Download', exact: true })
  await expect(download).toBeDisabled()
  await page.getByTestId('turnstile-verify').click()
  const downloaded = page.waitForEvent('download')
  await download.click()
  expect((await downloaded).suggestedFilename()).toBe('hello.txt')
  const call = state.calls.find((c) => c.path === '/r/test-file')
  expect(call.headers['x-turnstile-token']).toBeTruthy()
  expect(call.headers['x-turnstile-token']).not.toBe(pickup.data.turnstileToken)
  expect(call.search).toBe('')
  expect(errors).toEqual([])
})

test('pickup throttling and invalid credentials both require a fresh challenge', async ({
  page,
}) => {
  const { state, errors } = await fixture(page)
  state.failedPickup = true
  await page.goto('/')
  await page.getByLabel('Pickup code / 取件码').fill('ABCD2345')
  await page.getByTestId('turnstile-verify').click()
  await page.getByRole('button', { name: 'Retrieve file / 取件' }).click()
  await expect(page.getByText('Too many attempts. Please wait before trying again.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retrieve file / 取件' })).toBeDisabled()
  await page.goto('/login')
  await page.getByLabel('Username').fill('alice')
  await page.getByLabel('Password', { exact: true }).fill('bad-password')
  await page.getByTestId('turnstile-verify').click()
  await page.getByRole('button', { name: 'Sign In', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeDisabled()
  await expect(page.getByTestId('turnstile-verify')).toBeVisible()
  expect(errors).toEqual([])
})

test('administrator saves the registration switch and rotates the agent key', async ({ page }) => {
  const { state, errors } = await fixture(page, { role: 'admin' })
  await page.goto('/dashboard')
  const settings = page.getByRole('region', { name: 'Site settings / 后台设置' })
  await expect(
    settings.getByText('A key is configured. Its value cannot be retrieved.'),
  ).toBeVisible()
  await settings.getByLabel('Allow public registration / 开放公开注册').uncheck()
  await settings.getByRole('button', { name: 'Save registration setting' }).click()
  await expect(settings.getByText('Registration setting saved.')).toBeVisible()
  expect(state.registration).toBe(false)
  await settings.getByRole('button', { name: 'Generate', exact: true }).click()
  const key = await settings.getByLabel('New key (16–256 characters)').inputValue()
  expect(key).toMatch(/^[0-9a-f]{64}$/)
  await settings.getByRole('button', { name: 'Save / rotate key' }).click()
  await expect(settings.getByLabel('New key (16–256 characters)')).toHaveValue('')
  expect(
    state.calls.find((c) => c.path === '/admin/private-token' && c.method === 'POST').data.token,
  ).toBe(key)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(key)
  await page.screenshot({ path: test.info().outputPath('admin-settings.png'), fullPage: true })
  expect(errors).toEqual([])
})

test('ordinary users see persistent single and multiple upload pickup codes but no admin controls', async ({
  page,
}) => {
  const { errors } = await fixture(page, { role: 'user' })
  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { name: 'Site settings / 后台设置' })).toHaveCount(0)
  const input = page.locator('input[type="file"]')
  await input.setInputFiles({
    name: 'file1.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('hello'),
  })
  await page.getByRole('button', { name: 'Upload 1 file', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Copy code', exact: true })).toBeVisible()
  await page.waitForTimeout(3200)
  await expect(page.getByRole('button', { name: 'Copy code', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Clear All', exact: true }).first().click()
  await input.setInputFiles([
    { name: 'file2.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
    { name: 'file3.txt', mimeType: 'text/plain', buffer: Buffer.from('world') },
  ])
  await page.getByRole('button', { name: 'Upload 2 files', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Copy code', exact: true })).toHaveCount(2)
  expect(errors).toEqual([])
})

test('pickup remains usable on a narrow mobile viewport', async ({ page }) => {
  const { errors } = await fixture(page, { registration: false })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByLabel('Pickup code / 取件码')).toBeVisible()
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  )
  expect(overflow).toBe(false)
  expect(errors).toEqual([])
})
