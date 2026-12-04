import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import TurnstileWidget from '../src/components/TurnstileWidget.vue'
import CaptchalaWidget from '../src/components/CaptchalaWidget.vue'

const loader = vi.hoisted(() => ({ loadTurnstile: vi.fn(), loadCaptchala: vi.fn() }))
vi.mock('../src/services/captchaLoader', () => loader)
const mounted = []
afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.resetAllMocks()
  vi.useRealTimers()
})

async function captchala(
  serverTokenProvider = vi.fn().mockResolvedValue('sct_fresh'),
  start = true,
) {
  const callbacks = {}
  const instance = { destroy: vi.fn(), appendTo: vi.fn(), bindTo: vi.fn(), verify: vi.fn() }
  for (const [method, event] of [
    ['onSuccess', 'success'],
    ['onExpired', 'expired'],
    ['onError', 'error'],
    ['onClose', 'close'],
  ])
    instance[method] = vi.fn((cb) => {
      callbacks[event] = cb
      return instance
    })
  const sdk = { init: vi.fn(() => instance) }
  loader.loadCaptchala.mockResolvedValue(sdk)
  const wrapper = mount(CaptchalaWidget, {
    props: {
      appKey: 'fixture',
      serverToken: 'sct_initial',
      serverTokenProvider,
      action: 'login',
      language: 'en',
    },
  })
  mounted.push(wrapper)
  await flushPromises()
  if (start) await wrapper.get('button').trigger('click')
  return {
    wrapper,
    instance,
    callbacks,
    options: sdk.init.mock.calls[0][0],
    provider: serverTokenProvider,
  }
}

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
      onClose: vi.fn(() => instance),
      appendTo: vi.fn(),
      verify: vi.fn(),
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
        serverTokenProvider: vi.fn(),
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
        product: 'popup',
        refreshExpired: 'auto',
        serverTokenProvider: expect.any(Function),
      }),
    )
    expect(instance.appendTo).not.toHaveBeenCalled()
    await wrapper.get('button').trigger('click')
    callbacks.success({ token: 'pt_fresh' })
    callbacks.error('rate limited', { class: 'rate_limit', retryAfter: 10 })
    expect(wrapper.emitted('verify')).toEqual([['pt_fresh']])
    expect(wrapper.emitted('expired')).toBeUndefined()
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
        serverTokenProvider: vi.fn(),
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
        serverTokenProvider: vi.fn(),
        action: 'login',
        language: 'en',
      },
    })
    await flushPromises()
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(wrapper.emitted('verify')).toBeUndefined()
    wrapper.unmount()
  })

  it('recovers a used token through the hook without destroying the widget or treating renewal as proof', async () => {
    const { options, callbacks, wrapper, provider } = await captchala()
    callbacks.success({ token: 'pt_old' })
    callbacks.error('used', {
      class: 'server_token',
      code: 'server_token_invalid',
      reason: 'used',
      retryable: true,
      willRetry: true,
    })
    expect(wrapper.emitted('error')).toBeUndefined()
    const token = await options.serverTokenProvider()
    expect(token).toBe('sct_fresh')
    expect(provider).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('invalidate')).toHaveLength(3)
    expect(wrapper.emitted('verify')).toEqual([['pt_old']])
    callbacks.success({ token: 'pt_new' })
    expect(wrapper.emitted('verify')).toEqual([['pt_old'], ['pt_new']])
  })

  it('never preloads a challenge, starts only once per click, and cannot replay success by clicking again', async () => {
    const { wrapper, instance, callbacks, provider } = await captchala(undefined, false)
    expect(instance.appendTo).not.toHaveBeenCalled()
    expect(instance.bindTo).not.toHaveBeenCalled()
    expect(instance.verify).not.toHaveBeenCalled()
    expect(provider).not.toHaveBeenCalled()
    expect(wrapper.get('button').element.disabled).toBe(false)
    await wrapper.get('button').trigger('click')
    await wrapper.get('button').trigger('click')
    expect(instance.verify).toHaveBeenCalledTimes(1)
    expect(wrapper.get('button').attributes('aria-busy')).toBe('true')
    callbacks.success({ token: 'pt_once' })
    await flushPromises()
    await wrapper.get('button').trigger('click')
    expect(instance.verify).toHaveBeenCalledTimes(1)
    expect(wrapper.get('button').element.disabled).toBe(true)
    expect(wrapper.emitted('verify')).toEqual([['pt_once']])
  })

  it('returns to the trigger after close, rejects late success, and lets the SDK renew before reopening', async () => {
    const { wrapper, instance, options, callbacks } = await captchala()
    callbacks.close()
    callbacks.success({ token: 'pt_after_close' })
    await flushPromises()
    expect(wrapper.get('button').element.disabled).toBe(false)
    expect(wrapper.emitted('verify')).toBeUndefined()
    await wrapper.get('button').trigger('click')
    await options.serverTokenProvider()
    callbacks.success({ token: 'pt_reopened' })
    callbacks.close()
    await flushPromises()
    expect(instance.verify).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('verify')).toEqual([['pt_reopened']])
    expect(wrapper.get('button').element.disabled).toBe(true)
  })

  it('does not accept success before the first user gesture and handles a synchronous verify failure', async () => {
    const { wrapper, instance, callbacks } = await captchala(undefined, false)
    callbacks.success({ token: 'pt_unsolicited' })
    expect(wrapper.emitted('verify')).toBeUndefined()
    instance.verify.mockImplementationOnce(() => {
      throw new Error('Verification unavailable')
    })
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('error')).toHaveLength(1)
    callbacks.success({ token: 'pt_after_failure' })
    expect(wrapper.emitted('verify')).toBeUndefined()
  })

  it('caps renewal at three extra tokens per widget and ignores subsequent SDK success', async () => {
    const { options, callbacks, wrapper, provider } = await captchala()
    for (let i = 0; i < 3; i++) await options.serverTokenProvider()
    await expect(options.serverTokenProvider()).rejects.toThrow('unavailable')
    await expect(options.serverTokenProvider()).rejects.toThrow('unavailable')
    callbacks.success({ token: 'pt_stale' })
    expect(provider).toHaveBeenCalledTimes(3)
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(wrapper.emitted('verify')).toBeUndefined()
  })

  it('fails closed on concurrent renewal instead of handing one token to two SDK attempts', async () => {
    const provider = vi.fn(() => new Promise(() => {}))
    const { options, wrapper } = await captchala(provider)
    const first = options.serverTokenProvider()
    const results = await Promise.allSettled([first, options.serverTokenProvider()])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
    expect(provider).toHaveBeenCalledTimes(1)
    expect(provider.mock.calls[0][0].aborted).toBe(true)
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(wrapper.emitted('verify')).toBeUndefined()
  })

  it('aborts a stalled renewal before the SDK deadline without a retry loop', async () => {
    vi.useFakeTimers()
    const provider = vi.fn(() => new Promise(() => {}))
    const { options, wrapper } = await captchala(provider)
    const pending = expect(options.serverTokenProvider()).rejects.toThrow('failed')
    await vi.advanceTimersByTimeAsync(9000)
    await pending
    expect(provider.mock.calls[0][0].aborted).toBe(true)
    expect(wrapper.emitted('error')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(30000)
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('cancels a renewal at unmount and discards delayed tokens and callbacks', async () => {
    let resolve
    const provider = vi.fn(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    const { options, callbacks, wrapper, instance } = await captchala(provider)
    const pending = expect(options.serverTokenProvider()).rejects.toThrow('failed')
    wrapper.unmount()
    await pending
    resolve('sct_late')
    callbacks.success({ token: 'pt_late' })
    await flushPromises()
    expect(provider.mock.calls[0][0].aborted).toBe(true)
    expect(instance.destroy).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('error')).toBeUndefined()
    expect(wrapper.emitted('verify')).toBeUndefined()
    await expect(options.serverTokenProvider()).rejects.toThrow('unavailable')
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('clears proof on expiry and cancels an in-flight renewal', async () => {
    const provider = vi.fn(() => new Promise(() => {}))
    const { options, callbacks, wrapper } = await captchala(provider)
    const pending = expect(options.serverTokenProvider()).rejects.toThrow('failed')
    callbacks.success({ token: 'pt_during_renewal' })
    callbacks.expired()
    await pending
    callbacks.success({ token: 'pt_after_expiry' })
    expect(wrapper.emitted('expired')).toHaveLength(1)
    expect(wrapper.emitted('verify')).toBeUndefined()
    expect(wrapper.emitted('error')).toBeUndefined()
  })

  it('fails closed if the issuer rejects renewal', async () => {
    const { options, callbacks, wrapper } = await captchala(
      vi.fn().mockRejectedValue(new Error('503')),
    )
    await expect(options.serverTokenProvider()).rejects.toThrow('failed')
    callbacks.success({ token: 'pt_after_failure' })
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(wrapper.emitted('verify')).toBeUndefined()
  })

  it.each(['business', 'blocked'])(
    'distinguishes a %s verification refusal from an SDK loading failure',
    async (errorClass) => {
      const { callbacks, wrapper } = await captchala()
      callbacks.error('verification refused', {
        code: 'verify_failed',
        class: errorClass,
        retryable: errorClass !== 'blocked',
        willRetry: false,
      })
      callbacks.success({ token: 'pt_after_refusal' })
      expect(wrapper.emitted('error')).toEqual([[{ rejected: true }]])
      expect(wrapper.emitted('verify')).toBeUndefined()
    },
  )

  it.each([
    { class: 'network', retryable: true, willRetry: true },
    { class: 'server_token', retryable: false, willRetry: true },
    { class: 'server_token', retryable: true, willRetry: false },
  ])('does not mask a terminal or non-token error %j', async (detail) => {
    const { callbacks, wrapper } = await captchala()
    callbacks.error('error', detail)
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(wrapper.emitted('verify')).toBeUndefined()
  })
})
