// Simplified Turnstile Composable using vue-turnstile library
import { ref, computed, watch } from 'vue'
import { useI18n } from '../i18n'

export function useTurnstile(siteKey = null) {
  const { locale } = useI18n()
  const turnstileToken = ref('')
  const isLoading = ref(true)
  const configurationError =
    import.meta.env.PROD && !String(siteKey || import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim()
      ? 'Human verification is not configured. Please contact the administrator.'
      : ''
  const error = ref(configurationError)
  const widgetKey = ref(0)

  // Get effective site key
  const effectiveSiteKey = computed(() => {
    let key = siteKey || import.meta.env.VITE_TURNSTILE_SITE_KEY

    // Validate and provide fallback
    if (!key || typeof key !== 'string' || !key.trim()) {
      // Test keys must never be an implicit production fallback.
      key = import.meta.env.DEV ? '1x00000000000000000000FF' : ''
    }

    return String(key).trim()
  })

  // Handle verification success
  const onVerify = (token) => {
    turnstileToken.value = token
    error.value = ''
    isLoading.value = false
  }

  // Handle verification error
  const onError = (errorCode) => {
    console.error('Turnstile error:', errorCode)
    error.value = 'Verification failed'
    turnstileToken.value = ''
    isLoading.value = false
  }

  // Handle token expiration
  const onExpire = () => {
    console.warn('Turnstile token expired')
    turnstileToken.value = ''
    error.value = 'Token expired, please try again'
    isLoading.value = false
  }

  // Reset Turnstile state
  const resetTurnstile = () => {
    turnstileToken.value = ''
    error.value = configurationError
    isLoading.value = true
    widgetKey.value++
  }

  // Get current token
  const getToken = () => turnstileToken.value
  // Re-render with the new language; never reuse the previous widget's token.
  watch(locale, resetTurnstile)

  // Check if token is valid
  const isTokenValid = () => !!turnstileToken.value && !error.value

  return {
    turnstileToken,
    language: locale,
    widgetKey,
    isLoading,
    error,
    effectiveSiteKey,
    onVerify,
    onError,
    onExpire,
    resetTurnstile,
    getToken,
    isTokenValid,
  }
}
