import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import HumanVerification from '../src/components/HumanVerification.vue'
import AdminSettings from '../src/components/AdminSettings.vue'
import { setLocale } from '../src/i18n'
import { createPinia } from 'pinia'

const api = vi.hoisted(() => ({
  getCaptchaConfig: vi.fn(),
  getSettings: vi.fn(),
  updateCaptchaMode: vi.fn(),
  getPrivateTokenStatus: vi.fn(),
}))
vi.mock('../src/services/api', () => ({ publicAPI: api, adminAPI: api }))
const widgets = {
  TurnstileWidget: {
    props: ['siteKey', 'action', 'language'],
    emits: ['verify', 'expired', 'error'],
    template: '<div data-provider="turnstile" />',
  },
  CaptchalaWidget: {
    props: ['appKey', 'serverToken', 'serverTokenProvider', 'action', 'language'],
    emits: ['verify', 'expired', 'error', 'invalidate'],
    template: '<div data-provider="captchala" />',
  },
}
const mounted = []
const response = (provider = 'turnstile', action = 'login') => ({
  data: {
    provider,
    action,
    siteKey: 'fixture',
    ...(provider === 'captchala' ? { serverToken: 'sct_fixture' } : {}),
  },
})
function render(props = {}) {
  const wrapper = mount(HumanVerification, {
    props: { action: 'login', ...props },
    global: { stubs: widgets },
  })
  mounted.push(wrapper)
  return wrapper
}
const last = (wrapper) => wrapper.emitted('update:modelValue')?.at(-1)?.[0]
beforeEach(() => {
  vi.resetAllMocks()
  setLocale('en')
  api.getCaptchaConfig.mockImplementation((action) =>
    Promise.resolve(response('turnstile', action)),
  )
})
afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('human verification lifecycle', () => {
  it('shows a translated verification refusal instead of claiming the SDK failed to load', async () => {
    api.getCaptchaConfig.mockResolvedValue(response('captchala'))
    const wrapper = render()
    await flushPromises()
    wrapper.findComponent(widgets.CaptchalaWidget).vm.$emit('error', { rejected: true })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Verification failed')
    setLocale('zh-CN')
    await flushPromises()
    wrapper.findComponent(widgets.CaptchalaWidget).vm.$emit('error', { rejected: true })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('人机验证失败，请重试')
    expect(last(wrapper)).toBeNull()
  })

  it('renews a consumed server token in the same widget and clears any existing proof', async () => {
    api.getCaptchaConfig.mockResolvedValueOnce(response('captchala'))
    const wrapper = render()
    await flushPromises()
    const widget = wrapper.findComponent(widgets.CaptchalaWidget)
    widget.vm.$emit('verify', 'pt_old')
    widget.vm.$emit('invalidate')
    expect(last(wrapper)).toBeNull()
    api.getCaptchaConfig.mockResolvedValueOnce({
      data: { ...response('captchala').data, serverToken: 'sct_new' },
    })
    const signal = new AbortController().signal
    await expect(widget.props('serverTokenProvider')(signal)).resolves.toBe('sct_new')
    await flushPromises()
    expect(api.getCaptchaConfig).toHaveBeenLastCalledWith('login', signal)
    expect(wrapper.findComponent(widgets.CaptchalaWidget).vm).toBe(widget.vm)
    expect(last(wrapper)).toBeNull()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    widget.vm.$emit('verify', 'pt_new')
    expect(last(wrapper)).toEqual({ provider: 'captchala', token: 'pt_new' })
  })

  it.each([
    { serverToken: 'sct_fixture' },
    { serverToken: 'pt_wrong_type' },
    { serverToken: 'sct_contains space' },
    { serverToken: 'sct_' + 'x'.repeat(2045) },
    { serverToken: 'sct_new', siteKey: 'different-app' },
    { serverToken: 'sct_new', action: 'register' },
    { serverToken: 'sct_new', provider: 'turnstile' },
  ])('rejects a repeated, malformed, or changed renewal config %j', async (overrides) => {
    api.getCaptchaConfig.mockResolvedValueOnce(response('captchala'))
    const wrapper = render()
    await flushPromises()
    const widget = wrapper.findComponent(widgets.CaptchalaWidget)
    widget.vm.$emit('verify', 'pt_old')
    api.getCaptchaConfig.mockResolvedValueOnce({
      data: { ...response('captchala').data, ...overrides },
    })
    await expect(
      widget.props('serverTokenProvider')(new AbortController().signal),
    ).rejects.toThrow()
    expect(last(wrapper)).toBeNull()
  })

  it('rejects previously renewed tokens as well as the initial server token', async () => {
    api.getCaptchaConfig.mockResolvedValueOnce(response('captchala'))
    const wrapper = render()
    await flushPromises()
    const renew = wrapper.findComponent(widgets.CaptchalaWidget).props('serverTokenProvider')
    api.getCaptchaConfig.mockResolvedValue({
      data: { ...response('captchala').data, serverToken: 'sct_new' },
    })
    await expect(renew(new AbortController().signal)).resolves.toBe('sct_new')
    await expect(renew(new AbortController().signal)).rejects.toThrow('changed')
    expect(last(wrapper)).toBeNull()
  })

  it.each(['action', 'reset', 'unmount', 'error', 'abort'])(
    'discards a delayed server token after %s and cannot renew a stale widget',
    async (event) => {
      api.getCaptchaConfig.mockResolvedValueOnce(response('captchala'))
      const wrapper = render()
      await flushPromises()
      const widget = wrapper.findComponent(widgets.CaptchalaWidget)
      const renew = widget.props('serverTokenProvider')
      let resolve
      api.getCaptchaConfig.mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done
          }),
      )
      const controller = new AbortController()
      const pending = expect(renew(controller.signal)).rejects.toThrow('canceled')
      if (event === 'action') await wrapper.setProps({ action: 'pickup' })
      if (event === 'reset') await wrapper.vm.reset()
      if (event === 'unmount') wrapper.unmount()
      if (event === 'error') widget.vm.$emit('error')
      if (event === 'abort') controller.abort()
      resolve({ data: { ...response('captchala').data, serverToken: 'sct_late' } })
      await pending
      const calls = api.getCaptchaConfig.mock.calls.length
      await expect(renew(controller.signal)).rejects.toThrow('canceled')
      expect(api.getCaptchaConfig).toHaveBeenCalledTimes(calls)
      expect(last(wrapper) ?? null).toBeNull()
    },
  )

  it('preserves issuer Retry-After across SDK renewal failure and manual retry', async () => {
    vi.useFakeTimers()
    api.getCaptchaConfig.mockResolvedValueOnce(response('captchala'))
    const wrapper = render()
    await flushPromises()
    const widget = wrapper.findComponent(widgets.CaptchalaWidget)
    api.getCaptchaConfig.mockRejectedValueOnce({
      response: { status: 429, headers: { 'retry-after': '2' } },
    })
    await expect(
      widget.props('serverTokenProvider')(new AbortController().signal),
    ).rejects.toMatchObject({ response: { status: 429 } })
    widget.vm.$emit('error')
    await flushPromises()
    expect(wrapper.get('button').element.disabled).toBe(true)
    await wrapper.vm.reset()
    expect(api.getCaptchaConfig).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.getCaptchaConfig).toHaveBeenCalledTimes(2)
    expect(wrapper.get('button').element.disabled).toBe(false)
  })

  it.each([undefined, {}, 'x'.repeat(2049)])(
    'clears an existing proof on a malformed Turnstile callback',
    async (token) => {
      const wrapper = render()
      await flushPromises()
      const widget = wrapper.findComponent(widgets.TurnstileWidget)
      widget.vm.$emit('verify', 'fresh')
      widget.vm.$emit('verify', token)
      await flushPromises()
      expect(last(wrapper)).toBeNull()
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    },
  )
  it('preserves the vendor SDK rate-limit cooldown when removing the failed widget', async () => {
    vi.useFakeTimers()
    api.getCaptchaConfig.mockResolvedValue(response('captchala'))
    const wrapper = render()
    await flushPromises()
    wrapper.findComponent(widgets.CaptchalaWidget).vm.$emit('error', { retryAfter: 2 })
    await flushPromises()
    expect(wrapper.get('button').element.disabled).toBe(true)
    await wrapper.vm.reset()
    expect(api.getCaptchaConfig).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(wrapper.get('button').element.disabled).toBe(false)
  })
  it.each(['turnstile', 'captchala'])(
    'loads only the selected %s widget and emits its proof',
    async (provider) => {
      api.getCaptchaConfig.mockResolvedValue(response(provider))
      const wrapper = render()
      expect(last(wrapper)).toBeNull()
      await flushPromises()
      const widget = wrapper.findComponent(
        widgets[provider === 'turnstile' ? 'TurnstileWidget' : 'CaptchalaWidget'],
      )
      expect(widget.props('action')).toBe('login')
      expect(wrapper.findAll('[data-provider]')).toHaveLength(1)
      widget.vm.$emit('verify', provider === 'captchala' ? 'pt_fresh' : 'fresh')
      expect(last(wrapper)).toEqual({
        provider,
        token: provider === 'captchala' ? 'pt_fresh' : 'fresh',
      })
      expect(JSON.stringify(localStorage)).not.toContain('pt_fresh')
    },
  )
  it.each(['expired', 'error'])('clears %s tokens and requires explicit retry', async (event) => {
    const wrapper = render()
    await flushPromises()
    const widget = wrapper.findComponent(widgets.TurnstileWidget)
    widget.vm.$emit('verify', 'fresh')
    widget.vm.$emit(event)
    await flushPromises()
    expect(last(wrapper)).toBeNull()
    expect(wrapper.find('[data-provider]').exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-provider="turnstile"]').exists()).toBe(true)
    expect(api.getCaptchaConfig).toHaveBeenCalledTimes(2)
  })
  it('clears verification and replaces widget language on a language switch', async () => {
    const wrapper = render()
    await flushPromises()
    wrapper.findComponent(widgets.TurnstileWidget).vm.$emit('verify', 'single-use')
    setLocale('zh-CN')
    await flushPromises()
    expect(last(wrapper)).toBeNull()
    expect(wrapper.findComponent(widgets.TurnstileWidget).props('language')).toBe('zh-CN')
  })
  it('aborts old configuration and ignores out-of-order responses after an action change', async () => {
    let resolveOld
    api.getCaptchaConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        }),
    )
    const wrapper = render()
    const oldSignal = api.getCaptchaConfig.mock.calls[0][1]
    await wrapper.setProps({ action: 'pickup' })
    await flushPromises()
    expect(oldSignal.aborted).toBe(true)
    resolveOld(response('captchala', 'login'))
    await flushPromises()
    expect(wrapper.findComponent(widgets.TurnstileWidget).props('action')).toBe('pickup')
    expect(wrapper.find('[data-provider="captchala"]').exists()).toBe(false)
  })
  it('does not mount or emit after unmounting during configuration', async () => {
    let resolve
    api.getCaptchaConfig.mockReturnValue(
      new Promise((done) => {
        resolve = done
      }),
    )
    const update = vi.fn()
    const wrapper = render({ 'onUpdate:modelValue': update })
    const count = update.mock.calls.length
    wrapper.unmount()
    resolve(response('captchala'))
    await flushPromises()
    expect(api.getCaptchaConfig.mock.calls[0][1].aborted).toBe(true)
    expect(update).toHaveBeenCalledTimes(count)
  })
  it('consumes an existing proof before refreshing configuration', async () => {
    const wrapper = render()
    await flushPromises()
    wrapper.findComponent(widgets.TurnstileWidget).vm.$emit('verify', 'single-use')
    await wrapper.vm.reset()
    expect(last(wrapper)).toBeNull()
    expect(api.getCaptchaConfig).toHaveBeenCalledTimes(2)
  })
  it('honors Retry-After without an automatic verification loop', async () => {
    vi.useFakeTimers()
    api.getCaptchaConfig.mockRejectedValue({
      response: { status: 429, headers: { 'retry-after': '2' } },
    })
    const wrapper = render()
    await flushPromises()
    expect(wrapper.get('button').element.disabled).toBe(true)
    await wrapper.vm.reset()
    expect(api.getCaptchaConfig).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(wrapper.get('button').element.disabled).toBe(false)
    expect(api.getCaptchaConfig).toHaveBeenCalledTimes(1)
  })
  it.each([
    { provider: 'off', action: 'login', siteKey: 'x' },
    { provider: 'turnstile', action: 'download', siteKey: 'x' },
    { provider: 'captchala', action: 'login', siteKey: 'x' },
    { provider: 'turnstile', action: 'login', siteKey: '' },
  ])('fails closed on invalid config %j without substituting a test key', async (data) => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '')
    api.getCaptchaConfig.mockResolvedValue({ data })
    const wrapper = render()
    await flushPromises()
    expect(last(wrapper)).toBeNull()
    expect(wrapper.find('[data-provider]').exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })
  it.each(['dg_quota', 'co_client', 'offline_unverified', 'sct_input', '', 'pt_a b'])(
    'rejects non-pass token %s before enabling submission',
    async (token) => {
      api.getCaptchaConfig.mockResolvedValue(response('captchala'))
      const wrapper = render()
      await flushPromises()
      wrapper.findComponent(widgets.CaptchalaWidget).vm.$emit('verify', token)
      await flushPromises()
      expect(last(wrapper)).toBeNull()
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    },
  )
})

