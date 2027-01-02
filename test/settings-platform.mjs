// Independent platform checks for the settings surface and draft reliability.
// Runs against an isolated WYRM_HOME, a temporary project, and a temporary
// headless Chrome profile; never touches real user data or fixed app ports.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { requireBrowserOrSkip, freePorts } from './browser-bin.mjs'

const chromeBin = requireBrowserOrSkip('settings-platform.mjs')
const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-settings-platform-'))
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-settings-project-'))
const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-settings-chrome-'))
const shotsDir = process.env.WYRM_SETTINGS_SHOTS_DIR
  ? path.resolve(process.env.WYRM_SETTINGS_SHOTS_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-settings-shots-'))
fs.mkdirSync(shotsDir, { recursive: true })
const [port, debugPort] = await freePorts(2)
let server = null
let chrome = null
let cdp = null
let pass = 0
let fail = 0
let serverLog = ''
let chromeLog = ''
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, detail) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(fn, timeout = 15000, interval = 50) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
      last = value
    } catch (error) { last = error }
    await sleep(interval)
  }
  throw new Error('等待超时: ' + (last?.message || String(last || '')))
}

const api = async (action, params = {}) => {
  const response = await fetch(`http://127.0.0.1:${port}/api`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }),
  })
  const json = await response.json()
  if (!response.ok) throw Object.assign(Error(json.payload?.error || json.error), { code: json.payload?.code })
  return json.payload
}

class CDP {
  constructor(url) {
    this.url = url
    this.id = 0
    this.pending = new Map()
  }
  async open() {
    this.ws = new WebSocket(this.url)
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', reject, { once: true })
    })
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (!message.id) return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(message.error.message || JSON.stringify(message.error)))
      else pending.resolve(message.result)
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    })
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text
      throw new Error(detail || 'Runtime.evaluate failed')
    }
    return result.result?.value
  }
  close() { try { this.ws?.close() } catch {} }
}

async function waitHttp(url, timeout = 15000) {
  await waitFor(async () => (await fetch(url)).ok, timeout)
}

async function setViewport(width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  })
  await sleep(80)
}

async function screenshot(name) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(shotsDir, 'D-' + name + '.png'), Buffer.from(shot.data, 'base64'))
}

async function inspectorLayoutCheck(width, height, label, planText, stateClass, stop, agentsText = '6 Agents') {
  await setViewport(width, height)
  await cdp.eval(`(() => {
    const ins = document.querySelector('#inspector') || document.body
    ins.style.cssText = 'display:block!important;position:fixed;right:0;top:0;width:var(--inspect-width);height:auto;min-height:0;z-index:99999;background:var(--surface);overflow:visible;padding:0'
    ins.innerHTML = '<div id="layout-probe"><div class="ins-exec ' + ${JSON.stringify(stateClass)} + '">' +
      '<button type="button" class="ins-exec-main"><span class="env-dot error"></span><b class="ellipsis">' + ${JSON.stringify(label)} + '</b></button>' +
      '<button type="button" class="ins-exec-chip ins-exec-plan ' + ${JSON.stringify(stateClass === 'failed' ? 'warn' : 'active')} + '"><span class="ellipsis">' + ${JSON.stringify(planText)} + '</span></button>' +
      '<button type="button" class="ins-exec-chip ins-exec-agents active"><span>' + ${JSON.stringify(agentsText)} + '</span></button>' +
      '<span class="grow"></span><small class="ins-exec-dur unknown">耗时未知</small>' +
      ${stop ? `'<button type="button" class="btn icon-btn tiny ins-exec-stop" aria-label="停止">■</button>'` : "''"} +
      '</div></div>'
  })()`)
  return await cdp.eval(`(() => {
    const exec = document.querySelector('#layout-probe .ins-exec')
    const main = exec.querySelector('.ins-exec-main')
    const text = main.querySelector('b')
    const plan = exec.querySelector('.ins-exec-plan')
    const stop = exec.querySelector('.ins-exec-stop')
    const rect = exec.getBoundingClientRect()
    const mainRect = main.getBoundingClientRect()
    const stopRect = stop?.getBoundingClientRect()
    return {
      width: Math.round(rect.width), height: Math.round(rect.height),
      mainText: text.textContent, mainWidth: Math.round(mainRect.width), mainHeight: Math.round(mainRect.height),
      mainClipped: text.scrollWidth > text.clientWidth + 1,
      mainVisible: mainRect.left >= rect.left - 2 && mainRect.right <= rect.right + 2,
      stopVisible: !stop || (stopRect.width > 0 && stopRect.left >= rect.left - 2 && stopRect.right <= rect.right + 2),
      planWidth: Math.round(plan.getBoundingClientRect().width),
      overflow: exec.scrollWidth > exec.clientWidth + 1
    }
  })()`)
}

