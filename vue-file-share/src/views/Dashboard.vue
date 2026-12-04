<template>
  <div class="min-h-screen bg-gray-50">
    <!-- Header -->
    <header class="sticky top-0 z-30 backdrop-blur-md bg-white/70 border-b border-gray-100">
      <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div class="flex flex-wrap justify-between items-center gap-3 py-4">
          <!-- Left side -->
          <div class="flex items-center space-x-3">
            <div class="p-2 bg-gradient-to-r from-blue-600 to-purple-600 rounded-xl shadow-md">
              <ChartBarIcon class="h-6 w-6 text-white" />
            </div>
            <h1 class="text-2xl font-extrabold text-gray-900 tracking-tight">
              {{ t('Dashboard') }}
            </h1>
          </div>

          <!-- Right side -->
          <nav class="flex items-center gap-4">
            <LanguageSwitcher />
            <span class="hidden sm:inline text-gray-700 font-medium">
              {{ t('Welcome,') }}
              <span class="font-semibold">{{ user?.name || user?.username }}</span>
            </span>
            <button
              class="flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg text-white bg-gradient-to-r from-blue-600 to-purple-600 shadow-md hover:from-blue-700 hover:to-purple-700 transition"
              @click="handleLogout"
            >
              <ArrowRightOnRectangleIcon class="h-5 w-5" />
              <span>{{ t('Logout') }}</span>
            </button>
          </nav>
        </div>
      </div>
    </header>

    <!-- Main Content -->
    <main class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <DashboardTabs v-if="user?.role === 'admin'" v-model="activeTab" :tabs="tabs" />
      <section
        v-show="activeTab === 'files'"
        id="panel-files"
        :role="user?.role === 'admin' ? 'tabpanel' : undefined"
        :aria-labelledby="user?.role === 'admin' ? 'tab-files' : undefined"
        tabindex="0"
        class="dashboard-panel"
      >
        <!-- File Statistics - Full Width at Top -->
        <div class="mb-8">
          <FileStats ref="fileStatsRef" />
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <!-- Files List Section - Left Pane (8/12) -->
          <div class="lg:col-span-8 min-w-0">
            <div class="bg-white rounded-lg shadow p-6 h-full">
              <div class="flex items-center justify-between mb-6">
                <h2 class="text-xl font-semibold text-gray-900">{{ t('Your Files') }}</h2>
                <button
                  class="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors flex items-center space-x-2"
                  @click="refreshFiles"
                >
                  <ArrowPathIcon class="h-4 w-4" />
                  <span>{{ t('Refresh') }}</span>
                </button>
              </div>
              <FileManager :files="filesStore.files" @refresh="refreshFiles" />
            </div>
          </div>

          <!-- Upload Section - Right Pane (4/12) -->
          <div class="lg:col-span-4 min-w-0 space-y-8">
            <div class="bg-white rounded-lg shadow p-6">
              <h2 class="text-xl font-semibold text-gray-900 mb-6">{{ t('Upload Files') }}</h2>
              <FileUpload @file-uploaded="handleFileUploaded" />
            </div>

            <!-- Recent Activity Card -->
            <RecentActivity ref="recentActivityRef" />
          </div>
        </div>
      </section>
      <template v-if="user?.role === 'admin'">
        <section
          v-show="activeTab === 'settings'"
          id="panel-settings"
          role="tabpanel"
          aria-labelledby="tab-settings"
          tabindex="0"
          class="dashboard-panel max-w-3xl"
        >
          <AdminSettings v-if="visited.has('settings')" section="registration" />
        </section>
        <section
          v-show="activeTab === 'key'"
          id="panel-key"
          role="tabpanel"
          aria-labelledby="tab-key"
          tabindex="0"
          class="dashboard-panel max-w-3xl"
        >
          <AdminSettings v-if="visited.has('key')" section="agent" />
        </section>
        <section
          v-show="activeTab === 'audit'"
          id="panel-audit"
          role="tabpanel"
          aria-labelledby="tab-audit"
          tabindex="0"
          class="dashboard-panel min-w-0"
        >
          <AdminPanel v-if="visited.has('audit')" />
        </section>
      </template>
    </main>
  </div>
</template>

<script setup>
import { t } from '../i18n'
import { onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { useFilesStore } from '../stores/files'
import FileUpload from '../components/FileUpload.vue'
import FileManager from '../components/FileManager.vue'
import FileStats from '../components/FileStats.vue'
import RecentActivity from '../components/RecentActivity.vue'
import AdminPanel from '../components/AdminPanel.vue'
import AdminSettings from '../components/AdminSettings.vue'
import LanguageSwitcher from '../components/LanguageSwitcher.vue'
import DashboardTabs from '../components/DashboardTabs.vue'
import {
  ChartBarIcon,
  ArrowRightOnRectangleIcon,
  ArrowPathIcon,
  FolderIcon,
  Cog6ToothIcon,
  KeyIcon,
  ClipboardDocumentListIcon,
} from '@heroicons/vue/24/outline'

const router = useRouter()
const authStore = useAuthStore()
const filesStore = useFilesStore()

const { user } = storeToRefs(authStore)
const activeTab = ref('files')
const visited = ref(new Set(['files']))
const tabs = [
  { id: 'files', label: 'File management', icon: FolderIcon },
  { id: 'settings', label: 'Site settings', icon: Cog6ToothIcon },
  { id: 'key', label: 'Transfer key', icon: KeyIcon },
  { id: 'audit', label: 'Audit log', icon: ClipboardDocumentListIcon },
]
watch(activeTab, (tab) => visited.value.add(tab))
watch(
  () => user.value?.role,
  (role) => {
    if (role !== 'admin') {
      activeTab.value = 'files'
      visited.value = new Set(['files'])
    }
  },
)

// Create refs to access components
const fileStatsRef = ref(null)
const recentActivityRef = ref(null)

const handleLogout = () => {
  authStore.logout()
  router.push('/')
}

const refreshFiles = () => {
  filesStore.fetchFiles()
}

const refreshStats = () => {
  // Refresh the FileStats component if it has a refresh method
  if (fileStatsRef.value && typeof fileStatsRef.value.refreshStats === 'function') {
    fileStatsRef.value.refreshStats()
  }
}

const handleFileUploaded = () => {
  // When a file is uploaded, refresh files list, stats, and recent activity
  refreshFiles()
  refreshStats()
  if (recentActivityRef.value && typeof recentActivityRef.value.refreshActivity === 'function') {
    recentActivityRef.value.refreshActivity()
  }
  // Don't show toast here as FileUpload component already shows it
}

// Automatically load files when the component mounts
onMounted(() => {
  filesStore.fetchFiles()
})
</script>
