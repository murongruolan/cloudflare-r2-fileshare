import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import TurnstileWidget from '../src/components/TurnstileWidget.vue'
import CaptchalaWidget from '../src/components/CaptchalaWidget.vue'

const loader = vi.hoisted(() => ({ loadTurnstile: vi.fn(), loadCaptchala: vi.fn() }))
vi.mock('../src/services/captchaLoader', () => loader)
afterEach(() => vi.resetAllMocks())

describe('verification SDK wrappers', () => {
  it('configures Turnstile with a bound action and no automatic retries, and discards stale callbacks', async () => {
    let options
    const sdk = {
      render: vi.fn((element, value) => {
        options = value
        return 'widget'
      }),
      remove: vi.fn(),
    }
    loader.loadTurnstile.mockResolvedValue(sdk)
    const onVerify = vi.fn()
    const onError = vi.fn()
    const wrapper = mount(TurnstileWidget, {
      props: { siteKey: 'fixture', action: 'login', language: 'en', onVerify, onError },
    })
    await flushPromises()
    expect(options).toMatchObject({
      sitekey: 'fixture',
      action: 'login',
      language: 'en',
      retry: 'never',
      'refresh-expired': 'manual',
      'refresh-timeout': 'manual',
    })
    options.callback('fresh')
    options['expired-callback']()
    options['timeout-callback']()
    expect(wrapper.emitted('verify')).toEqual([['fresh']])
    expect(wrapper.emitted('expired')).toHaveLength(1)
    expect(wrapper.emitted('error')).toHaveLength(1)
    wrapper.unmount()
    options.callback('stale')
    options['error-callback']()
    expect(onVerify).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(sdk.remove).toHaveBeenCalledWith('widget')
  })
  it('passes the Captcha.la server token and rejects offline fallback, with cleanup on unmount', async () => {
    const callbacks = {}
    const instance = {
      onSuccess: vi.fn((cb) => {
        callbacks.success = cb
        return instance
      }),
      onError: vi.fn((cb) => {
        callbacks.error = cb
        return instance
      }),
      onExpired: vi.fn((cb) => {
        callbacks.expired = cb
        return instance
      }),
      appendTo: vi.fn(),
      destroy: vi.fn(),
    }
    const sdk = { init: vi.fn(() => instance) }
    loader.loadCaptchala.mockResolvedValue(sdk)
    const onVerify = vi.fn()
    const onError = vi.fn()
    const wrapper = mount(CaptchalaWidget, {
      props: {
        appKey: 'fixture',
        serverToken: 'sct_fixture',
        action: 'pickup',
        language: 'zh-CN',
        onVerify,
        onError,
      },
    })
    await flushPromises()
    expect(sdk.init).toHaveBeenCalledWith(
      expect.objectContaining({
        appKey: 'fixture',
        serverToken: 'sct_fixture',
        action: 'pickup',
        lang: 'zh-CN',
        retry: 'never',
        showRetry: false,
        offlineFallback: false,
        refreshExpired: 'never',
      }),
    )
    callbacks.success({ token: 'pt_fresh' })
    callbacks.expired()
    callbacks.error('rate limited', { class: 'rate_limit', retryAfter: 10 })
    expect(wrapper.emitted('verify')).toEqual([['pt_fresh']])
    expect(wrapper.emitted('expired')).toHaveLength(1)
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(onError).toHaveBeenCalledWith({ retryAfter: 10 })
    wrapper.unmount()
    callbacks.success({ token: 'pt_stale' })
    callbacks.error()
    expect(onVerify).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(instance.destroy).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['Turnstile', TurnstileWidget],
    ['Captchala', CaptchalaWidget],
  ])('does not create a %s widget after unmount during SDK loading', async (name, component) => {
    let resolve
    loader[`load${name}`].mockReturnValue(
      new Promise((done) => {
        resolve = done
      }),
    )
    const sdk = { render: vi.fn(), init: vi.fn() }
    const wrapper = mount(component, {
      props: {
        siteKey: 'fixture',
        appKey: 'fixture',
        serverToken: 'sct_fixture',
        action: 'login',
        language: 'en',
      },
    })
    wrapper.unmount()
    resolve(sdk)
    await flushPromises()
    expect(sdk.render).not.toHaveBeenCalled()
    expect(sdk.init).not.toHaveBeenCalled()
  })
  it.each([
    ['Turnstile', TurnstileWidget],
    ['Captchala', CaptchalaWidget],
  ])('fails closed when %s loading fails', async (name, component) => {
    loader[`load${name}`].mockRejectedValue(new Error('blocked'))
    const wrapper = mount(component, {
      props: {
        siteKey: 'fixture',
        appKey: 'fixture',
        serverToken: 'sct_fixture',
        action: 'login',
        language: 'en',
      },
    })
    await flushPromises()
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(wrapper.emitted('verify')).toBeUndefined()
    wrapper.unmount()
  })
})
