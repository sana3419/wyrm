// Independent checks for image attach/copy actions.
// Isolated HOME/WYRM_HOME, temp project, temp Chrome profile, D ports 4740-4741.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startMockProvider } from './mock-provider.mjs'
import { requireBrowserOrSkip, freePorts } from './browser-bin.mjs'

const chromeBin = requireBrowserOrSkip('image-actions.mjs')
const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-image-actions-'))
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-image-project-'))
const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-image-outside-'))
const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-image-chrome-'))
const shotsDir = process.env.WYRM_IMAGE_SHOTS_DIR
  ? path.resolve(process.env.WYRM_IMAGE_SHOTS_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-image-shots-'))
fs.mkdirSync(shotsDir, { recursive: true })
const [port, debugPort] = await freePorts(2)
let server = null
let chrome = null
let cdp = null
let mock = null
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
async function screenshot(name) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(shotsDir, 'D-' + name + '.png'), Buffer.from(shot.data, 'base64'))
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

const png1 = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')
const png2 = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082', 'hex')
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
const png1b64 = png1.toString('base64')
const png2b64 = png2.toString('base64')
const gifb64 = gif.toString('base64')
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
fs.writeFileSync(path.join(project, 'shot.png'), png1)
fs.mkdirSync(path.join(project, 'sub'), { recursive: true })
fs.writeFileSync(path.join(project, 'sub', 'shot.png'), png2)
fs.writeFileSync(path.join(project, 'anim.gif'), gif)
fs.writeFileSync(path.join(project, 'note.svg'), svg)
fs.writeFileSync(path.join(outsideDir, 'outside.png'), png2)

