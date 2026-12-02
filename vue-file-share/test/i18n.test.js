import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { effectScope } from 'vue'
import { zh } from '../src/i18n/messages'
import {
  t,
  setLocale,
  useI18n,
  formatDate,
  formatNumber,
  errorMessage,
  LOCALE_KEY,
} from '../src/i18n'
import LanguageSwitcher from '../src/components/LanguageSwitcher.vue'
import DashboardTabs from '../src/components/DashboardTabs.vue'
import { useTurnstile } from '../src/composables/useTurnstile'

beforeEach(() => {
  localStorage.clear()
  setLocale('zh-CN')
})
afterEach(() => vi.restoreAllMocks())

describe('bilingual interface', () => {
  it('uses one language at a time, persists only the preference, and updates document language', async () => {
    const wrapper = mount(LanguageSwitcher)
    expect(t('Site settings')).toBe('网站设置')
    expect(document.documentElement.lang).toBe('zh-CN')
    await wrapper.findAll('button')[1].trigger('click')
    expect(t('Site settings')).toBe('Site settings')
    expect(wrapper.findAll('button')[1].attributes('aria-pressed')).toBe('true')
    expect(localStorage.getItem(LOCALE_KEY)).toBe('en')
    expect(document.documentElement.lang).toBe('en')
    setLocale('unsupported')
    expect(useI18n().locale.value).toBe('en')
    wrapper.unmount()
  })

  it('restores a saved language and defaults invalid preferences to Chinese', async () => {
    localStorage.setItem(LOCALE_KEY, 'en')
    vi.resetModules()
    const saved = await import('../src/i18n')
    expect(saved.useI18n().locale.value).toBe('en')
    localStorage.setItem(LOCALE_KEY, 'not-a-language')
    vi.resetModules()
    const fresh = await import('../src/i18n')
    expect(fresh.useI18n().locale.value).toBe('zh-CN')
  })

  it('switches in memory when browser storage is unavailable', () => {
    vi.spyOn(globalThis.Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => setLocale('en')).not.toThrow()
    expect(t('Pickup code')).toBe('Pickup code')
    expect(document.documentElement.lang).toBe('en')
  })

  it('interpolates without replacing user content recursively and formats the active locale', () => {
    expect(t('Created: {date}', { date: '{name}<script>' })).toBe('创建时间：{name}<script>')
    expect(formatNumber(1234)).toBe(new Intl.NumberFormat('zh-CN').format(1234))
    expect(formatDate('invalid')).toBe('未知')
    const date = '2026-12-02T00:00:00Z'
    expect(formatDate(date)).toBe(new Date(date).toLocaleString('zh-CN'))
    setLocale('en')
    expect(formatDate(date)).toBe(new Date(date).toLocaleString('en'))
    expect(t('Upload {count} files', { count: 2 })).toBe('Upload 2 files')
  })

  it('has complete Chinese messages with identical interpolation parameters', () => {
    const tokens = (value) => [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
    for (const [key, value] of Object.entries(zh)) {
      expect(value.trim(), key).not.toBe('')
      expect(tokens(value), key).toEqual(tokens(key))
    }
    const sources = import.meta.glob('../src/**/*.vue', {
      query: '?raw',
      import: 'default',
      eager: true,
    })
    for (const [file, source] of Object.entries(sources)) {
      for (const match of source.matchAll(/\bt\(\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/g)) {
        const key = match[1].slice(1, -1).replace(/\\(['"\\])/g, '$1')
        expect(Object.hasOwn(zh, key), `${file}: ${key}`).toBe(true)
      }
    }
  })

  it('localizes known API failures and uses a localized fallback for unknown diagnostics', () => {
    expect(t(errorMessage({ response: { data: { error: 'Invalid credentials' } } }))).toBe(
      '用户名或密码错误',
    )
    expect(t(errorMessage({ response: { status: 429 } }))).toContain('尝试次数过多')
    expect(t(errorMessage(new Error('internal database detail')))).toBe('请求失败，请稍后重试。')
  })

  it('invalidates verification on a language switch and changes the widget language', async () => {
    const scope = effectScope()
    const gate = scope.run(() => useTurnstile())
    gate.onVerify('single-use-token')
    setLocale('en')
    await flushPromises()
    expect(gate.turnstileToken.value).toBe('')
    expect(gate.widgetKey.value).toBe(1)
    expect(gate.language.value).toBe('en')
    scope.stop()
  })
})

describe('dashboard tab navigation', () => {
  it('supports arrow wraparound, Home/End, roving focus and linked panels', async () => {
    const wrapper = mount(DashboardTabs, {
      attachTo: document.body,
      props: {
        modelValue: 'files',
        tabs: [
          {
            id: 'files',
            label: 'File management',
            icon: 'span',
          },
          {
            id: 'settings',
            label: 'Site settings',
            icon: 'span',
          },
          {
            id: 'audit',
            label: 'Audit log',
            icon: 'span',
          },
        ],
        'onUpdate:modelValue': (value) => wrapper.setProps({ modelValue: value }),
      },
    })
    await wrapper.get('#tab-files').trigger('keydown', { key: 'ArrowLeft' })
    expect(document.activeElement.id).toBe('tab-audit')
    expect(wrapper.get('#tab-audit').attributes('aria-selected')).toBe('true')
    await wrapper.get('#tab-audit').trigger('keydown', { key: 'ArrowRight' })
    expect(document.activeElement.id).toBe('tab-files')
    await wrapper.get('#tab-files').trigger('keydown', { key: 'End' })
    expect(document.activeElement.id).toBe('tab-audit')
    await wrapper.get('#tab-audit').trigger('keydown', { key: 'Home' })
    expect(document.activeElement.id).toBe('tab-files')
    expect(wrapper.findAll('[tabindex="0"]')).toHaveLength(1)
    expect(wrapper.get('#tab-files').attributes('aria-controls')).toBe('panel-files')
    wrapper.unmount()
  })
})
