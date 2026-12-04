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
  if (callback) window[callback]();
`

const captchalaScript = `
  let count = 0;
  window.loadCaptchala = callback => callback();
  window.Captchala = {
    init(options) {
      let success, expired, error, container;
      let close, token = options.serverToken, spent = false;
      const id = ++count;
      const mountControls = element => {
        container = element;
        for (const [name, callback] of [
          ['verify', () => success({ token: 'pt_browser_' + id })],
          ['expire', () => expired()],
          ['error', () => error()],
          ['reject', () => error('refused', { code: 'verify_failed', class: 'blocked', retryable: false, willRetry: false })],
          ['close', () => { container.remove(); close(); }],
          ['renew', async () => {
            error('used', { code: 'server_token_invalid', class: 'server_token', reason: 'used', retryable: true, willRetry: true });
            try { token = window.__renewedServerToken = await options.serverTokenProvider(); }
            catch { error('renewal failed', { class: 'server_token', retryable: false, willRetry: false }); }
          }],
        ]) {
          const button = document.createElement('button');
          button.type = 'button'; button.textContent = 'Test ' + name;
          button.dataset.testid = 'captchala-' + name;
          button.onclick = callback; container.appendChild(button);
        }
      };
      const instance = {
        onSuccess(cb) { success = cb; return this; },
        onExpired(cb) { expired = cb; return this; },
        onError(cb) { error = cb; return this; },
        onClose(cb) { close = cb; return this; },
        async verify() {
          try {
            if (spent) {
              if (options.refreshExpired !== 'auto') throw new Error('spent token');
              token = window.__renewedServerToken = await options.serverTokenProvider();
            }
            window.__captchaStarts ||= [];
            window.__captchaStarts.push({ id, token });
            spent = true;
            const popup = document.createElement('div');
            document.body.appendChild(popup);
            mountControls(popup);
          } catch { error('token unavailable', { class: 'server_token', retryable: false, willRetry: false }); }
        },
        appendTo(element) {
          // Model the vendor's eager preload, so accidentally restoring it is observable.
          window.__captchaStarts ||= [];
          window.__captchaStarts.push({ id, token, preload: true });
          spent = true;
          mountControls(element);
          return this;
        },
        destroy() { container?.remove(); },
      };
      window.__captchaOptions = options;
      return instance;
    },
  };
