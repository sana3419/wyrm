const { app, BrowserWindow, Menu, ipcMain, screen, shell } = require('electron')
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
let serverProcess = null
let serverPort = null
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

function startServer() {
  return new Promise(async (resolve, reject) => {
    try {
      serverPort = await findFreePort()
      const root = app.getAppPath()
      const env = {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        PORT: String(serverPort),
        WYRM_HOME: home,
        WYRM_DESKTOP: '1',
      }
      serverProcess = spawn(process.execPath, [path.join(root, 'server.mjs')], {
        cwd: root,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      const started = Date.now()
      log('sidecar spawned pid=' + serverProcess.pid)
      const timeout = setTimeout(() => reject(new Error('Wyrm 服务启动超时')), 60000)
      serverProcess.stdout.on('data', (chunk) => {
        serverOutput = (serverOutput + chunk.toString()).slice(-65536)
        if (/Wyrm\s+http:\/\/127\.0\.0\.1:\d+/.test(serverOutput)) {
          clearTimeout(timeout)
          log('sidecar reported ready')
          resolve(serverPort)
        }
      })
      serverProcess.stderr.on('data', (chunk) => {
        serverOutput = (serverOutput + chunk.toString()).slice(-65536)
        if (app.isPackaged) console.error(chunk.toString())
      })
      serverProcess.once('error', (error) => {
        clearTimeout(timeout)
        log('sidecar error: ' + updateMessage(error))
        reject(error)
      })
      serverProcess.once('exit', (code, signal) => {
        clearTimeout(timeout)
        log('sidecar exited: ' + (signal || code))
        if (Date.now() - started < 30000) reject(new Error('Wyrm 服务提前退出：' + (signal || code)))
      })
    } catch (error) {
      reject(error)
    }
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

function createWindow() {
  const bounds = readWindowBounds()
  log('creating window; bounds=' + JSON.stringify(bounds || {}))
  mainWindow = new BrowserWindow({
    ...(bounds || {}),
    width: bounds?.width || 1440,
    height: bounds?.height || 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'Wyrm',
    backgroundColor: '#f8f9fb',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  })
  mainWindow.once('ready-to-show', () => { log('window ready'); showMainWindow() })
  mainWindow.on('resize', scheduleSaveBounds)
  mainWindow.on('move', scheduleSaveBounds)
  mainWindow.on('close', saveWindowBounds)
  mainWindow.on('closed', () => { mainWindow = null })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  const startUrl = new URL('http://127.0.0.1:' + serverPort)
  mainWindow.webContents.on('will-navigate', (event, url) => {
    let target
    try { target = new URL(url) } catch { event.preventDefault(); return }
    if (target.origin !== startUrl.origin) {
      event.preventDefault()
      if (target.protocol === 'http:' || target.protocol === 'https:') shell.openExternal(target.href)
    }
  })
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame) return
    log('window load failed: ' + code + ' ' + description + ' ' + url)
    const { dialog } = require('electron')
    dialog.showErrorBox('Wyrm 界面加载失败', description + '\n\n' + url)
  })
  mainWindow.webContents.on('did-finish-load', () => {
    log('window loaded')
    sendUpdate(lastUpdate)
    if (app.isPackaged && !isPortable) setTimeout(() => {
      autoUpdater.checkForUpdates().catch(() => {})
    }, 8000)
  })
  void mainWindow.loadURL('http://127.0.0.1:' + serverPort)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    log('second-instance received')
    showMainWindow()
  })
  app.on('activate', showMainWindow)
  app.whenReady().then(async () => {
    if (startupError) {
      const { dialog } = require('electron')
      dialog.showErrorBox('Wyrm 启动失败', '无法初始化用户数据目录：' + updateMessage(startupError))
      app.quit()
      return
    }
    if (app.isPackaged) Menu.setApplicationMenu(null)
    try {
      log('starting sidecar')
      await startServer()
      log('sidecar ready on ' + serverPort)
      createWindow()
    } catch (error) {
      const { dialog } = require('electron')
      log('startup failed: ' + updateMessage(error))
      dialog.showErrorBox('Wyrm 启动失败', updateMessage(error) + '\n\n' + serverOutput.slice(-4000))
      app.quit()
    }
  })
  app.on('window-all-closed', () => { log('all windows closed'); app.quit() })
  app.on('before-quit', () => { log('quitting'); stopServer() })
}
