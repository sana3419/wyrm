const { app, BrowserWindow, Menu, Tray, ipcMain, screen, shell, nativeImage } = require('electron')
const { autoUpdater } = require('electron-updater')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR)
const packagedHome = isPortable
  ? path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'WyrmData')
  : path.join(app.getPath('appData'), 'Wyrm')
const home = process.env.WYRM_HOME || (app.isPackaged ? packagedHome : path.join(app.getAppPath(), '.wyrm'))
let startupError = null
try {
  app.setPath('userData', home)
  fs.mkdirSync(home, { recursive: true })
} catch (error) {
  startupError = error
}
function log(message) {
  try { fs.appendFileSync(path.join(home, 'desktop.log'), new Date().toISOString() + ' ' + message + '\n') } catch {}
}
log('Wyrm ' + app.getVersion() + ' starting; packaged=' + app.isPackaged + '; portable=' + isPortable + '; home=' + home)

let mainWindow = null
let tray = null
let isQuitting = false
let pendingTrayAction = null
let serverProcess = null
let serverPort = null
let appOrigin = null
let appLoading = false
let serverOutput = ''
let saveBoundsTimer = null
let availableInfo = null
let lastUpdate = { status: 'idle', desktop: true }

autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = true
autoUpdater.allowDowngrade = false
autoUpdater.allowPrerelease = false

function sendUpdate(patch) {
  lastUpdate = { ...lastUpdate, ...patch, desktop: true }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('wyrm:update', lastUpdate)
  return lastUpdate
}

function updateMessage(error) {
  return String(error?.message || error || '更新检查失败')
}

autoUpdater.on('checking-for-update', () => sendUpdate({ status: 'checking', message: '' }))
autoUpdater.on('update-available', (info) => {
  availableInfo = info
  sendUpdate({
    status: 'available',
    version: info.version,
    notes: typeof info.releaseNotes === 'string' ? info.releaseNotes : '',
    publishedAt: info.releaseDate,
    message: '',
  })
})
autoUpdater.on('update-not-available', () => sendUpdate({
  status: 'up-to-date',
  version: app.getVersion(),
  message: '当前已是最新版本',
}))
autoUpdater.on('download-progress', (progress) => sendUpdate({
  status: 'downloading',
  progress: Math.max(0, Math.min(100, Number(progress.percent) || 0)),
  message: '',
}))
autoUpdater.on('update-downloaded', () => sendUpdate({
  status: 'downloaded',
  version: availableInfo?.version || app.getVersion(),
  message: '更新已下载，重启后安装',
}))
autoUpdater.on('error', (error) => sendUpdate({ status: 'error', message: updateMessage(error) }))

ipcMain.handle('wyrm:version', () => app.getVersion())
ipcMain.handle('wyrm:launch-info', () => ({ version: app.getVersion(), portable: isPortable }))
ipcMain.handle('wyrm:check-update', async () => {
  if (!app.isPackaged || isPortable) return { status: 'unsupported', desktop: true, portable: isPortable, message: '便携版请手动下载新版本' }
  sendUpdate({ status: 'checking', message: '' })
  try {
    await autoUpdater.checkForUpdates()
    return lastUpdate
  } catch (error) {
    return sendUpdate({ status: 'error', message: updateMessage(error) })
  }
})
ipcMain.handle('wyrm:download-update', async () => {
  if (!app.isPackaged || isPortable) return { status: 'unsupported', desktop: true, portable: isPortable, message: '便携版请手动下载新版本' }
  sendUpdate({ status: 'downloading', progress: 0, message: '' })
  try {
    await autoUpdater.downloadUpdate()
    return lastUpdate
  } catch (error) {
    return sendUpdate({ status: 'error', message: updateMessage(error) })
  }
})
ipcMain.handle('wyrm:install-update', () => {
  if (!app.isPackaged) return false
  autoUpdater.quitAndInstall()
  return true
})

function readWindowBounds() {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(home, 'desktop-window.json'), 'utf8'))
    const valid = (n) => Number.isFinite(n) && n > 0
    if (!valid(value.width) || !valid(value.height)) return null
    const width = Math.max(1024, Math.min(7680, Math.round(value.width)))
    const height = Math.max(680, Math.min(4320, Math.round(value.height)))
    const hasPosition = Number.isFinite(value.x) && Number.isFinite(value.y)
    const visible = hasPosition && screen.getAllDisplays().some(({ workArea }) =>
      value.x < workArea.x + workArea.width &&
      value.x + width > workArea.x &&
      value.y < workArea.y + workArea.height &&
      value.y + height > workArea.y,
    )
    return {
      width,
      height,
      ...(visible ? { x: Math.round(value.x), y: Math.round(value.y) } : {}),
    }
  } catch {
    return null
  }
}

function saveWindowBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const bounds = mainWindow.getBounds()
  try {
    fs.writeFileSync(path.join(home, 'desktop-window.json'), JSON.stringify(bounds, null, 2))
  } catch {
    // Window persistence is best-effort; never block shutdown on it.
  }
}

function scheduleSaveBounds() {
  clearTimeout(saveBoundsTimer)
  saveBoundsTimer = setTimeout(saveWindowBounds, 250)
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

async function startServer() {
  const port = await findFreePort()
  if (isQuitting) return
  const root = app.getAppPath()
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    PORT: String(port),
    WYRM_HOME: home,
    WYRM_DESKTOP: '1',
    WYRM_BACKEND_BUNDLE: app.isPackaged ? '1' : '0',
    WYRM_STARTUP_LOG: '1',
  }
  const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  serverProcess = child
  log('sidecar spawned pid=' + child.pid)
  return new Promise((resolve, reject) => {
    let phase = 'starting'
    let pendingLine = ''
    const readyLine = new RegExp(`^Wyrm\\s+http://127[.]0[.]0[.]1:${port}$`)
    const timeout = setTimeout(() => fail(new Error('Wyrm 服务启动超时')), 60000)
    function fail(error) {
      if (phase === 'ended') return
      const starting = phase === 'starting'
      phase = 'ended'
      clearTimeout(timeout)
      log('sidecar stopped: ' + updateMessage(error))
      if (starting) return reject(error)
      serverPort = null
      if (!isQuitting) {
        const { dialog } = require('electron')
        dialog.showErrorBox('Wyrm 后台服务中断', updateMessage(error) + '\n请重新启动 Wyrm。')
        app.quit()
      }
    }
    child.stdout.on('data', (chunk) => {
      serverOutput = (serverOutput + chunk).slice(-65536)
      if (phase !== 'starting') return
      // A chunk can split a port number. Only accept our complete ready line.
      const lines = (pendingLine + chunk).split(/\r?\n/)
      pendingLine = lines.pop().slice(-65536)
      if (!lines.some(line => readyLine.test(line.trim()))) return
      clearTimeout(timeout)
      phase = 'ready'
      resolve(port)
    })
    child.stderr.on('data', (chunk) => {
      serverOutput = (serverOutput + chunk).slice(-65536)
      if (app.isPackaged) console.error(chunk.toString())
    })
    child.once('error', fail)
    child.once('exit', (code, signal) => {
      serverProcess = null
      fail(new Error('Wyrm 服务退出：' + (signal || code)))
    })
  })
}

