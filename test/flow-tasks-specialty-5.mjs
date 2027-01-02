import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { register } from 'node:module'

register('./hooks.mjs', import.meta.url)

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TASKS_URL = new URL('../packages/coding-agent/src/core/flow/tasks.mjs', import.meta.url).href
const MEDIA_URL = new URL('../packages/coding-agent/src/core/flow/media.mjs', import.meta.url).href

async function restoreChild() {
  const [, , , home, baseUrl] = process.argv
  const tasks = await import(TASKS_URL)
  const media = await import(MEDIA_URL)
  const cfg = { provider: 'restart', protocol: 'http-json', baseUrl, model: 'video-model', credentialRef: 'env:WYRM_MEDIA_TEST_KEY', timeoutMs: 1000, idempotent: true, paths: { submit: '/v1/video/generations', query: '/v1/video/generations' } }
  const task = await media.submitVideo(home, cfg, { prompt: 'restart-process' })
  if (task.status === 'completed') process.exit(0)
  const keepAlive = setInterval(() => {}, 1000)
  const scheduler = tasks.createTaskScheduler({
    home, intervalMs: 40,
    adapter: { query: (current) => media.queryVideoRemote(home, current) },
    onChange: (next) => {
      if (['completed', 'failed', 'cancelled', 'cancelled_local'].includes(next?.status)) {
        scheduler.stop(); clearInterval(keepAlive); process.exit(0)
      }
    },
  })
  scheduler.start()
  process.on('SIGTERM', () => { scheduler.stop(); clearInterval(keepAlive); process.exit(0) })
}

