import { defineConfig } from '@playwright/test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'

const root = path.dirname(fileURLToPath(import.meta.url))
process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.resolve(root, '../../work/playwright-browsers')
const production = process.env.E2E_PREVIEW === '1'
process.env.E2E_API_BASE_URL =
  loadEnv('production', root).VITE_API_BASE_URL || 'http://localhost:8787'

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  retries: 0,
  outputDir: production
    ? '../../work/playwright-production-results'
    : '../../work/playwright-results',
  reporter: [
    ['list'],
    [
      'json',
      {
        outputFile: production
          ? '../../work/playwright-production-report.json'
          : '../../work/playwright-report.json',
      },
    ],
  ],
  use: {
    baseURL: 'http://127.0.0.1:5174',
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chromium',
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npm run ${production ? 'preview' : 'dev'} -- --host 127.0.0.1 --port 5174 --strictPort`,
    url: 'http://127.0.0.1:5174',
    reuseExistingServer: false,
  },
})
