import { defineStore } from 'pinia'
import { ref } from 'vue'
import { publicAPI } from '../services/api'

export const usePublicConfigStore = defineStore('publicConfig', () => {
  const registrationEnabled = ref(false)
  const loaded = ref(false)
  const error = ref('')
  let pending = null

  const load = async (force = false) => {
    if (pending) return pending
    if (loaded.value && !force) return
    pending = (async () => {
      try {
        const { data } = await publicAPI.getConfig()
        registrationEnabled.value = data.registrationEnabled === true
        loaded.value = true
        error.value = ''
      } catch {
        registrationEnabled.value = false
        loaded.value = false
        error.value = 'Registration availability could not be checked. Please try again later.'
      } finally {
        pending = null
      }
    })()
    return pending
  }

  return { registrationEnabled, loaded, error, load }
})