async function main() {
  const tasks = await import(TASKS_URL)
  const media = await import(MEDIA_URL)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-task-s5-'))
  process.env.WYRM_MEDIA_TEST_KEY = 'local-task-secret'
  let pass = 0
  const ok = (name, condition = true) => { assert.ok(condition, name); pass++; console.log('  ✓', name) }
  const posts = [], queries = [], downloads = [], cancels = [], statusAtPost = []
  const behavior = new Map()
  let restartPhase = 1
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    let body = {}
    try { body = raw ? JSON.parse(raw) : {} } catch {}
    const send = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    if (req.url === '/v1/video/generations' && req.method === 'POST') {
      posts.push({ body, key: req.headers['idempotency-key'], auth: req.headers.authorization })
      try { statusAtPost.push(JSON.parse(fs.readFileSync(path.join(home, 'tasks.json'), 'utf8')).filter((task) => task.status === 'submitting').length) } catch { statusAtPost.push(-1) }
      const mode = behavior.get(body.prompt)?.post || 'ok'
      if (mode === 'timeout') { setTimeout(() => res.destroy(), 150); return }
      if (mode === 'bad') { send(400, { error: 'rejected' }); return }
      send(200, { id: 'remote-' + posts.length })
      return
    }
    const match = /^\/v1\/video\/generations\/([^/]+)$/.exec(req.url)
    if (match && req.method === 'GET') {
      const id = decodeURIComponent(match[1])
      const number = Number(id.replace('remote-', ''))
      const prompt = posts[number - 1]?.body?.prompt
      queries.push({ id, prompt })
      if (prompt === 'restart-process') {
        if (restartPhase === 1) { send(200, { status: 'running' }); return }
      } else {
        const rule = behavior.get(prompt) || {}
        const count = queries.filter((item) => item.id === id).length
        const statuses = rule.statuses || ['completed']
        const status = statuses[Math.min(count - 1, statuses.length - 1)]
        const result = { status }
        if (Object.hasOwn(rule, 'cost')) result.cost = rule.cost
        if (status === 'completed') result.video_url = baseUrl + '/video.mp4'
        send(200, result)
        return
      }
      send(200, { status: 'completed', cost: 0, video_url: baseUrl + '/video.mp4' })
      return
    }
    const cancelMatch = /^\/v1\/video\/generations\/([^/]+)\/cancel$/.exec(req.url)
    if (cancelMatch && req.method === 'POST') {
      const id = decodeURIComponent(cancelMatch[1])
      const prompt = posts[Number(id.replace('remote-', '')) - 1]?.body?.prompt
      cancels.push({ id, prompt })
      const mode = behavior.get(prompt)?.cancel || 'ok'
      if (mode === 'timeout') { setTimeout(() => res.destroy(), 150); return }
      if (mode === 'unconfirmed') { send(200, { status: 'running' }); return }
      send(200, { status: 'cancelled', cancelled: true })
      return
    }
    if (req.url === '/video.mp4') {
      downloads.push(req.url)
      res.writeHead(200, { 'content-type': 'video/mp4' }); res.end(Buffer.from('TASKMP4')); return
    }
    send(404, { error: 'not found' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  const cfgFor = (timeoutMs = 500) => ({ provider: 'local', protocol: 'http-json', baseUrl, model: 'video-model', credentialRef: 'env:WYRM_MEDIA_TEST_KEY', timeoutMs, idempotent: true, paths: { submit: '/v1/video/generations', query: '/v1/video/generations' } })
  const submit = (prompt, timeoutMs) => media.submitVideo(home, cfgFor(timeoutMs), { prompt })

  try {
    console.log('— 专项 5 异步任务聚焦测试 —')
    const key = tasks.idempotencyKey('p', 'm', { b: 2, a: 1 })
    ok('完整幂等键且对象键顺序无关', key.length === 64 && key === tasks.idempotencyKey('p', 'm', { a: 1, b: 2 }))
    ok('端点身份进入幂等键', key !== tasks.idempotencyKey({ id: 'p', baseUrl: baseUrl }, 'm', { a: 1, b: 2 }))

    behavior.set('concurrent', { statuses: ['completed'], cost: 0 })
    const beforeConcurrent = posts.length
    const concurrent = await Promise.all(Array.from({ length: 6 }, () => submit('concurrent')))
    ok('同键并发仅一次 POST', posts.length === beforeConcurrent + 1)
    ok('并发占号发生在 POST 前', statusAtPost.at(-1) === 1 && concurrent.every((task) => task.id === concurrent[0].id))
    ok('复用任务跳过远端 POST', concurrent.slice(1).every((task) => task.reused === true))
    ok('支持时发送完整 Idempotency-Key', posts.at(-1).key.length === 64 && posts.at(-1).key === concurrent[0].key)
    const afterConcurrent = posts.length
    const serial = await submit('concurrent')
    ok('同键串行终态仍复用', serial.reused === true && posts.length === afterConcurrent)

    const polled = await media.pollVideoTask(home, serial)
    ok('轮询完成且费用 0 为明确最终值', polled.status === 'completed' && polled.cost === 0 && polled.costFinal === true && polled.costStatus === 'final')
    const downloadCount = downloads.length
    await media.pollVideoTask(home, serial)
    await media.pollVideoTask(home, serial)
    ok('产物只下载一次且终态不重复查询', downloads.length === downloadCount)

    behavior.set('timeout', { post: 'timeout' })
    await assert.rejects(submit('timeout', 40), (error) => error.task?.status === 'unknown')
    await new Promise((resolve) => setTimeout(resolve, 60))
    ok('提交超时落盘 unknown', tasks.listTasks(home).find((task) => task.params.prompt === 'timeout')?.status === 'unknown')
    const timeoutPosts = posts.filter((item) => item.body.prompt === 'timeout').length
    const reusedUnknown = await submit('timeout', 40)
    ok('不明任务禁止自动重提', reusedUnknown.reused === true && reusedUnknown.status === 'unknown' && posts.filter((item) => item.body.prompt === 'timeout').length === timeoutPosts && timeoutPosts === 1)
    const retryScheduler = tasks.createTaskScheduler({ home, adapter: { query: async () => ({ status: 'running' }) } })
    retryScheduler.start()
    await retryScheduler.tick()
    retryScheduler.stop()
    ok('超时任务调度重试只对账不 POST', posts.filter((item) => item.body.prompt === 'timeout').length === timeoutPosts)

    behavior.set('poll', { statuses: ['running', 'completed'], cost: 0.02 })
    const polling = await submit('poll')
    const running = await media.pollVideoTask(home, polling)
    const finished = await media.pollVideoTask(home, polling)
    ok('轮询状态推进与最终费用', running.status === 'running' && finished.status === 'completed' && finished.cost === 0.02 && finished.costFinal)
    assert.throws(() => tasks.updateTask(home, finished.id, { status: 'running' }), (error) => error.code === 'TASK_ILLEGAL_TRANSITION')
    ok('终态保护与非法迁移拒绝', true)
    assert.throws(() => tasks.updateTask(home, finished.id, { status: 'failed' }), (error) => error.code === 'TASK_ILLEGAL_TRANSITION')
    ok('已完成不可改失败', true)

    behavior.set('no-cost', { statuses: ['completed'] })
    const noCost = await submit('no-cost')
    const noCostDone = await media.pollVideoTask(home, noCost)
    ok('缺失费用保持 null/unknown', noCostDone.cost === null && noCostDone.costKnown === false && noCostDone.costStatus === 'unknown')

    behavior.set('cancel-ok', { statuses: ['running'], cancel: 'ok' })
    const cancelOk = await submit('cancel-ok')
    const cancelled = await tasks.cancelTask(home, cancelOk.id, { adapter: { cancel: (task) => media.cancelVideoTask(home, task) } })
    ok('取消调用远端 adapter 且确认后 cancelled', cancelled.status === 'cancelled' && cancelled.remoteCancelled === true && cancels.some((item) => item.id === cancelOk.remoteId))
    assert.throws(() => tasks.updateTask(home, cancelled.id, { status: 'running' }), (error) => error.code === 'TASK_ILLEGAL_TRANSITION')
    ok('cancelled 终态保护', true)

    behavior.set('cancel-timeout', { statuses: ['running'], cancel: 'timeout' })
    const cancelTimeout = await submit('cancel-timeout', 80)
    const pendingCancel = await tasks.cancelTask(home, cancelTimeout.id, { adapter: { cancel: (task) => media.cancelVideoTask(home, task) } })
    ok('取消超时保留 cancel_requested', pendingCancel.status === 'cancel_requested' && pendingCancel.remoteCancelled !== true)
    behavior.set('cancel-timeout', { statuses: ['running'], cancel: 'unconfirmed' })
    const unconfirmed = await tasks.cancelTask(home, cancelTimeout.id, { adapter: { cancel: (task) => media.cancelVideoTask(home, task) } })
    ok('远端未确认不误报 cancelled', unconfirmed.status === 'cancel_requested')

    const local = tasks.submitTask(home, { kind: 'video', provider: 'p', model: 'm', params: { local: true }, remoteId: 'local-remote' })
    tasks.updateTask(home, local.id, { status: 'running' })
    const localStopped = await tasks.cancelTask(home, local.id)
    ok('仅本地停止为 cancelled_local', localStopped.status === 'cancelled_local')

    let leaseQueries = 0
    const leased = tasks.submitTask(home, { kind: 'video', provider: 'p', model: 'm', params: { leased: true }, remoteId: 'lease-remote' })
    tasks.updateTask(home, leased.id, { status: 'running' })
    await Promise.all([0, 1].map(() => tasks.pollTask(home, leased.id, { query: async () => { leaseQueries++; await new Promise((resolve) => setTimeout(resolve, 30)); return { status: 'running' } } }, { force: true })))
    ok('租约阻止并发重复轮询', leaseQueries === 1)
    let failedPolls = 0
    await tasks.pollTask(home, leased.id, { query: async () => { failedPolls++; throw new Error('offline') } }, { force: true, random: () => 0.9 })
    const backedOff = tasks.getTask(home, leased.id)
    ok('轮询失败指数退避加抖动', backedOff.pollFailures === 1 && backedOff.nextPollAt > Date.now() && failedPolls === 1)

    const restartHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-task-restart-'))
    const childFile = fileURLToPath(import.meta.url)
    // 子进程 stderr 仅用于失败诊断（不改变断言）；stdio 忽略会丢失重启失败原因。
    let restartChildErr = ''
    const child = () => {
      const proc = spawn(process.execPath, [childFile, '--restore-child', restartHome, baseUrl], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] })
      proc.stderr.on('data', (chunk) => { restartChildErr += chunk })
      return proc
    }
    const waitFor = async (predicate, timeout = 5000) => {
      const start = Date.now()
      while (!predicate()) { if (Date.now() - start > timeout) throw new Error('waitFor timeout'); await new Promise((resolve) => setTimeout(resolve, 20)) }
    }
    const first = child()
    await waitFor(() => tasks.listTasks(restartHome).some((task) => task.status === 'running'))
    first.kill('SIGKILL')
    await new Promise((resolve) => first.on('exit', resolve))
    restartPhase = 2
    const second = child()
    const secondCode = await new Promise((resolve) => { second.on('exit', resolve); setTimeout(() => { second.kill('SIGKILL'); resolve(-1) }, 5000).unref() })
    const recovered = tasks.listTasks(restartHome)[0]
    const restartOk = secondCode === 0 && recovered.status === 'completed' && recovered.recoveryCount >= 1
    assert.ok(restartOk, `真实进程重启恢复并完成 (code=${secondCode}, status=${recovered?.status}, recoveryCount=${recovered?.recoveryCount}, stderr=${restartChildErr.slice(-300)})`)
    pass++; console.log('  ✓ 真实进程重启恢复并完成')
    const restartDownloads = downloads.length
    const third = child()
    const thirdCode = await new Promise((resolve) => { third.on('exit', resolve); setTimeout(() => { third.kill('SIGKILL'); resolve(-1) }, 3000).unref() })
    ok('再次重启不重复下载产物', thirdCode === 0 && downloads.length === restartDownloads)

    // —— 锁边界确定性用例（不依赖碰概率）：新鲜死锁可恢复、陈旧/EPERM 活锁受保护、损坏锁宽限、竞争恢复者互斥、旧持有者释放不误删新锁 ——
    const lockHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-task-lock-'))
    const lockFile = path.join(lockHome, 'tasks.json.lock')
    const oldTime = new Date(Date.now() - 60000)
    const waitFile = async (file, timeout = 5000) => { const start = Date.now(); while (!fs.existsSync(file)) { if (Date.now() - start > timeout) throw new Error('waitFile timeout ' + file); await new Promise((r) => setTimeout(r, 10)) } }
    fs.writeFileSync(lockFile, '999999-deadbeef', { mode: 0o600 }) // 新鲜（mtime=now）+ 已退出 pid
    const deadStart = Date.now()
    const recoveredDead = tasks.recoverTasks(lockHome)
    ok('新鲜死锁（持有进程已不存在）立即回收', recoveredDead === 0 && Date.now() - deadStart < 500 && !fs.existsSync(lockFile))
    // 存活进程（mtime 已超 10 秒）绝不被强拆
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    await new Promise((resolve) => holder.once('spawn', resolve))
    fs.writeFileSync(lockFile, String(holder.pid), { mode: 0o600 })
    fs.utimesSync(lockFile, oldTime, oldTime)
    let lockErr = null
    try { tasks.withLock(lockHome, () => {}) } catch (e) { lockErr = e }
    ok('存活 PID（mtime 超 10s）受保护不被强拆', lockErr?.code === 'ELOCKED' && fs.readFileSync(lockFile, 'utf8') === String(holder.pid))
    holder.kill('SIGKILL')
    await new Promise((resolve) => holder.once('exit', resolve))
    // EPERM：pid 1（他人进程，process.kill(1,0) 返回 EPERM）同样视为存活
    fs.writeFileSync(lockFile, '1', { mode: 0o600 })
    fs.utimesSync(lockFile, oldTime, oldTime)
    lockErr = null
    try { tasks.withLock(lockHome, () => {}) } catch (e) { lockErr = e }
    ok('EPERM 存活 PID（mtime 超 10s）受保护不被强拆', lockErr?.code === 'ELOCKED' && fs.existsSync(lockFile))
    // 空/损坏锁：超 1 秒宽限后回收；新鲜空锁不立即抢
    fs.writeFileSync(lockFile, 'not-a-pid', { mode: 0o600 })
    fs.utimesSync(lockFile, oldTime, oldTime)
    let ran = false
    tasks.withLock(lockHome, () => { ran = true })
    ok('空/损坏锁超宽限后回收', ran && !fs.existsSync(lockFile))
    fs.writeFileSync(lockFile, '', { mode: 0o600 })
    const emptyStart = Date.now()
    tasks.withLock(lockHome, () => { ran = true })
    const emptyMs = Date.now() - emptyStart
    ok('新鲜空锁按宽限回收（不误抢）', ran && emptyMs >= 700 && emptyMs < 3000 && !fs.existsSync(lockFile))
    // 两个竞争恢复者：同时遇到死锁，只能一个持有临界区，最终都成功且互斥
    fs.writeFileSync(lockFile, '999999-cafebabe', { mode: 0o600 })
    const orderLog = path.join(lockHome, 'order.log')
    const lockerSrc = "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); import fs from 'node:fs'; const tasks = await import('./packages/coding-agent/src/core/flow/tasks.mjs'); const [home, log] = process.argv.slice(1); tasks.withLock(home, () => { fs.appendFileSync(log, 'start\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60); fs.appendFileSync(log, 'end\\n') })"
    const racers = [0, 1].map(() => spawn(process.execPath, ['--input-type=module', '-e', lockerSrc, lockHome, orderLog], { cwd: ROOT, stdio: 'ignore' }))
    const racerCodes = await Promise.all(racers.map((proc) => new Promise((resolve) => { const timer = setTimeout(() => { proc.kill('SIGKILL'); resolve(-1) }, 8000); proc.on('exit', (code) => { clearTimeout(timer); resolve(code) }) })))
    const order = fs.existsSync(orderLog) ? fs.readFileSync(orderLog, 'utf8').trim().split('\n') : []
    ok('两个竞争恢复者互斥且都成功', racerCodes.every((c) => c === 0) && order.join(',') === 'start,end,start,end' && !fs.existsSync(lockFile))
    // 旧持有者释放不误删新锁：A 持锁（令牌 A）期间锁被回收并由主进程重新获取（令牌 M）；
    // A 结束时只删自己的令牌，不得删掉 M 的锁。
    const readyFile = path.join(lockHome, 'holder.ready')
    const holderSrc = "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); import fs from 'node:fs'; const tasks = await import('./packages/coding-agent/src/core/flow/tasks.mjs'); const [home, ready] = process.argv.slice(1); tasks.withLock(home, () => { fs.writeFileSync(ready, '1'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200) })"
    const slowHolder = spawn(process.execPath, ['--input-type=module', '-e', holderSrc, lockHome, readyFile], { cwd: ROOT, stdio: 'ignore' })
    await waitFile(readyFile)
    // 事件循环在临界区内被同步阻塞，不能用 exit 事件判定子进程结束；用 pid 存活探测。
    const holderAlive = () => { try { process.kill(slowHolder.pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
    fs.writeFileSync(lockFile, '999999-00000000', { mode: 0o600 }) // 模拟旧锁被回收（新持有者尚未写入）
    let tokenDuring = null
    tasks.withLock(lockHome, () => {
      const deadline = Date.now() + 4000
      while (holderAlive() && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
      tokenDuring = fs.existsSync(lockFile) ? fs.readFileSync(lockFile, 'utf8').trim() : null
    })
    const afterHolderExit = fs.existsSync(lockFile) ? fs.readFileSync(lockFile, 'utf8').trim() : null
    const slowHolderCode = await new Promise((resolve) => (slowHolder.exitCode !== null ? resolve(slowHolder.exitCode) : slowHolder.once('exit', resolve)))
    ok('旧持有者释放不误删新锁', slowHolderCode === 0 && tokenDuring && tokenDuring.startsWith(process.pid + '-') && tokenDuring !== '999999-00000000' && afterHolderExit === null)

    const httpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-task-http-'))
    process.env.WYRM_HOME = httpHome
    process.env.WYRM_DEMO = '0'
    process.env.PORT = '4385'
    const { actionSchema } = await import(new URL('../packages/coding-agent/src/core/workbench/management.mjs', import.meta.url).href)
    ok('management 任务动作 schema 接线', !!actionSchema('task_reconcile') && !!actionSchema('task_cancel') && !actionSchema('task_cancel').properties.remoteCancelled)
    await import(new URL('../packages/coding-agent/src/core/workbench/http.mjs', import.meta.url).href)
    const api = async (action, params = {}) => {
      const response = await fetch('http://127.0.0.1:4385/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
      const json = await response.json()
      if (!response.ok) throw Object.assign(Error(json.payload?.error || json.error), { code: json.payload?.code })
      return json.payload
    }
    let ready = false
    for (let i = 0; i < 100; i++) { try { await api('settings_get'); ready = true; break } catch { await new Promise((resolve) => setTimeout(resolve, 50)) } }
    ok('HTTP 4385 隔离服务启动', ready)
    const httpTask = await api('media_video', { prompt: 'http-poll', config: cfgFor() })
    ok('HTTP 视频提交返回持久化任务', httpTask.status === 'running' && !!httpTask.key)
    const httpDone = await api('task_reconcile', { id: httpTask.id })
    ok('HTTP task_reconcile 接线', httpDone.status === 'completed')
    const httpCancelTask = await api('media_video', { prompt: 'http-cancel', config: cfgFor() })
    const httpCancelled = await api('task_cancel', { id: httpCancelTask.id })
    ok('HTTP task_cancel 调用远端确认', httpCancelled.status === 'cancelled')
    console.log('\n结果: ' + pass + ' 通过 / 0 失败')
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    for (const dir of [home, ...fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('wyrm-task-restart-') || name.startsWith('wyrm-task-http-') || name.startsWith('wyrm-task-lock-')).map((name) => path.join(os.tmpdir(), name))]) fs.rmSync(dir, { recursive: true, force: true })
  }
  process.exit(0)
}

if (process.argv[2] === '--restore-child') await restoreChild()
else await main()
