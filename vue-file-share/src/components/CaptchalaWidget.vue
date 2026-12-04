<template>
  <div class="min-h-[65px] w-full">
    <button
      type="button"
      :aria-label="`${label} (Captcha.la)`"
      :disabled="!ready || running || renewing || verified"
      :aria-busy="!ready || running || renewing"
      class="flex min-h-12 w-full items-center gap-3 rounded-lg border border-gray-300 bg-gray-50 px-3 text-sm text-gray-700 transition-colors hover:border-blue-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-default"
      :class="{ 'border-green-600 text-green-700': verified }"
      @click="startVerification"
    >
      <CheckCircleIcon v-if="verified" class="h-5 w-5 shrink-0" aria-hidden="true" />
      <ArrowPathIcon
        v-else-if="!ready || running || renewing"
        class="h-5 w-5 shrink-0 motion-safe:animate-spin"
        aria-hidden="true"
      />
      <ShieldCheckIcon v-else class="h-5 w-5 shrink-0" aria-hidden="true" />
      <span class="flex-1 text-left" role="status">{{ label }}</span>
      <span class="text-xs text-gray-500">Captcha.la</span>
    </button>
  </div>
</template>

<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { ArrowPathIcon, CheckCircleIcon, ShieldCheckIcon } from '@heroicons/vue/24/outline'
import { loadCaptchala } from '../services/captchaLoader'
import { useI18n } from '../i18n'

const props = defineProps({
  appKey: { type: String, required: true },
  serverToken: { type: String, required: true },
  serverTokenProvider: { type: Function, required: true },
  action: { type: String, required: true },
  language: { type: String, required: true },
})
const emit = defineEmits(['verify', 'expired', 'error', 'invalidate'])
const { t } = useI18n()
const ready = ref(false)
const running = ref(false)
const renewing = ref(false)
const verified = ref(false)
const label = computed(() =>
  t(
    verified.value
      ? 'Verified'
      : !ready.value
        ? 'Loading security verification...'
        : running.value || renewing.value
          ? 'Verifying...'
          : 'Click to verify',
  ),
)
let instance
let alive = true
let failed = false
let closed = true
let renewals = 0
let renewalController

function fail(detail) {
  if (!alive || failed) return
  failed = true
  ready.value = false
  renewalController?.abort()
  emit('error', detail)
}

function startVerification() {
  if (!alive || failed || !ready.value || running.value || renewing.value || verified.value) return
  closed = false
  running.value = true
  emit('invalidate')
  try {
    instance.verify()
  } catch {
    fail()
  }
}

async function renewServerToken() {
  if (!alive || failed || renewalController || renewals >= 3) {
    fail()
    throw new Error('Verification renewal unavailable')
  }
  renewals++
  renewing.value = true
  verified.value = false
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
    renewing.value = false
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
      // appendTo/bindTo preload a challenge and can spend a token before a click.
      // Use the public popup verify() API only in response to our native button.
      product: 'popup',
      theme: 'light',
      retry: 'never',
      showRetry: false,
      offlineFallback: false,
      refreshExpired: 'auto',
      maxBusinessRefreshes: 3,
    })
    instance
      .onSuccess((result) => {
        if (alive && !failed && !closed && !renewalController) {
          running.value = false
          verified.value = true
          emit('verify', result?.token)
        }
      })
      .onClose(() => {
        if (!alive || failed) return
        closed = true
        running.value = false
        if (!verified.value) emit('invalidate')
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
    ready.value = true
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
