<template><div ref="container" class="min-h-[65px] w-full" /></template>

<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { loadCaptchala } from '../services/captchaLoader'

const props = defineProps({
  appKey: { type: String, required: true },
  serverToken: { type: String, required: true },
  serverTokenProvider: { type: Function, required: true },
  action: { type: String, required: true },
  language: { type: String, required: true },
})
const emit = defineEmits(['verify', 'expired', 'error', 'invalidate'])
const container = ref(null)
let instance
let alive = true
let failed = false
let renewals = 0
let renewalController

function fail(detail) {
  if (!alive || failed) return
  failed = true
  renewalController?.abort()
  emit('error', detail)
}

async function renewServerToken() {
  if (!alive || failed || renewalController || renewals >= 3) {
    fail()
    throw new Error('Verification renewal unavailable')
  }
  renewals++
  emit('invalidate')
  const controller = new AbortController()
  renewalController = controller
  // The SDK waits at most 10 seconds for this hook; finish or fail before that.
  const timeout = setTimeout(() => controller.abort(), 9000)
  try {
    const token = await new Promise((resolve, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(new Error('Verification renewal canceled')),
        { once: true },
      )
      Promise.resolve(props.serverTokenProvider(controller.signal)).then(resolve, reject)
    })
    if (!alive || failed || controller.signal.aborted) throw new Error('Verification canceled')
    return token
  } catch {
    fail()
    throw new Error('Verification renewal failed')
  } finally {
    clearTimeout(timeout)
    if (renewalController === controller) renewalController = undefined
  }
}

onMounted(async () => {
  try {
    const sdk = await loadCaptchala()
    if (!alive) return
    instance = sdk.init({
      appKey: props.appKey,
      serverToken: props.serverToken,
      serverTokenProvider: renewServerToken,
      action: props.action,
      lang: props.language,
      product: 'float',
      theme: 'light',
      retry: 'never',
      showRetry: false,
      offlineFallback: false,
      refreshExpired: 'manual',
      maxBusinessRefreshes: 3,
    })
    instance
      .onSuccess((result) => {
        if (alive && !failed && !renewalController) emit('verify', result?.token)
      })
      .onExpired(() => {
        if (!alive || failed) return
        failed = true
        renewalController?.abort()
        emit('expired')
      })
      .onError((_message, detail) => {
        if (!alive || failed) return
        // Token rejections with an active SDK recovery are not terminal errors.
        if (
          detail?.class === 'server_token' &&
          detail.retryable === true &&
          detail.willRetry === true
        ) {
          emit('invalidate')
          return
        }
        fail(
          detail?.class === 'rate_limit'
            ? { retryAfter: detail.retryAfter || 60 }
            : ['business', 'blocked'].includes(detail?.class)
              ? { rejected: true }
              : undefined,
        )
      })
      .appendTo(container.value)
  } catch {
    fail()
  }
})

onBeforeUnmount(() => {
  alive = false
  renewalController?.abort()
  instance?.destroy()
})
</script>
