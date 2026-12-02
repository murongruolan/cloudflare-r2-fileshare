#!/usr/bin/env node

/**
 * Environment Validation Script
 *
 * This script validates that all required environment variables are set
 * and provides helpful error messages if any are missing.
 */

import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { URL } from 'node:url'
import { loadEnv } from 'vite'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Required environment variables for frontend
const REQUIRED_FRONTEND_VARS = ['VITE_API_BASE_URL', 'VITE_TURNSTILE_SITE_KEY']

// Optional environment variables with defaults
const OPTIONAL_FRONTEND_VARS = {
  VITE_API_TIMEOUT: '30000',
  VITE_APP_TITLE: 'R2 File Share',
  VITE_MAX_FILE_SIZE: '100000000',
  VITE_ALLOWED_FILE_TYPES: '*',
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return {}
  }

  const content = fs.readFileSync(filePath, 'utf-8')
  const env = {}

  content.split('\n').forEach((line) => {
    line = line.trim()
    if (line && !line.startsWith('#')) {
      const [key, ...valueParts] = line.split('=')
      if (key && valueParts.length) {
        env[key.trim()] = valueParts.join('=').trim()
      }
    }
  })

  return env
}

function validateFrontendEnv() {
  console.log('🔍 Validating Frontend Environment Variables...\n')

  const examplePath = path.join(projectRoot, '.env.example')
  const env = { ...loadEnv('production', projectRoot, ''), ...process.env }
  const example = loadEnvFile(examplePath)

  let isValid = true

  // Check required variables
  REQUIRED_FRONTEND_VARS.forEach((varName) => {
    if (!env[varName] || env[varName] === example[varName]) {
      console.error(`❌ Missing or default value for: ${varName}`)
      console.log(`   Current: ${env[varName] || 'undefined'}`)
      console.log(`   Example: ${example[varName] || 'not set'}`)
      isValid = false
    } else {
      console.log(`✅ ${varName}: ${env[varName]}`)
    }
  })
  if (/^[123]x0+/.test(env.VITE_TURNSTILE_SITE_KEY || '')) {
    console.error('Production must use a real Turnstile site key, not a test key.')
    isValid = false
  }
  try {
    const api = new URL(env.VITE_API_BASE_URL)
    if (!['http:', 'https:'].includes(api.protocol)) throw new Error('Invalid protocol')
  } catch {
    console.error('VITE_API_BASE_URL must be an absolute HTTP(S) URL.')
    isValid = false
  }

  // Check optional variables
  Object.entries(OPTIONAL_FRONTEND_VARS).forEach(([varName, defaultValue]) => {
    const value = env[varName] || defaultValue
    console.log(`ℹ️  ${varName}: ${value} ${env[varName] ? '' : '(default)'}`)
  })

  return isValid
}

function validateBackendEnv() {
  console.log('\n🔍 Validating Backend Environment Variables...\n')

  const backendPath = path.resolve(projectRoot, '..', 'worker-gateway')
  const devVarsPath = path.join(backendPath, '.dev.vars')
  const wranglerPath = path.join(backendPath, 'wrangler.jsonc')

  let isValid = true

  if (!fs.existsSync(devVarsPath)) {
    console.error('❌ Missing .dev.vars file in worker-gateway!')
    console.log('💡 Create .dev.vars from the example:')
    console.log('   cd worker-gateway')
    console.log('   cp .env.example .dev.vars')
    isValid = false
  } else {
    const devVars = loadEnvFile(devVarsPath)

    if (!devVars.JWT_SECRET || devVars.JWT_SECRET.length < 32) {
      console.error('❌ JWT_SECRET is missing or too short (minimum 32 characters)')
      isValid = false
    } else {
      console.log('✅ JWT_SECRET: configured')
    }

    if (!devVars.ALLOWED_ORIGINS) {
      console.error('❌ ALLOWED_ORIGINS is missing')
      isValid = false
    } else {
      console.log(`✅ ALLOWED_ORIGINS: ${devVars.ALLOWED_ORIGINS}`)
    }
  }

  if (!fs.existsSync(wranglerPath)) {
    console.error('❌ Missing wrangler.jsonc file in worker-gateway!')
    console.log('💡 Create wrangler.jsonc from the example:')
    console.log('   cd worker-gateway')
    console.log('   cp wrangler.jsonc.example wrangler.jsonc')
    isValid = false
  } else {
    console.log('✅ wrangler.jsonc: exists')
  }

  return isValid
}

function main() {
  console.log('🚀 R2 File Share Environment Validation\n')

  const frontendValid = validateFrontendEnv()
  const frontendOnly = process.argv.includes('--frontend-only')
  const backendValid = frontendOnly || validateBackendEnv()

  console.log('\n📊 Validation Summary:')
  console.log(`Frontend: ${frontendValid ? '✅ Valid' : '❌ Invalid'}`)
  console.log(
    `Backend: ${frontendOnly ? 'Skipped (--frontend-only)' : backendValid ? '✅ Valid' : '❌ Invalid'}`,
  )

  if (frontendValid && backendValid) {
    console.log('\n🎉 All environment variables are properly configured!')
    console.log('You can now run: npm run dev')
  } else {
    console.log('\n⚠️  Please fix the issues above before continuing.')
    process.exit(1)
  }
}

main()
