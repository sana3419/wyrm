// Independent D UI checks for foundation 01: project rules settings page and plugin preflight.
// Isolated HOME/WYRM_HOME, temp projects, temp Chrome profile, D ports 5040-5041.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requireBrowserOrSkip, freePorts } from './browser-bin.mjs'

const chromeBin = requireBrowserOrSkip('foundation-ui.mjs')
const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-foundation-ui-'))
const projectA = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-foundation-a-'))
const projectB = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-foundation-b-'))
const pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-foundation-plugin-'))
const badPluginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-foundation-bad-plugin-'))
const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-foundation-chrome-'))
const shotsDir = process.env.WYRM_FOUNDATION_SHOTS_DIR
  ? path.resolve(process.env.WYRM_FOUNDATION_SHOTS_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-foundation-shots-'))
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
  fs.writeFileSync(path.join(shotsDir, 'D-' + name + '.png'), Buffer.from(result.data, 'base64'))
}
async function setTheme(theme) {
  await cdp.eval(`(() => { const a = JSON.parse(localStorage.wyrmAppearance || '{}'); a.theme = ${JSON.stringify(theme)}; localStorage.wyrmAppearance = JSON.stringify(a); applyAppearance() })()`)
  await sleep(120)
}
async function openProjectViaQuickEntry() {
  await waitFor(async () => cdp.eval(`!!document.querySelector('#top [data-a="projectrules"]')`), 10000)
  await cdp.eval(`document.querySelector('#top [data-a="projectrules"]')?.click()`)
  await waitFor(async () => cdp.eval(`modal.open && modal.classList.contains('settings-modal') && modal.dataset.section === 'project'`), 10000)
  await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .project-policy') && !document.querySelector('#modal.settings-modal .project-policy-loading')`), 10000)
  await sleep(120)
}
async function projectPageText() {
  return await cdp.eval(`document.querySelector('#modal.settings-modal .project-policy')?.textContent || ''`)
}

fs.writeFileSync(path.join(projectA, 'AGENTS.md'), '# Project A Rules\nPROJECT_A_RULE_MARKER\nAlways answer with source evidence.\n')
fs.mkdirSync(path.join(projectA, '.wyrm'), { recursive: true })
fs.writeFileSync(path.join(projectA, '.wyrm', 'settings.json'), JSON.stringify({ version: 1, outputStyle: '项目A风格', defaultThinking: 'high', context: { maxInstructionChars: 2048 } }, null, 2))
fs.writeFileSync(path.join(projectA, '.wyrm', 'settings.local.json'), JSON.stringify({ version: 1, unknownKey: 'SECRET_VALUE_SHOULD_NOT_ECHO' }, null, 2))
fs.writeFileSync(path.join(projectA, 'WYRM.md'), 'PROJECT_A_SUPPLEMENT\n')
fs.writeFileSync(path.join(projectB, 'AGENTS.md'), '# Project B Rules\nPROJECT_B_RULE_MARKER\n')
fs.mkdirSync(path.join(projectB, '.wyrm'), { recursive: true })
fs.writeFileSync(path.join(projectB, '.wyrm', 'settings.json'), JSON.stringify({ version: 1, outputStyle: '项目B风格', defaultThinking: 'low' }, null, 2))
fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify({
  schemaVersion: 1, kind: 'instructions', id: 'demo-rules', name: '演示指令插件', version: 1,
  description: '纯声明式项目指令示例，不包含可执行代码。', instructions: ['rules.md'],
}, null, 2))
fs.writeFileSync(path.join(pluginDir, 'rules.md'), 'PLUGIN_RULE_MARKER：回答时先列出证据来源。\n')
fs.writeFileSync(path.join(badPluginDir, 'manifest.json'), JSON.stringify({
  schemaVersion: 1, kind: 'instructions', id: 'bad-rules', name: '损坏指令插件', version: 1,
  description: '缺少规则文件', instructions: ['missing.md'],
}, null, 2))

