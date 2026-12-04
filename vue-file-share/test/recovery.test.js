import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import PickupForm from '../src/components/PickupForm.vue'
import AdminSettings from '../src/components/AdminSettings.vue'
import Home from '../src/views/Home.vue'
import Login from '../src/views/Login.vue'
import { usePublicConfigStore } from '../src/stores/publicConfig'
import { useTurnstile } from '../src/composables/useTurnstile'
import { setLocale } from '../src/i18n'

const mock = vi.hoisted(() => ({
  getConfig: vi.fn(),
  pickup: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  getPrivateTokenStatus: vi.fn(),
  setPrivateToken: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  login: vi.fn(),
}))

vi.mock('../src/services/api', () => ({
  publicAPI: mock,
  adminAPI: mock,
  authAPI: { login: mock.login },
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mock.push, replace: mock.replace }) }))
vi.mock('../src/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}))

// eslint-disable-next-line vue/one-component-per-file
const TurnstileStub = defineComponent({
  name: 'TurnstileStub',
  props: { modelValue: { type: String, default: '' }, siteKey: { type: String, default: '' } },
  emits: ['update:modelValue', 'expired', 'error'],
  template: `<button type="button" data-test="challenge" @click="$emit('update:modelValue', 'fresh-challenge')">Verify</button>`,
})
// eslint-disable-next-line vue/one-component-per-file
const LinkStub = defineComponent({
  props: { to: { type: String, required: true } },
  template: '<a :href="to"><slot /></a>',
})

function render(component) {
  return mount(component, {
    global: {
      plugins: [createPinia()],
      stubs: { VueTurnstile: TurnstileStub, RouterLink: LinkStub },
    },
  })
}

beforeEach(() => {
  setLocale('en')
  setActivePinia(createPinia())
  vi.resetAllMocks()
  mock.getConfig.mockResolvedValue({ data: { registrationEnabled: true } })
  mock.getSettings.mockResolvedValue({ data: { registration_enabled: 'true' } })
  mock.getPrivateTokenStatus.mockResolvedValue({ data: { configured: true } })
})

describe('public registration state', () => {
  it('defaults closed, loads the switch, and fails closed on refresh errors', async () => {
    const config = usePublicConfigStore()
    expect(config.registrationEnabled).toBe(false)
    await config.load()
    expect(config.registrationEnabled).toBe(true)
    mock.getConfig.mockRejectedValue(new Error('offline'))
    await config.load(true)
    expect(config.registrationEnabled).toBe(false)
    expect(config.error).toContain('could not be checked')
  })

  it('hides registration on the homepage when closed', async () => {
    mock.getConfig.mockResolvedValue({ data: { registrationEnabled: false } })
    const wrapper = render(Home)
    await flushPromises()
    expect(wrapper.findAll('a[href="/register"]')).toHaveLength(0)
    expect(wrapper.text()).toContain('registration is currently closed')
    expect(wrapper.find('#pickup-code').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps exactly one login and registration link, both in the header', async () => {
    const wrapper = render(Home)
    await flushPromises()
    expect(wrapper.findAll('a[href="/register"]')).toHaveLength(1)
    expect(wrapper.findAll('a[href="/login"]')).toHaveLength(1)
    expect(wrapper.find('header a[href="/register"]').exists()).toBe(true)
    expect(wrapper.find('header a[href="/login"]').exists()).toBe(true)
    expect(wrapper.find('main a[href="/register"]').exists()).toBe(false)
    expect(wrapper.find('main a[href="/login"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('homepage features', () => {
  it('describes public pickup instead of dashboard analytics in both languages', async () => {
    const wrapper = render(Home)
    await flushPromises()
    expect(wrapper.findAll('.grid h3').map((heading) => heading.text())).toEqual([
      'Easy Upload',
      'Secure Sharing',
      'Simple Pickup',
    ])
    expect(wrapper.text()).toContain('Quick pickup with an 8-character code. No login required.')
    expect(wrapper.text()).not.toContain('real-time dashboards')
    setLocale('zh-CN')
    await flushPromises()
    expect(wrapper.findAll('.grid h3').map((heading) => heading.text())).toEqual([
      '轻松上传',
      '安全分享',
      '便捷取件',
    ])
    expect(wrapper.text()).toContain('专属链接与有效期，让分享更可控。')
    expect(wrapper.text()).toContain('8 位取件码快捷取件，无需登录。')
    expect(wrapper.text()).not.toContain('下载统计')
    wrapper.unmount()
  })
})

describe('pickup form', () => {
  it('removes the explanation and visible label but keeps a localized accessible name', async () => {
    const wrapper = render(PickupForm)
    expect(wrapper.find('label[for="pickup-code"]').exists()).toBe(false)
    expect(wrapper.findAll('p')).toHaveLength(0)
    expect(wrapper.get('#pickup-code').attributes('aria-label')).toBe('Pickup code')
    setLocale('zh-CN')
    await flushPromises()
    expect(wrapper.get('#pickup-code').attributes('aria-label')).toBe('取件码')
    expect(wrapper.text()).not.toContain('输入发送者提供的')
    expect(wrapper.findAll('p')).toHaveLength(0)
    wrapper.unmount()
  })

  it('requires verification, normalizes the code, and navigates by returned token', async () => {
    mock.pickup.mockResolvedValue({ data: { valid: true, downloadToken: 'file-token' } })
    const wrapper = render(PickupForm)
    await wrapper.get('#pickup-code').setValue('abcd2345')
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(true)
    await wrapper.get('[data-test="challenge"]').trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mock.pickup).toHaveBeenCalledWith('ABCD2345', 'fresh-challenge')
    expect(mock.push).toHaveBeenCalledWith({ name: 'Download', params: { token: 'file-token' } })
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(true)
    wrapper.unmount()
  })

  it('handles 429 and consumes the challenge even when the lookup fails', async () => {
    mock.pickup.mockRejectedValue({
      response: { status: 429, data: { error: 'Too many requests' } },
    })
    const wrapper = render(PickupForm)
    await wrapper.get('#pickup-code').setValue('ABCD2345')
    await wrapper.get('[data-test="challenge"]').trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('Too many attempts')
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(true)
    expect(mock.push).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('invalidates expired or errored human verification', async () => {
    const wrapper = render(PickupForm)
    await wrapper.get('#pickup-code').setValue('ABCD2345')
    await wrapper.get('[data-test="challenge"]').trigger('click')
    wrapper.findComponent(TurnstileStub).vm.$emit('expired')
    await flushPromises()
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(true)
    wrapper.findComponent(TurnstileStub).vm.$emit('error', 'network')
    await flushPromises()
    expect(wrapper.text()).toContain('Verification failed')
    wrapper.unmount()
  })
})

describe('administration', () => {
  it('explains the shared transfer key and both download selectors in both languages', async () => {
    const wrapper = render(AdminSettings)
    await flushPromises()
    expect(wrapper.text()).toContain('Agent transfer key')
    expect(wrapper.text()).toContain('Your existing upload key keeps working.')
    expect(wrapper.text()).toContain('/download/private?code=ABCD2345')
    expect(wrapper.text()).toContain('/download/private?link=<URL_ENCODED_SHARE_LINK>')
    expect(wrapper.text()).toContain('HEAD checks metadata without consuming a download.')
    setLocale('zh-CN')
    await flushPromises()
    expect(wrapper.text()).toContain('Agent 传输密钥')
    expect(wrapper.text()).toContain('原上传密钥可直接继续使用')
    expect(wrapper.text()).toContain('取件码与 URL 编码后的本站分享链接二选一')
    wrapper.unmount()
  })

  it('loads configuration and saves the string-valued registration contract', async () => {
    mock.updateSettings.mockResolvedValue({ data: { registration_enabled: 'false' } })
    const wrapper = render(AdminSettings)
    await flushPromises()
    expect(wrapper.text()).toContain('A key is configured')
    await wrapper.get('input[type="checkbox"]').setValue(false)
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Save registration setting')
      .trigger('click')
    await flushPromises()
    expect(mock.updateSettings).toHaveBeenCalledWith(false)
    expect(usePublicConfigStore().registrationEnabled).toBe(false)
    expect(wrapper.text()).toContain('Registration setting saved')
    wrapper.unmount()
  })

  it('generates and saves a key without retaining it in browser storage', async () => {
    mock.setPrivateToken.mockResolvedValue({ data: { configured: true } })
    const wrapper = render(AdminSettings)
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Generate')
      .trigger('click')
    const key = wrapper.get('#private-upload-key').element.value
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Save / rotate key')
      .trigger('click')
    await flushPromises()
    expect(mock.setPrivateToken).toHaveBeenCalledWith(key)
    expect(wrapper.get('#private-upload-key').element.value).toBe('')
    expect(JSON.stringify(localStorage)).not.toContain(key)
    wrapper.unmount()
  })

  it('shows authorization errors without enabling settings controls', async () => {
    mock.getSettings.mockRejectedValue({ response: { data: { error: 'Forbidden' } } })
    const wrapper = render(AdminSettings)
    await flushPromises()
    expect(wrapper.text()).toContain('Forbidden')
    expect(wrapper.get('input[type="checkbox"]').element.disabled).toBe(true)
    wrapper.unmount()
  })
})

describe('verification retry', () => {
  it('does not substitute a testing site key when production configuration is missing', () => {
    vi.stubEnv('PROD', true)
    vi.stubEnv('DEV', false)
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '')
    try {
      const gate = useTurnstile()
      expect(gate.effectiveSiteKey.value).toBe('')
      expect(gate.error.value).toContain('not configured')
      expect(gate.isTokenValid()).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('resets both the token and widget after a rejected login', async () => {
    mock.login.mockRejectedValue({ response: { data: { error: 'Invalid credentials' } } })
    const wrapper = render(Login)
    await wrapper.get('#username').setValue('alice')
    await wrapper.get('#password').setValue('incorrect-password')
    await wrapper.get('[data-test="challenge"]').trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mock.login).toHaveBeenCalledTimes(1)
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(true)
    expect(mock.replace).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('increments the render key when a consumed token is reset', () => {
    const gate = useTurnstile()
    gate.onVerify('single-use')
    gate.resetTurnstile()
    expect(gate.turnstileToken.value).toBe('')
    expect(gate.widgetKey.value).toBe(1)
  })
})
