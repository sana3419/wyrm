#!/usr/bin/env node
const started = performance.now()
const logStartup = (phase, detail = '') => {
  if (process.env.WYRM_STARTUP_LOG === '1') console.log('[startup] ' + phase + ' ' + Math.round(performance.now() - started) + 'ms' + (detail ? ' ' + detail : ''))
}
const bundled = new URL('./packages/coding-agent/dist/core/workbench/http.bundle.mjs', import.meta.url)
const loose = new URL('./packages/coding-agent/dist/core/workbench/http.mjs', import.meta.url)
const useBundle = process.env.WYRM_BACKEND_BUNDLE === '1'
logStartup('spawn', useBundle ? 'bundle' : 'loose')
try {
  await import(useBundle ? bundled.href : loose.href)
  logStartup('backend_imported')
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
