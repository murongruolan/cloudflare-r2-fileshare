<template>
  <div class="w-full" :aria-busy="loading">
    <div v-if="loading" class="min-h-[65px] text-sm text-gray-500" role="status">
      {{ t('Loading security verification...') }}
    </div>
    <TurnstileWidget
      v-if="config?.provider === 'turnstile'"
      :key="generation"
      :site-key="config.siteKey"
      :action="action"
      :language="locale"
      @verify="(token) => verify('turnstile', token)"
      @error="fail"
      @expired="expire"
    />
    <CaptchalaWidget
      v-if="config?.provider === 'captchala'"
      :key="generation"
      :app-key="config.siteKey"
      :server-token="config.serverToken"
      :action="action"
      :language="locale"
      @verify="(token) => verify('captchala', token)"
      @error="fail"
      @expired="expire"
    />
    <div v-if="error" class="text-sm text-red-600">
      <p role="alert">{{ t(error) }}</p>
      <button
        type="button"
        :disabled="loading || cooldown"
        class="mt-2 text-blue-600 underline disabled:opacity-50"
        @click="reset"
      >
        {{ t(cooldown ? 'Please wait before trying again.' : 'Retry verification') }}
      </button>
    </div>
  </div>
</template>

<script setup>
import { onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import TurnstileWidget from './TurnstileWidget.vue'
import CaptchalaWidget from './CaptchalaWidget.vue'
import { publicAPI } from '../services/api'
import { useI18n, errorMessage } from '../i18n'

const props = defineProps({
  modelValue: { type: Object, default: null },
  action: { type: String, required: true },
})
const emit = defineEmits(['update:modelValue'])
const { locale, t } = useI18n()
const config = shallowRef(null)
const loading = ref(true)
const error = ref('')
const generation = ref(0)
const cooldown = ref(false)
let cooldownTimer
let controller
let alive = true

const clear = () => emit('update:modelValue', null)
const waitBeforeRetry = (seconds) => {
  clearTimeout(cooldownTimer)
  cooldown.value = true
  const delay = Math.min(3600, Math.max(1, Number(seconds) || 60))
  cooldownTimer = setTimeout(() => {
    cooldown.value = false
  }, delay * 1000)
}
const fail = (detail) => {
  clear()
  config.value = null
  loading.value = false
  error.value = 'Human verification could not be loaded. Please try again.'
  if (detail?.retryAfter) waitBeforeRetry(detail.retryAfter)
}
const expire = () => {
  fail()
  error.value = 'Token expired, please try again'
}
const verify = (provider, token) => {
  if (!alive || config.value?.provider !== provider) return
  if (
    typeof token !== 'string' ||
    !token ||
    /\s/.test(token) ||
    token.length > (provider === 'turnstile' ? 2048 : 4096) ||
    (provider === 'captchala' && !/^pt_[\w.-]+$/.test(token))
  )
    return fail()
  error.value = ''
  emit('update:modelValue', { provider, token })
}

async function reset() {
  clear()
  if (cooldown.value) return
  const current = ++generation.value
  controller?.abort()
  controller = new AbortController()
  config.value = null
  loading.value = true
  error.value = ''
  try {
    const { data } = await publicAPI.getCaptchaConfig(props.action, controller.signal)
    if (!alive || current !== generation.value) return
    const siteKey =
      data.siteKey || (data.provider === 'turnstile' ? import.meta.env.VITE_TURNSTILE_SITE_KEY : '')
    if (
      !['turnstile', 'captchala'].includes(data.provider) ||
      !siteKey ||
      data.action !== props.action ||
      (data.provider === 'captchala' && !data.serverToken)
    )
      throw new Error('Invalid verification configuration')
    config.value = { ...data, siteKey }
  } catch (err) {
    if (!alive || current !== generation.value) return
    error.value = errorMessage(err, 'Human verification could not be loaded. Please try again.')
    if (err.response?.status === 429) {
      waitBeforeRetry(err.response.headers?.['retry-after'])
    }
  } finally {
    if (alive && current === generation.value) loading.value = false
  }
}

watch([locale, () => props.action], reset)
onMounted(reset)
onBeforeUnmount(() => {
  alive = false
  controller?.abort()
  clearTimeout(cooldownTimer)
})
defineExpose({ reset })
</script>
