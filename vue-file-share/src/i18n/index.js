import { readonly, ref } from 'vue'
import { zh } from './messages'

export const LOCALE_KEY = 'r2-fileshare-locale'
const supported = ['zh-CN', 'en']
function storedLocale() {
  try {
    const saved = localStorage.getItem(LOCALE_KEY)
    if (supported.includes(saved)) return saved
  } catch {
    // Private browsing may disable storage; switching still works in memory.
  }
  return 'zh-CN'
}

const current = ref(storedLocale())

export function setLocale(value) {
  if (!supported.includes(value)) return
  current.value = value
  if (typeof document !== 'undefined') document.documentElement.lang = value
  try {
    localStorage.setItem(LOCALE_KEY, value)
  } catch {
    // Language preference is optional; authentication and upload keys are untouched.
  }
}

export function t(message, params = {}) {
  if (!message) return ''
  const template = current.value === 'zh-CN' ? zh[message] || message : message
  return template.replace(/\{(\w+)\}/g, (match, key) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  )
}

export function formatDate(value, options) {
  if (!value) return t('Unknown')
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? t('Unknown') : date.toLocaleString(current.value, options)
}

export function formatNumber(value) {
  return new Intl.NumberFormat(current.value).format(value)
}

// Keep unknown server diagnostics out of UI copy; raw details remain in the console.
export function errorMessage(error, fallback = 'Request failed. Please try again.') {
  const message = error?.response?.data?.error || error?.response?.data?.message || error?.message
  if (Object.hasOwn(zh, message)) return message
  const status = error?.response?.status
  if (status === 429) return 'Too many attempts. Please wait before trying again.'
  if (status === 403) return 'Forbidden'
  return fallback
}

export function useI18n() {
  return { locale: readonly(current), setLocale, t, formatDate, formatNumber, errorMessage }
}

if (typeof document !== 'undefined') document.documentElement.lang = current.value
