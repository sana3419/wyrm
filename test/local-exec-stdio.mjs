// 本地 exec.spawn 完成语义回归：以 stdio 排空（close）为完成条件；快速退出双流不丢输出；
// 超时/取消保留；后代持管道有界失败（不把空输出当成功）；结算只发生一次。
// 无固定端口、隔离临时目录、仅本地进程，不依赖/不重建 dist。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { LocalProvider } from '../packages/coding-agent/src/core/env/local-provider.mjs'
import { gitChanges } from '../packages/coding-agent/src/core/workbench/git-changes.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-local-exec-'))
const provider = new LocalProvider()
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
let pass = 0, fail = 0
async function run(name, fn) {
  try { await fn(); pass++; console.log('  ✓', name) }
  catch (e) { fail++; console.log('  ✗', name, e.stack || e.message) }
}
const ok = (cond, msg) => assert.ok(cond, msg)

// 同步写满两条管道后立刻退出：子进程先于父进程读完就 exit，只有等 close 才能拿全。
const BIG = 300000
const fastDual = `
const fs = require('node:fs')
const big = 'x'.repeat(${BIG})
fs.writeSync(1, big)
fs.writeSync(2, 'y'.repeat(${BIG}))
process.exit(0)
`
const runCmd = async (options) => {
  let stdout = '', stderr = ''
  const result = await provider.exec.run({
    argv: { file: process.execPath, args: ['-e', options.code] },
    cwd: tmp, timeoutMs: options.timeoutMs, signal: options.signal,
    onOutput: (stream, text) => { if (stream === 'stderr') stderr += text; else stdout += text },
  })
  return { result, stdout, stderr }
}

