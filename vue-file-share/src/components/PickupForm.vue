<template>
  <section
    class="max-w-xl mx-auto rounded-2xl border border-blue-100 bg-white p-6 shadow-sm text-left"
    aria-labelledby="pickup-title"
  >
    <h3 id="pickup-title" class="text-xl font-semibold text-gray-900">
      Retrieve a file / 取件码取件
    </h3>
    <p class="mt-2 text-sm text-gray-600">
      Enter the 8-character code from the sender. No account or long link needed.
    </p>
    <form class="mt-5 space-y-4" @submit.prevent="retrieve">
      <div>
        <label for="pickup-code" class="block text-sm font-medium text-gray-700"
          >Pickup code / 取件码</label
        >
        <input
          id="pickup-code"
          v-model="code"
          type="text"
          maxlength="8"
          minlength="8"
          required
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
          :disabled="busy"
          class="mt-2 w-full rounded-lg border border-gray-300 px-4 py-3 font-mono text-xl uppercase tracking-widest focus:ring-2 focus:ring-blue-500"
          placeholder="ABCD2345"
          aria-describedby="pickup-error"
        />
      </div>
      <VueTurnstile
        v-if="effectiveSiteKey"
        :key="widgetKey"
        v-model="turnstileToken"
        :site-key="effectiveSiteKey"
        theme="light"
        size="flexible"
        @error="onError"
        @expired="onExpire"
      />
      <p v-if="turnstileError" role="alert" class="text-sm text-red-600">{{ turnstileError }}</p>
      <p v-if="error" id="pickup-error" role="alert" class="text-sm text-red-600">{{ error }}</p>
      <button
        type="submit"
        :disabled="busy || !validCode || !turnstileToken"
        class="w-full rounded-lg bg-blue-600 px-4 py-3 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
      >
        {{ busy ? 'Checking...' : 'Retrieve file / 取件' }}
      </button>
    </form>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import VueTurnstile from 'vue-turnstile'
import { publicAPI } from '../services/api'
import { useTurnstile } from '../composables/useTurnstile'

const router = useRouter()
const code = ref('')
const busy = ref(false)
const error = ref('')
const validCode = computed(() =>
  /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/.test(code.value.trim().toUpperCase()),
)
const {
  turnstileToken,
  effectiveSiteKey,
  error: turnstileError,
  widgetKey,
  resetTurnstile,
  onError,
  onExpire,
} = useTurnstile()

const retrieve = async () => {
  if (busy.value || !validCode.value || !turnstileToken.value) return
  busy.value = true
  error.value = ''
  try {
    const { data } = await publicAPI.pickup(code.value.trim().toUpperCase(), turnstileToken.value)
    if (!data.valid || !data.downloadToken) throw new Error('Invalid server response')
    await router.push({ name: 'Download', params: { token: data.downloadToken } })
  } catch (err) {
    error.value = err.response?.data?.error || err.message || 'Unable to retrieve this file.'
    if (err.response?.status === 429)
      error.value = 'Too many attempts. Please wait before trying again.'
  } finally {
    // Siteverify tokens are single-use, even when the following lookup fails.
    resetTurnstile()
    busy.value = false
  }
}
</script>