async function main() {
  try {
    console.log('— 启动隔离服务与测试数据 —')
    server = spawn(process.execPath, [path.join(root, 'server.mjs')], {
      cwd: root,
      env: { ...process.env, HOME: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', WYRM_BACKEND_BUNDLE: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    server.stdout.on('data', (chunk) => { serverLog += chunk })
    server.stderr.on('data', (chunk) => { serverLog += chunk })
    await waitHttp(`http://127.0.0.1:${port}/state`)
    ok('隔离服务就绪', true)
    const sessionA = await api('create_and_prompt', { text: '/scan', cwd: projectA, environmentId: 'local', model: '' })
    const sessionB = await api('create_and_prompt', { text: '/scan', cwd: projectB, environmentId: 'local', model: '' })
    await waitIdle(sessionA.id)
    await waitIdle(sessionB.id)
    const policyA = await api('project_policy_get', { id: sessionA.id }, sessionA.id)
    ok('后端项目规则初始未授权且返回候选根', policyA.supported === true && policyA.enabled === false && policyA.root === fs.realpathSync(projectA), JSON.stringify(policyA))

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
    await waitFor(async () => cdp.eval(`document.readyState === 'complete' && typeof data !== 'undefined' && !!data && typeof switchTo === 'function'`), 20000)
    await setTheme('light')
    await cdp.eval(`switchTo(${JSON.stringify(sessionA.id)})`)
    await waitFor(async () => cdp.eval(`id === ${JSON.stringify(sessionA.id)} && !draft`))

    console.log('— 项目规则：未授权 → 显式启用 → 查看配置/来源/文件/预算 —')
    await openProjectViaQuickEntry()
    const disabledUi = await cdp.eval(`(() => {
      const modal = document.querySelector('#modal.settings-modal')
      return {
        section: modal.dataset.section,
        text: modal.querySelector('.project-policy')?.textContent || '',
        sections: modal.querySelectorAll('.project-policy-section').length,
        files: modal.querySelectorAll('.project-policy-file').length,
        enable: !!modal.querySelector('[data-a="projectpolicytoggle"]'),
        refresh: !!modal.querySelector('[data-a="projectpolicyrefresh"]'),
        rawRule: modal.innerHTML.includes('PROJECT_A_RULE_MARKER'),
      }
    })()`)
    ok('项目规则快捷入口打开设置页，未授权仅显示候选项目/状态', disabledUi.section === 'project' && disabledUi.text.includes(fs.realpathSync(projectA)) && disabledUi.text.includes('未启用') && disabledUi.sections === 0 && disabledUi.files === 0 && disabledUi.enable && disabledUi.refresh && !disabledUi.rawRule, JSON.stringify(disabledUi))
    await shot('project-rules-disabled')

    await cdp.eval(`(() => { window.__confirms = []; window.confirm = (message) => { window.__confirms.push(String(message)); return true } })()`)
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="projectpolicytoggle"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .project-policy-title .tag.ok')`), 10000)
    await sleep(150)
    const enabledUi = await cdp.eval(`(() => {
      const modal = document.querySelector('#modal.settings-modal')
      const text = modal.querySelector('.project-policy')?.textContent || ''
      return {
        text,
        confirms: window.__confirms.slice(),
        sections: modal.querySelectorAll('.project-policy-section').length,
        configRows: modal.querySelectorAll('.project-policy-row').length,
        files: [...modal.querySelectorAll('.project-policy-file code')].map((el) => el.textContent),
        budget: modal.querySelector('.project-policy-budget')?.textContent || '',
        quick: window.wyrmProjectRules?.state?.() || null,
        rawRule: modal.innerHTML.includes('PROJECT_A_RULE_MARKER'),
        rawPlugin: modal.innerHTML.includes('PLUGIN_RULE_MARKER'),
      }
    })()`)
    ok('启用前明确确认规则会作为模型上下文发送', enabledUi.confirms.length === 1 && enabledUi.confirms[0].includes('项目指令') && enabledUi.confirms[0].includes('不会提升系统或工具权限'), JSON.stringify(enabledUi.confirms))
    ok('启用后显示白名单配置、来源、规则文件与预算', enabledUi.text.includes('已启用') && enabledUi.sections >= 4 && enabledUi.configRows === 3 && enabledUi.text.includes('项目A风格') && enabledUi.text.includes('.wyrm/settings.json') && enabledUi.files.some((p) => p === 'AGENTS.md' || p.endsWith('/AGENTS.md')) && enabledUi.files.some((p) => p === '.wyrm/settings.json' || p.endsWith('/.wyrm/settings.json')) && enabledUi.budget.includes('/ 2048 字符'), JSON.stringify({ sections: enabledUi.sections, configRows: enabledUi.configRows, files: enabledUi.files, budget: enabledUi.budget }))
    ok('项目规则页不回显规则正文或插件正文', !enabledUi.rawRule && !enabledUi.rawPlugin)
    ok('项目设置未知字段给出诊断且不回显未知字段值', enabledUi.text.includes('未知字段') && !enabledUi.text.includes('SECRET_VALUE_SHOULD_NOT_ECHO') && enabledUi.text.includes('settings.local.json'), JSON.stringify(enabledUi.text.slice(0, 600)))
    ok('启用后 A 快捷入口同步已启用状态', enabledUi.quick?.enabled === true && enabledUi.quick?.root === fs.realpathSync(projectA), JSON.stringify(enabledUi.quick))
    await shot('project-rules-enabled')
    await setTheme('dark')
    await shot('project-rules-enabled-dark')
    await setTheme('light')

    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="closesettings"]')?.click()`)
    await waitFor(async () => cdp.eval(`!modal.open`))
    await sleep(160)
    await openProjectViaQuickEntry()
    const reopened = await projectPageText()
    ok('关闭重开后仍显示已启用与规则配置', reopened.includes('已启用') && reopened.includes('项目A风格') && reopened.includes('/ 2048 字符'))
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="projectpolicyrefresh"]')?.click()`)
    await waitFor(async () => cdp.eval(`!window.ProjectRulesUI.state().loading && !!document.querySelector('#modal.settings-modal .project-policy-title .tag.ok')`), 10000)
    await sleep(120)
    const refreshFocus = await cdp.eval(`({ focus: document.activeElement?.dataset?.a || '', text: document.querySelector('#modal.settings-modal .project-policy')?.textContent || '' })`)
    ok('刷新保持已启用状态并将焦点返回刷新按钮', refreshFocus.focus === 'projectpolicyrefresh' && refreshFocus.text.includes('已启用') && refreshFocus.text.includes('项目A风格'), JSON.stringify({ focus: refreshFocus.focus }))

    console.log('— 项目规则：撤销与项目切换隔离 —')
    await cdp.eval(`(() => { window.__confirms = []; document.querySelector('#modal.settings-modal [data-a="projectpolicytoggle"]')?.click() })()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .project-policy-title .tag.gray') && !document.querySelector('#modal.settings-modal .project-policy-title .tag.ok')`), 10000)
    await sleep(150)
    const disabledAgain = await cdp.eval(`(() => {
      const modal = document.querySelector('#modal.settings-modal')
      return { text: modal.querySelector('.project-policy')?.textContent || '', sections: modal.querySelectorAll('.project-policy-section').length, confirms: window.__confirms.slice(), quick: window.wyrmProjectRules?.state?.() || null }
    })()`)
    ok('停用需确认并回到未授权状态（隐藏配置/文件）', disabledAgain.confirms.length === 1 && disabledAgain.confirms[0].includes('停用') && disabledAgain.sections === 0 && disabledAgain.text.includes('未启用') && disabledAgain.quick?.enabled === false, JSON.stringify(disabledAgain))
    const policyAfterDisable = await api('project_policy_get', { id: sessionA.id }, sessionA.id)
    ok('撤销后后端授权已移除', policyAfterDisable.enabled === false)

    // Re-enable project A for plugin contribution test.
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="projectpolicytoggle"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .project-policy-title .tag.ok')`), 10000)
    // Race: refresh for A is still in flight when switching to B; stale A response must not render in B.
    await cdp.eval(`(() => {
      const original = window.api
      window.__raceOrigApi = original
      window.api = async function(...args) {
        if (args[0] === 'project_policy_get') await new Promise((resolve) => setTimeout(resolve, 300))
        return original.apply(this, args)
      }
      window.ProjectRulesUI.refresh()
    })()`)
    await sleep(60)
    await cdp.eval(`switchTo(${JSON.stringify(sessionB.id)})`)
    await waitFor(async () => cdp.eval(`id === ${JSON.stringify(sessionB.id)} && !draft`))
    await sleep(450)
    await cdp.eval(`(() => { if (window.__raceOrigApi) { window.api = window.__raceOrigApi; delete window.__raceOrigApi } })()`)
    await sleep(160)
    await openProjectViaQuickEntry()
    const projectBUi = await projectPageText()
    ok('切换项目后显示项目 B 候选根且不串用项目 A 授权/配置', projectBUi.includes(fs.realpathSync(projectB)) && projectBUi.includes('未启用') && !projectBUi.includes('项目A风格') && !projectBUi.includes(fs.realpathSync(projectA)), JSON.stringify(projectBUi.slice(0, 240)))
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="closesettings"]')?.click()`)
    await waitFor(async () => cdp.eval(`!modal.open`))
    await sleep(160)
    await cdp.eval(`switchTo(${JSON.stringify(sessionA.id)})`)
    await waitFor(async () => cdp.eval(`id === ${JSON.stringify(sessionA.id)} && !draft`))
    await openProjectViaQuickEntry()
    const projectABack = await projectPageText()
    ok('切回项目 A 保留自身授权与规则配置', projectABack.includes('已启用') && projectABack.includes('项目A风格') && projectABack.includes(fs.realpathSync(projectA)))

    console.log('— 插件预检、显式安装/启用、贡献与禁用 —')
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="settingsnav"][data-v="extensions"]')?.click()`)
    await waitFor(async () => cdp.eval(`modal.dataset.section === 'extensions' && !!document.querySelector('#modal.settings-modal .settings-body')`))
    await sleep(150)
    const pluginHeader = await cdp.eval(`document.querySelector('#modal.settings-modal .settings-body')?.textContent || ''`)
    ok('插件页明示预检、默认停用与用户级范围', pluginHeader.includes('预检本地插件') && pluginHeader.includes('默认停用') && pluginHeader.includes('用户级') && pluginHeader.includes('不执行代码'))
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="plugininstall"]')?.click()`)
    await waitFor(async () => cdp.eval(`document.querySelector('#modal')?.textContent?.includes('预检本地插件')`))
    await cdp.eval(`(() => { const input = document.querySelector('#modal [name="path"]'); input.value = ${JSON.stringify(pluginDir)}; document.querySelector('#modal form').requestSubmit() })()`)
    await waitFor(async () => cdp.eval(`document.querySelector('#modal')?.textContent?.includes('插件预检结果')`), 10000)
    const previewUi = await cdp.eval(`(() => ({
      text: document.querySelector('#modal')?.textContent || '',
      submit: document.querySelector('#modal .submit button.primary')?.textContent || '',
      installed: false,
    }))()`)
    const listBeforeInstall = await api('plugin_list')
    ok('预检显示版本/来源/贡献/诊断/范围/风险且只读不安装', previewUi.text.includes('演示指令插件') && previewUi.text.includes('demo-rules') && previewUi.text.includes('v1') && previewUi.text.includes('声明式指令') && previewUi.text.includes('用户级') && previewUi.text.includes('声明式数据') && previewUi.text.includes('rules.md') && previewUi.text.includes('无诊断') && previewUi.submit.includes('安装插件') && !listBeforeInstall.some((p) => p.id === 'demo-rules'), JSON.stringify({ preview: previewUi.text.slice(0, 400), submit: previewUi.submit }))
    await shot('plugin-preview')
    await cdp.eval(`document.querySelector('#modal .submit button.primary')?.click()`)
    await waitFor(async () => cdp.eval(`modal.open && modal.classList.contains('settings-modal') && modal.dataset.section === 'extensions' && !!document.querySelector('#modal.settings-modal .plugin-row')`), 10000)
    await sleep(150)
    const listAfterInstall = await api('plugin_list')
    const installed = listAfterInstall.find((p) => p.id === 'demo-rules')
    ok('显式安装后默认停用并回到插件列表', !!installed && installed.enabled === false && installed.kind === 'instructions' && installed.scope === 'user')
    const rowInstalled = await cdp.eval(`(() => { const row = [...document.querySelectorAll('#modal.settings-modal .plugin-row')].find((el) => el.textContent.includes('demo-rules')); return row?.textContent || '' })()`)
    ok('插件行显示声明式指令、用户级、停用状态与显式启用按钮', rowInstalled.includes('演示指令插件') && rowInstalled.includes('已停用') && rowInstalled.includes('声明式指令') && rowInstalled.includes('用户级') && rowInstalled.includes('rules.md') && (await cdp.eval(`!![...document.querySelectorAll('#modal.settings-modal .plugin-row')].find((el) => el.textContent.includes('demo-rules'))?.querySelector('[data-a="pluginenable"]')`)))
    const filesBeforeEnable = (await api('project_policy_get', { id: sessionA.id }, sessionA.id)).files || []
    ok('插件未启用时不贡献规则文件', !filesBeforeEnable.some((f) => String(f.path).includes('plugin:demo-rules/')))
    await cdp.eval(`[...document.querySelectorAll('#modal.settings-modal .plugin-row')].find((el) => el.textContent.includes('demo-rules'))?.querySelector('[data-a="pluginenable"]')?.click()`)
    await waitFor(async () => cdp.eval(`[...document.querySelectorAll('#modal.settings-modal .plugin-row')].find((el) => el.textContent.includes('demo-rules'))?.textContent.includes('已启用')`), 10000)
    await sleep(150)
    const filesAfterEnable = (await api('project_policy_get', { id: sessionA.id }, sessionA.id)).files || []
    ok('显式启用后插件 Markdown 指令进入有效配置来源', filesAfterEnable.some((f) => String(f.path) === 'plugin:demo-rules/rules.md' && f.kind === 'plugin'), JSON.stringify(filesAfterEnable))
    await cdp.eval(`[...document.querySelectorAll('#modal.settings-modal .plugin-row')].find((el) => el.textContent.includes('demo-rules'))?.querySelector('[data-a="plugindisable"]')?.click()`)
    await waitFor(async () => cdp.eval(`[...document.querySelectorAll('#modal.settings-modal .plugin-row')].find((el) => el.textContent.includes('demo-rules'))?.textContent.includes('已停用')`), 10000)
    await sleep(150)
    const filesAfterDisable = (await api('project_policy_get', { id: sessionA.id }, sessionA.id)).files || []
    ok('禁用后不再贡献但插件仍在列表中可管理', !filesAfterDisable.some((f) => String(f.path).includes('plugin:demo-rules/')) && (await api('plugin_list')).some((p) => p.id === 'demo-rules'))

    // Invalid plugin preflight: diagnostics, no install action.
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="plugininstall"]')?.click()`)
    await waitFor(async () => cdp.eval(`document.querySelector('#modal')?.textContent?.includes('预检本地插件')`))
    await cdp.eval(`(() => { const input = document.querySelector('#modal [name="path"]'); input.value = ${JSON.stringify(badPluginDir)}; document.querySelector('#modal form').requestSubmit() })()`)
    await waitFor(async () => cdp.eval(`document.querySelector('#modal')?.textContent?.includes('插件预检结果')`), 10000)
    const badPreview = await cdp.eval(`({ text: document.querySelector('#modal')?.textContent || '', submit: !!document.querySelector('#modal .submit button.primary') })`)
    ok('损坏声明式插件预检给出诊断且不提供安装动作', badPreview.text.includes('bad-rules') && badPreview.text.includes('指令文件不存在') && badPreview.text.includes('当前不可安装') && !badPreview.submit, JSON.stringify(badPreview))
    await cdp.eval(`document.querySelector('#modal [data-a="close"]')?.click()`)
    await waitFor(async () => cdp.eval(`!modal.open`))
    await sleep(160)

    console.log('— 1024×680 / 120% 项目规则布局 —')
    await cdp.eval(`openSettingsPanel('project')`)
    await waitFor(async () => cdp.eval(`modal.open && modal.classList.contains('settings-modal') && modal.dataset.section === 'project' && !!document.querySelector('#modal.settings-modal .project-policy-title .tag.ok')`), 10000)
    await setViewport(1024, 680)
    await cdp.eval(`document.documentElement.style.setProperty('--ui-scale', '1.2')`)
    await sleep(150)
    const zoomLayout = await cdp.eval(`(() => {
      const m = document.querySelector('#modal.settings-modal')
      const r = m.getBoundingClientRect()
      const body = m.querySelector('.settings-body')
      const toggle = m.querySelector('[data-a="projectpolicytoggle"]')?.getBoundingClientRect()
      return { width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), overflow: body.scrollWidth > body.clientWidth + 1, toggleVisible: !!toggle && toggle.left >= 0 && toggle.right <= innerWidth }
    })()`)
    ok('1024×680/120% 项目规则页适配视口、无横向溢出且启停按钮可见', zoomLayout.width <= 1024 && zoomLayout.height <= 680 && zoomLayout.left >= 0 && zoomLayout.top >= 0 && zoomLayout.right <= 1024 && zoomLayout.bottom <= 680 && !zoomLayout.overflow && zoomLayout.toggleVisible, JSON.stringify(zoomLayout))
    await shot('project-rules-1024-120')
    await cdp.eval(`document.documentElement.style.removeProperty('--ui-scale')`)
    await sleep(80)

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
    fs.rmSync(projectA, { recursive: true, force: true })
    fs.rmSync(projectB, { recursive: true, force: true })
    fs.rmSync(pluginDir, { recursive: true, force: true })
    fs.rmSync(badPluginDir, { recursive: true, force: true })
    fs.rmSync(chromeProfile, { recursive: true, force: true })
  }
}
await main()
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
