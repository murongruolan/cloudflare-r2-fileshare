<template>
  <div class="bg-white rounded-lg shadow p-6">
    <div class="flex items-center justify-between mb-6">
      <h2 class="text-xl font-semibold text-gray-900">{{ t('Audit log') }}</h2>
      <div class="flex items-center space-x-4">
        <button
          class="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
          :disabled="loading"
          @click="refreshData"
        >
          {{ loading ? t('Loading...') : t('Refresh') }}
        </button>
      </div>
    </div>

    <!-- Filters -->
    <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6 p-4 bg-gray-50 rounded-lg">
      <div>
        <label for="audit-action" class="block text-sm font-medium text-gray-700 mb-2">{{
          t('Action Filter')
        }}</label>
        <select
          id="audit-action"
          v-model="filters.action"
          class="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-blue-500 focus:border-blue-500"
          @change="applyFilters"
        >
          <option value="">{{ t('All Actions') }}</option>
          <option value="upload_file">{{ t('File Uploads') }}</option>
          <option value="download_file">{{ t('Downloads') }}</option>
          <option value="delete_file">{{ t('File Deletions') }}</option>
          <option value="login_user">{{ t('User Logins') }}</option>
          <option value="register_user">{{ t('User Registrations') }}</option>
          <option value="cleanup_expired_file">{{ t('File Cleanup') }}</option>
        </select>
      </div>

      <div>
        <label for="audit-user" class="block text-sm font-medium text-gray-700 mb-2">{{
          t('User Filter')
        }}</label>
        <input
          id="audit-user"
          v-model="filters.user"
          type="text"
          :placeholder="t('Username or \'system\'')"
          class="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-blue-500 focus:border-blue-500"
          @input="debounceFilter"
        />
      </div>

      <div>
        <label for="audit-limit" class="block text-sm font-medium text-gray-700 mb-2">{{
          t('Results per page')
        }}</label>
        <select
          id="audit-limit"
          v-model="pagination.limit"
          class="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-blue-500 focus:border-blue-500"
          @change="applyFilters"
        >
          <option :value="25">25</option>
          <option :value="50">50</option>
          <option :value="100">100</option>
        </select>
      </div>
    </div>

    <!-- Audit Trail Table -->
    <div v-if="loading" class="text-center py-8">
      <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
      <p class="text-gray-600 mt-2">{{ t('Loading audit trail...') }}</p>
    </div>

    <div v-else-if="error" class="text-center py-8">
      <p class="text-red-600">{{ t(error) }}</p>
      <button
        class="mt-2 px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700"
        @click="refreshData"
      >
        {{ t('Try Again') }}
      </button>
    </div>

    <div v-else>
      <div class="overflow-x-auto">
        <table class="min-w-full divide-y divide-gray-200">
          <thead class="bg-gray-50">
            <tr>
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
              >
                {{ t('Timestamp') }}
              </th>
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
              >
                {{ t('User') }}
              </th>
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
              >
                {{ t('Action') }}
              </th>
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
              >
                {{ t('Resource') }}
              </th>
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
              >
                {{ t('IP Address') }}
              </th>
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
              >
                {{ t('Status') }}
              </th>
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
              >
                {{ t('Details') }}
              </th>
            </tr>
          </thead>
          <tbody class="bg-white divide-y divide-gray-200">
            <tr v-for="event in auditEvents" :key="event.id" class="hover:bg-gray-50">
              <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                {{ formatDate(event.timestamp) }}
              </td>
              <td class="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                <span
                  class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium"
                  :class="
                    event.userId === 'system'
                      ? 'bg-purple-100 text-purple-800'
                      : 'bg-blue-100 text-blue-800'
                  "
                >
                  {{ event.userId || t('Anonymous') }}
                </span>
              </td>
              <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                {{ formatAction(event.action) }}
              </td>
              <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                <div>
                  <div class="font-medium">{{ event.resourceType || t('N/A') }}</div>
                  <div class="text-xs text-gray-500 truncate max-w-xs">
                    {{ event.resourceId || t('N/A') }}
                  </div>
                </div>
              </td>
              <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                {{ event.ipAddress || t('N/A') }}
              </td>
              <td class="px-6 py-4 whitespace-nowrap">
                <span
                  class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium"
                  :class="event.success ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'"
                >
                  {{ event.success ? t('Success') : t('Failed') }}
                </span>
              </td>
              <td class="px-6 py-4 text-sm text-gray-900">
                <button
                  v-if="event.details || event.errorMessage"
                  class="text-blue-600 hover:text-blue-800 text-xs"
                  @click="showDetails(event)"
                >
                  {{ t('View Details') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p v-if="auditEvents.length === 0" class="py-8 text-center text-sm text-gray-500">
        {{ t('No audit events') }}
      </p>
      <!-- Pagination -->
      <div class="flex flex-wrap gap-4 items-center justify-between mt-6">
        <div class="text-sm text-gray-700">
          {{
            t('Showing {from} to {to} of {total} results', {
              from: pagination.total ? (pagination.page - 1) * pagination.limit + 1 : 0,
              to: Math.min(pagination.page * pagination.limit, pagination.total),
              total: pagination.total,
            })
          }}
        </div>
        <div class="flex items-center space-x-2">
          <button
            class="px-3 py-2 text-sm bg-gray-300 text-gray-700 rounded hover:bg-gray-400 disabled:opacity-50"
            :disabled="pagination.page <= 1"
            @click="changePage(pagination.page - 1)"
          >
            {{ t('Previous') }}
          </button>
          <span class="px-3 py-2 text-sm text-gray-700">
            {{
              t('Page {page} of {total}', {
                page: pagination.page,
                total: Math.max(1, pagination.totalPages),
              })
            }}
          </span>
          <button
            class="px-3 py-2 text-sm bg-gray-300 text-gray-700 rounded hover:bg-gray-400 disabled:opacity-50"
            :disabled="pagination.page >= pagination.totalPages"
            @click="changePage(pagination.page + 1)"
          >
            {{ t('Next') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Details Modal -->
    <div
      v-if="showDetailsModal"
      class="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50"
    >
      <div class="relative top-20 mx-auto p-5 border w-4/5 max-w-2xl shadow-lg rounded-md bg-white">
        <div class="flex justify-between items-center mb-4">
          <h3 class="text-lg font-medium text-gray-900">{{ t('Event Details') }}</h3>
          <button
            :aria-label="t('Close')"
            class="text-gray-400 hover:text-gray-600"
            @click="showDetailsModal = false"
          >
            <svg class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        <div v-if="selectedEvent" class="space-y-4">
          <div class="grid grid-cols-2 gap-4 text-sm">
            <div>
              <strong>{{ t('Timestamp:') }}</strong>
              <p class="text-gray-600">{{ formatDate(selectedEvent.timestamp) }}</p>
            </div>
            <div>
              <strong>{{ t('User:') }}</strong>
              <p class="text-gray-600">{{ selectedEvent.userId || t('Anonymous') }}</p>
            </div>
            <div>
              <strong>{{ t('Action:') }}</strong>
              <p class="text-gray-600">{{ formatAction(selectedEvent.action) }}</p>
            </div>
            <div>
              <strong>{{ t('Status:') }}</strong>
              <p class="text-gray-600">{{ selectedEvent.success ? t('Success') : t('Failed') }}</p>
            </div>
            <div>
              <strong>{{ t('IP Address:') }}</strong>
              <p class="text-gray-600">{{ selectedEvent.ipAddress || t('N/A') }}</p>
            </div>
            <div>
              <strong>{{ t('Resource:') }}</strong>
              <p class="text-gray-600">
                {{ selectedEvent.resourceType }}:{{ selectedEvent.resourceId }}
              </p>
            </div>
          </div>

          <div v-if="selectedEvent.userAgent">
            <strong>{{ t('User Agent:') }}</strong>
            <p class="text-gray-600 text-sm break-all">{{ selectedEvent.userAgent }}</p>
          </div>

          <div v-if="selectedEvent.details">
            <strong>{{ t('Details:') }}</strong>
            <pre class="bg-gray-100 p-3 rounded text-sm overflow-auto">{{
              JSON.stringify(selectedEvent.details, null, 2)
            }}</pre>
          </div>

          <div v-if="selectedEvent.errorMessage">
            <strong>{{ t('Error Message:') }}</strong>
            <p class="text-red-600 text-sm">{{ selectedEvent.errorMessage }}</p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { t, formatDate as localizedDate, errorMessage } from '../i18n'
import { ref, onMounted, onUnmounted } from 'vue'
import { useAuth } from '../stores/auth'
import { useToast } from '../composables/useToast'
import { adminAPI } from '../services/api'

const auth = useAuth()
const { showToast } = useToast()

const loading = ref(false)
const error = ref(null)
const auditEvents = ref([])
const showDetailsModal = ref(false)
const selectedEvent = ref(null)

const filters = ref({
  action: '',
  user: '',
})

const pagination = ref({
  page: 1,
  limit: 50,
  total: 0,
  totalPages: 0,
})

let filterTimeout = null

const refreshData = async () => {
  loading.value = true
  error.value = null

  try {
    const { data } = await adminAPI.getAudit({
      page: pagination.value.page,
      limit: pagination.value.limit,
      action: filters.value.action || undefined,
      user: filters.value.user || undefined,
    })
    auditEvents.value = data.auditEvents
    pagination.value = { ...pagination.value, ...data.pagination }
  } catch (err) {
    console.warn('Audit request failed:', err.response?.data?.error || err.message)
    error.value = errorMessage(err)
    if (err.message.includes('403') || err.message.includes('Forbidden')) {
      showToast('Admin access required to view audit trail', 'error')
    }
  } finally {
    loading.value = false
  }
}

const applyFilters = () => {
  pagination.value.page = 1
  refreshData()
}

const debounceFilter = () => {
  clearTimeout(filterTimeout)
  filterTimeout = setTimeout(() => {
    applyFilters()
  }, 500)
}

const changePage = (page) => {
  pagination.value.page = page
  refreshData()
}

const showDetails = (event) => {
  selectedEvent.value = event
  showDetailsModal.value = true
}

const formatDate = (timestamp) => {
  return localizedDate(timestamp)
}

const formatAction = (action) => {
  const actionMap = {
    upload_file: 'File Upload',
    download_file: 'File Download',
    delete_file: 'File Delete',
    soft_delete_file: 'File Soft Delete',
    permanent_delete_file: 'File Permanent Delete',
    restore_file: 'File Restore',
    login_user: 'User Login',
    register_user: 'User Registration',
    view_file_stats: 'View File Stats',
    view_user_stats: 'View User Stats',
    view_audit_trail: 'View Audit Trail',
    cleanup_expired_file: 'Cleanup Expired File',
    cleanup_job: 'Cleanup Job',
    update_settings: 'Update settings',
    set_private_upload_token: 'Set transfer key',
    clear_private_upload_token: 'Clear transfer key',
    private_download_auth: 'Agent download authentication',
    private_download: 'Agent file download',
    private_upload_auth: 'Private upload authentication',
    bulk_upload_files: 'Bulk file upload',
    bulk_delete_files: 'Bulk file deletion',
    view_my_files: 'View my files',
    generate_preview_token: 'Generate preview',
    preview_file: 'Preview file activity',
    pickup: 'File pickup',
  }
  return t(actionMap[action] || String(action || '').replaceAll('_', ' '))
}

onMounted(() => {
  if (auth.user?.role !== 'admin') {
    error.value = 'Admin access required'
  } else {
    refreshData()
  }
})
onUnmounted(() => clearTimeout(filterTimeout))
</script>
