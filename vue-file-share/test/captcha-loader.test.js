import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
})
afterEach(() => {
  document.querySelectorAll('script').forEach((element) => element.remove())
  delete window.turnstile
  delete window.Captchala
  delete window.loadCaptchala
  vi.useRealTimers()
})

describe('verification script loader', () => {
  it('deduplicates concurrent loads and returns the loaded Turnstile SDK', async () => {
    const { loadTurnstile } = await import('../src/services/captchaLoader')
    const first = loadTurnstile()
    expect(loadTurnstile()).toBe(first)
    expect(document.querySelectorAll('script')).toHaveLength(1)
    window.turnstile = { render() {} }
    document.querySelector('script').onload()
    expect(await first).toBe(window.turnstile)
    expect(await loadTurnstile()).toBe(window.turnstile)
  })
  it('waits for the Captcha.la loader callback, not just the script load event', async () => {
    const { loadCaptchala } = await import('../src/services/captchaLoader')
    let ready
    const promise = loadCaptchala()
    window.loadCaptchala = (callback) => {
      ready = callback
    }
    document.querySelector('script').onload()
    window.Captchala = { init() {} }
    ready()
    expect(await promise).toBe(window.Captchala)
  })
  it.each(['error', 'timeout', 'missing-sdk'])(
    'can retry %s failures without keeping the rejected promise',
    async (failure) => {
      const { loadTurnstile } = await import('../src/services/captchaLoader')
      const promise = loadTurnstile()
      const rejected = expect(promise).rejects.toThrow('could not be loaded')
      if (failure === 'error') document.querySelector('script').onerror()
      else if (failure === 'timeout') await vi.advanceTimersByTimeAsync(15000)
      else document.querySelector('script').onload()
      await rejected
      expect(document.querySelectorAll('script')).toHaveLength(0)
      const retried = loadTurnstile()
      window.turnstile = { render() {} }
      document.querySelector('script').onload()
      expect(await retried).toBe(window.turnstile)
    },
  )
})
