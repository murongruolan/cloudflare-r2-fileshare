import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.js'],
    env: { VITE_TURNSTILE_SITE_KEY: '1x00000000000000000000FF' },
    clearMocks: true,
  },
})
