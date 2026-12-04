const loading = new Map()

function loadScript(name, url, start) {
  if (window[name]) return Promise.resolve(window[name])
  if (loading.has(name)) return loading.get(name)
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (error) {
        script.remove()
        loading.delete(name)
        reject(new Error('Human verification could not be loaded. Please try again.'))
      } else resolve(window[name])
    }
    const timeout = setTimeout(() => finish(true), 15000)
    script.src = url
    script.async = true
    script.referrerPolicy = 'strict-origin-when-cross-origin'
    script.onerror = () => finish(true)
    script.onload = () => {
      try {
        start(() => finish(!window[name]))
      } catch {
        finish(true)
      }
    }
    document.head.appendChild(script)
  })
  loading.set(name, promise)
  return promise
}

export const loadCaptchala = () =>
  loadScript('Captchala', 'https://cdn.captcha-cdn.net/captchala-loader.js', (ready) =>
    window.loadCaptchala(ready),
  )

export const loadTurnstile = () =>
  loadScript(
    'turnstile',
    'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    (ready) => ready(),
  )