async function inspectorContrast(theme, accent) {
  await cdp.eval(`(() => {
    document.documentElement.dataset.theme = ${JSON.stringify(theme)}
    if (${JSON.stringify(accent)}) document.documentElement.style.setProperty('--accent', ${JSON.stringify(accent)})
    else document.documentElement.style.removeProperty('--accent')
    const host = document.querySelector('#inspector') || document.body
    host.querySelector('#contrast-probe')?.remove()
    const probe = document.createElement('div')
    probe.id = 'contrast-probe'
    probe.style.cssText = 'position:relative;z-index:0;'
    probe.innerHTML = '<div class="ins-exec" id="p-base">' +
      '<button class="ins-exec-main"><b>运行中</b></button>' +
      '<button class="ins-exec-chip active"><span>Agent 运行中</span></button>' +
      '<button class="ins-exec-chip done"><span>计划 4/4</span></button>' +
      '<small class="ins-exec-dur unknown">耗时未知</small></div>' +
      '<div class="ins-exec warn" id="p-warn"><button class="ins-exec-chip warn"><span>有失败步骤</span></button></div>' +
      '<div class="ins-exec approval" id="p-approval"><button class="ins-exec-main"><b>等待工具审批</b></button></div>' +
      '<div class="ins-exec failed" id="p-failed"><button class="ins-exec-main"><b>上次运行失败</b></button></div>' +
      '<div class="ins-exec plan" id="p-plan"><button class="ins-exec-main"><b>等待计划批准</b></button></div>'
    host.appendChild(probe)
  })()`)
  return await cdp.eval(`(() => {
    const parse = (value) => {
      const rgb = value.match(/rgba?\\(([^)]+)\\)/i)
      if (rgb) {
        const parts = rgb[1].split(/[,\\s/]+/).filter(Boolean).map(Number)
        return parts.slice(0, 3).map((v) => v / 255)
      }
      const srgb = value.match(/color\\(srgb\\s+([^)]+)\\)/i)
      if (srgb) return srgb[1].split(/[\\s/]+/).filter(Boolean).slice(0, 3).map(Number)
      return [0, 0, 0]
    }
    const lum = (rgb) => {
      const [r, g, b] = rgb.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (a, b) => {
      const l1 = lum(a), l2 = lum(b)
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
    }
    const transparent = (value) => !value || value === 'transparent' || /^rgba?\\(0,\\s*0,\\s*0,\\s*0\\)$/i.test(value) || /\\/\\s*0(?:\\.0+)?\\)$/.test(value)
    const bgOf = (el) => {
      let node = el
      while (node) {
        const color = getComputedStyle(node).backgroundColor
        if (!transparent(color)) return color
        node = node.parentElement
      }
      return getComputedStyle(document.body).backgroundColor
    }
    const selectors = [
      ['active', '#contrast-probe .ins-exec-chip.active'],
      ['done', '#contrast-probe .ins-exec-chip.done'],
      ['duration-unknown', '#contrast-probe .ins-exec-dur.unknown'],
      ['warn', '#contrast-probe .ins-exec.warn .ins-exec-chip.warn'],
      ['approval', '#contrast-probe .ins-exec.approval .ins-exec-main b'],
      ['failed', '#contrast-probe .ins-exec.failed .ins-exec-main b'],
      ['plan', '#contrast-probe .ins-exec.plan .ins-exec-main b']
    ]
    return selectors.map(([name, selector]) => {
      const el = document.querySelector(selector)
      if (!el) return { name, error: 'missing' }
      const fg = getComputedStyle(el).color
      const bg = bgOf(el)
      return { name, fg, bg, ratio: Number(ratio(parse(fg), parse(bg)).toFixed(2)) }
    })
  })()`)
}

async function openSettings(category = 'general') {
  await cdp.eval(`openSettingsPanel(${JSON.stringify(category)})`)
  await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .settings-shell')`))
  await sleep(80)
}

async function nav(category) {
  await cdp.eval(`document.querySelector('[data-a="settingsnav"][data-v="${category}"]')?.click()`)
  await waitFor(async () => cdp.eval(`document.querySelector('#modal.settings-modal')?.dataset.section === ${JSON.stringify(category)}`))
  await sleep(80)
}

async function click(action, value = null) {
  const selector = value == null
    ? `[data-a="${action}"]`
    : `[data-a="${action}"][data-v="${value}"]`
  await cdp.eval(`document.querySelector(${JSON.stringify(selector)})?.click()`)
  await sleep(80)
}

