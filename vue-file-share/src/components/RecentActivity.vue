<template>
  <div
    class="rounded-2xl border border-gray-200 bg-white/70 backdrop-blur-md shadow-lg p-6 space-y-6"
  >
    <!-- Tab Navigation -->
    <div class="flex justify-between items-center">
      <div class="flex gap-2 p-1 rounded-xl bg-gray-100">
        <button
          class="px-4 py-2 text-sm font-medium rounded-lg flex items-center gap-2 transition"
          :class="
            activeTab === 'activity'
              ? 'bg-white shadow text-blue-600'
              : 'text-gray-600 hover:text-gray-900'
          "
          @click="activeTab = 'activity'"
        >
          <span>{{ t('Recent Activity') }}</span>
          <span
            v-if="recentActivity.length > 0"
            class="px-2 py-0.5 text-xs rounded-full font-semibold"
            :class="
              activeTab === 'activity' ? 'bg-blue-100 text-blue-600' : 'bg-gray-200 text-gray-600'
            "
          >
            {{ recentActivity.length }}
          </span>
        </button>

        <button
          class="px-4 py-2 text-sm font-medium rounded-lg flex items-center gap-2 transition"
          :class="
            activeTab === 'expired'
              ? 'bg-white shadow text-purple-600'
              : 'text-gray-600 hover:text-gray-900'
          "
          @click="activeTab = 'expired'"
        >
          <span>{{ t('Expired Files') }}</span>
          <span
            v-if="expiredFiles.length > 0"
            class="px-2 py-0.5 text-xs rounded-full font-semibold"
            :class="
              activeTab === 'expired'
                ? 'bg-purple-100 text-purple-600'
                : 'bg-gray-200 text-gray-600'
            "
          >
            {{ expiredFiles.length }}
          </span>
        </button>
      </div>
    </div>

    <!-- Loading -->
    <div v-if="loading" class="text-center py-10">
      <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
      <p class="mt-3 text-gray-600 text-sm">{{ t('Loading data...') }}</p>
    </div>

    <!-- Error -->
    <div v-else-if="error" class="text-center py-10">
      <p class="text-red-600 font-medium">{{ t(error) }}</p>
      <button
        class="mt-3 px-4 py-2 bg-gradient-to-r from-red-500 to-pink-600 text-white rounded-lg shadow hover:from-red-600 hover:to-pink-700 transition"
        @click="refreshActivity"
      >
        {{ t('Try Again') }}
      </button>
    </div>

    <!-- Content -->
    <div v-else>
      <!-- Recent Activity -->
      <div v-if="activeTab === 'activity'" class="space-y-3 max-h-80 overflow-y-auto pr-1">
        <div v-if="recentActivity.length === 0" class="text-gray-500 text-center py-6 text-sm">
          {{ t('No recent activity') }}
        </div>
        <div
          v-for="activity in recentActivity.slice(0, 10)"
          v-else
          :key="activity.timestamp + activity.action"
          class="flex items-center justify-between p-4 rounded-xl bg-white shadow-sm border border-gray-100 hover:shadow-md transition"
          :class="getActivityColor(activity.action)"
        >
          <div class="flex-1 min-w-0">
            <p class="text-sm font-semibold text-gray-900 truncate">
              {{ formatAction(activity.action) }}
            </p>
            <p class="text-xs text-gray-500">
              {{ formatDate(activity.timestamp) }}
            </p>
          </div>
          <span
            class="px-2 py-0.5 text-xs rounded-full font-semibold"
            :class="activity.success ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'"
          >
            {{ activity.success ? t('Success') : t('Failed') }}
          </span>
        </div>
      </div>

      <!-- Recently Expired -->
      <div v-else-if="activeTab === 'expired'" class="space-y-3 max-h-80 overflow-y-auto pr-1">
        <div v-if="expiredFiles.length === 0" class="text-gray-500 text-center py-6 text-sm">
          {{ t('No recently expired files') }}
        </div>
        <div
          v-for="file in expiredFiles"
          v-else
          :key="file.filename + file.expiredAt"
          class="flex items-center justify-between p-4 rounded-xl bg-white shadow-sm border border-gray-100 hover:shadow-md transition"
        >
          <div class="flex-1 min-w-0">
            <p class="text-sm font-semibold text-gray-900 truncate">
              {{ file.filename }}
            </p>
            <p class="text-xs text-gray-500">
              {{ t('Expired {date}', { date: formatDate(file.expiredAt) }) }}
            </p>
            <p class="text-xs text-gray-400">
              {{ t('{count} downloads', { count: file.totalDownloads }) }} ·
              {{ formatReason(file.reason) }}
            </p>
          </div>
          <span
            class="px-2 py-0.5 text-xs rounded-full font-semibold bg-purple-100 text-purple-700"
          >
            {{ t('Expired') }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { t, formatDate as localizedDate, errorMessage } from '../i18n'
import { ref, onMounted } from 'vue'
import api from '../services/api'

const loading = ref(false)
const error = ref(null)
const recentActivity = ref([])
const expiredFiles = ref([])
const activeTab = ref('activity')

const refreshActivity = async () => {
  loading.value = true
  error.value = null

  try {
    const response = await api.get('/user/stats')
    const data = response.data
    recentActivity.value = data.recentActivity || []
    expiredFiles.value = data.expiredFiles || []

    // If there are expired files but no recent activity, default to expired tab
    if (expiredFiles.value.length > 0 && recentActivity.value.length === 0) {
      activeTab.value = 'expired'
    }
  } catch (err) {
    console.warn('Activity request failed:', err.response?.data?.error || err.message)
    error.value = errorMessage(err)
  } finally {
    loading.value = false
  }
}

const formatDate = (timestamp) => {
  return localizedDate(timestamp)
}

const formatAction = (action) => {
  const actionMap = {
    upload_file: 'File Uploaded',
    download_file: 'File Downloaded',
    delete_file: 'File Deleted',
    permanent_delete_file: 'File Permanently Deleted',
    soft_delete_file: 'File Deleted (Soft)',
    view_file_stats: 'Viewed File Stats',
    login_user: 'Logged In',
    register_user: 'Registered',
    update_settings: 'Update settings',
    set_private_upload_token: 'Set transfer key',
    clear_private_upload_token: 'Clear transfer key',
    private_download_auth: 'Agent download authentication',
    private_download: 'Agent file download',
    private_upload_auth: 'Private upload authentication',
    bulk_upload_files: 'Bulk file upload',
    bulk_delete_files: 'Bulk file deletion',
    view_my_files: 'View my files',
    view_user_stats: 'View User Stats',
    view_audit_trail: 'View Audit Trail',
    cleanup_expired_file: 'Cleanup Expired File',
    cleanup_job: 'Cleanup Job',
    generate_preview_token: 'Generate preview',
    preview_file: 'Preview file activity',
    pickup: 'File pickup',
  }
  return t(actionMap[action] || String(action || '').replaceAll('_', ' '))
}

const formatReason = (reason) => {
  const reasonMap = {
    time_expired: 'Time limit reached',
    download_limit_reached: 'Download limit reached',
    manual_deletion: 'Manually deleted',
  }
  return t(reasonMap[reason] || String(reason || '').replaceAll('_', ' '))
}

const getActivityColor = (action) => {
  const colorMap = {
    upload_file: 'border-green-400',
    download_file: 'border-blue-400',
    delete_file: 'border-red-400',
    permanent_delete_file: 'border-red-500',
    soft_delete_file: 'border-red-300',
    login_user: 'border-purple-400',
    view_file_stats: 'border-yellow-400',
  }
  return colorMap[action] || 'border-gray-400'
}

onMounted(refreshActivity)

// Expose methods for parent component
defineExpose({
  refreshActivity,
})
</script>
