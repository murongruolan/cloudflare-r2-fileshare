<template><div ref="container" class="min-h-[65px] w-full" /></template>

<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { loadCaptchala } from '../services/captchaLoader'

const props = defineProps({
  appKey: { type: String, required: true },
  serverToken: { type: String, required: true },
  action: { type: String, required: true },
  language: { type: String, required: true },
})
const emit = defineEmits(['verify', 'expired', 'error'])
const container = ref(null)
let instance
let alive = true

onMounted(async () => {
  try {
    const sdk = await loadCaptchala()
    if (!alive) return
    instance = sdk.init({
      appKey: props.appKey,
      serverToken: props.serverToken,
      action: props.action,
      lang: props.language,
      product: 'float',
      theme: 'light',
      retry: 'never',
      showRetry: false,
      offlineFallback: false,
      refreshExpired: 'never',
      maxBusinessRefreshes: 3,
    })
    instance
      .onSuccess((result) => {
        if (alive) emit('verify', result.token)
      })
      .onExpired(() => {
        if (alive) emit('expired')
      })
      .onError((_message, detail) => {
        if (alive)
          emit(
            'error',
            detail?.class === 'rate_limit' ? { retryAfter: detail.retryAfter || 60 } : undefined,
          )
      })
      .appendTo(container.value)
  } catch {
    if (alive) emit('error')
  }
})

onBeforeUnmount(() => {
  alive = false
  instance?.destroy()
})
</script>