async function setInput(name, value) {
  await cdp.eval(`(() => {
    const el = document.querySelector('#modal.settings-modal [name=${JSON.stringify(name)}]')
    if (!el) return false
    if (el.type === 'checkbox') el.checked = ${JSON.stringify(!!value)}
    else el.value = ${JSON.stringify(value)}
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)
  await sleep(50)
}

async function main() {
  try {
  console.log('— 启动隔离服务与无头浏览器 —')
  server = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root,
    env: {
      ...process.env,
      HOME: home,
      WYRM_HOME: home,
      PORT: String(port),
      WYRM_DEMO: '0',
      WYRM_BACKEND_BUNDLE: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout.on('data', (chunk) => { serverLog += chunk })
  server.stderr.on('data', (chunk) => { serverLog += chunk })
  await waitHttp(`http://127.0.0.1:${port}/state`)
  ok('隔离服务就绪', true)

  await api('provider_save', {
    id: 'platform-provider', create: true, name: 'Platform Provider',
    baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', key: 'test-key',
    models: [{ id: 'platform-model', input: ['text'], reasoning: true }],
  })
  await api('environment_save', {
    id: null, type: 'ssh', name: 'Platform SSH',
    config: { host: 'localhost', port: 22, user: 'tester' },
  })

  console.log('— 预设复制与恢复内置 —')
  const longId = 'a'.repeat(64)
  const longName = 'N'.repeat(64)
  const longPreset = await api('agent_preset_save', { preset: {
    id: longId, name: longName, description: '边界测试', model: '', effort: '',
    permission: 'read', systemPrompt: '检查', outputFormat: '', enabled: true,
  } })
  const duplicate = await api('agent_preset_duplicate', { id: longPreset.id })
  ok('长 ID/名称预设可复制且不超限', duplicate.id !== longPreset.id && duplicate.id.length <= 64 && duplicate.name.length <= 64 && duplicate.name.includes('副本'), JSON.stringify(duplicate))
  await api('agent_preset_delete', { id: longPreset.id })
  await api('agent_preset_delete', { id: duplicate.id })
  const builtinBefore = (await api('agent_preset_list')).items.find((item) => item.id === 'code-reviewer')
  await api('agent_preset_save', { preset: { ...builtinBefore, name: '被修改的内置预设' } })
  await api('agent_preset_restore_builtin')
  const builtinAfter = (await api('agent_preset_list')).items.find((item) => item.id === 'code-reviewer')
  ok('恢复内置会覆盖被修改的内置预设', builtinAfter?.name === '代码审查员', JSON.stringify(builtinAfter))
  await api('agent_preset_save', { preset: { ...builtinAfter, name: 'UI待确认内置' } })

  chrome = spawn(chromeBin, [
    '--headless=new', '--remote-debugging-port=' + debugPort, '--remote-allow-origins=*',
    '--user-data-dir=' + chromeProfile, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--metrics-recording-only', '--mute-audio',
    '--window-size=1440,900', 'about:blank',
  ], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] })
  chrome.stdout.on('data', (chunk) => { chromeLog += chunk })
  chrome.stderr.on('data', (chunk) => { chromeLog += chunk })
  await waitHttp(`http://127.0.0.1:${debugPort}/json/version`)
  const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })).json()
  cdp = new CDP(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await setViewport(1440, 900)
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
  await waitFor(async () => cdp.eval(`document.readyState === 'complete' && typeof openSettingsPanel === 'function' && typeof data !== 'undefined' && !!data`), 20000)
  // settings-pro.css is loaded by the integration branch in index.html; inject it
  // here so this branch can verify the stylesheet before integration.
  await cdp.eval(`(() => {
    if (document.querySelector('link[href="/settings-pro.css"]')) return
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = '/settings-pro.css'
    document.head.appendChild(link)
  })()`)
  await waitFor(async () => cdp.eval(`[...document.styleSheets].some((s) => (s.href || '').includes('/settings-pro.css'))`))
  ok('页面加载与 settings-pro.css 注入完成', true)

  console.log('— 恢复内置覆盖确认 —')
  await openSettings('agent')
  const restoreConfirm = await cdp.eval(`(() => {
    window.__wyrmConfirm = ''
    window.confirm = (message) => { window.__wyrmConfirm = String(message); return false }
    document.querySelector('[data-a="agentpresetrestore"]')?.click()
    return window.__wyrmConfirm
  })()`)
  await sleep(200)
  const afterCancel = (await api('agent_preset_list')).items.find((item) => item.id === 'code-reviewer')
  ok('恢复内置确认列出将覆盖条目，取消后不提交', restoreConfirm.includes('UI待确认内置') && afterCancel?.name === 'UI待确认内置', JSON.stringify({ restoreConfirm, afterCancel }))

  console.log('— 预设保存防重入 —')
  await cdp.eval(`(() => {
    const original = window.api
    window.__presetSaveOrig = original
    window.__presetSaveCalls = 0
    window.api = async function(...args) {
      if (args[0] === 'agent_preset_save') {
        window.__presetSaveCalls++
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
      return original.apply(this, args)
    }
  })()`)
  await click('agentpresetedit', 'code-reviewer')
  await waitFor(async () => cdp.eval(`!!document.querySelector('#agentPresetDialog[open] form')`))
  await cdp.eval(`(() => {
    const form = document.querySelector('#agentPresetDialog form')
    form.requestSubmit()
    form.requestSubmit()
  })()`)
  await sleep(350)
  const presetCalls = await cdp.eval(`window.__presetSaveCalls || 0`)
  ok('预设保存双击只提交一次', presetCalls === 1, String(presetCalls))
  await cdp.eval(`(() => { if (window.__presetSaveOrig) { window.api = window.__presetSaveOrig; delete window.__presetSaveOrig } })()`)
  await api('agent_preset_restore_builtin')
  await cdp.eval(`reloadState()`)

  console.log('— 标准设置页切页草稿 —')
  await openSettings('general')
  const navIcons = await cdp.eval(`(() => [...document.querySelectorAll('#modal.settings-modal .settings-nav > button')].map((button) => ({
    key: button.dataset.v,
    icon: button.querySelector('[data-lucide]')?.dataset.lucide || null,
    svg: !!button.querySelector('svg')
  })))()`)
  ok('全部 16 个设置导航图标可渲染', navIcons.length === 16 && navIcons.every((item) => item.svg), JSON.stringify(navIcons))
  await screenshot('settings-1440')
  const size = await cdp.eval(`(() => {
    const r = document.querySelector('#modal.settings-modal').getBoundingClientRect()
    const body = document.querySelector('#modal.settings-modal .settings-body')
    const control = document.querySelector('#modal.settings-modal .settings-body select')
    return { width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top),
      bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth,
      controlHeight: control ? Math.round(control.getBoundingClientRect().height) : null }
  })()`)
  ok('1440×900 设置窗口尺寸紧凑且不溢出', size.width <= 1000 && size.height <= 720 && size.left >= 0 && size.top >= 0 && size.bodyScrollWidth <= size.bodyClientWidth + 1, JSON.stringify(size))
  ok('设置控件使用统一 34px 高度', size.controlHeight === 34, JSON.stringify(size))

  await setInput('startup', 'draft')
  await nav('appearance')
  ok('切页保留草稿标记', await cdp.eval(`!!settingsDraft.general && settingsDraft.general.startup === 'draft' && !!document.querySelector('[data-a="settingsnav"][data-v="general"] .settings-draft-dot')`))
  await nav('general')
  ok('返回后恢复标准页草稿', await cdp.eval(`document.querySelector('[name="startup"]')?.value === 'draft'`))
  ok('草稿状态提示显示未保存', await cdp.eval(`document.querySelector('#settingsSaveHint')?.textContent === '有未保存更改' && document.querySelector('#settingsSaveHint')?.dataset.dirty === 'true'`))

  console.log('— 正式保存协议：同页编辑、切页与 A→B→A —')
  await setInput('startup', 'restore')
  ok('恢复快照后草稿清空', await cdp.eval(`!settingsDraft.general`))
  const snapSame = await cdp.eval(`window.SettingsUI.snapshot()`)
  await setInput('startup', 'draft')
  const samePage = await cdp.eval(`window.SettingsUI.finishSave(${JSON.stringify(snapSame.page)}, ${JSON.stringify(snapSame.fields)})`)
  ok('同页保存期间继续编辑保留草稿', samePage === false && await cdp.eval(`settingsDraft.general?.startup === 'draft' && window.SettingsUI.isPage('general')`))
  await setInput('startup', 'restore')
  const sameSaved = await cdp.eval(`window.SettingsUI.finishSave(${JSON.stringify(snapSame.page)}, ${JSON.stringify(snapSame.fields)})`)
  ok('同页无新编辑时 finishSave 清草稿', sameSaved === true && await cdp.eval(`!settingsDraft.general`))

  const snapSwitch = await cdp.eval(`window.SettingsUI.snapshot()`)
  await setInput('startup', 'draft')
  await nav('appearance')
  const switchKeep = await cdp.eval(`window.SettingsUI.finishSave(${JSON.stringify(snapSwitch.page)}, ${JSON.stringify(snapSwitch.fields)})`)
  ok('切页时 finishSave 只清相同快照，保留已修改目标页草稿', switchKeep === false && await cdp.eval(`settingsDraft.general?.startup === 'draft'`))
  await nav('general')
  ok('切回目标页仍恢复新草稿', await cdp.eval(`document.querySelector('#modal.settings-modal [name="startup"]')?.value === 'draft'`))
  const abaKeep = await cdp.eval(`window.SettingsUI.finishSave(${JSON.stringify(snapSwitch.page)}, ${JSON.stringify(snapSwitch.fields)})`)
  ok('A→B→A 后 finishSave 不误清新草稿', abaKeep === false && await cdp.eval(`settingsDraft.general?.startup === 'draft'`))
  await setInput('startup', 'restore')
  const abaSaved = await cdp.eval(`window.SettingsUI.finishSave(${JSON.stringify(snapSwitch.page)}, ${JSON.stringify(snapSwitch.fields)})`)
  ok('恢复到提交快照后 finishSave 清草稿', abaSaved === true && await cdp.eval(`!settingsDraft.general`))

  console.log('— 外观默认继承与既有用户偏好 —')
  const savedAppearance = await cdp.eval(`localStorage.wyrmAppearance || ''`)
  await cdp.eval(`(() => { delete localStorage.wyrmAppearance; applyAppearance() })()`)
  await nav('appearance')
  const appearanceDefaults = await cdp.eval(`(() => ({
    inlineAccent: document.documentElement.style.getPropertyValue('--accent'),
    inlineWidth: document.documentElement.style.getPropertyValue('--content-width'),
    inlineCode: document.documentElement.style.getPropertyValue('--code-size'),
    accent: document.querySelector('#modal.settings-modal [name="accent"]')?.value || '',
    width: document.querySelector('#modal.settings-modal [name="contentWidth"]')?.value || '',
    code: document.querySelector('#modal.settings-modal [name="codeSize"]')?.value || '',
    computedAccent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    computedWidth: getComputedStyle(document.documentElement).getPropertyValue('--content-width').trim(),
    computedCode: getComputedStyle(document.documentElement).getPropertyValue('--code-size').trim()
  }))()`)
  ok('无用户外观偏好时继承 CSS 默认且控件同步', !appearanceDefaults.inlineAccent && !appearanceDefaults.inlineWidth && !appearanceDefaults.inlineCode && appearanceDefaults.accent.toLowerCase() === '#6046c9' && appearanceDefaults.width === '800' && appearanceDefaults.code === '13px' && appearanceDefaults.computedAccent.toLowerCase() === '#6046c9' && appearanceDefaults.computedWidth === '800px' && appearanceDefaults.computedCode === '13px', JSON.stringify(appearanceDefaults))
  await cdp.eval(`(() => { localStorage.wyrmAppearance = JSON.stringify({ accent: '#123456', contentWidth: 900, codeSize: '12px', scale: 1.1 }); applyAppearance() })()`)
  await nav('appearance')
  const appearancePrefs = await cdp.eval(`(() => ({
    inlineAccent: document.documentElement.style.getPropertyValue('--accent'),
    inlineWidth: document.documentElement.style.getPropertyValue('--content-width'),
    inlineCode: document.documentElement.style.getPropertyValue('--code-size'),
    accent: document.querySelector('#modal.settings-modal [name="accent"]')?.value || '',
    width: document.querySelector('#modal.settings-modal [name="contentWidth"]')?.value || '',
    code: document.querySelector('#modal.settings-modal [name="codeSize"]')?.value || ''
  }))()`)
  ok('既有用户外观偏好不被默认覆盖且控件同步', appearancePrefs.inlineAccent === '#123456' && appearancePrefs.inlineWidth === '900px' && appearancePrefs.inlineCode === '12px' && appearancePrefs.accent.toLowerCase() === '#123456' && appearancePrefs.width === '900' && appearancePrefs.code === '12px', JSON.stringify(appearancePrefs))
  const originalTheme = await cdp.eval(`document.documentElement.dataset.theme`)
  await cdp.eval(`(() => { const sel = document.querySelector('#modal.settings-modal select[name="theme"]'); sel.value = 'dark'; sel.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(80)
  const beforeThemeSave = await cdp.eval(`({ theme: document.documentElement.dataset.theme, hint: document.querySelector('#settingsSaveHint')?.textContent || '' })`)
  ok('未保存主题不立即应用，仅显示本页草稿状态', beforeThemeSave.theme === originalTheme && beforeThemeSave.hint === '有未保存更改', JSON.stringify(beforeThemeSave))
  await click('savesettings')
  await sleep(700)
  const afterThemeSave = await cdp.eval(`({
    theme: document.documentElement.dataset.theme,
    hint: document.querySelector('#settingsSaveHint')?.textContent || '',
    problem: document.querySelector('#problem')?.textContent || '',
    tone: document.querySelector('#problem')?.dataset.tone || '',
    color: getComputedStyle(document.querySelector('#problem')).color
  })`)
  ok('保存后主题立即应用且成功反馈非错误色', afterThemeSave.theme === 'dark' && afterThemeSave.hint === '本页已保存 · 外观已应用' && (!afterThemeSave.problem || afterThemeSave.tone === 'success'), JSON.stringify(afterThemeSave))
  await screenshot('settings-dark-saved')
  await cdp.eval(`(() => { const sel = document.querySelector('#modal.settings-modal select[name="theme"]'); sel.value = 'light'; sel.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(80)
  const afterThemeEdit = await cdp.eval(`({
    hint: document.querySelector('#settingsSaveHint')?.textContent || '',
    problem: document.querySelector('#problem')?.textContent || ''
  })`)
  ok('保存后继续编辑仅显示最新草稿状态，清除陈旧成功提示', afterThemeEdit.hint === '有未保存更改' && !afterThemeEdit.problem, JSON.stringify(afterThemeEdit))
  await screenshot('settings-dark-dirty')
  await cdp.eval(`(() => { ${savedAppearance ? `localStorage.wyrmAppearance = ${JSON.stringify(savedAppearance)}` : 'delete localStorage.wyrmAppearance'}; delete settingsDraft.appearance; applyAppearance() })()`)
  await nav('general')

  console.log('— 真实保存链路：延迟期间继续编辑 —')
  await cdp.eval(`(() => {
    const original = window.api
    window.__wyrmOrigApi = original
    window.api = async function(...args) {
      if (args[0] === 'settings_update') await new Promise((resolve) => setTimeout(resolve, 350))
      return original.apply(this, args)
    }
  })()`)
  await click('savesettings')
  await sleep(60)
  await setInput('startup', 'draft')
  await sleep(800)
  const liveRace = await cdp.eval(`({
    value: document.querySelector('#modal.settings-modal [name="startup"]')?.value,
    draft: settingsDraft.general?.startup || null,
    section: document.querySelector('#modal')?.dataset.section
  })`)
  ok('真实 savesettings 回包不覆盖保存期间的新编辑', liveRace.value === 'draft' && liveRace.draft === 'draft' && liveRace.section === 'general', JSON.stringify(liveRace))
  await cdp.eval(`(() => { if (window.__wyrmOrigApi) { window.api = window.__wyrmOrigApi; delete window.__wyrmOrigApi } })()`)
  await click('savesettings')
  await sleep(700)
  const liveSaved = await cdp.eval(`({ draft: settingsDraft.general || null, dot: !!document.querySelector('[data-a="settingsnav"][data-v="general"] .settings-draft-dot'), hint: document.querySelector('#settingsSaveHint')?.textContent || '' })`)
  ok('真实保存成功后清草稿并更新状态提示', liveSaved.draft == null && !liveSaved.dot && liveSaved.hint === '本页已保存', JSON.stringify(liveSaved))

  console.log('— 保存失败反馈 —')
  await cdp.eval(`(() => {
    const original = window.api
    window.__failSaveOrig = original
    window.api = async function(...args) {
      if (args[0] === 'settings_update') {
        await new Promise((resolve) => setTimeout(resolve, 30))
        throw new Error('模拟保存失败')
      }
      return original.apply(this, args)
    }
  })()`)
  await setInput('startup', 'draft')
  await click('savesettings')
  await sleep(300)
  const saveFailed = await cdp.eval(`({
    hint: document.querySelector('#settingsSaveHint')?.textContent || '',
    state: document.querySelector('#settingsSaveHint')?.dataset.state || '',
    problem: document.querySelector('#problem')?.textContent || '',
    tone: document.querySelector('#problem')?.dataset.tone || '',
    value: document.querySelector('#modal.settings-modal [name="startup"]')?.value || ''
  })`)
  ok('保存失败显示错误状态且保留表单草稿', saveFailed.hint === '保存失败' && saveFailed.state === 'error' && saveFailed.tone === 'error' && saveFailed.problem.includes('模拟保存失败') && saveFailed.value === 'draft', JSON.stringify(saveFailed))
  await cdp.eval(`(() => { if (window.__failSaveOrig) { window.api = window.__failSaveOrig; delete window.__failSaveOrig } })()`)
  await setInput('startup', 'restore')

  console.log('— 搜索设置提供商切换与草稿 —')
  await nav('search')
  const searchInfo = await cdp.eval(`(() => {
    const sc = data.search || {}
    const list = (sc.searchProviders || []).map((p) => ({ id: p.id, fields: p.fields || [] }))
    const target = list.find((p) => p.fields.includes('baseUrl')) || list[0]
    const other = list.find((p) => p.id !== target.id)
    return { list, target, other: other || null }
  })()`)
  ok('存在可测试的搜索提供商', !!searchInfo.target && !!searchInfo.other, JSON.stringify(searchInfo))
  if (searchInfo.target && searchInfo.other) {
    await setInput('searchProvider', searchInfo.target.id)
    await sleep(120)
    const hasBaseUrl = await cdp.eval(`!!document.querySelector('#modal.settings-modal [name="searchBaseUrl"]')`)
    if (hasBaseUrl) {
      await setInput('searchBaseUrl', 'https://draft-search.example/v1')
      await setInput('searchProvider', searchInfo.other.id)
      await sleep(120)
      await setInput('searchProvider', searchInfo.target.id)
      await sleep(120)
      ok('搜索提供商来回切换保留该提供商字段', await cdp.eval(`document.querySelector('#modal.settings-modal [name="searchBaseUrl"]')?.value === 'https://draft-search.example/v1'`))
      await nav('general')
      await nav('search')
      ok('搜索页切页后保留提供商与字段', await cdp.eval(`document.querySelector('#modal.settings-modal [name="searchProvider"]')?.value === ${JSON.stringify(searchInfo.target.id)} && document.querySelector('#modal.settings-modal [name="searchBaseUrl"]')?.value === 'https://draft-search.example/v1'`))
    } else {
      ok('目标搜索提供商提供 baseUrl 字段', false, JSON.stringify(searchInfo))
    }
  }

  console.log('— 敏感字段不持久化 —')
  await setInput('searchApiKey', 'sk-sensitive-search-value')
  await cdp.eval(`rememberSettingsOnClose(); modal.close()`)
  const searchSecret = await cdp.eval(`({
    draft: JSON.stringify(settingsDraft.search || {}),
    providers: JSON.stringify(searchProviderDrafts),
    storage: JSON.stringify(localStorage)
  })`)
  ok('关闭设置后搜索密钥不留在内存草稿或 localStorage', !searchSecret.draft.includes('sk-sensitive-search-value') && !searchSecret.providers.includes('sk-sensitive-search-value') && !searchSecret.storage.includes('sk-sensitive-search-value'), JSON.stringify(searchSecret))
  await sleep(120)
  await openSettings('media')

  console.log('— 媒体预设、运行环境、供应商编辑草稿 —')
  await nav('media')
  await click('presetnew')
  await setInput('presetId', 'draft-image')
  await setInput('presetProvider', 'draft-provider')
  await nav('general')
  await nav('media')
  ok('媒体预设切页后恢复编辑表单与输入', await cdp.eval(`document.querySelector('#modal.settings-modal [name="presetId"]')?.value === 'draft-image' && document.querySelector('#modal.settings-modal [name="presetProvider"]')?.value === 'draft-provider'`))
  await click('presetcancel')

  await nav('environments')
  await click('envadd', 'ssh')
  await setInput('envName', 'Draft Env')
  await setInput('envHost', 'draft.example')
  await nav('general')
  await nav('environments')
  ok('运行环境切页后恢复编辑表单与输入', await cdp.eval(`document.querySelector('#modal.settings-modal [name="envName"]')?.value === 'Draft Env' && document.querySelector('#modal.settings-modal [name="envHost"]')?.value === 'draft.example'`))
  await click('envcancel')

  await nav('models')
  console.log('— 自动保存快速变更与失败回滚 —')
  await cdp.eval(`(() => {
    const original = window.api
    window.__wyrmAutosaveOrig = original
    window.__wyrmAutosaveCalls = []
    window.__wyrmAutosaveFail = () => false
    window.api = async function(...args) {
      if (args[0] === 'settings_update' && args[1] && Object.hasOwn(args[1], 'defaultThinking')) {
        const index = window.__wyrmAutosaveCalls.length + 1
        window.__wyrmAutosaveCalls.push(args[1].defaultThinking)
        await new Promise((resolve) => setTimeout(resolve, 40))
        if (window.__wyrmAutosaveFail(index)) throw new Error('模拟自动保存失败')
      }
      return original.apply(this, args)
    }
  })()`)
  const autosave = await cdp.eval(`(async () => {
    const sel = document.querySelector('#modal.settings-modal select[name="defaultThinking"]')
    if (!sel) return { error: 'missing select' }
    const values = [...sel.options].map((option) => option.value)
    const start = sel.value
    const a = values.find((value) => value !== start)
    const b = values.find((value) => value !== start && value !== a)
    if (!a || !b) return { error: 'not enough options', values, start }
    const fire = (value) => {
      sel.value = value
      sel.dispatchEvent(new Event('change', { bubbles: true }))
    }
    window.__wyrmAutosaveCalls = []
    window.__wyrmAutosaveFail = (index) => index === 1
    fire(a)
    fire(b)
    await new Promise((resolve) => setTimeout(resolve, 220))
    const firstFails = { final: sel.value, calls: [...window.__wyrmAutosaveCalls] }
    const current = sel.value
    const c = values.find((value) => value !== current)
    const d = values.find((value) => value !== current && value !== c)
    window.__wyrmAutosaveCalls = []
    window.__wyrmAutosaveFail = (index) => index === 2
    fire(c)
    fire(d)
    await new Promise((resolve) => setTimeout(resolve, 220))
    const secondFails = { final: sel.value, calls: [...window.__wyrmAutosaveCalls], expect: c }
    return { start, a, b, c, d, firstFails, secondFails }
  })()`)
  ok('快速连续变更每次仅 1 次请求，首个失败不回滚较新选择', !autosave.error && autosave.firstFails?.calls?.length === 2 && JSON.stringify(autosave.firstFails.calls) === JSON.stringify([autosave.a, autosave.b]) && autosave.firstFails.final === autosave.b, JSON.stringify(autosave))
  ok('快速连续变更第二次失败回滚到上一成功值', !autosave.error && autosave.secondFails?.calls?.length === 2 && JSON.stringify(autosave.secondFails.calls) === JSON.stringify([autosave.c, autosave.d]) && autosave.secondFails.final === autosave.c, JSON.stringify(autosave))
  await cdp.eval(`(() => { if (window.__wyrmAutosaveOrig) { window.api = window.__wyrmAutosaveOrig; delete window.__wyrmAutosaveOrig } })()`)
  await click('addprovider')
  await setInput('providerName', 'Draft Provider')
  await setInput('providerUrl', 'https://draft-provider.example/v1')
  await nav('general')
  await nav('models')
  ok('供应商切页后恢复编辑表单与输入', await cdp.eval(`document.querySelector('#modal.settings-modal [name="providerName"]')?.value === 'Draft Provider' && document.querySelector('#modal.settings-modal [name="providerUrl"]')?.value === 'https://draft-provider.example/v1'`))
  await setInput('providerKey', 'sk-sensitive-provider-value')
  await cdp.eval(`rememberSettingsOnClose(); modal.close()`)
  const providerSecret = await cdp.eval(`({
    cache: JSON.stringify([...providerDraftCache.values()].map((entry) => entry.fields || {})),
    storage: JSON.stringify(localStorage)
  })`)
  ok('关闭设置后供应商密钥不留在内存草稿或 localStorage', !providerSecret.cache.includes('sk-sensitive-provider-value') && !providerSecret.storage.includes('sk-sensitive-provider-value'), JSON.stringify(providerSecret))
  await sleep(120)

  console.log('— 1024×680 紧凑窗口 —')
  await setViewport(1024, 680)
  await cdp.eval(`(() => {
    for (const key of Object.keys(settingsDraft)) delete settingsDraft[key]
    providerDraftCache.clear(); envDraftCache.clear(); mediaPresetDraft = null
    searchClearDraft = { search: false, fetch: false }; searchProviderDrafts.search = {}; searchProviderDrafts.fetch = {}
    settingsEditingProvider = null; resumeProviderKey = ''; resumeEnvKey = ''
  })()`)
  await openSettings('general')
  await screenshot('settings-1024')
  const compact = await cdp.eval(`(() => {
    const modal = document.querySelector('#modal.settings-modal')
    const r = modal.getBoundingClientRect()
    const body = modal.querySelector('.settings-body')
    const footer = modal.querySelector('.settings-footer')?.getBoundingClientRect()
    return { width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top),
      right: Math.round(r.right), bottom: Math.round(r.bottom),
      bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth,
      footerVisible: !!footer && footer.bottom <= innerHeight + 1 && footer.top >= 0 }
  })()`)
  ok('1024×680 设置窗口适配视口', compact.width <= 976 && compact.height <= 632 && compact.left >= 0 && compact.top >= 0 && compact.right <= 1024 && compact.bottom <= 680, JSON.stringify(compact))
  ok('1024×680 无横向溢出且保存栏可见', compact.bodyScrollWidth <= compact.bodyClientWidth + 1 && compact.footerVisible, JSON.stringify(compact))

  console.log('— 1024×680 / 120% 设置可达性 —')
  await cdp.eval(`(() => {
    window.__zoomPrev = { rootScale: document.documentElement.style.getPropertyValue('--ui-scale') }
    document.documentElement.style.setProperty('--ui-scale', '1.2')
  })()`)
  await sleep(120)
  await screenshot('settings-1024-120')
  const zoomedGeneral = await cdp.eval(`(() => {
    const m = document.querySelector('#modal.settings-modal')
    const r = m.getBoundingClientRect()
    const body = m.querySelector('.settings-body')
    const footer = m.querySelector('.settings-footer')?.getBoundingClientRect()
    const nav = m.querySelector('.settings-nav')
    const navButtons = [...nav.querySelectorAll('button')]
    const last = navButtons[navButtons.length - 1]
    const navRect = nav.getBoundingClientRect()
    const navScrollable = nav.scrollHeight > nav.clientHeight
    nav.scrollTop = nav.scrollHeight
    const lastRect = last.getBoundingClientRect()
    const navReachable = lastRect.bottom <= navRect.bottom + 2 && lastRect.top >= navRect.top - 2
    body.scrollTop = body.scrollHeight
    const footerAfter = m.querySelector('.settings-footer')?.getBoundingClientRect()
    return {
      width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top),
      right: Math.round(r.right), bottom: Math.round(r.bottom),
      footerVisible: !!footer && footer.bottom <= innerHeight + 1 && footer.top >= 0 && footer.height > 0,
      footerAfterVisible: !!footerAfter && footerAfter.bottom <= innerHeight + 1 && footerAfter.top >= 0,
      navScrollable, navReachable, navScrollTop: nav.scrollTop,
      bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth
    }
  })()`)
  await nav('search')
  await sleep(120)
  const zoomedModels = await cdp.eval(`(() => {
    const m = document.querySelector('#modal.settings-modal')
    const r = m.getBoundingClientRect()
    const body = m.querySelector('.settings-body')
    const bodyScrollable = body.scrollHeight > body.clientHeight
    body.scrollTop = body.scrollHeight
    return {
      section: m.dataset.section, width: Math.round(r.width), height: Math.round(r.height),
      left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom),
      bodyScrollable, bodyScrollTop: body.scrollTop,
      bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth
    }
  })()`)
  ok('1024×680 120% 设置窗口适配视口且页脚可见', zoomedGeneral.width <= 1024 && zoomedGeneral.height <= 680 && zoomedGeneral.left >= 0 && zoomedGeneral.top >= 0 && zoomedGeneral.right <= 1024 && zoomedGeneral.bottom <= 680 && zoomedGeneral.footerVisible && zoomedGeneral.footerAfterVisible && zoomedGeneral.bodyScrollWidth <= zoomedGeneral.bodyClientWidth + 1, JSON.stringify(zoomedGeneral))
  ok('1024×680 120% 导航可滚动且末项可达', zoomedGeneral.navScrollable && zoomedGeneral.navReachable && zoomedGeneral.navScrollTop > 0, JSON.stringify(zoomedGeneral))
  ok('1024×680 120% 内容可滚动且无横向溢出', zoomedModels.section === 'search' && zoomedModels.width <= 1024 && zoomedModels.height <= 680 && zoomedModels.left >= 0 && zoomedModels.top >= 0 && zoomedModels.right <= 1024 && zoomedModels.bottom <= 680 && zoomedModels.bodyScrollable && zoomedModels.bodyScrollTop > 0 && zoomedModels.bodyScrollWidth <= zoomedModels.bodyClientWidth + 1, JSON.stringify(zoomedModels))
  await cdp.eval(`(() => {
    if (window.__zoomPrev) {
      if (window.__zoomPrev.rootScale) document.documentElement.style.setProperty('--ui-scale', window.__zoomPrev.rootScale)
      else document.documentElement.style.removeProperty('--ui-scale')
      delete window.__zoomPrev
    }
  })()`)
  await sleep(80)

  console.log('— 管理页加载不崩溃 —')
  await nav('extensions')
  await waitFor(async () => cdp.eval(`!document.querySelector('#modal.settings-modal')?.dataset.section || true`))
  await sleep(250)
  ok('插件管理页可渲染', await cdp.eval(`document.querySelector('#modal.settings-modal')?.dataset.section === 'extensions' && !!document.querySelector('#modal.settings-modal .settings-body')`))
  await nav('tasks')
  await sleep(250)
  ok('异步任务页可渲染', await cdp.eval(`document.querySelector('#modal.settings-modal')?.dataset.section === 'tasks' && !!document.querySelector('#modal.settings-modal .settings-body')`))

  console.log('— Inspector 执行摘要小字对比度（明暗/自定义强调色） —')
  await cdp.eval(`modal.close()`)
  await sleep(120)
  await setViewport(1440, 900)
  const contrastRuns = []
  for (const [theme, accent] of [['light', null], ['dark', null], ['light', '#ffd400'], ['dark', '#6046c9']]) {
    contrastRuns.push({ theme, accent, checks: await inspectorContrast(theme, accent) })
  }
  ok('明暗/自定义强调色下执行摘要关键小字均 >= 4.5:1', contrastRuns.every((run) => run.checks.length === 7 && run.checks.every((check) => !check.error && check.ratio >= 4.5)), JSON.stringify(contrastRuns))
  const lightContrast = contrastRuns.find((run) => run.theme === 'light' && !run.accent)?.checks || []
  const approvalCheck = lightContrast.find((check) => check.name === 'approval')
  const failedCheck = lightContrast.find((check) => check.name === 'failed')
  ok('审批与失败摘要使用不同前景/背景色', !!approvalCheck && !!failedCheck && approvalCheck.fg !== failedCheck.fg && approvalCheck.bg !== failedCheck.bg, JSON.stringify({ approvalCheck, failedCheck }))
  console.log('  对比度: ' + JSON.stringify(contrastRuns))
  await cdp.eval(`(() => { document.querySelector('#contrast-probe')?.remove(); document.documentElement.dataset.theme = 'light'; document.documentElement.style.removeProperty('--accent') })()`)

  console.log('— Inspector 执行条布局（1024/1440） —')
  const layoutCases = [
    { width: 1024, height: 680, label: '空闲', planText: '上次：第 3/5 步 · 执行回归测试', stateClass: '', stop: false, agentsText: '6 Agents' },
    { width: 1440, height: 900, label: '上次运行已停止', planText: '4/5 步 · 有失败步骤', stateClass: 'failed', stop: true, agentsText: '6 Agents' },
    { width: 1024, height: 680, label: '等待审批 · very_long_tool_name_for_wrapping_across_multiple_lines', planText: '计划待批准', stateClass: 'approval', stop: true, agentsText: '6 Agents' }
  ]
  const layoutResults = []
  for (const item of layoutCases) {
    layoutResults.push({ ...item, ...(await inspectorLayoutCheck(item.width, item.height, item.label, item.planText, item.stateClass, item.stop, item.agentsText)) })
  }
  ok('1024/1440 主状态完整、停止可见、无横向溢出', layoutResults.every((item) => item.mainText === item.label && !item.mainClipped && item.mainVisible && item.stopVisible && !item.overflow), JSON.stringify(layoutResults))
  ok('普通状态单行且高度 <= 40px', layoutResults.filter((item) => !['approval', 'plan'].includes(item.stateClass)).every((item) => item.height <= 40), JSON.stringify(layoutResults))
  ok('极窄长审批换行显示而非截断', layoutResults.filter((item) => item.label.startsWith('等待审批')).every((item) => item.mainHeight > 26), JSON.stringify(layoutResults))
  console.log('  布局: ' + JSON.stringify(layoutResults))
  console.log('  截图目录: ' + shotsDir)
} catch (error) {
  fail++
  console.log('  ✗ 异常:', error.stack || error.message)
  if (serverLog) console.log('--- server log ---\n' + serverLog.slice(-2000))
  if (chromeLog) console.log('--- chrome log ---\n' + chromeLog.slice(-2000))
} finally {
  cdp?.close()
  if (chrome) {
    chrome.kill('SIGTERM')
    await new Promise((resolve) => { if (chrome.exitCode != null) resolve(); else chrome.once('exit', resolve) })
  }
  if (server) {
    server.kill('SIGTERM')
    await new Promise((resolve) => { if (server.exitCode != null) resolve(); else server.once('exit', resolve) })
  }
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(project, { recursive: true, force: true })
  fs.rmSync(chromeProfile, { recursive: true, force: true })
  }
}
await main()
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