`

const screenshot = (page, name) =>
  page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' })

const startCaptchala = (page) => page.getByRole('button', { name: /^Click to verify/ }).click()

for (const provider of ['turnstile', 'captchala']) {
  test(`${provider} protects all four public entrypoints with scene-specific proofs`, async ({
    page,
  }) => {
    const { state, errors } = await fixture(page, { mode: provider })
    const verify = async () => {
      if (provider === 'captchala') await startCaptchala(page)
      await page.getByTestId(`${provider}-verify`).click()
    }
    await page.goto('/')
    await page.getByLabel('Pickup code', { exact: true }).fill('abcd2345')
    await verify()
    await page.getByRole('button', { name: 'Retrieve file', exact: true }).click()
    await expect(page).toHaveURL(/\/r\/test-file$/)
    const download = page.getByRole('button', { name: 'Download', exact: true })
    await expect(download).toBeDisabled()
    await verify()
    const downloaded = page.waitForEvent('download')
    await download.click()
    expect((await downloaded).suggestedFilename()).toBe('hello.txt')
    await page.goto('/login')
    await page.getByLabel('Username', { exact: true }).fill('alice')
    await page.getByLabel('Password', { exact: true }).fill('incorrect-password')
    await verify()
    await page.getByRole('button', { name: 'Sign In', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeDisabled()
    await page.goto('/register')
    await page.getByLabel('Full Name', { exact: true }).fill('Alice')
    await page.getByLabel('Username', { exact: true }).fill('alice')
    await page.getByLabel('Password', { exact: true }).fill('test-password-123')
    await page.getByLabel('Confirm Password', { exact: true }).fill('test-password-123')
    await verify()
    await page.getByRole('button', { name: 'Create Account', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Create Account', exact: true })).toBeDisabled()
    for (const path of ['/pickup', '/auth/login', '/auth/register']) {
      const call = state.calls.find((c) => c.path === path)
      expect(call?.data.captcha.provider).toBe(provider)
      expect(call.data.captcha.token).toBeTruthy()
      expect(call.data.turnstileToken).toBeUndefined()
    }
    const downloadCall = state.calls.find((c) => c.path === '/r/test-file')
    expect(downloadCall.headers['x-captcha-provider']).toBe(provider)
    expect(downloadCall.search).toBe('')
    for (const action of ['login', 'register', 'pickup', 'download'])
      expect(
        state.calls.some((c) => c.path === '/captcha/config' && c.search === '?action=' + action),
      ).toBe(true)
    expect(errors).toEqual([])
  })
}

for (const [country, provider] of [
  ['CN', 'captchala'],
  ['HK', 'turnstile'],
  ['US', 'turnstile'],
]) {
  test(`automatic ${country} configuration renders ${provider} in both mobile languages`, async ({
    page,
  }) => {
    const { errors } = await fixture(page, { mode: 'auto', country, locale: null })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    for (const language of ['中文', 'EN']) {
      await page.getByRole('button', { name: language, exact: true }).click()
      await expect(
        provider === 'captchala'
          ? page.getByRole('button', { name: /^(Click to verify|点击开始验证)/ })
          : page.getByTestId('turnstile-verify'),
      ).toBeVisible()
      await expect(
        page.getByTestId(`${provider === 'turnstile' ? 'captchala' : 'turnstile'}-verify`),
      ).toHaveCount(0)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      if (provider === 'captchala')
        expect(await page.evaluate(() => window.__captchaOptions)).toMatchObject({
          serverToken: 'sct_browser_fixture',
          action: 'pickup',
          product: 'popup',
          refreshExpired: 'auto',
          offlineFallback: false,
        })
    }
    await screenshot(page, `verification-${country}-mobile.png`)
    expect(errors).toEqual([])
  })
}

test('administrator saves all three verification modes without reopening registration', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { role: 'admin', registration: false })
  await page.goto('/dashboard')
  await page.getByRole('tab', { name: 'Site settings', exact: true }).click()
  for (const label of ['Captcha.la', 'Automatic by region', 'Cloudflare Turnstile']) {
    await page.getByRole('radio', { name: label, exact: true }).check()
    await page.getByRole('button', { name: 'Save verification setting', exact: true }).click()
    await expect(
      page.getByText('Verification setting saved. New requests use the selected mode.'),
    ).toBeVisible()
    expect(state.registration).toBe(false)
  }
  expect(
    state.calls
      .filter((c) => c.path === '/admin/settings' && c.method === 'POST')
      .map((c) => c.data),
  ).toEqual([
    { captcha_mode: 'captchala' },
    { captcha_mode: 'auto' },
    { captcha_mode: 'turnstile' },
  ])
  expect(errors).toEqual([])
})

test('Captcha.la network errors and expiration clear the proof and never auto-switch to CF', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { mode: 'captchala' })
  state.sdkFault = true
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('Human verification could not be loaded')
  await expect(page.getByRole('button', { name: 'Retrieve file', exact: true })).toBeDisabled()
  await expect(page.getByTestId('turnstile-verify')).toHaveCount(0)
  state.sdkFault = false
  await page.getByRole('button', { name: 'Retry verification', exact: true }).click()
  await page.getByLabel('Pickup code', { exact: true }).fill('ABCD2345')
  await startCaptchala(page)
  await page.getByTestId('captchala-verify').click()
  await expect(page.getByRole('button', { name: 'Retrieve file', exact: true })).toBeEnabled()
  await page.getByTestId('captchala-expire').click()
  await expect(page.getByRole('button', { name: 'Retrieve file', exact: true })).toBeDisabled()
  await expect(page.getByRole('alert')).toHaveText('Token expired, please try again')
  await expect(page.getByTestId('captchala-verify')).toHaveCount(0)
  expect(state.calls.filter((c) => c.path === '/pickup')).toHaveLength(0)
  expect(errors).toEqual([])
})

test('rate-limited configuration honors Retry-After and requires manual retry', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { mode: 'captchala' })
  state.configStatus = 429
  await page.goto('/')
  await expect(
    page.getByRole('button', { name: 'Please wait before trying again.', exact: true }),
  ).toBeDisabled()
  state.configStatus = 200
  await expect(page.getByRole('button', { name: 'Retry verification', exact: true })).toBeEnabled()
  expect(state.calls.filter((c) => c.path === '/captcha/config')).toHaveLength(1)
  await page.getByRole('button', { name: 'Retry verification', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Click to verify/ })).toBeVisible()
  expect(errors).toEqual([])
})

test('Captcha.la renews used single-use tokens without enabling the form or remounting the widget', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { mode: 'captchala' })
  state.rotateTokens = true
  await page.goto('/')
  await page.getByLabel('Pickup code', { exact: true }).fill('ABCD2345')
  const submit = page.getByRole('button', { name: 'Retrieve file', exact: true })
  await startCaptchala(page)
  await page.getByTestId('captchala-verify').click()
  await expect(submit).toBeEnabled()
  await page.getByTestId('captchala-renew').click()
  await expect(submit).toBeDisabled()
  await expect
    .poll(() => page.evaluate(() => window.__renewedServerToken))
    .toBe('sct_browser_fixture2')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByTestId('captchala-verify')).toBeVisible()
  expect(state.calls.filter((c) => c.path === '/captcha/config')).toHaveLength(2)
  expect(state.calls.filter((c) => c.path === '/pickup')).toHaveLength(0)
  await page.getByTestId('captchala-verify').click()
  await submit.click()
  await expect(page).toHaveURL(/\/r\/test-file$/)
  expect(state.calls.find((c) => c.path === '/pickup').data.captcha).toEqual({
    provider: 'captchala',
    token: 'pt_browser_1',
  })
  expect(errors).toEqual([])
})

test('Captcha.la stops after three renewals instead of minting tokens in a loop', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { mode: 'captchala' })
  state.rotateTokens = true
  await page.goto('/')
  await startCaptchala(page)
  for (let n = 2; n <= 4; n++) {
    await page.getByTestId('captchala-renew').click()
    await expect
      .poll(() => page.evaluate(() => window.__renewedServerToken))
      .toBe('sct_browser_fixture' + n)
  }
  await page.getByTestId('captchala-renew').click()
  await expect(page.getByRole('alert')).toContainText('Human verification could not be loaded')
  await expect(page.getByTestId('captchala-renew')).toHaveCount(0)
  await expect(page.getByTestId('turnstile-verify')).toHaveCount(0)
  expect(state.calls.filter((c) => c.path === '/captcha/config')).toHaveLength(4)
  expect(state.calls.filter((c) => c.path === '/pickup')).toHaveLength(0)
  expect(errors).toEqual([])
})

test('Captcha.la reports verification refusal without mislabeling it as SDK loading failure', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { mode: 'captchala' })
  await page.goto('/')
  await startCaptchala(page)
  await page.getByTestId('captchala-reject').click()
  await expect(page.getByRole('alert')).toHaveText('Verification failed')
  await expect(page.getByRole('button', { name: 'Retrieve file', exact: true })).toBeDisabled()
  expect(state.calls.filter((c) => c.path === '/pickup')).toHaveLength(0)
  expect(errors).toEqual([])
})

test('Captcha.la renewal preserves issuer cooldown and never submits a previously valid proof', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { mode: 'captchala' })
  await page.goto('/')
  await page.getByLabel('Pickup code', { exact: true }).fill('ABCD2345')
  await startCaptchala(page)
  await page.getByTestId('captchala-verify').click()
  state.configStatus = 429
  await page.getByTestId('captchala-renew').click()
  await expect(
    page.getByRole('button', { name: 'Please wait before trying again.', exact: true }),
  ).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Retrieve file', exact: true })).toBeDisabled()
  await expect(page.getByTestId('turnstile-verify')).toHaveCount(0)
  state.configStatus = 200
  await expect(page.getByRole('button', { name: 'Retry verification', exact: true })).toBeEnabled()
  expect(state.calls.filter((c) => c.path === '/captcha/config')).toHaveLength(2)
  expect(state.calls.filter((c) => c.path === '/pickup')).toHaveLength(0)
  expect(errors).toEqual([])
})

test('Captcha.la starts only on a user gesture and uses a fresh instance after a refused first attempt', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { mode: 'captchala' })
  state.rotateTokens = true
  await page.goto('/')
  const trigger = page.getByRole('button', { name: /^Click to verify/ })
  await expect(trigger).toBeEnabled()
  expect(await page.evaluate(() => window.__captchaStarts || [])).toEqual([])
  await startCaptchala(page)
  await page.getByTestId('captchala-reject').click()
  await expect(page.getByRole('alert')).toHaveText('Verification failed')
  await page.getByRole('button', { name: 'Retry verification', exact: true }).click()
  await expect(trigger).toBeEnabled()
  expect(await page.evaluate(() => window.__captchaStarts)).toHaveLength(1)
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('captchala-verify')).toBeVisible()
  expect(await page.evaluate(() => window.__captchaStarts)).toEqual([
    { id: 1, token: 'sct_browser_fixture1' },
    { id: 2, token: 'sct_browser_fixture2' },
  ])
  await expect(page.getByRole('button', { name: 'Retrieve file', exact: true })).toBeDisabled()
  await page.getByLabel('Pickup code', { exact: true }).fill('ABCD2345')
  await page.getByTestId('captchala-verify').click()
  await expect(page.getByRole('button', { name: 'Retrieve file', exact: true })).toBeEnabled()
  expect(state.calls.filter((c) => c.path === '/captcha/config')).toHaveLength(2)
  expect(errors).toEqual([])
})

test('Captcha.la close and reopen renews a spent token before the next challenge and blocks double starts', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { mode: 'captchala' })
  state.rotateTokens = true
  await page.goto('/')
  await startCaptchala(page)
  await expect(page.getByRole('button', { name: /^Verifying/ })).toBeDisabled()
  await page.getByTestId('captchala-close').click()
  await expect(page.getByRole('button', { name: /^Click to verify/ })).toBeEnabled()
  expect(state.calls.filter((c) => c.path === '/captcha/config')).toHaveLength(1)
  await startCaptchala(page)
  await expect(page.getByTestId('captchala-verify')).toBeVisible()
  expect(await page.evaluate(() => window.__captchaStarts)).toEqual([
    { id: 1, token: 'sct_browser_fixture1' },
    { id: 1, token: 'sct_browser_fixture2' },
  ])
  expect(state.calls.filter((c) => c.path === '/captcha/config')).toHaveLength(2)
  expect(state.calls.filter((c) => c.path === '/pickup')).toHaveLength(0)
  expect(errors).toEqual([])
})

async function fixture(
  page,
  { registration = true, role = null, locale = 'en', mode = 'turnstile', country = 'US' } = {},
) {
  const state = {
    registration,
    configured: true,
    uploads: [],
    calls: [],
    failedPickup: false,
    mode,
    country,
    sdkFault: false,
    configStatus: 200,
  }
  const errors = []
  if (locale)
    await page.addInitScript((locale) => {
      if (!localStorage.getItem('r2-fileshare-locale'))
        localStorage.setItem('r2-fileshare-locale', locale)
    }, locale)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === 'http://127.0.0.1:5174'
      ? route.continue()
      : route.abort(),
  )
  await page.route('https://challenges.cloudflare.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: turnstileScript }),
  )
  await page.route('https://cdn.captcha-cdn.net/**', (route) =>
    state.sdkFault
      ? route.abort()
      : route.fulfill({ contentType: 'application/javascript', body: captchalaScript }),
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
      else if (path === '/captcha/config') {
        const provider =
          state.mode === 'auto' ? (state.country === 'CN' ? 'captchala' : 'turnstile') : state.mode
        status = state.configStatus
        body =
          status === 200
            ? {
                provider,
                action: url.searchParams.get('action'),
                siteKey: 'fixture',
                ...(provider === 'captchala'
                  ? {
                      serverToken:
                        'sct_browser_fixture' +
                        (state.rotateTokens
                          ? state.calls.filter((c) => c.path === '/captcha/config').length
                          : ''),
                    }
                  : {}),
              }
            : { error: 'Too many requests' }
      } else if (path === '/admin/settings') {
        if (request.method() === 'POST') {
          if (Object.hasOwn(data, 'registration_enabled'))
            state.registration = data.registration_enabled === 'true'
          if (Object.hasOwn(data, 'captcha_mode')) state.mode = data.captcha_mode
        }
        body = {
          registration_enabled: state.registration ? 'true' : 'false',
          captcha_mode: state.mode,
          captcha_configured: { turnstile: true, captchala: true },
        }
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
      } else if (path === '/auth/register') {
        status = 400
        body = { error: 'Unable to register with the provided details' }
      } else {
        status = 404
        body = { error: 'Unhandled fixture route: ' + path }
      }
      await route.fulfill({
        status,
        contentType: 'application/json',
        headers:
          status === 429
            ? { 'Retry-After': '1', 'Access-Control-Expose-Headers': 'Retry-After' }
            : {},
        body: JSON.stringify(body),
      })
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
  await expect(page.getByLabel('Pickup code', { exact: true })).toBeVisible()
  await screenshot(page, 'home-closed.png')
  expect(errors).toEqual([])
})

test('homepage fits screenshot-sized viewports with no duplicate authentication links', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { locale: null })
  for (const viewport of [
    { width: 1920, height: 911 },
    { width: 1272, height: 911 },
  ]) {
    await page.setViewportSize(viewport)
    for (const registration of [true, false]) {
      state.registration = registration
      await page.goto('/')
      await expect(page.locator('header a[href="/register"]')).toHaveCount(registration ? 1 : 0)
      await expect(page.locator('a[href="/login"]')).toHaveCount(1)
      await expect(page.locator('main a[href="/login"], main a[href="/register"]')).toHaveCount(0)
      // Reserve the full height of a real Turnstile widget, not just the fixture button.
      await page.addStyleTag({ content: '[data-testid="turnstile-verify"] { height: 65px; }' })
      for (const language of ['中文', 'EN']) {
        await page.getByRole('button', { name: language, exact: true }).click()
        await expect(page.getByTestId('turnstile-verify')).toBeVisible()
        const dimensions = await page.evaluate(() => ({
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          overflowY: window.getComputedStyle(document.documentElement).overflowY,
        }))
        expect(dimensions.width).toBeLessThanOrEqual(dimensions.viewportWidth)
        expect(dimensions.height).toBeLessThanOrEqual(dimensions.viewportHeight)
        expect(dimensions.overflowY).not.toBe('hidden')
        await expect(
          page.getByRole('heading', {
            name: language === '中文' ? '便捷取件' : 'Simple Pickup',
            exact: true,
          }),
        ).toBeInViewport()
      }
    }
  }
  await screenshot(page, 'home-compact-desktop.png')
  expect(errors).toEqual([])
})

test('pickup uses a normalized code and a separate challenge for downloading', async ({ page }) => {
  const { state, errors } = await fixture(page)
  await page.goto('/')
  await page.getByLabel('Pickup code', { exact: true }).fill('abcd2345')
  const retrieve = page.getByRole('button', { name: 'Retrieve file', exact: true })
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
  expect(call.headers['x-captcha-provider']).toBe('turnstile')
  expect(call.headers['x-captcha-token']).toBeTruthy()
  expect(call.headers['x-captcha-token']).not.toBe(pickup.data.captcha.token)
  expect(call.search).toBe('')
  expect(errors).toEqual([])
})

test('pickup throttling and invalid credentials both require a fresh challenge', async ({
  page,
}) => {
  const { state, errors } = await fixture(page)
  state.failedPickup = true
  await page.goto('/')
  await page.getByLabel('Pickup code', { exact: true }).fill('ABCD2345')
  await page.getByTestId('turnstile-verify').click()
  await page.getByRole('button', { name: 'Retrieve file', exact: true }).click()
  await expect(page.getByText('Too many attempts. Please wait before trying again.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retrieve file', exact: true })).toBeDisabled()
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
  await page.getByRole('tab', { name: 'Site settings', exact: true }).click()
  const settings = page.getByRole('region', { name: 'Site settings', exact: true })
  await settings.getByLabel('Allow public registration').uncheck()
  await settings.getByRole('button', { name: 'Save registration setting' }).click()
  await expect(settings.getByText('Registration setting saved.')).toBeVisible()
  expect(state.registration).toBe(false)
  await page.getByRole('tab', { name: 'Transfer key', exact: true }).click()
  const keyPanel = page.getByRole('region', { name: 'Agent transfer key', exact: true })
  await expect(
    keyPanel.getByText('A key is configured. Its value cannot be retrieved.'),
  ).toBeVisible()
  await keyPanel.getByRole('button', { name: 'Generate', exact: true }).click()
  const key = await keyPanel.getByLabel('New key (16–256 characters)').inputValue()
  expect(key).toMatch(/^[0-9a-f]{64}$/)
  await keyPanel.getByRole('button', { name: 'Save / rotate key' }).click()
  await expect(keyPanel.getByLabel('New key (16–256 characters)')).toHaveValue('')
  expect(
    state.calls.find((c) => c.path === '/admin/private-token' && c.method === 'POST').data.token,
  ).toBe(key)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(key)
  await screenshot(page, 'admin-settings.png')
  expect(errors).toEqual([])
})

test('ordinary users see persistent single and multiple upload pickup codes but no admin controls', async ({
  page,
}) => {
  const { errors } = await fixture(page, { role: 'user' })
  await page.goto('/dashboard')
  await expect(page.getByRole('tablist', { name: 'Dashboard sections' })).toHaveCount(0)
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
  await expect(page.getByLabel('Pickup code', { exact: true })).toBeVisible()
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  )
  expect(overflow).toBe(false)
  expect(errors).toEqual([])
})

test('Chinese is the default; language switching keeps form input, refreshes verification and persists', async ({
  page,
}) => {
  const { errors } = await fixture(page, { locale: null })
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.getByRole('heading', { name: '取件码取件', exact: true })).toBeVisible()
  await expect(page.getByText('Retrieve a file')).toHaveCount(0)
  await page.getByLabel('取件码', { exact: true }).fill('ABCD2345')
  await page.getByTestId('turnstile-verify').click()
  await expect(page.getByRole('button', { name: '取件', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: 'EN', exact: true }).click()
  await expect(page.getByLabel('Pickup code', { exact: true })).toHaveValue('ABCD2345')
  await expect(page.getByRole('button', { name: 'Retrieve file', exact: true })).toBeDisabled()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Retrieve a file', exact: true })).toBeVisible()
  await page.goto('/login')
  await page.getByLabel('Username').fill('alice')
  await page.getByLabel('Password', { exact: true }).fill('retained-input')
  await page.getByRole('button', { name: '中文', exact: true }).click()
  await expect(page.getByLabel('用户名')).toHaveValue('alice')
  await expect(page.getByLabel('密码', { exact: true })).toHaveValue('retained-input')
  await expect(page.getByRole('heading', { name: '欢迎回来' })).toBeVisible()
  await screenshot(page, 'login-zh.png')
  expect(errors).toEqual([])
})

test('admin tabs are lazy, keyboard accessible, and retain upload selection and unsaved key', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { role: 'admin', locale: null })
  await page.goto('/dashboard')
  const files = page.getByRole('tab', { name: '文件管理', exact: true })
  await expect(files).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tabpanel', { name: '文件管理', exact: true })).toBeVisible()
  expect(state.calls.some((call) => call.path.startsWith('/admin/'))).toBe(false)
  await page.locator('input[type="file"]').setInputFiles({
    name: '保留的文件.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('local test'),
  })
  await files.press('ArrowRight')
  const settings = page.getByRole('tab', { name: '网站设置', exact: true })
  await expect(settings).toBeFocused()
  await expect(page.getByRole('tabpanel', { name: '网站设置', exact: true })).toBeVisible()
  await expect(page.getByLabel('开放公开注册')).toBeChecked()
  await page.getByRole('button', { name: '保存注册设置' }).click()
  await expect(page.getByRole('status')).toHaveText('注册设置已保存。')
  await screenshot(page, 'settings-zh.png')
  await settings.press('ArrowRight')
  const keyTab = page.getByRole('tab', { name: '传输密钥', exact: true })
  await expect(keyTab).toBeFocused()
  await page.getByRole('button', { name: '生成密钥', exact: true }).click()
  const key = await page.getByLabel('新密钥（16–256 个字符）').inputValue()
  expect(key).toMatch(/^[0-9a-f]{64}$/)
  await keyTab.press('End')
  await expect(page.getByRole('tab', { name: '审计日志', exact: true })).toBeFocused()
  await expect(page.getByText('暂无审计记录')).toBeVisible()
  await expect(page.getByText('第 0–0 条，共 0 条')).toBeVisible()
  await page.getByRole('tab', { name: '审计日志', exact: true }).press('Home')
  await expect(files).toBeFocused()
  await expect(page.getByRole('button', { name: '上传 1 个文件', exact: true })).toBeVisible()
  await expect(page.getByText('保留的文件.txt', { exact: true })).toBeVisible()
  await screenshot(page, 'dashboard-zh.png')
  await keyTab.click()
  await expect(page.getByLabel('新密钥（16–256 个字符）')).toHaveValue(key)
  await page.getByRole('button', { name: 'EN', exact: true }).click()
  await expect(page.getByLabel('New key (16–256 characters)')).toHaveValue(key)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(key)
  expect(
    state.calls.filter((call) => call.path === '/admin/private-token' && call.method === 'GET'),
  ).toHaveLength(1)
  expect(errors).toEqual([])
})

test('Chinese pickup errors remain localized after a language switch and download has a separate challenge', async ({
  page,
}) => {
  const { state, errors } = await fixture(page, { locale: null })
  state.failedPickup = true
  await page.goto('/')
  await page.getByLabel('取件码', { exact: true }).fill('ABCD2345')
  await page.getByTestId('turnstile-verify').click()
  await page.getByRole('button', { name: '取件', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('尝试次数过多，请稍后重试。')
  await page.getByRole('button', { name: 'EN', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Too many attempts. Please wait before trying again.',
  )
  await page.getByRole('button', { name: '中文', exact: true }).click()
  state.failedPickup = false
  await page.getByTestId('turnstile-verify').click()
  await page.getByRole('button', { name: '取件', exact: true }).click()
  await expect(page.getByRole('heading', { name: '文件下载', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '下载', exact: true })).toBeDisabled()
  await screenshot(page, 'download-zh.png')
  expect(errors).toEqual([])
})

test('registration fields switch languages without losing values', async ({ page }) => {
  const { errors } = await fixture(page, { locale: null })
  await page.goto('/register')
  await expect(page.getByRole('heading', { name: '创建账号' })).toBeVisible()
  await page.getByLabel('昵称', { exact: true }).fill('阿兰')
  await page.getByLabel('用户名', { exact: true }).fill('alice')
  await page.getByLabel('密码', { exact: true }).fill('test-password-123')
  await page.getByLabel('确认密码', { exact: true }).fill('test-password-123')
  await page.getByRole('button', { name: 'EN', exact: true }).click()
  await expect(page.getByLabel('Full Name', { exact: true })).toHaveValue('阿兰')
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue('alice')
  await expect(page.getByLabel('Confirm Password', { exact: true })).toHaveValue(
    'test-password-123',
  )
  await expect(page.getByRole('button', { name: 'Create Account', exact: true })).toBeDisabled()
  expect(errors).toEqual([])
})

test('Chinese and English admin tabs fit mobile screens without page overflow', async ({
  page,
}) => {
  const { errors } = await fixture(page, { role: 'admin', locale: null })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/dashboard')
  const noOverflow = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  await noOverflow()
  await page.getByRole('tab', { name: '网站设置', exact: true }).click()
  await expect(page.getByLabel('开放公开注册')).toBeVisible()
  await noOverflow()
  await screenshot(page, 'mobile-settings-zh.png')
  await page.getByRole('tab', { name: '传输密钥', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Agent 传输密钥', exact: true })).toBeVisible()
  await expect(
    page.getByText('Agent 上传与下载共用此密钥，原上传密钥可直接继续使用。', { exact: true }),
  ).toBeVisible()
  await expect(page.getByText(/GET .*\/download\/private\?code=ABCD2345/)).toBeVisible()
  await expect(
    page.getByText(/GET .*\/download\/private\?link=<URL_ENCODED_SHARE_LINK>/),
  ).toBeVisible()
  await noOverflow()
  await screenshot(page, 'mobile-key-zh.png')
  await page.getByRole('button', { name: 'EN', exact: true }).click()
  await page.getByRole('tab', { name: 'Transfer key', exact: true }).click()
  await expect(page.getByLabel('New key (16–256 characters)')).toBeVisible()
  await expect(
    page.getByText(
      'One key for agent uploads and downloads. Your existing upload key keeps working.',
      {
        exact: true,
      },
    ),
  ).toBeVisible()
  await noOverflow()
  await screenshot(page, 'mobile-key-en.png')
  await page.getByRole('tab', { name: 'Audit log', exact: true }).click()
  await expect(page.getByLabel('Action Filter')).toBeVisible()
  await noOverflow()
  expect(errors).toEqual([])
})

test('default Chinese homepage fits a narrow viewport in both languages', async ({ page }) => {
  const { errors } = await fixture(page, { locale: null })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByLabel('取件码', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await screenshot(page, 'home-mobile-zh.png')
  await page.getByRole('button', { name: 'EN', exact: true }).click()
  await expect(page.getByLabel('Pickup code', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  expect(errors).toEqual([])
})