try {
  await run('快速退出双流（run）：stdout/stderr 均完整，10 次一致', async () => {
    for (let i = 0; i < 10; i++) {
      const { result, stdout, stderr } = await runCmd({ code: fastDual })
      ok(result.code === 0, `第 ${i} 次 code=${result.code}`)
      ok(stdout.length === BIG, `第 ${i} 次 stdout 长度 ${stdout.length} != ${BIG}`)
      ok(stderr.length === BIG, `第 ${i} 次 stderr 长度 ${stderr.length} != ${BIG}`)
      ok(!result.stdioDrainTimeout && !result.error, `第 ${i} 次不应为排空失败: ${result.error}`)
    }
  })

  await run('快速退出双流（spawn）：onExit 恰好一次且输出完整', async () => {
    let stdout = '', stderr = '', exits = 0, last = null
    await new Promise((resolve) => {
      provider.exec.spawn({
        argv: { file: process.execPath, args: ['-e', fastDual] }, cwd: tmp,
        onOutput: (stream, text) => { if (stream === 'stderr') stderr += text; else stdout += text },
        onExit: (info) => { exits++; last = info; resolve() },
      })
    })
    await delay(250)
    ok(exits === 1, 'onExit 应只调用一次，实际 ' + exits)
    ok(last.code === 0 && last.error === undefined, JSON.stringify(last))
    ok(stdout.length === BIG && stderr.length === BIG, `stdout=${stdout.length} stderr=${stderr.length}`)
  })

  await run('超时：到点终止，返回 timeout 且非成功', async () => {
    const start = Date.now()
    const { result } = await runCmd({ code: 'setInterval(() => {}, 1000)', timeoutMs: 150 })
    const elapsed = Date.now() - start
    ok(result.timeout === true, '应标记 timeout: ' + JSON.stringify(result))
    ok(result.code !== 0, '超时不得为成功码: ' + result.code)
    ok(elapsed < 2000, '超时应在 2s 内结束，实际 ' + elapsed)
  })

  await run('取消：run 以 ECANCELLED 拒绝；spawn 进程组被杀且 onExit 一次', async () => {
    const ctrl = new AbortController()
    const start = Date.now()
    const pending = provider.exec.run({ argv: { file: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }, cwd: tmp, signal: ctrl.signal })
    setTimeout(() => ctrl.abort(), 120)
    const err = await pending.then(() => null, (e) => e)
    ok(err?.code === 'ECANCELLED', '应以 ECANCELLED 拒绝: ' + err?.code)
    ok(Date.now() - start < 1500, '取消应快速返回')

    let exits = 0, exitInfo = null
    const handle = provider.exec.spawn({ argv: { file: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }, cwd: tmp, onExit: (i) => { exits++; exitInfo = i } })
    const pid = handle.pid
    await delay(80)
    ok(alive(pid), '子进程应已启动')
    handle.kill()
    for (let i = 0; i < 40 && alive(pid); i++) await delay(25)
    ok(!alive(pid), '取消后子进程应被终止')
    for (let i = 0; i < 40 && exits === 0; i++) await delay(25)
    await delay(200)
    ok(exits === 1 && exitInfo.code !== 0, `onExit 应一次且非零: exits=${exits} info=${JSON.stringify(exitInfo)}`)
  })

  await run('后代持管道：有界失败（不挂起、不当成功空输出），并清理后代', async () => {
    const pidFile = path.join(tmp, 'descendant.pid')
    const script = `sleep 30 & echo $! > ${JSON.stringify(pidFile)}; echo done`
    let stdout = '', stderr = ''
    const start = Date.now()
    const result = await provider.exec.run({
      argv: { file: 'sh', args: ['-c', script] }, cwd: tmp,
      onOutput: (stream, text) => { if (stream === 'stderr') stderr += text; else stdout += text },
    })
    const elapsed = Date.now() - start
    ok(elapsed < 2600, '应在排空超时后快速返回，实际 ' + elapsed + 'ms')
    ok(result.stdioDrainTimeout === true && result.error, '应显式标记排空超时: ' + JSON.stringify(result))
    ok(result.code !== 0, '排空超时不得是成功码: ' + result.code)
    ok(stdout.includes('done'), '已送达的输出仍应保留: ' + JSON.stringify(stdout))
    ok(stderr.includes('排空超时'), 'stderr 应有明确超时说明: ' + JSON.stringify(stderr))
    const descPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
    for (let i = 0; i < 40 && alive(descPid); i++) await delay(25)
    ok(!alive(descPid), '排空超时应终止持有管道的后代进程 ' + descPid)
    ok(provider.exec.list().length === 0, 'exec 列表应清空: ' + JSON.stringify(provider.exec.list()))
  })

  await run('真实 git 工作区并发 6 次 gitChanges(listOnly)：每次返回 3 条', async () => {
    const repo = fs.mkdtempSync(path.join(tmp, 'repo-'))
    const git = (args) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); ok(r.status === 0, 'git ' + args[0] + ': ' + r.stderr); return r.stdout }
    git(['init', '-q']); git(['config', 'user.email', 'e@example.test']); git(['config', 'user.name', 'E'])
    for (const n of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(repo, n), 'base\n')
    git(['add', '.']); git(['commit', '-qm', 'init'])
    for (const n of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(repo, n), 'changed\n')
    const session = { id: 's-git', cwd: repo, environmentId: 'local' }
    const results = await Promise.all(Array.from({ length: 6 }, () => gitChanges(session, { listOnly: true }, provider)))
    ok(results.every((r) => r.items.length === 3 && r.total === 3), '每次应 3 条: ' + JSON.stringify(results.map((r) => r.items.length)))
    ok(results[0].items.map((i) => i.path).sort().join(',') === 'a.txt,b.txt,c.txt', '路径应完整')
    fs.rmSync(repo, { recursive: true, force: true })
  })

  await run('启动失败：onExit 一次且带 error', async () => {
    let exits = 0, info = null
    provider.exec.spawn({ argv: { file: path.join(tmp, 'no-such-binary') }, cwd: tmp, onExit: (i) => { exits++; info = i } })
    for (let i = 0; i < 40 && exits === 0; i++) await delay(25)
    await delay(250)
    ok(exits === 1, 'onExit 应只调用一次，实际 ' + exits)
    ok(info.code === -1 && info.error, '失败应带 code -1 与 error: ' + JSON.stringify(info))
  })
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
