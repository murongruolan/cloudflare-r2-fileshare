<template><div ref="container" class="min-h-[65px] w-full" /></template>

<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { loadTurnstile } from '../services/captchaLoader'

const props = defineProps({
  siteKey: { type: String, required: true },
  action: { type: String, required: true },
  language: { type: String, required: true },
})
const emit = defineEmits(['verify', 'expired', 'error'])
const container = ref(null)
let sdk
let widgetId
let alive = true
onMounted(async () => {
  try {
    sdk = await loadTurnstile()
    if (!alive) return
    widgetId = sdk.render(container.value, {
      sitekey: props.siteKey,
      action: props.action,
      language: props.language,
      theme: 'light',
      size: 'flexible',
      retry: 'never',
      'refresh-expired': 'manual',
      'refresh-timeout': 'manual',
      callback: (token) => {
        if (alive) emit('verify', token)
      },
      'error-callback': () => {
        if (alive) emit('error')
      },
      'expired-callback': () => {
        if (alive) emit('expired')
      },
      'timeout-callback': () => {
        if (alive) emit('error')
      },
      'unsupported-callback': () => {
        if (alive) emit('error')
      },
    })
  } catch {
    if (alive) emit('error')
  }
})
onBeforeUnmount(() => {
  alive = false
  if (widgetId !== undefined) sdk.remove(widgetId)
})
</script>
