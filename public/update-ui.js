let wyrmUpdateState = { status: 'idle', desktop: false }
let wyrmUpdateBusy = false

function wyrmUpdateMessage(state = wyrmUpdateState) {
  if (state.message) return state.message
  if (state.status === 'checking') return '正在检查 GitHub Releases…'
  if (state.status === 'downloading') return '正在下载更新… ' + Math.round(state.progress || 0) + '%'
  if (state.status === 'available') return '发现新版本 v' + state.version
  if (state.status === 'downloaded') return 'v' + state.version + ' 已下载，重启后安装'
  if (state.status === 'up-to-date') return '当前已是最新版本'
  if (state.status === 'no-release') return '尚未发布 Release'
  if (state.status === 'unsupported') return '当前构建未配置自动更新'
  return '通过 GitHub Releases 获取更新'
}

function wyrmUpdatePanelHtml() {
  const state = wyrmUpdateState
  const source = data.update ? data.update.owner + '/' + data.update.repo : 'GitHub Releases'
  const published = state.publishedAt && !Number.isNaN(Date.parse(state.publishedAt))
    ? ' · ' + new Date(state.publishedAt).toLocaleDateString('zh-CN')
    : ''
  const notes = state.notes
    ? '<details class="update-notes"><summary>更新内容</summary><div class="md update-notes-body">' +
      (typeof rich === 'function' ? rich(state.notes) : esc(state.notes)) + '</div></details>'
    : ''
  const progress = state.status === 'downloading'
    ? '<progress class="update-progress" max="100" value="' + Math.round(state.progress || 0) + '"></progress>'
    : ''
  const check = '<button type="button" class="btn outline" data-a="checkupdate"' + (wyrmUpdateBusy ? ' disabled' : '') + '>' +
    (state.status === 'checking' ? '检查中…' : '检查更新') + '</button>'
  let action = ''
  if (state.status === 'available') {
    action = state.desktop && !state.portable
      ? btn('downloadupdate', '下载更新', 'primary')
      : btn('openupdaterelease', '打开下载页', 'primary')
  } else if (state.status === 'downloaded') {
    action = btn('installupdate', '立即安装并重启', 'primary')
  } else if (state.status === 'unsupported' && state.portable) {
    action = btn('openupdaterelease', '打开下载页', 'outline')
  }
  return '<section class="about-update" id="wyrm-update-panel" aria-live="polite">' +
    '<div class="about-update-head"><div><b>软件更新</b><small>更新来源：' + esc(source) + '</small></div>' + check + '</div>' +
    '<p class="update-status">' + esc(wyrmUpdateMessage(state)) + esc(published) + '</p>' + progress + notes +
    (action ? '<div class="update-actions">' + action + '</div>' : '') +
    '</section>'
}

function wyrmSetUpdateState(patch) {
  wyrmUpdateState = { ...wyrmUpdateState, ...(patch || {}) }
  const panel = document.getElementById('wyrm-update-panel')
  if (panel) panel.outerHTML = wyrmUpdatePanelHtml()
}

async function wyrmCheckForUpdates() {
  if (wyrmUpdateBusy) return
  wyrmUpdateBusy = true
  wyrmSetUpdateState({ status: 'checking', message: '' })
  try {
    const launch = window.wyrmDesktop?.getLaunchInfo ? await window.wyrmDesktop.getLaunchInfo() : null
    const result = launch?.portable
      ? { ...(await api('app_update_check')), desktop: false, portable: true }
      : window.wyrmDesktop?.checkForUpdates
        ? await window.wyrmDesktop.checkForUpdates()
        : await api('app_update_check')
    wyrmSetUpdateState(result)
    if (result.status === 'available') toast('发现新版本 v' + result.version)
    else if (result.status === 'up-to-date') toast('当前已是最新版本')
    else if (result.status === 'no-release') toast('尚未发布 Release')
    else if (result.status === 'error') toast(result.message || '更新检查失败')
  } catch (error) {
    wyrmSetUpdateState({ status: 'error', message: error.message || '更新检查失败' })
    toast(error.message || '更新检查失败')
  } finally {
    wyrmUpdateBusy = false
    const panel = document.getElementById('wyrm-update-panel')
    if (panel) panel.outerHTML = wyrmUpdatePanelHtml()
  }
}

async function wyrmDownloadUpdate() {
  if (wyrmUpdateState.portable || !window.wyrmDesktop?.downloadUpdate) {
    wyrmOpenUpdateRelease()
    return
  }
  wyrmSetUpdateState({ status: 'downloading', progress: 0, message: '' })
  try {
    wyrmSetUpdateState(await window.wyrmDesktop.downloadUpdate())
  } catch (error) {
    wyrmSetUpdateState({ status: 'error', message: error.message || '更新下载失败' })
    toast(error.message || '更新下载失败')
  }
}

async function wyrmInstallUpdate() {
  if (wyrmUpdateState.portable || !window.wyrmDesktop?.installUpdate) return
  await window.wyrmDesktop.installUpdate()
}

function wyrmOpenUpdateRelease() {
  const url = wyrmUpdateState.url || data.update?.releasesUrl
  if (url) window.open(url, '_blank', 'noopener,noreferrer')
}

if (window.wyrmDesktop?.onUpdateEvent) {
  window.wyrmDesktop.onUpdateEvent((event) => {
    if (event?.status) wyrmSetUpdateState(event)
  })
}

window.WyrmUpdate = {
  check: wyrmCheckForUpdates,
  download: wyrmDownloadUpdate,
  install: wyrmInstallUpdate,
  openRelease: wyrmOpenUpdateRelease,
}
