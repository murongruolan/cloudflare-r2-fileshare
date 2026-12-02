<template>
  <div class="h-screen grid grid-cols-1 lg:grid-cols-12">
    <!-- Left side (8/12) -->
    <div class="hidden lg:block lg:col-span-8">
      <img
        src="https://placehold.co/1200x720?text=R2+File+Share&font=roboto"
        alt=""
        class="w-full h-full object-cover"
      />
    </div>

    <!-- Right side (4/12) -->
    <div
      class="col-span-12 lg:col-span-4 min-h-screen bg-gradient-to-br from-purple-50 via-white to-blue-50 grid place-items-center px-6 py-20"
    >
      <div class="w-full max-w-sm space-y-5">
        <!-- Heading -->
        <div class="text-center">
          <h2 class="text-xl font-extrabold text-gray-900">{{ t('Create Your Account') }}</h2>
          <p class="mt-1 text-sm text-gray-600">
            {{ t('Already registered?') }}
            <router-link
              to="/login"
              class="font-medium text-blue-600 hover:text-blue-500 transition"
            >
              {{ t('Sign in') }}
            </router-link>
          </p>
        </div>

        <!-- Form -->
        <p v-if="!config.registrationEnabled" role="alert" class="text-sm text-gray-700">
          {{ t('Public registration is closed. Existing users can still sign in.') }}
        </p>
        <form v-else class="space-y-3" @submit.prevent="handleRegister">
          <div>
            <label for="name" class="block text-xs font-medium text-gray-700">{{
              t('Full Name')
            }}</label>
            <input
              id="name"
              v-model="form.name"
              type="text"
              required
              class="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-purple-500"
              :placeholder="t('John Doe')"
            />
          </div>
          <div>
            <label for="username" class="block text-xs font-medium text-gray-700">{{
              t('Username')
            }}</label>
            <input
              id="username"
              v-model="form.username"
              minlength="3"
              maxlength="32"
              pattern="[a-zA-Z0-9_.\-]{3,32}"
              autocomplete="username"
              type="text"
              required
              class="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-purple-500"
              :placeholder="t('johndoe')"
            />
          </div>
          <div>
            <label for="password" class="block text-xs font-medium text-gray-700">{{
              t('Password')
            }}</label>
            <input
              id="password"
              v-model="form.password"
              minlength="8"
              maxlength="128"
              autocomplete="new-password"
              type="password"
              required
              class="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-purple-500"
              placeholder="••••••••"
            />
          </div>
          <div>
            <label for="confirmPassword" class="block text-xs font-medium text-gray-700">{{
              t('Confirm Password')
            }}</label>
            <input
              id="confirmPassword"
              v-model="form.confirmPassword"
              minlength="8"
              maxlength="128"
              autocomplete="new-password"
              type="password"
              required
              class="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-purple-500"
              placeholder="••••••••"
            />
          </div>

          <!-- Turnstile -->
          <div v-if="effectiveSiteKey" class="flex justify-center">
            <VueTurnstile
              :key="widgetKey"
              v-model="turnstileToken"
              :site-key="effectiveSiteKey"
              :language="language"
              theme="light"
              size="flexible"
              @error="onError"
              @expired="onExpire"
            />
          </div>
          <div v-if="turnstileError" class="text-red-600 text-xs text-center font-medium">
            {{ t(turnstileError) }}
          </div>

          <!-- Errors -->
          <div v-if="error" class="text-red-600 text-xs text-center font-medium">
            {{ t(error) }}
          </div>
          <div v-if="formError" class="text-red-600 text-xs text-center font-medium">
            {{ t(formError) }}
          </div>

          <!-- Submit -->
          <button
            type="submit"
            :disabled="isLoading || !isFormValid || !turnstileToken"
            class="w-full flex justify-center items-center gap-2 py-2.5 px-4 rounded-md text-sm font-semibold text-white bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-700 hover:to-blue-700 focus:ring-2 focus:ring-offset-1 focus:ring-purple-500 transition disabled:opacity-60"
          >
            <UserPlusIcon v-if="!isLoading" class="h-4 w-4" />
            {{ isLoading ? t('Creating account...') : t('Create Account') }}
          </button>
        </form>
      </div>
    </div>
  </div>
</template>

<script setup>
import { t, errorMessage } from '../i18n'
import { reactive, computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { usePublicConfigStore } from '../stores/publicConfig'
import { useToast } from '../composables/useToast'
import { useTurnstile } from '../composables/useTurnstile'
import { UserPlusIcon } from '@heroicons/vue/24/outline'
import VueTurnstile from 'vue-turnstile'

const router = useRouter()
const authStore = useAuthStore()
const { success, error: showError } = useToast()

// Turnstile integration
const {
  turnstileToken,
  error: turnstileError,
  effectiveSiteKey,
  language,
  widgetKey,
  resetTurnstile,
  onError,
  onExpire,
} = useTurnstile()
const config = usePublicConfigStore()

const formError = ref('')
const form = reactive({
  name: '',
  username: '',
  password: '',
  confirmPassword: '',
})

const isLoading = computed(() => authStore.isLoading)
const error = computed(() => authStore.error)

const isFormValid = computed(
  () =>
    form.password === form.confirmPassword &&
    form.password.length >= 8 &&
    form.password.length <= 128 &&
    /^[a-zA-Z0-9_.-]{3,32}$/.test(form.username) &&
    form.name,
)

const handleRegister = async () => {
  if (isLoading.value || !config.registrationEnabled) return
  formError.value = ''

  if (form.password !== form.confirmPassword) {
    formError.value = 'Passwords do not match'
    return
  }

  if (form.password.length < 8 || form.password.length > 128) {
    formError.value = 'Password must be between 8 and 128 characters long'
    return
  }

  // Check if Turnstile token is required and present
  if (!turnstileToken.value) {
    formError.value = 'Please complete the security verification'
    return
  }

  try {
    await authStore.register({
      name: form.name,
      username: form.username,
      password: form.password,
      turnstileToken: turnstileToken.value || null,
    })
    success('Account created successfully!')
    router.push('/dashboard')
  } catch (err) {
    console.warn('Registration failed:', err.response?.data?.error || err.message)
    showError(errorMessage(err, 'Registration failed'))
    await config.load(true)
  } finally {
    resetTurnstile()
  }
}
</script>
