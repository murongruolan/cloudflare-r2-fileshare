<template>
  <div
    class="mb-6 grid grid-cols-2 gap-1 rounded-xl bg-gray-100 p-1.5 sm:flex sm:flex-wrap sm:w-fit"
    role="tablist"
    :aria-label="t('Dashboard sections')"
  >
    <button
      v-for="tab in tabs"
      :id="`tab-${tab.id}`"
      :key="tab.id"
      type="button"
      role="tab"
      :aria-selected="modelValue === tab.id"
      :aria-controls="`panel-${tab.id}`"
      :tabindex="modelValue === tab.id ? 0 : -1"
      class="flex min-h-10 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 sm:px-4"
      :class="
        modelValue === tab.id
          ? 'bg-white text-blue-700 shadow-sm'
          : 'text-gray-600 hover:bg-white/70 hover:text-gray-900'
      "
      @click="$emit('update:modelValue', tab.id)"
      @keydown="navigate($event, tab.id)"
    >
      <component :is="tab.icon" class="h-4 w-4 shrink-0" aria-hidden="true" />
      {{ t(tab.label) }}
    </button>
  </div>
</template>

<script setup>
import { nextTick } from 'vue'
import { useI18n } from '../i18n'
const props = defineProps({
  modelValue: { type: String, required: true },
  tabs: { type: Array, required: true },
})
const emit = defineEmits(['update:modelValue'])
const { t } = useI18n()

async function navigate(event, id) {
  const index = props.tabs.findIndex((tab) => tab.id === id)
  let next
  if (event.key === 'ArrowRight') next = (index + 1) % props.tabs.length
  else if (event.key === 'ArrowLeft') next = (index + props.tabs.length - 1) % props.tabs.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = props.tabs.length - 1
  else return
  event.preventDefault()
  const tablist = event.currentTarget.parentElement
  const target = props.tabs[next].id
  emit('update:modelValue', target)
  await nextTick()
  tablist.querySelector(`#tab-${target}`)?.focus()
}
</script>
