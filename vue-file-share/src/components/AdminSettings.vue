<template>
  <section class="rounded-lg bg-white p-6 shadow" aria-labelledby="settings-title">
    <h2 id="settings-title" class="mb-4 text-xl font-semibold text-gray-900">
      Site settings / 后台设置
    </h2>
    <p v-if="error" role="alert" class="mb-4 text-sm text-red-600">{{ error }}</p>
    <p v-if="notice" role="status" class="mb-4 text-sm text-green-700">{{ notice }}</p>
    <button v-if="!ready && !busy" type="button" class="text-blue-600" @click="load">
      Retry loading settings
    </button>
    <div class="space-y-6" :aria-busy="busy">
      <div>
        <label class="flex items-center gap-3 text-sm font-medium text-gray-800">
          <input
            v-model="registration"
            type="checkbox"
            :disabled="busy || !ready"
            class="rounded text-blue-600"
          />
          Allow public registration / 开放公开注册
        </label>
        <p class="mt-2 text-xs text-gray-500">
          Closing registration does not affect existing accounts or public pickup.
        </p>
        <button
          type="button"
          :disabled="busy || !ready"
          class="mt-3 rounded bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-50"
          @click="saveRegistration"
        >
          Save registration setting
        </button>
      </div>
      <div class="border-t border-gray-100 pt-5">
        <h3 class="font-semibold text-gray-900">Agent upload key / 专用上传密钥</h3>
        <p class="mt-2 text-sm text-gray-600">
          {{
            !ready
              ? 'Loading...'
              : configured
                ? 'A key is configured. Its value cannot be retrieved.'
                : 'No upload key is configured.'
          }}
        </p>
        <label for="private-upload-key" class="mt-3 block text-sm text-gray-700"
          >New key (16–256 characters)</label
        >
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
          ><input v-model="reveal" type="checkbox" />Show key</label
        >
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            :disabled="busy || !ready"
            class="rounded border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50 transition disabled:opacity-50"
            @click="generate"
          >
            Generate
          </button>
          <button
            type="button"
            :disabled="busy || !newToken"
            class="rounded border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50 transition disabled:opacity-50"
            @click="copyKey"
          >
            Copy key
          </button>
          <button
            type="button"
            :disabled="busy || !ready || newToken.length < 16"
            class="rounded bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
            @click="saveKey"
          >
            Save / rotate key
          </button>
          <button
            type="button"
            :disabled="busy || !ready || !configured"
            class="rounded border border-red-200 px-3 py-2 text-sm text-red-700 disabled:opacity-50"
            @click="clearKey"
          >
            Remove managed key
          </button>
        </div>
        <p class="mt-3 text-xs text-gray-500">
          Copy the new key before saving; it is stored as a hash and is not kept in browser storage.
          Rotating it revokes the previous managed key. An environment-configured key must be
          removed separately.
        </p>
        <p class="mt-3 break-all font-mono text-xs text-gray-600">POST {{ uploadEndpoint }}</p>
        <p class="mt-1 font-mono text-xs text-gray-600">Authorization: Bearer &lt;UPLOAD_KEY&gt;</p>
        <p class="mt-1 text-xs text-gray-500">
          Send multipart/form-data with a file field. The response includes a link and pickupCode.
        </p>
      </div>
    </div>
  </section>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { adminAPI } from '../services/api'
import { usePublicConfigStore } from '../stores/publicConfig'

const config = usePublicConfigStore()
const registration = ref(false)
const configured = ref(false)
const ready = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const newToken = ref('')
const reveal = ref(false)
const uploadEndpoint = `${(import.meta.env.VITE_API_BASE_URL || 'http://localhost:8787').replace(/\/$/, '')}/upload/private`

const perform = async (action) => {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await action()
  } catch (err) {
    error.value = err.response?.data?.error || err.message || 'Unable to update settings.'
  } finally {
    busy.value = false
  }
}

const load = () =>
  perform(async () => {
    const [settings, token] = await Promise.all([
      adminAPI.getSettings(),
      adminAPI.getPrivateTokenStatus(),
    ])
    registration.value = settings.data.registration_enabled === 'true'
    configured.value = token.data.configured === true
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
    notice.value = 'Upload key saved. The previous managed key is now revoked.'
  })

const clearKey = async () => {
  if (!window.confirm('Remove the managed upload key? Agents using it will lose upload access.'))
    return
  await perform(async () => {
    const { data } = await adminAPI.setPrivateToken('')
    configured.value = data.configured === true
    newToken.value = ''
    notice.value = configured.value
      ? 'Managed key removed. An environment key is still active.'
      : 'Upload key removed.'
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