function stopServer() {
  if (!serverProcess || serverProcess.killed) return
  if (process.platform === 'win32' && serverProcess.pid) {
    spawn('taskkill', ['/pid', String(serverProcess.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  } else {
    serverProcess.kill('SIGTERM')
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function runWorkbenchAction(action) {
  showMainWindow()
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (!appOrigin || !mainWindow.webContents.getURL().startsWith(appOrigin)) {
    pendingTrayAction = action
    return
  }
  mainWindow.webContents.executeJavaScript('window.wyrmTrayAction && window.wyrmTrayAction(' + JSON.stringify(action) + ')').catch(() => {})
}

function createTray() {
  if (tray) return
  const iconPath = path.join(__dirname, 'assets', 'wyrm.ico')
  const image = nativeImage.createFromPath(iconPath)
  tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image)
  tray.setToolTip('Wyrm')
  tray.on('click', showMainWindow)
  tray.on('right-click', () => tray.popUpContextMenu())
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 Wyrm', click: showMainWindow },
    { label: '新建会话', click: () => runWorkbenchAction('new') },
    { label: '打开终端', click: () => runWorkbenchAction('terminal') },
    { label: '打开设置', click: () => runWorkbenchAction('settings') },
    { type: 'separator' },
    { label: '退出 Wyrm', click: () => { isQuitting = true; app.quit() } },
  ]))
}

function createWindow() {
  const bounds = readWindowBounds()
  log('creating startup window; bounds=' + JSON.stringify(bounds || {}))
  mainWindow = new BrowserWindow({
    ...(bounds || {}),
    width: bounds?.width || 1440,
    height: bounds?.height || 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'Wyrm',
    backgroundColor: '#111318',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  })
  mainWindow.once('ready-to-show', () => { log('startup window ready'); showMainWindow() })
  mainWindow.on('resize', scheduleSaveBounds)
  mainWindow.on('move', scheduleSaveBounds)
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      mainWindow.hide()
      return
    }
    saveWindowBounds()
  })
  mainWindow.on('closed', () => { mainWindow = null })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  const loadingHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;background:#111318;color:#e6e8ef;font:14px/1.6 system-ui,-apple-system,Segoe UI,sans-serif;display:grid;place-items:center;height:100vh}
    .wrap{text-align:center;width:min(360px,80vw)}.logo{width:52px;height:52px;margin:0 auto 14px;border-radius:15px;background:#8b7cf6;display:grid;place-items:center;font-size:26px;font-weight:700;color:#fff}
    h1{margin:0;font-size:22px;letter-spacing:.04em}p{margin:18px 0 4px;color:#c7cbd6}small{color:#7f8899}.bar{height:4px;margin-top:22px;border-radius:4px;background:#262a35;overflow:hidden}.bar i{display:block;width:38%;height:100%;background:#8b7cf6;border-radius:4px;animation:slide 1.3s ease-in-out infinite}@keyframes slide{0%{transform:translateX(-110%)}100%{transform:translateX(300%)}}
    </style></head><body><div class="wrap"><div class="logo">W</div><h1>Wyrm</h1><p>正在启动后台服务…</p><small>首次启动可能需要 20–30 秒</small><div class="bar"><i></i></div></div></body></html>`
  void mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(loadingHtml))
}

function loadApp() {
  if (!mainWindow || mainWindow.isDestroyed() || appLoading) return
  appLoading = true
  appOrigin = new URL('http://127.0.0.1:' + serverPort).origin
  mainWindow.webContents.on('will-navigate', (event, url) => {
    let target
    try { target = new URL(url) } catch { event.preventDefault(); return }
    if (target.origin !== appOrigin) {
      event.preventDefault()
      if (target.protocol === 'http:' || target.protocol === 'https:') shell.openExternal(target.href)
    }
  })
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return
    appLoading = false
    log('window load failed: ' + code + ' ' + description + ' ' + url)
    const { dialog } = require('electron')
    dialog.showErrorBox('Wyrm 界面加载失败', description + '\n\n' + url)
  })
  mainWindow.webContents.on('did-finish-load', () => {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.webContents.getURL().startsWith(appOrigin)) return
    appLoading = false
    log('app window loaded')
    sendUpdate(lastUpdate)
    if (pendingTrayAction) {
      const action = pendingTrayAction
      pendingTrayAction = null
      runWorkbenchAction(action)
    }
    if (app.isPackaged && !isPortable) setTimeout(() => {
      autoUpdater.checkForUpdates().catch(() => {})
    }, 8000)
  })
  log('loading app from ' + appOrigin)
  void mainWindow.loadURL(appOrigin)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    log('second-instance received')
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow()
      if (serverPort) loadApp()
    } else showMainWindow()
  })
  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow()
      if (serverPort) loadApp()
    } else showMainWindow()
  })
  app.whenReady().then(async () => {
    if (startupError) {
      const { dialog } = require('electron')
      dialog.showErrorBox('Wyrm 启动失败', '无法初始化用户数据目录：' + updateMessage(startupError))
      app.quit()
      return
    }
    if (app.isPackaged) Menu.setApplicationMenu(null)
    createTray()
    try {
      // 先显示启动窗口，再等待后台 sidecar；Windows 冷启动约 20–30 秒，避免看起来无响应。
      createWindow()
      log('starting sidecar')
      serverPort = await startServer()
      if (isQuitting || !serverProcess) return
      log('sidecar ready on ' + serverPort)
      loadApp()
    } catch (error) {
      if (isQuitting) return
      const { dialog } = require('electron')
      log('startup failed: ' + updateMessage(error))
      dialog.showErrorBox('Wyrm 启动失败', updateMessage(error) + '\n\n' + serverOutput.slice(-4000))
      app.quit()
    }
  })
  app.on('window-all-closed', () => { log('all windows closed'); app.quit() })
  app.on('before-quit', () => {
    isQuitting = true
    log('quitting')
    if (tray) { tray.destroy(); tray = null }
    stopServer()
  })
}
