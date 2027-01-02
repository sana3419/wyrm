import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const pkg = JSON.parse(read('package.json'))
const main = read('electron/main.cjs')
const preload = read('electron/preload.cjs')
const update = read('public/update-ui.js')
const settings = read('public/settings-ui.js')
const app = read('public/app.js')
const index = read('public/index.html')
const build = read('scripts/build.mjs')
let pass = 0
const ok = (name, condition) => {
  assert.ok(condition, name)
  pass++
  console.log('  ✓', name)
}

ok('包名与作者使用 sana3419', pkg.productName === 'Wyrm' && pkg.author === 'sana3419')
ok('Electron 入口与 GitHub 更新源已配置', pkg.main === 'electron/main.cjs' && pkg.repository.url.includes('github.com/sana3419/wyrm') && pkg.build.publish[0].repo === 'wyrm')
ok('Windows 同时产出 NSIS 与便携版', pkg.build.win.target.some((item) => item.target === 'nsis') && pkg.build.win.target.some((item) => item.target === 'portable'))
ok('打包白名单排除会话、密钥与运行记录', ['!**/.wyrm/**', '!**/sessions/**', '!**/runs/**', '!**/workspace.json', '!**/.env', '!**/credentials.json', '!**/*.log'].every((pattern) => pkg.build.files.includes(pattern)))
ok('Electron 使用 1440×900 默认比例与 1024×680 下限', main.includes('width: bounds?.width || 1440') && main.includes('height: bounds?.height || 900') && main.includes('minWidth: 1024') && main.includes('minHeight: 680'))
ok('窗口尺寸与位置会持久化', main.includes('desktop-window.json') && main.includes('saveWindowBounds'))
ok('渲染进程隔离与沙箱已启用', main.includes('contextIsolation: true') && main.includes('nodeIntegration: false') && main.includes('sandbox: true'))
ok('Node 服务通过 Electron sidecar 启动', main.includes('ELECTRON_RUN_AS_NODE') && main.includes('server.mjs') && main.includes('WYRM_HOME'))
ok('发行版启用后台单包与启动阶段日志', main.includes("WYRM_BACKEND_BUNDLE: app.isPackaged ? '1' : '0'") && main.includes("WYRM_STARTUP_LOG: '1'") && pkg.scripts.build.includes('build-backend.mjs'))
ok('便携版数据目录与安装版隔离', main.includes('PORTABLE_EXECUTABLE_DIR') && main.includes("path.join(app.getPath('appData'), 'Wyrm')"))
ok('便携版只检查版本并跳转手动下载', main.includes('const isPortable') && main.includes('app.isPackaged && !isPortable') && preload.includes('getLaunchInfo') && update.includes('launch?.portable') && update.includes('state.portable'))
ok('预加载脚本只暴露受控 IPC', preload.includes('contextBridge.exposeInMainWorld') && preload.includes('ipcRenderer.invoke') && !preload.includes('ipcRenderer: ipcRenderer'))
ok('关于页显示 GitHub 作者与更新面板', settings.includes('https://github.com/sana3419') && settings.includes('wyrmUpdatePanelHtml()'))
ok('更新按钮覆盖检查、下载、安装与 Release 跳转', ['checkupdate', 'downloadupdate', 'installupdate', 'openupdaterelease'].every((action) => app.includes("case '" + action + "'")) && update.includes('app_update_check'))
ok('前端入口加载更新模块', index.includes('/update-ui.js'))
ok('Windows 图标由项目品牌资源生成', pkg.devDependencies['@resvg/resvg-js'] && fs.existsSync(new URL('../scripts/render-icon.mjs', import.meta.url)))

ok('前端版本由构建注入', build.includes('wyrm-version.js') && app.includes('window.WYRM_APP_VERSION') && index.includes('/wyrm-version.js'))
ok('启动窗口先于 sidecar 显示', main.indexOf('createWindow()') < main.indexOf('await startServer()') && main.includes('正在启动后台服务'))
ok('系统托盘与关闭到托盘已实现', main.includes('new Tray(') && main.includes("mainWindow.hide()") && main.includes('isQuitting') && fs.existsSync(new URL('../electron/assets/wyrm.ico', import.meta.url)))
ok('托盘动作复用工作台入口', main.includes('window.wyrmTrayAction') && app.includes('window.wyrmTrayAction'))
console.log(`\n结果: ${pass} 通过 / 0 失败`)
