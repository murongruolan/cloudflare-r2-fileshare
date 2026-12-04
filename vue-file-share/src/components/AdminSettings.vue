<template>
  <section class="rounded-lg bg-white p-6 shadow" :aria-labelledby="`settings-title-${section}`">
    <h2 :id="`settings-title-${section}`" class="mb-4 text-xl font-semibold text-gray-900">
      {{ t(section === 'agent' ? 'Agent transfer key' : 'Site settings') }}
    </h2>
    <p v-if="error" role="alert" class="mb-4 text-sm text-red-600">{{ t(error) }}</p>
    <p v-if="notice" role="status" class="mb-4 text-sm text-green-700">{{ t(notice) }}</p>
    <button v-if="!ready && !busy" type="button" class="text-blue-600" @click="load">
      {{ t('Retry loading settings') }}
    </button>
    <div class="space-y-6" :aria-busy="busy">
      <div v-if="section !== 'agent'">
        <label class="flex items-center gap-3 text-sm font-medium text-gray-800">
          <input
            v-model="registration"
            type="checkbox"
            :disabled="busy || !ready"
            class="rounded text-blue-600"
          />
          {{ t('Allow public registration') }}
        </label>
        <p class="mt-2 text-xs text-gray-500">
          {{ t('Closing registration does not affect existing accounts or public pickup.') }}
        </p>
        <button
          type="button"
          :disabled="busy || !ready"
          class="mt-3 rounded bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-50"
          @click="saveRegistration"
        >
          {{ t('Save registration setting') }}
        </button>
      </div>
      <fieldset
        v-if="section !== 'agent'"
        class="border-t border-gray-100 pt-5"
        :disabled="busy || !ready"
      >
        <legend class="pt-5 font-semibold text-gray-900">{{ t('Human verification') }}</legend>
        <div class="mt-3 space-y-3">
          <label
            v-for="option in captchaModes"
            :key="option.value"
            class="flex items-center gap-3 text-sm text-gray-800"
          >
            <input
              v-model="captchaMode"
              type="radio"
              name="captcha-mode"
              :value="option.value"
              class="text-blue-600"
            />
            {{ t(option.label) }}
          </label>
        </div>
        <p class="mt-3 text-xs text-gray-500">
          {{ t('Automatic: mainland China uses Captcha.la; other regions use Turnstile.') }}
        </p>
        <p class="mt-2 text-xs text-gray-500">
          {{
            t('Verification errors never bypass protection. Agent transfer keys are unaffected.')
          }}
        </p>
        <p v-if="ready" class="mt-2 text-xs text-gray-500">
          {{ t('Provider configuration') }}: CF
          {{ t(captchaConfigured.turnstile ? 'Configured' : 'Not configured') }}; Captcha.la
          {{ t(captchaConfigured.captchala ? 'Configured' : 'Not configured') }}
        </p>
        <button
          type="button"
          class="mt-3 rounded bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-50"
          @click="saveCaptcha"
        >
          {{ t('Save verification setting') }}
        </button>
      </fieldset>
      <div
        v-if="section !== 'registration'"
        :class="section === 'all' ? 'border-t border-gray-100 pt-5' : ''"
      >
        <h3 v-if="section === 'all'" class="font-semibold text-gray-900">
          {{ t('Agent transfer key') }}
        </h3>
        <p class="mt-2 text-sm text-gray-600">
          {{
            !ready
              ? t('Loading...')
              : configured
                ? t('A key is configured. Its value cannot be retrieved.')
                : t('No agent key is configured.')
          }}
        </p>
        <label for="private-upload-key" class="mt-3 block text-sm text-gray-700">{{
          t('New key (16–256 characters)')
        }}</label>
        <input
          id="private-upload-key"
          v-model="newToken"
          :type="reveal ? 'text' : 'password'"
          autocomplete="new-password"
          minlength="16"
          maxlength="256"
          :disabled="busy || !ready"
          class="mt-1 w-full rounded border border-gray-300 px-3 py-2 font-mono text-sm"
        />
        <label class="mt-2 flex items-center gap-2 text-xs text-gray-600"
          ><input v-model="reveal" type="checkbox" />{{ t('Show key') }}</label
        >
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            :disabled="busy || !ready"
            class="rounded border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50 transition disabled:opacity-50"
            @click="generate"
          >
            {{ t('Generate') }}
          </button>
          <button
            type="button"
            :disabled="busy || !newToken"
            class="rounded border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50 transition disabled:opacity-50"
            @click="copyKey"
          >
            {{ t('Copy key') }}
          </button>
          <button
            type="button"
            :disabled="busy || !ready || newToken.length < 16"
            class="rounded bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
            @click="saveKey"
          >
            {{ t('Save / rotate key') }}
          </button>
          <button
            type="button"
            :disabled="busy || !ready || !configured"
            class="rounded border border-red-200 px-3 py-2 text-sm text-red-700 disabled:opacity-50"
            @click="clearKey"
          >
            {{ t('Remove managed key') }}
          </button>
        </div>
        <p class="mt-3 text-xs text-gray-500">
          {{
            t(
              'Copy the new key before saving; it is stored as a hash and is not kept in browser storage. Rotating it revokes the previous managed key. An environment-configured key must be removed separately.',
            )
          }}
        </p>
        <p class="mt-3 text-xs text-gray-500">
          {{
            t('One key for agent uploads and downloads. Your existing upload key keeps working.')
          }}
        </p>
        <p class="mt-3 break-all font-mono text-xs text-gray-600">POST {{ uploadEndpoint }}</p>
        <p class="mt-1 font-mono text-xs text-gray-600">Authorization: Bearer &lt;AGENT_KEY&gt;</p>
        <p class="mt-1 text-xs text-gray-500">
          {{
            t(
              'Send multipart/form-data with a file field. The response includes a link and pickupCode.',
            )
          }}
        </p>
        <p class="mt-3 break-all font-mono text-xs text-gray-600">
          GET {{ downloadEndpoint }}?code=ABCD2345
        </p>
        <p class="mt-1 break-all font-mono text-xs text-gray-600">
          GET {{ downloadEndpoint }}?link=&lt;URL_ENCODED_SHARE_LINK&gt;
        </p>
        <p class="mt-1 text-xs text-gray-500">
          {{
            t(
              'Use the same Authorization header with either a pickup code or a URL-encoded site share link, not both. GET returns the file; HEAD checks metadata without consuming a download.',
            )
          }}
        </p>
      </div>
    </div>
  </section>
