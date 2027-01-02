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
// 发布包补齐：精确纳入 R 的编辑器 schema 与纯声明式插件示例（不整目录纳入 examples/schemas，避免带入临时数据）。
ok('打包白名单精确包含项目设置 schema（R 最终路径 schemas/project-settings.schema.json）', pkg.build.files.includes('schemas/project-settings.schema.json') && !pkg.build.files.includes('schemas/**') && !pkg.build.files.includes('schemas/**/*'))
ok('打包白名单精确包含声明式插件示例目录（examples/plugin-instructions-demo/**/*）', pkg.build.files.includes('examples/plugin-instructions-demo/**/*') && !pkg.build.files.includes('examples/**') && !pkg.build.files.includes('examples/**/*'))
{
  const schemaPath = new URL('../schemas/project-settings.schema.json', import.meta.url)
  ok('schema 文件存在且为有效 JSON（version/outputStyle/defaultThinking/context）', fs.existsSync(schemaPath) && (() => { const sc = JSON.parse(fs.readFileSync(schemaPath, 'utf8')); return sc?.properties?.version?.const === 1 && !!sc.properties.outputStyle && !!sc.properties.defaultThinking && !!sc.properties.context })())
  const exDir = new URL('../examples/plugin-instructions-demo/', import.meta.url)
  const exFiles = fs.existsSync(exDir) ? fs.readdirSync(exDir).sort() : []
  const exManifest = exFiles.includes('manifest.json') ? JSON.parse(fs.readFileSync(new URL('manifest.json', exDir), 'utf8')) : null
  ok('示例目录只含声明式文件（manifest.json + rules.md），无临时数据/脚本', exFiles.join(',') === 'manifest.json,rules.md' && exManifest?.schemaVersion === 1 && exManifest?.kind === 'instructions' && exManifest?.id === 'instructions-demo' && Array.isArray(exManifest.instructions) && exManifest.instructions.join(',') === 'rules.md' && !exManifest.entry && !exManifest.scripts && fs.readFileSync(new URL('rules.md', exDir), 'utf8').trim().length > 0)
}
{
  // 双端发布流水线：标签/发布分支必须与根 package.json 版本一致（verify 作业先于两端构建）；分支 push 仅预构建 artifact 不发布；tag 正式发布且两端均成功后统一发布。
  const yaml = await import('js-yaml')
  const wf = yaml.load(read('.github/workflows/windows-release.yml'))
  const jobs = wf?.jobs || {}
  const verifyRun = String(jobs.verify?.steps?.find((st) => /Verify ref matches root package version/i.test(st.name || ''))?.run || '')
  const win = jobs['build-windows'] || {}
  const android = jobs['build-android'] || {}
  const publish = jobs.publish || {}
  const androidRuns = (android.steps || []).map((st) => String(st.run || '')).join('\n')
  const publishSteps = (publish.steps || []).map((st) => String(st.run || '')).join('\n')
  ok('windows-release.yml 可解析：verify → build-windows + build-android → publish；分支 release/v* 与 tag v* 触发', !!wf && Array.isArray(wf?.on?.push?.branches) && wf.on.push.branches.includes('release/v*') && Array.isArray(wf?.on?.push?.tags) && wf.on.push.tags.includes('v*') && Array.isArray(win.needs) === false && win.needs === 'verify' && android.needs === 'verify' && Array.isArray(publish.needs) && publish.needs.includes('build-windows') && publish.needs.includes('build-android'))
  ok('verify 作业校验 ref 与根版本一致（tag v<version> 或分支 release/v<version>），不符 exit 1，位于两端构建之前', verifyRun.includes('GITHUB_REF_NAME') && verifyRun.includes('package.json') && verifyRun.includes('refs/tags/') && verifyRun.includes('release/v${VERSION}') && verifyRun.includes('v${VERSION}') && verifyRun.includes('exit 1'))
  ok('Windows 作业保留 dist:win:all（nsis+portable）并上传 artifact（exe/blockmap/latest.yml）', (win.steps || []).some((st) => String(st.run || '').trim() === 'npm run dist:win:all') && JSON.stringify(win.steps).includes('windows-dist') && JSON.stringify(win.steps).includes('latest.yml'))
  ok('Android 作业在 ubuntu 用预装 SDK 构建 APK（build.sh）、apksigner 校验签名并上传 android-dist', android['runs-on'] === 'ubuntu-latest' && androidRuns.includes('mobile/android/build.sh') && androidRuns.includes('apksigner') && androidRuns.includes('verify') && JSON.stringify(android.steps).includes('android-dist') && JSON.stringify(android.steps).includes('Wyrm-Remote-*-android.apk'))
  ok('发布仅在 tag v* 时运行（分支 push 只预构建 artifact 不发布），下载两端产物、生成 SHA256SUMS 并统一上传 APK+Windows+更新清单', String(publish.if || '').includes("startsWith(github.ref, 'refs/tags/v')") && JSON.stringify(publish.steps).includes('windows-dist') && JSON.stringify(publish.steps).includes('android-dist') && publishSteps.includes('SHA256SUMS') && publishSteps.includes('gh release upload') && !JSON.stringify(win.steps || []).includes('gh release') && !JSON.stringify(android.steps || []).includes('gh release'))
  ok('工作流权限最小化：默认 contents: read，仅 publish 作业 contents: write；setup-java 使用已发布 v6.3.0', (wf.permissions || {}).contents === 'read' && publish.permissions?.contents === 'write' && JSON.stringify(android.steps || []).includes('actions/setup-java@v6.3.0') && !read('.github/workflows/windows-release.yml').includes('setup-java@v7'))
  ok('发布前强制核对 Setup、Portable、Setup blockmap、latest.yml、APK、SHA256SUMS 全部存在且非空，并校验 latest.yml 版本与 sha256sum -c', publishSteps.includes('缺少发布产物') && publishSteps.includes('发布产物为空') && ['Wyrm-Setup-${VERSION}-x64.exe', 'Wyrm-Portable-${VERSION}-x64.exe', 'Wyrm-Setup-${VERSION}-x64.exe.blockmap', 'latest.yml', 'Wyrm-Remote-${VERSION}-android.apk', 'SHA256SUMS'].every((f) => publishSteps.includes(f)) && publishSteps.includes('grep -q "^version: ${VERSION}$" latest.yml') && publishSteps.includes('sha256sum -c SHA256SUMS'))
  ok('发布流程禁止覆盖既有正式版本：已存在即 exit 1；先创建草稿上传全部附件，全部成功后才公开（失败停在草稿，不发布半个版本）', publishSteps.includes('gh release view "$tag"') && publishSteps.includes('exit 1') && publishSteps.includes('拒绝覆盖既有正式版本') && publishSteps.includes('gh release create "$tag" --draft') && publishSteps.indexOf('gh release create "$tag" --draft') < publishSteps.indexOf('gh release upload "$tag" release-assets/*') && publishSteps.indexOf('gh release upload "$tag" release-assets/*') < publishSteps.indexOf('gh release edit "$tag" --draft=false'))
  const buildSh = read('mobile/android/build.sh')
  ok('Android 构建脚本：仅用预装 SDK 工具（aapt2/javac/d8/zipalign/apksigner），禁 debuggable/allowBackup/全局明文，临时签名不落仓库，输出并校验 SHA256', ['aapt2', 'javac', 'd8', 'zipalign', 'apksigner', 'keytool'].every((t) => buildSh.includes(t)) && buildSh.includes('android:debuggable="true"') && buildSh.includes('android:allowBackup="true"') && buildSh.includes('usesCleartextTraffic="true"') && buildSh.includes('mktemp -d') && buildSh.includes('trap') && buildSh.includes('apksigner" verify') && buildSh.includes('sha256sum -c') && buildSh.includes('Wyrm-Remote-${VERSION}-android.apk') && !/BEGIN (RSA |EC )?PRIVATE KEY/.test(buildSh))
  ok('Android 构建脚本：稳定 SDK 选择（排除 rc/preview，compileSdk≥34）、manifest package 校验、d8 class 输入、APK 包名/非 debuggable/versionName 核对', buildSh.includes("grep -E '^[0-9]+\\.[0-9]+\\.[0-9]+$'") && buildSh.includes("grep -E '^android-[0-9]+") && buildSh.includes('COMPILE_SDK') && buildSh.includes('package="io\\.wyrm\\.remote"') && buildSh.includes('"${CLASSES[@]}"') && buildSh.includes('d8" --release --lib "$ANDROID_JAR"') && buildSh.includes('aapt2" dump badging') && buildSh.includes('application-debuggable') && buildSh.includes("versionName='${VERSION}'"))
  const expectedTag = 'v' + pkg.version
  ok('当前根版本 1.0.0 对应发布标签 v1.0.0 与预构建分支 release/v1.0.0', pkg.version === '1.0.0' && expectedTag === 'v1.0.0' && ('v0.7.6' !== expectedTag))
}
ok('前端版本由构建注入', build.includes('wyrm-version.js') && app.includes('window.WYRM_APP_VERSION') && index.includes('/wyrm-version.js'))
ok('启动页包含后台启动提示', main.includes('正在启动后台服务')) // 加载顺序由 desktop-lifecycle.mjs 验证
ok('系统托盘与关闭到托盘已实现', main.includes('new Tray(') && main.includes("mainWindow.hide()") && main.includes('isQuitting') && fs.existsSync(new URL('../electron/assets/wyrm.ico', import.meta.url)))
ok('托盘动作复用工作台入口', main.includes('window.wyrmTrayAction') && app.includes('window.wyrmTrayAction'))
console.log(`\n结果: ${pass} 通过 / 0 失败`)
