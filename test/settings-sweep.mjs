// Independent visual sweep for D-owned settings/management/preset/update surfaces.
// Isolated HOME/WYRM_HOME, temp project, temp Chrome profile, D ports 4840-4841.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requireBrowserOrSkip, freePorts } from './browser-bin.mjs'

const chromeBin = requireBrowserOrSkip('settings-sweep.mjs')
const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-settings-sweep-'))
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-settings-sweep-proj-'))
const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-settings-sweep-chrome-'))
const shotsDir = process.env.WYRM_SWEEP_SHOTS_DIR
  ? path.resolve(process.env.WYRM_SWEEP_SHOTS_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-settings-sweep-shots-'))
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
const getState = async () => (await (await fetch(`http://127.0.0.1:${port}/state`)).json()).payload
async function waitIdle(sid, ms = 15000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const state = await getState()
    if (!state.busy.includes(sid)) return state.sessions.find((x) => x.id === sid)
    await sleep(100)
  }
  return (await getState()).sessions.find((x) => x.id === sid)
}
class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map() }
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
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text
      throw new Error(detail || 'Runtime.evaluate failed')
    }
    return result.result?.value
  }
  close() { try { this.ws?.close() } catch {} }
}
async function waitHttp(url, timeout = 15000) { await waitFor(async () => (await fetch(url)).ok, timeout) }
async function setViewport(width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await sleep(100)
}
async function shot(name) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(shotsDir, name + '.png'), Buffer.from(result.data, 'base64'))
}
const categories = ['general', 'appearance', 'models', 'media', 'agent', 'permissions', 'search', 'workspace', 'project', 'environments', 'notifications', 'hooks', 'extensions', 'tasks', 'data', 'about']
async function openSettings(category = 'general') {
  await cdp.eval(`openSettingsPanel(${JSON.stringify(category)})`)
  await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .settings-shell')`))
  await sleep(100)
}
async function nav(category) {
  await cdp.eval(`document.querySelector('[data-a="settingsnav"][data-v="${category}"]')?.click()`)
  await waitFor(async () => cdp.eval(`document.querySelector('#modal.settings-modal')?.dataset.section === ${JSON.stringify(category)}`))
  await sleep(120)
}
async function setTheme(theme) {
  await cdp.eval(`(() => { const a = JSON.parse(localStorage.wyrmAppearance || '{}'); a.theme = ${JSON.stringify(theme)}; localStorage.wyrmAppearance = JSON.stringify(a); applyAppearance() })()`)
  await sleep(120)
}
async function pressKey(key, code, vk) {
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }
  if (key === 'Enter') {
    await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyDown', text: '\r', unmodifiedText: '\r' })
    await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
  } else {
    await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'rawKeyDown' })
    await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
  }
  await sleep(100)
}