describe('administrator verification settings', () => {
  it.each(['turnstile', 'captchala', 'auto'])(
    'saves %s as an independent setting with the fixed rule visible',
    async (mode) => {
      api.getSettings.mockResolvedValue({
        data: {
          registration_enabled: 'false',
          captcha_mode: 'turnstile',
          captcha_configured: { turnstile: true, captchala: true },
        },
      })
      api.getPrivateTokenStatus.mockResolvedValue({ data: { configured: true } })
      api.updateCaptchaMode.mockResolvedValue({ data: { captcha_mode: mode } })
      const wrapper = mount(AdminSettings, {
        props: { section: 'registration' },
        global: { plugins: [createPinia()] },
      })
      mounted.push(wrapper)
      await flushPromises()
      expect(wrapper.findAll('input[type="radio"]')).toHaveLength(3)
      expect(wrapper.text()).toContain(
        'mainland China uses Captcha.la; other regions use Turnstile',
      )
      await wrapper.get(`input[value="${mode}"]`).setValue()
      await wrapper
        .findAll('button')
        .find((b) => b.text() === 'Save verification setting')
        .trigger('click')
      await flushPromises()
      expect(api.updateCaptchaMode).toHaveBeenCalledWith(mode)
      expect(wrapper.get('input[type="checkbox"]').element.checked).toBe(false)
      expect(api.getPrivateTokenStatus).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('Verification setting saved')
      setLocale('zh-CN')
      await flushPromises()
      expect(wrapper.text()).toContain('地区自动')
    },
  )
})