</template>

<script setup>
import { t, errorMessage } from '../i18n'
import { onMounted, ref } from 'vue'
import { adminAPI } from '../services/api'
import { usePublicConfigStore } from '../stores/publicConfig'

const props = defineProps({ section: { type: String, default: 'all' } })

const config = usePublicConfigStore()
const registration = ref(false)
const captchaMode = ref('turnstile')
const captchaConfigured = ref({ turnstile: false, captchala: false })
const captchaModes = [
  { value: 'turnstile', label: 'Cloudflare Turnstile' },
  { value: 'captchala', label: 'Captcha.la' },
  { value: 'auto', label: 'Automatic by region' },
]
const configured = ref(false)
const ready = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const newToken = ref('')
const reveal = ref(false)
const uploadEndpoint = `${(import.meta.env.VITE_API_BASE_URL || 'http://localhost:8787').replace(/\/$/, '')}/upload/private`
const downloadEndpoint = `${(import.meta.env.VITE_API_BASE_URL || 'http://localhost:8787').replace(/\/$/, '')}/download/private`

const perform = async (action) => {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await action()
  } catch (err) {
    console.warn('Settings request failed:', err.response?.data?.error || err.message)
    error.value = errorMessage(err, 'Unable to update settings.')
  } finally {
    busy.value = false
  }
}

const load = () =>
  perform(async () => {
    const [settings, token] = await Promise.all([
      props.section !== 'agent' ? adminAPI.getSettings() : null,
      props.section !== 'registration' ? adminAPI.getPrivateTokenStatus() : null,
    ])
    if (settings) {
      registration.value = settings.data.registration_enabled === 'true'
      captchaMode.value = settings.data.captcha_mode || 'turnstile'
      captchaConfigured.value = settings.data.captcha_configured || {
        turnstile: false,
        captchala: false,
      }
    }
    if (token) configured.value = token.data.configured === true
    ready.value = true
  })

const saveRegistration = () =>
  perform(async () => {
    const { data } = await adminAPI.updateSettings(registration.value)
    registration.value = data.registration_enabled === 'true'
    config.registrationEnabled = registration.value
    config.loaded = true
    config.error = ''
    notice.value = 'Registration setting saved.'
  })

const generate = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  newToken.value = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

const saveCaptcha = () =>
  perform(async () => {
    const { data } = await adminAPI.updateCaptchaMode(captchaMode.value)
    captchaMode.value = data.captcha_mode
    notice.value = 'Verification setting saved. New requests use the selected mode.'
  })

const copyKey = () =>
  perform(async () => {
    await navigator.clipboard.writeText(newToken.value)
    notice.value = 'Key copied. Save it in your agent configuration, then save the key here.'
  })

const saveKey = () =>
  perform(async () => {
    if (newToken.value.length < 16 || newToken.value.length > 256)
      throw new Error('The key must be 16–256 characters long.')
    const { data } = await adminAPI.setPrivateToken(newToken.value)
    configured.value = data.configured === true
    newToken.value = ''
    reveal.value = false
    notice.value =
      'Agent key saved. The previous managed key is now revoked for uploads and downloads.'
  })

const clearKey = async () => {
  if (
    !window.confirm(
      t('Remove the managed agent key? Agents using it will lose upload and download access.'),
    )
  )
    return
  await perform(async () => {
    const { data } = await adminAPI.setPrivateToken('')
    configured.value = data.configured === true
    newToken.value = ''
    notice.value = configured.value
      ? 'Managed key removed. An environment key is still active.'
      : 'Agent key removed.'
  })
}

onMounted(load)
</script>

<style scoped>
button {
  cursor: pointer;
  transition:
    background-color 150ms,
    color 150ms;
}
button:disabled {
  cursor: not-allowed;
}
</style>
