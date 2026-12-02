<template>
  <div
    class="language-switcher inline-flex shrink-0 rounded-lg border border-gray-200 bg-white/90 p-1 text-xs shadow-sm"
    role="group"
    :aria-label="t('Language')"
  >
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      :lang="option.value"
      :aria-pressed="locale === option.value"
      class="rounded-md px-2.5 py-1.5 font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
      :class="
        locale === option.value
          ? 'bg-blue-600 text-white shadow-sm'
          : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
      "
      @click="setLocale(option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>

<script setup>
import { useI18n } from '../i18n'
const { locale, setLocale, t } = useI18n()
const options = [
  { value: 'zh-CN', label: '中文' },
  { value: 'en', label: 'EN' },
]
</script>