async function main() {
  try {
    console.log('— 启动隔离服务与无头浏览器 —')
    server = spawn(process.execPath, [path.join(root, 'server.mjs')], {
      cwd: root,
      env: { ...process.env, HOME: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', WYRM_BACKEND_BUNDLE: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    server.stdout.on('data', (chunk) => { serverLog += chunk })
    server.stderr.on('data', (chunk) => { serverLog += chunk })
    await waitHttp(`http://127.0.0.1:${port}/state`)
    ok('隔离服务就绪', true)

    const { putResource } = await import(path.join(root, 'packages/coding-agent/src/core/flow/resources.mjs'))
    const resource = putResource(home, { data: png1, name: 'flow-shot.png', mimeType: 'image/png', kind: 'artifact' })
    const resource2 = putResource(home, { data: png2, name: 'cross-shot.png', mimeType: 'image/png', kind: 'artifact' })
    const hist = await api('attachment_add', { name: 'history-shot.png', mimeType: 'image/png', data: png1b64, source: 'local' })
    mock = await startMockProvider({})
    mock.setReply('![真实截图](shot.png)')
    await api('provider_save', { id: 'mock', create: true, name: 'Mock', baseUrl: 'http://127.0.0.1:' + mock.port + '/v1', api: 'openai-completions', key: 'test-key', models: [{ id: 'mock-model', input: ['text', 'image'] }] })
    const sessionA = await api('create_and_prompt', { text: '/scan', cwd: project, environmentId: 'local', model: '' })
    const sessionB = await api('create_and_prompt', { text: '/scan', cwd: project, environmentId: 'local', model: '' })
    const sessionRef = await api('create_and_prompt', { text: '展示图片引用', cwd: project, environmentId: 'local', model: 'mock/mock-model', preferences: { permissionMode: 'full' } })
    const refSessionState = await waitIdle(sessionRef.id)
    const refReply = (refSessionState?.messages || []).find((m) => m.role === 'assistant' && /真实截图/.test(m.text || ''))
    ok('模拟模型真实返回含本地图片引用的助手消息', !!refReply && /!\[真实截图\]\(shot\.png\)/.test(refReply.text || ''), JSON.stringify((refSessionState?.messages || []).map((m) => ({ role: m.role, text: m.text }))))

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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
    await waitFor(async () => cdp.eval(`document.readyState === 'complete' && typeof data !== 'undefined' && !!data && typeof attList === 'function'`), 20000)
    await cdp.eval(`(() => {
      if (window.ImageActions) return
      return new Promise((resolve, reject) => {
        const script = document.createElement('script')
        script.src = '/image-actions.js'
        script.onload = resolve
        script.onerror = reject
        document.head.appendChild(script)
      })
    })()`)
    await waitFor(async () => cdp.eval(`typeof window.ImageActions?.addToInput === 'function' && typeof window.ImageActions?.copyImage === 'function'`))
    await cdp.eval(`switchTo(${JSON.stringify(sessionA.id)})`)
    await waitFor(async () => cdp.eval(`typeof id !== 'undefined' && id === ${JSON.stringify(sessionA.id)} && !draft && typeof s !== 'undefined' && !!s`))
    await cdp.eval(`(() => { window.__toasts = []; window.__origToast = toast; toast = function(message) { window.__toasts.push(String(message)) } })()`)
    ok('image-actions.js 已加载且当前处于会话 A 输入', await cdp.eval(`typeof window.ImageActions.addToInput === 'function' && id === ${JSON.stringify(sessionA.id)} && Array.isArray(attList())`))

    console.log('— 产物/资源/工作区/历史附件加入输入 —')
    const attachArtifact = await cdp.eval(`window.ImageActions.addToInput({
      source: 'artifact',
      artifact: { content: ${JSON.stringify(png1b64)}, meta: { encoding: 'base64', name: 'artifact-shot.png', mimeType: 'image/png' } },
      name: 'artifact-shot.png', mime: 'image/png'
    })`)
    const list1 = await cdp.eval(`attList().map((x) => ({ id: x.id, name: x.name, source: x.source, status: x.status, mimeType: x.mimeType, size: x.size }))`)
    ok('内联图片产物复用附件管道加入当前输入', attachArtifact?.ok && !attachArtifact.duplicate && list1.length === 1 && list1[0].status === 'ready' && list1[0].source === 'artifact' && list1[0].mimeType === 'image/png' && list1[0].name === 'artifact-shot.png', JSON.stringify({ attachArtifact, list1 }))
    const readArtifact = await api('attachment_read', { id: list1[0].id, maxBytes: 1024 * 1024 })
    ok('加入输入后 Host 可读回原图字节', Buffer.from(readArtifact.data, 'base64').equals(png1), JSON.stringify({ id: list1[0].id, size: readArtifact.size }))

    const duplicateArtifact = await cdp.eval(`window.ImageActions.addToInput({
      source: 'artifact',
      artifact: { content: ${JSON.stringify(png1b64)}, meta: { encoding: 'base64', name: 'artifact-shot.png', mimeType: 'image/png' } }
    })`)
    const afterDuplicate = await cdp.eval(`attList().length`)
    ok('同来源重复添加不产生第二个附件/重名', duplicateArtifact?.duplicate === true && afterDuplicate === 1, JSON.stringify({ duplicateArtifact, afterDuplicate }))

    const sameName = await cdp.eval(`window.ImageActions.addToInput({
      source: 'artifact',
      artifact: { content: ${JSON.stringify(png2b64)}, meta: { encoding: 'base64', name: 'artifact-shot.png', mimeType: 'image/png' } }
    })`)
    const list2 = await cdp.eval(`attList().map((x) => ({ id: x.id, name: x.name }))`)
    ok('不同内容同名图片自动唯一命名且不覆盖已有附件', sameName?.ok && !sameName.duplicate && list2.length === 2 && new Set(list2.map((x) => x.name)).size === 2 && list2.some((x) => x.name === 'artifact-shot (2).png'), JSON.stringify({ sameName, list2 }))

    const resourceAttach = await cdp.eval(`window.ImageActions.addToInput({ source: 'resource', id: ${JSON.stringify(resource.id)}, name: 'flow-shot.png', mimeType: 'image/png' }, { owner: ${JSON.stringify(sessionA.id)} })`)
    const resourceEntry = await cdp.eval(`attList().find((x) => x.name === 'flow-shot.png') || null`)
    const resourceRead = resourceEntry ? await api('attachment_read', { id: resourceEntry.id, maxBytes: 1024 * 1024 }) : null
    ok('Flow 资源经 resource_read 后复用附件管道', resourceAttach?.ok && !!resourceEntry && resourceEntry.status === 'ready' && resourceEntry.mimeType === 'image/png' && Buffer.from(resourceRead.data, 'base64').equals(png1), JSON.stringify({ resourceAttach, resourceEntry }))

    const workspaceAttach = await cdp.eval(`window.ImageActions.addToInput({ source: 'file', path: 'shot.png', name: 'shot.png', mime: 'image/png' })`)
    const workspaceEntry = await cdp.eval(`attList().find((x) => x.source === 'workspace' && x.originalPath === 'shot.png') || null`)
    const workspaceRead = workspaceEntry ? await api('attachment_read', { id: workspaceEntry.id, maxBytes: 1024 * 1024 }) : null
    ok('工作区图片复用 attAddWorkspaceFile 并保持 workspace 来源', workspaceAttach?.ok && !!workspaceEntry && workspaceEntry.status === 'ready' && workspaceEntry.source === 'workspace' && Buffer.from(workspaceRead.data, 'base64').equals(png1), JSON.stringify({ workspaceAttach, workspaceEntry }))

    const historyAttach = await cdp.eval(`window.ImageActions.addToInput({ source: 'attachment', id: ${JSON.stringify(hist.id)}, name: 'history-shot.png', mimeType: 'image/png' })`)
    const historyEntry = await cdp.eval(`attList().find((x) => x.id === ${JSON.stringify(hist.id)}) || null`)
    ok('历史附件直接复用 id 加入输入，不重复上传', historyAttach?.ok && !!historyEntry && historyEntry.source === 'attachment' && historyEntry.id === hist.id, JSON.stringify({ historyAttach, historyEntry }))

    console.log('— 非法图片/路径/格式拒绝 —')
    const countBeforeReject = await cdp.eval(`attList().length`)
    const svgMime = await cdp.eval(`window.ImageActions.addToInput({ source: 'file', path: 'note.svg', name: 'note.svg', mime: 'image/svg+xml' })`)
    const svgNoMime = await cdp.eval(`window.ImageActions.addToInput({ source: 'file', path: 'note.svg', name: 'note.svg' })`)
    const pathOutside = await cdp.eval(`window.ImageActions.addToInput({ source: 'file', path: '../${path.basename(outsideDir)}/outside.png', name: 'outside.png' })`)
    const fileUri = await cdp.eval(`window.ImageActions.addToInput({ source: 'file', path: 'file:///etc/passwd', name: 'passwd.png' })`)
    const absolute = await cdp.eval(`window.ImageActions.addToInput({ source: 'file', path: ${JSON.stringify(path.join(project, 'shot.png'))}, name: 'abs.png' })`)
    const countAfterReject = await cdp.eval(`attList().filter((x) => x.status === 'ready').length`)
    ok('SVG/越界路径/file URL/绝对路径均被拒绝且不产生就绪附件', svgMime?.ok === false && svgNoMime?.ok === false && pathOutside?.ok === false && fileUri?.ok === false && absolute?.ok === false && countAfterReject === countBeforeReject, JSON.stringify({ svgMime, svgNoMime, pathOutside, fileUri, absolute, countBeforeReject, countAfterReject }))
    ok('仅支持位图 mime 判断', await cdp.eval(`ImageActions.supported({ mime: 'image/png' }) && ImageActions.supported({ mime: 'image/jpeg' }) && !ImageActions.supported({ mime: 'image/svg+xml' }) && !ImageActions.supported({ src: 'data:image/svg+xml;base64,PHN2Zz4=' })`))

    console.log('— 复制图片成功/失败反馈 —')
    const copyPng = await cdp.eval(`(async () => {
      window.__copied = []
      window.__writeCalls = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        write: async (items) => {
          window.__writeCalls.push(items.map((item) => item.types))
          for (const item of items) {
            const type = item.types[0]
            const blob = await item.getType(type)
            window.__copied.push({ type, size: blob.size })
          }
        }
      } })
      return await ImageActions.copyImage({ source: 'artifact', artifact: { content: ${JSON.stringify(png1b64)}, meta: { encoding: 'base64', name: 'copy.png', mimeType: 'image/png' } } })
    })()`)
    const copiedPng = await cdp.eval(`({ copied: window.__copied, calls: window.__writeCalls })`)
    ok('PNG 直接写入剪贴板并反馈成功', copyPng?.ok && copiedPng.copied.length === 1 && copiedPng.copied[0].type === 'image/png' && copiedPng.copied[0].size === png1.length && copiedPng.calls.length === 1, JSON.stringify({ copyPng, copiedPng }))

    const copyGif = await cdp.eval(`(async () => {
      window.__copied = []
      window.__writeCalls = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        write: async (items) => {
          const types = items[0].types
          window.__writeCalls.push(types)
          if (types.includes('image/gif')) throw new Error('type not supported')
          for (const item of items) {
            const type = item.types[0]
            const blob = await item.getType(type)
            window.__copied.push({ type, size: blob.size })
          }
        }
      } })
      return await ImageActions.copyImage({ source: 'data', src: 'data:image/gif;base64,${gifb64}', name: 'anim.gif', mime: 'image/gif' })
    })()`)
    const copiedGif = await cdp.eval(`({ copied: window.__copied, calls: window.__writeCalls })`)
    ok('非 PNG 剪贴板不支持时转换 PNG 再写入', copyGif?.ok && copiedGif.calls.length === 2 && copiedGif.copied.length === 1 && copiedGif.copied[0].type === 'image/png', JSON.stringify({ copyGif, copiedGif }))

    const copyDenied = await cdp.eval(`(async () => {
      window.__toasts = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        write: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }) }
      } })
      return await ImageActions.copyImage({ source: 'artifact', artifact: { content: ${JSON.stringify(png1b64)}, meta: { encoding: 'base64', name: 'denied.png', mimeType: 'image/png' } } })
    })()`)
    const deniedToasts = await cdp.eval(`window.__toasts.slice()`)
    ok('剪贴板拒绝时明确失败反馈且不假成功', copyDenied?.ok === false && copyDenied.message.includes('浏览器未允许访问剪贴板') && deniedToasts.some((m) => m.includes('复制图片失败')), JSON.stringify({ copyDenied, deniedToasts }))

    const copyUnsupported = await cdp.eval(`(async () => {
      window.__toasts = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
      return await ImageActions.copyImage({ source: 'artifact', artifact: { content: ${JSON.stringify(png1b64)}, meta: { encoding: 'base64', name: 'unsupported.png', mimeType: 'image/png' } } })
    })()`)
    const unsupportedToasts = await cdp.eval(`window.__toasts.slice()`)
    ok('环境不支持剪贴板时明确失败反馈', copyUnsupported?.ok === false && copyUnsupported.message.includes('当前环境不支持复制图片') && unsupportedToasts.some((m) => m.includes('复制图片失败')), JSON.stringify({ copyUnsupported, unsupportedToasts }))

    const copySvg = await cdp.eval(`(async () => {
      window.__writeCalls = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async () => { window.__writeCalls.push('unexpected') } } })
      return await ImageActions.copyImage({ source: 'data', src: 'data:image/svg+xml;base64,PHN2Zz4=', name: 'x.svg', mime: 'image/svg+xml' })
    })()`)
    ok('SVG 不能通过图片动作直接复制', copySvg?.ok === false && copySvg.message.includes('仅支持复制') && (await cdp.eval(`window.__writeCalls.length`)) === 0, JSON.stringify(copySvg))

    const copyWorkspace = await cdp.eval(`(async () => {
      window.__copied = []
      window.__writeCalls = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        write: async (items) => {
          const type = items[0].types[0]
          const blob = await items[0].getType(type)
          window.__writeCalls.push(type)
          window.__copied.push({ type, size: blob.size })
        }
      } })
      return await ImageActions.copyImage({ source: 'file', path: 'shot.png', name: 'shot.png', mime: 'image/png' }, { owner: ${JSON.stringify(sessionA.id)} })
    })()`)
    const copiedWorkspace = await cdp.eval(`({ copied: window.__copied, calls: window.__writeCalls })`)
    ok('工作区图片经 download_file 复制成功', copyWorkspace?.ok && copiedWorkspace.copied.length === 1 && copiedWorkspace.copied[0].size === png1.length, JSON.stringify({ copyWorkspace, copiedWorkspace }))

    console.log('— 真实助手图片引用：OutputUI → ImageActions → 当前输入 —')
    await cdp.eval(`switchTo(${JSON.stringify(sessionRef.id)})`)
    await waitFor(async () => cdp.eval(`typeof id !== 'undefined' && id === ${JSON.stringify(sessionRef.id)} && !!document.querySelector('[data-out-image][data-out-state="ready"]')`), 15000)
    const refView = await cdp.eval(`(() => {
      const fig = document.querySelector('[data-out-image][data-out-state="ready"]')
      const img = fig?.querySelector('img')
      const attach = fig?.querySelector('[data-a="imageattach"]')
      const copy = fig?.querySelector('[data-a="imagecopy"]')
      return { state: fig?.dataset.outState || '', alt: img?.alt || '', src: img?.getAttribute('src')?.slice(0, 32) || '', attach: !!attach, copy: !!copy, text: fig?.textContent || '' }
    })()`)
    ok('真实助手 Markdown 本地图片引用渲染为安全占位并保留 alt', refView.state === 'ready' && refView.attach && refView.copy && refView.alt === '真实截图' && refView.src.startsWith('data:image/png;base64,'), JSON.stringify(refView))
    await screenshot('image-reference')

    await cdp.eval(`document.querySelector('[data-out-image][data-out-state="ready"] [data-a="outimgopen"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('[data-pv-action="chat"]') && !!document.querySelector('[data-pv-action="copy-image"]')`), 10000)
    const viewerUi = await cdp.eval(`({ chat: !!document.querySelector('[data-pv-action="chat"]'), copy: !!document.querySelector('[data-pv-action="copy-image"]'), viewer: !!document.querySelector('.pv-shell') || !!document.querySelector('.iv-shell') })`)
    ok('真实引用打开右栏图片查看器并显示加入/复制动作', viewerUi.chat && viewerUi.copy && viewerUi.viewer, JSON.stringify(viewerUi))
    await screenshot('image-viewer')

    await cdp.eval(`(() => {
      window.__copied = []
      window.__writeCalls = []
      window.__toasts = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async (items) => {
        const type = items[0].types[0]
        const blob = await items[0].getType(type)
        window.__writeCalls.push(type)
        window.__copied.push({ type, size: blob.size })
      } } })
      document.querySelector('[data-pv-action="copy-image"]')?.click()
    })()`)
    await sleep(250)
    const viewerCopy = await cdp.eval(`({ copied: window.__copied, calls: window.__writeCalls, toasts: window.__toasts.slice() })`)
    ok('查看器“复制图片”经 ImageActions.copyImage 写入剪贴板', viewerCopy.copied.length === 1 && viewerCopy.copied[0].type === 'image/png' && viewerCopy.copied[0].size === png1.length && viewerCopy.toasts.some((m) => m.includes('已复制图片')), JSON.stringify(viewerCopy))

    await cdp.eval(`window.__toasts = []; document.querySelector('[data-pv-action="chat"]')?.click()`)
    await waitFor(async () => cdp.eval(`attList().some((x) => x.status === 'ready' && x.originalPath === 'shot.png')`), 5000)
    await sleep(120)
    const viewerAttached = await cdp.eval(`attList().map((x) => ({ id: x.id, name: x.name, source: x.source, status: x.status, originalPath: x.originalPath || '' }))`)
    ok('查看器“添加到对话”经 ImageActions.addToInput 进入当前输入', viewerAttached.length === 1 && viewerAttached[0].source === 'workspace' && viewerAttached[0].status === 'ready' && viewerAttached[0].name === 'shot.png' && viewerAttached[0].originalPath === 'shot.png', JSON.stringify(viewerAttached))
    await screenshot('image-attached')
    await cdp.eval(`document.querySelector('[data-pv-action="close"]')?.click()`)
    await sleep(150)
    await cdp.eval(`(() => { const entry = attList()[0]; if (entry) attRemove(entry.uid) })()`)
    await sleep(100)

    await cdp.eval(`window.__toasts = []; document.querySelector('[data-out-image][data-out-state="ready"] [data-a="imageattach"]')?.click()`)
    await waitFor(async () => cdp.eval(`attList().some((x) => x.status === 'ready' && x.originalPath === 'shot.png')`), 5000)
    await sleep(120)
    const refAttached = await cdp.eval(`attList().map((x) => ({ id: x.id, name: x.name, source: x.source, status: x.status, originalPath: x.originalPath || '' }))`)
    ok('真实引用点击“加入输入”后复用附件管道进入当前输入', refAttached.length === 1 && refAttached[0].source === 'workspace' && refAttached[0].status === 'ready' && refAttached[0].name === 'shot.png' && refAttached[0].originalPath === 'shot.png', JSON.stringify(refAttached))

    const beforeRefDup = await cdp.eval(`attList().length`)
    await cdp.eval(`window.__toasts = []; document.querySelector('[data-out-image][data-out-state="ready"] [data-a="imageattach"]')?.click()`)
    await sleep(180)
    const afterRefDup = await cdp.eval(`({ length: attList().length, names: attList().map((x) => x.name), toasts: window.__toasts.slice() })`)
    ok('真实引用重复加入不产生第二个附件/重名', afterRefDup.length === beforeRefDup && new Set(afterRefDup.names).size === afterRefDup.names.length && afterRefDup.toasts.some((m) => m.includes('已在待发送附件')), JSON.stringify({ beforeRefDup, afterRefDup }))

    await cdp.eval(`(() => {
      window.__copied = []
      window.__writeCalls = []
      window.__toasts = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async (items) => {
        const type = items[0].types[0]
        const blob = await items[0].getType(type)
        window.__writeCalls.push(type)
        window.__copied.push({ type, size: blob.size })
      } } })
      document.querySelector('[data-out-image][data-out-state="ready"] [data-a="imagecopy"]')?.click()
    })()`)
    await sleep(250)
    const refCopy = await cdp.eval(`({ copied: window.__copied, calls: window.__writeCalls, toasts: window.__toasts.slice() })`)
    ok('真实引用点击“复制”经 ImageActions 写入剪贴板', refCopy.copied.length === 1 && refCopy.copied[0].type === 'image/png' && refCopy.copied[0].size === png1.length && refCopy.toasts.some((m) => m.includes('已复制图片')), JSON.stringify(refCopy))

    await cdp.eval(`(() => { const entry = attList()[0]; if (entry) attRemove(entry.uid) })()`)
    await sleep(100)
    const beforeRefCross = await cdp.eval(`attList().length`)
    await cdp.eval(`(() => {
      const original = window.api
      window.__refCrossOrig = original
      window.__toasts = []
      window.api = async function(...args) {
        if (args[0] === 'download_file') await new Promise((resolve) => setTimeout(resolve, 350))
        return original.apply(this, args)
      }
      document.querySelector('[data-out-image][data-out-state="ready"] [data-a="imageattach"]')?.click()
    })()`)
    await sleep(60)
    await cdp.eval(`switchTo(${JSON.stringify(sessionB.id)})`)
    await sleep(450)
    const refCross = await cdp.eval(`(() => {
      const bList = attList().map((x) => ({ name: x.name, id: x.id, status: x.status }))
      const refList = (attPending.get(${JSON.stringify(sessionRef.id)}) || []).map((x) => ({ name: x.name, id: x.id, status: x.status }))
      if (window.__refCrossOrig) { window.api = window.__refCrossOrig; delete window.__refCrossOrig }
      return { bList, refList, currentId: id, toasts: window.__toasts.slice() }
    })()`)
    ok('真实引用异步加入期间切会话不串入新会话且不残留旧会话新附件', refCross.bList.length === 0 && refCross.refList.length === beforeRefCross && refCross.currentId === sessionB.id && refCross.toasts.some((m) => m.includes('会话已切换')), JSON.stringify({ beforeRefCross, refCross }))

    console.log('— 跨会话保护 —')
    await cdp.eval(`switchTo(${JSON.stringify(sessionA.id)})`)
    await waitFor(async () => cdp.eval(`typeof id !== 'undefined' && id === ${JSON.stringify(sessionA.id)} && !draft`))
    const beforeCross = await cdp.eval(`attList().length`)
    await cdp.eval(`(() => {
      const original = window.api
      window.__crossOrigApi = original
      window.api = async function(...args) {
        if (args[0] === 'resource_read') await new Promise((resolve) => setTimeout(resolve, 350))
        return original.apply(this, args)
      }
      window.__crossAttach = ImageActions.addToInput({ source: 'resource', id: ${JSON.stringify(resource2.id)}, name: 'cross-shot.png', mimeType: 'image/png' })
    })()`)
    await sleep(60)
    await cdp.eval(`switchTo(${JSON.stringify(sessionB.id)})`)
    await sleep(450)
    const cross = await cdp.eval(`(async () => {
      const result = await window.__crossAttach
      const bList = attList().map((x) => ({ name: x.name, id: x.id, status: x.status }))
      const aList = (attPending.get(${JSON.stringify(sessionA.id)}) || []).map((x) => ({ name: x.name, id: x.id, status: x.status }))
      if (window.__crossOrigApi) { window.api = window.__crossOrigApi; delete window.__crossOrigApi }
      return { result, aList, bList, currentId: id, draft: !!draft }
    })()`)
    ok('异步读取期间切会话不把图片加入新会话输入', cross.result?.ok === false && cross.result.message.includes('会话已切换') && cross.bList.length === 0 && cross.aList.length === beforeCross && cross.currentId === sessionB.id && !cross.draft, JSON.stringify({ beforeCross, cross }))

    await cdp.eval(`(() => { if (window.__origToast) toast = window.__origToast })()`)
    console.log('  截图目录: ' + shotsDir)
  } catch (error) {
    fail++
    console.log('  ✗ 异常:', error.stack || error.message)
    if (serverLog) console.log('--- server log ---\n' + serverLog.slice(-2000))
    if (chromeLog) console.log('--- chrome log ---\n' + chromeLog.slice(-2000))
  } finally {
    cdp?.close()
    if (mock) await mock.close().catch(() => {})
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
    fs.rmSync(outsideDir, { recursive: true, force: true })
    fs.rmSync(chromeProfile, { recursive: true, force: true })
  }
}
await main()
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