async function main() {
  try {
    console.log('— 启动隔离服务并填充实际状态 —')
    server = spawn(process.execPath, [path.join(root, 'server.mjs')], {
      cwd: root,
      env: { ...process.env, HOME: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', WYRM_BACKEND_BUNDLE: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    server.stdout.on('data', (chunk) => { serverLog += chunk })
    server.stderr.on('data', (chunk) => { serverLog += chunk })
    await waitHttp(`http://127.0.0.1:${port}/state`)
    ok('隔离服务就绪', true)

    await api('provider_save', {
      id: 'acme', create: true, name: 'Acme Gateway',
      baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', key: 'test-key',
      models: [
        { id: 'acme-chat', name: 'Acme Chat', input: ['text', 'image'], contextWindow: 128000, maxTokens: 8192, reasoning: true },
        { id: 'acme-fast', name: 'Acme Fast', input: ['text'], contextWindow: 32000, maxTokens: 4096, reasoning: false },
      ],
    })
    await api('provider_save', {
      id: 'lab', create: true, name: 'Lab Provider',
      baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', key: 'test-key',
      models: [{ id: 'lab-vision', name: 'Lab Vision', input: ['text', 'image'], contextWindow: 64000, maxTokens: 4096, reasoning: true }],
    })
    await api('environment_save', {
      id: null, type: 'ssh', name: '实验室服务器',
      config: { host: 'lab.example', port: 2222, user: 'tester' },
    })
    await api('agent_preset_save', { preset: {
      name: '代码审查员', description: '只读审查变更并给出 path:line、严重度和置信度。',
      model: 'acme/acme-chat', effort: 'high', permission: 'read',
      systemPrompt: '你是一个只读代码审查员，优先检查正确性、边界条件与回归风险。',
      outputFormat: '每条问题包含 path:line、严重度、置信度。', enabled: true,
    } })
    await api('preset_save', { preset: {
      id: 'local-image', kind: 'image', provider: 'local', protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1',
      model: 'image-model', credentialRef: 'env:WYRM_MEDIA_TEST_KEY',
      paramSchema: { type: 'object', properties: { n: { type: 'integer', default: 1 } } },
      defaults: { size: '1024x1024' }, paths: { generate: '/v1/images/generations' }, timeoutMs: 30000, costLimit: 1,
    } })
    await api('preset_save', { preset: {
      id: 'local-tts', kind: 'tts', provider: 'local', protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1',
      model: 'tts-model', credentialRef: 'env:WYRM_MEDIA_TEST_KEY',
      paramSchema: {}, defaults: {}, paths: { synthesize: '/v1/audio/speech' }, timeoutMs: 30000,
    } })
    try {
      await api('plugin_install', { source: { type: 'dir', path: path.join(root, 'examples/plugin-dedup-export') } })
    } catch (error) { console.log('  [warn] plugin seed:', error.message) }
    try {
      const tasks = await import(path.join(root, 'packages/coding-agent/src/core/flow/tasks.mjs'))
      const t1 = tasks.submitTask(home, { kind: 'video', provider: 'local-video', model: 'video-model', params: { prompt: '海边日落延时' }, owner: 'sweep', cost: 0.12 })
      tasks.updateTask(home, t1.id, { status: 'running' })
      const t2 = tasks.submitTask(home, { kind: 'image', provider: 'local-image', model: 'image-model', params: { prompt: '架构示意图' }, owner: 'sweep', cost: 0.04 })
      tasks.updateTask(home, t2.id, { status: 'completed', result: { images: [] } })
    } catch (error) { console.log('  [warn] task seed:', error.message) }
    const sActive = await api('create_and_prompt', { text: '/scan', cwd: project, environmentId: 'local', model: '' })
    const sArchive = await api('create_and_prompt', { text: '/scan', cwd: project, environmentId: 'local', model: '' })
    const sTrash = await api('create_and_prompt', { text: '/scan', cwd: project, environmentId: 'local', model: '' })
    await waitIdle(sActive.id)
    await waitIdle(sArchive.id)
    await waitIdle(sTrash.id)
    await api('archive', { id: sArchive.id, archived: true }).catch(() => {})
    await api('trash_session', { id: sTrash.id }).catch(() => {})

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
    await waitFor(async () => cdp.eval(`document.readyState === 'complete' && typeof data !== 'undefined' && !!data && typeof openSettingsPanel === 'function'`), 20000)
    await openSettings('general')

    console.log('— 1440×900 浅色 16 类 —')
    await setTheme('light')
    let renderedLight = 0
    for (const category of categories) {
      await nav(category)
      if (await cdp.eval(`!!document.querySelector('#modal.settings-modal .settings-shell .settings-body')`)) renderedLight++
      await shot('D-light-1440-' + category)
    }
    ok('浅色 1440×900 全部 16 类设置可渲染', renderedLight === categories.length, String(renderedLight))

    console.log('— 1440×900 深色 16 类 —')
    await setTheme('dark')
    let renderedDark = 0
    for (const category of categories) {
      await nav(category)
      if (await cdp.eval(`!!document.querySelector('#modal.settings-modal .settings-shell .settings-body')`)) renderedDark++
      await shot('D-dark-1440-' + category)
    }
    ok('深色 1440×900 全部 16 类设置可渲染', renderedDark === categories.length, String(renderedDark))

    console.log('— 编辑态/对话框 —')
    await setTheme('light')
    await nav('models')
    await cdp.eval(`document.querySelector('#modal.settings-modal .provider-block summary')?.click()`)
    await sleep(120)
    await shot('D-light-1440-models-expanded')
    await cdp.eval(`document.querySelector('#modal.settings-modal .prov-model-row')?.click()`)
    await sleep(160)
    await shot('D-light-1440-model-editor')
    await nav('models')
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="addprovider"]')?.click()`)
    await sleep(180)
    await shot('D-light-1440-provider-edit')
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="settingsback"]')?.click()`)
    await sleep(120)
    await nav('media')
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="presetedit"]')?.click()`)
    await sleep(160)
    await shot('D-light-1440-media-edit')
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="presetcancel"]')?.click()`)
    await sleep(120)
    await nav('agent')
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="agentpresetedit"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#agentPresetDialog[open] form')`))
    await shot('D-light-1440-agent-editor')
    await cdp.eval(`document.querySelector('#agentPresetDialog [data-ap-close]')?.click()`)
    await sleep(100)
    await nav('environments')
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="envmore"]')?.click()`)
    await sleep(160)
    await shot('D-light-1440-env-menu')
    await cdp.eval(`document.body.click()`)
    await sleep(100)
    await nav('about')
    await cdp.eval(`wyrmSetUpdateState({ status: 'available', version: '0.8.0', desktop: false, notes: '## 更新内容\\n- 图片成果闭环\\n- 设置与全界面一致性优化' })`)
    await sleep(120)
    await shot('D-light-1440-about-update')

    console.log('— 1024×680 与 120% —')
    await setViewport(1024, 680)
    await setTheme('light')
    for (const category of categories) {
      await nav(category)
      await shot('D-light-1024-' + category)
    }
    await setTheme('dark')
    for (const category of categories) {
      await nav(category)
      await shot('D-dark-1024-' + category)
    }
    await setTheme('light')
    await cdp.eval(`document.documentElement.style.setProperty('--ui-scale', '1.2')`)
    await sleep(120)
    for (const category of ['models', 'agent', 'extensions', 'tasks', 'data', 'about']) {
      await nav(category)
      await shot('D-light-1024-120-' + category)
    }
    await cdp.eval(`document.documentElement.style.removeProperty('--ui-scale')`)
    await sleep(80)
    await setViewport(1440, 900)
    await setTheme('light')

    console.log('— 视觉/交互/危险操作回归 —')
    await nav('agent')
    const agentRow = await cdp.eval(`(() => {
      const modal = document.querySelector('#modal.settings-modal')
      return {
        rows: modal.querySelectorAll('.agent-preset-row').length,
        more: modal.querySelectorAll('[data-mgmt-menu="agentpreset"]').length,
        deleteVisible: modal.querySelectorAll('[data-a="agentpresetdelete"]').length,
        editVisible: modal.querySelectorAll('[data-a="agentpresetedit"]').length,
        useVisible: modal.querySelectorAll('[data-a="agentpresetuse"]').length,
        bodyPrimary: modal.querySelectorAll('.settings-body .primary').length,
      }
    })()`)
    ok('Agent 预设行仅保留使用/编辑/更多，危险删除不常驻', agentRow.rows >= 4 && agentRow.more === agentRow.rows && agentRow.deleteVisible === 0 && agentRow.editVisible === agentRow.rows && agentRow.useVisible >= 1 && agentRow.bodyPrimary === 0, JSON.stringify(agentRow))

    await cdp.eval(`document.querySelector('#modal.settings-modal [data-mgmt-menu="agentpreset"]')?.focus()`)
    await pressKey('Enter', 'Enter', 13)
    await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-menu.mgmt-menu')`))
    await shot('D-light-1440-agent-menu')
    const menuInfo = await cdp.eval(`(() => ({
      items: [...document.querySelectorAll('.ctx-menu.mgmt-menu .menu-item')].map((x) => x.dataset.a),
      danger: !!document.querySelector('.ctx-menu.mgmt-menu .menu-item.danger'),
      active: document.activeElement?.dataset?.a || '',
    }))()`)
    await pressKey('ArrowDown', 'ArrowDown', 40)
    const menuAfterDown = await cdp.eval(`document.activeElement?.dataset?.a || ''`)
    await pressKey('Escape', 'Escape', 27)
    await sleep(180)
    const menuClosed = await cdp.eval(`({ open: !!document.querySelector('.ctx-menu.mgmt-menu:not(.closing)'), focus: document.activeElement?.dataset?.mgmtMenu || '' })`)
    ok('更多菜单支持 Enter/方向键/Escape 且焦点返回触发按钮', menuInfo.items.includes('agentpresetdelete') && menuInfo.danger && menuAfterDown && menuAfterDown !== menuInfo.active && !menuClosed.open && menuClosed.focus === 'agentpreset', JSON.stringify({ menuInfo, menuAfterDown, menuClosed }))

    await setTheme('dark')
    await nav('tasks')
    const navStyle = await cdp.eval(`(() => {
      const parse = (s) => {
        const rgb = s.match(/rgba?\\(([^)]+)\\)/i)
        if (rgb) {
          const parts = rgb[1].split(/[,\\s/]+/).filter(Boolean).map((v) => v.endsWith('%') ? Number(v.slice(0, -1)) / 100 : Number(v)).filter((v) => Number.isFinite(v))
          return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1]
        }
        const c = s.match(/color\\(srgb\\s+([^)]+)\\)/i)
        if (c) {
          const parts = c[1].split(/[\\s/]+/).filter(Boolean).map((v) => v.endsWith('%') ? Number(v.slice(0, -1)) / 100 : Number(v)).filter((v) => Number.isFinite(v))
          return [parts[0] * 255, parts[1] * 255, parts[2] * 255, parts.length > 3 ? parts[3] : 1]
        }
        return [0, 0, 0, 1]
      }
      const blend = (fg, bg) => fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]))
      const b = document.querySelector('#modal.settings-modal [data-a="settingsnav"][data-v="tasks"]')
      const cs = getComputedStyle(b)
      const modalBg = parse(getComputedStyle(document.querySelector('#modal.settings-modal')).backgroundColor)
      const bg = blend(parse(cs.backgroundColor), modalBg)
      const token = parse(getComputedStyle(document.documentElement).getPropertyValue('--ui-selected-bg'))
      const expected = blend(token, modalBg)
      const tokenDelta = Math.max(...bg.map((v, i) => Math.abs(v - expected[i])))
      const fg = parse(cs.color)
      const lum = (rgb) => rgb.slice(0, 3).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 })
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
      const l1 = lum(fg), l2 = lum(bg)
      return {
        bg: cs.backgroundColor,
        token: getComputedStyle(document.documentElement).getPropertyValue('--ui-selected-bg').trim(),
        tokenDelta: Number(tokenDelta.toFixed(2)),
        contrast: Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2)),
        iconColor: getComputedStyle(b.querySelector('svg')).color,
        ink: getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(),
      }
    })()`)
    ok('深色选中导航复用 --ui-selected-bg 且文字对比≥4.5', navStyle.tokenDelta <= 2 && navStyle.contrast >= 4.5 && navStyle.iconColor !== 'rgb(232, 233, 237)', JSON.stringify(navStyle))

    const taskUi = await cdp.eval(`(() => {
      const modal = document.querySelector('#modal.settings-modal')
      const filter = modal.querySelector('.task-filters .btn.active')
      return {
        cancelVisible: modal.querySelectorAll('.task-row [data-a="taskcancel"]').length,
        pollVisible: modal.querySelectorAll('.task-row [data-a="taskpoll"]').length,
        reconcileVisible: modal.querySelectorAll('.task-row [data-a="taskreconcile"]').length,
        more: modal.querySelectorAll('[data-mgmt-menu="task"]').length,
        filterPressed: filter?.getAttribute('aria-pressed'),
        filterPrimary: !!filter?.classList.contains('primary'),
      }
    })()`)
    ok('任务取消保持可见，刷新/对账收进更多，筛选不再重紫', taskUi.cancelVisible >= 1 && taskUi.pollVisible === 0 && taskUi.reconcileVisible === 0 && taskUi.more >= 1 && taskUi.filterPressed === 'true' && !taskUi.filterPrimary, JSON.stringify(taskUi))
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-mgmt-menu="task"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-menu.mgmt-menu')`))
    const taskMenu = await cdp.eval(`[...document.querySelectorAll('.ctx-menu.mgmt-menu .menu-item')].map((x) => x.dataset.a)`)
    ok('任务更多菜单包含刷新/对账', taskMenu.includes('taskpoll') && taskMenu.includes('taskreconcile'), JSON.stringify(taskMenu))
    await pressKey('Escape', 'Escape', 27)

    await setTheme('light')
    await nav('extensions')
    const pluginUi = await cdp.eval(`(() => {
      const modal = document.querySelector('#modal.settings-modal')
      return {
        rows: modal.querySelectorAll('.plugin-row').length,
        more: modal.querySelectorAll('[data-mgmt-menu="plugin"]').length,
        uninstallVisible: modal.querySelectorAll('[data-a="pluginuninstall"]').length,
        toggleVisible: modal.querySelectorAll('[data-a="plugindisable"], [data-a="pluginenable"]').length,
      }
    })()`)
    ok('插件启停保留直接可见，卸载/回滚收进更多', pluginUi.rows >= 4 && pluginUi.more === pluginUi.rows && pluginUi.uninstallVisible === 0 && pluginUi.toggleVisible >= pluginUi.rows, JSON.stringify(pluginUi))
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-mgmt-menu="plugin"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-menu.mgmt-menu')`))
    await shot('D-light-1440-plugin-menu')
    const pluginMenu = await cdp.eval(`({ items: [...document.querySelectorAll('.ctx-menu.mgmt-menu .menu-item')].map((x) => x.dataset.a), danger: !!document.querySelector('.ctx-menu.mgmt-menu .menu-item.danger') })`)
    ok('插件更多菜单含危险卸载并分隔', pluginMenu.items.includes('pluginuninstall') && pluginMenu.danger, JSON.stringify(pluginMenu))
    await pressKey('Escape', 'Escape', 27)

    await nav('media')
    const mediaUi = await cdp.eval(`(() => {
      const modal = document.querySelector('#modal.settings-modal')
      return {
        rows: modal.querySelectorAll('.settings-body > .provider-row').length,
        more: modal.querySelectorAll('[data-mgmt-menu="preset"]').length,
        deleteVisible: modal.querySelectorAll('[data-a="presetdelete"]').length,
        testVisible: modal.querySelectorAll('[data-a="presettest"]').length,
        editVisible: modal.querySelectorAll('[data-a="presetedit"]').length,
      }
    })()`)
    ok('媒体预设删除不常驻，测试/编辑保留', mediaUi.rows >= 2 && mediaUi.more === mediaUi.rows && mediaUi.deleteVisible === 0 && mediaUi.testVisible === mediaUi.rows && mediaUi.editVisible === mediaUi.rows, JSON.stringify(mediaUi))
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-mgmt-menu="preset"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-menu.mgmt-menu')`))
    const presetMenu = await cdp.eval(`({ items: [...document.querySelectorAll('.ctx-menu.mgmt-menu .menu-item')].map((x) => x.dataset.a), danger: !!document.querySelector('.ctx-menu.mgmt-menu .menu-item.danger') })`)
    ok('媒体预设更多菜单含危险删除', presetMenu.items.includes('presetdelete') && presetMenu.danger, JSON.stringify(presetMenu))
    await pressKey('Escape', 'Escape', 27)

    await nav('models')
    await cdp.eval(`document.querySelector('#modal.settings-modal .provider-block summary')?.click()`)
    await sleep(120)
    await cdp.eval(`document.querySelector('#modal.settings-modal .prov-model-row')?.click()`)
    await sleep(160)
    const modelUi = await cdp.eval(`(() => {
      const modal = document.querySelector('#modal.settings-modal')
      return {
        removeVisible: modal.querySelectorAll('.model-picker-row [data-a="removemodel"]').length,
        more: modal.querySelectorAll('.model-picker-row [data-mgmt-menu="model"]').length,
        detailVisible: modal.querySelectorAll('.model-picker-row [data-a="editmodel"]').length,
        editor: !!modal.querySelector('#providerModelEditor .model-editor'),
      }
    })()`)
    ok('模型行保留详情，移除收进更多且编辑态仍可用', modelUi.removeVisible === 0 && modelUi.more >= 2 && modelUi.detailVisible >= 2 && modelUi.editor, JSON.stringify(modelUi))
    await cdp.eval(`document.querySelector('#modal.settings-modal .model-picker-row [data-mgmt-menu="model"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-menu.mgmt-menu')`))
    const modelMenu = await cdp.eval(`({ items: [...document.querySelectorAll('.ctx-menu.mgmt-menu .menu-item')].map((x) => x.dataset.a), danger: !!document.querySelector('.ctx-menu.mgmt-menu .menu-item.danger') })`)
    ok('模型更多菜单含危险移除', modelMenu.items.includes('removemodel') && modelMenu.danger, JSON.stringify(modelMenu))
    await pressKey('Escape', 'Escape', 27)

    await nav('data')
    const dataUi = await cdp.eval(`(() => {
      const modal = document.querySelector('#modal.settings-modal')
      const zone = modal.querySelector('.settings-danger-zone')
      const btn = zone?.querySelector('[data-a="emptytrash"]')
      return { zone: !!zone, empty: !!btn, danger: !!btn?.classList.contains('danger'), text: zone?.textContent || '' }
    })()`)
    ok('清空回收站与恢复操作分隔并保留危险样式', dataUi.zone && dataUi.empty && dataUi.danger && dataUi.text.includes('无法撤销'), JSON.stringify(dataUi))
    await cdp.eval(`document.querySelector('#modal.settings-modal .settings-danger-zone [data-a="emptytrash"]')?.click()`)
    await waitFor(async () => cdp.eval(`document.querySelector('#modal')?.textContent?.includes('永久清空回收站？')`))
    const confirmText = await cdp.eval(`document.querySelector('#modal')?.textContent || ''`)
    await cdp.eval(`document.querySelector('#modal [data-a="close"]')?.click()`)
    await sleep(120)
    const stateAfterCancel = await getState()
    ok('清空回收站保留确认，取消后数据仍在', confirmText.includes('无法撤销') && stateAfterCancel.sessions.some((item) => item.deletedAt), JSON.stringify({ confirm: confirmText.slice(0, 80) }))

    console.log('  截图目录: ' + shotsDir)
    ok('审计截图与交互回归完成', true)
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
