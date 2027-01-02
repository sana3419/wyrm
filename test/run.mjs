// 统一测试入口：node test/run.mjs [name...]
// 隔离 WYRM_HOME/临时 Git 仓库/模拟标识；不消耗真实模型额度；不碰真实用户数据。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
const dir = import.meta.dirname
// browser-bin.mjs 是浏览器测试共用的辅助模块（非测试套件），不参与发现；其余 .mjs 均为可执行套件。
const all = fs.readdirSync(dir).filter(f => f.endsWith('.mjs') && !['run.mjs', 'hooks.mjs', 'mock-provider.mjs', 'browser-bin.mjs'].includes(f)).sort()
const pick = process.argv.slice(2)
const tests = pick.length ? all.filter(f => pick.some(p => f.includes(p))) : all
const unmatched = pick.filter(p => !p.trim() || !all.some(f => f.includes(p)))
if (unmatched.length || !tests.length) {
  console.error('未匹配测试套件：' + (unmatched.length ? JSON.stringify(unmatched) : '未发现可执行套件'))
  process.exit(1)
}
// 各套件使用固定端口（顺序执行）。先预检，避免误连到占用同一端口的开发/冒烟服务，
// 导致「测试服务提前退出」被误判为业务失败，或断言跑到外来实例上。
const TEST_PORTS = [
  4385, 4386, 4388, 4389, 4390, 4391, 4392, 4393, 4394, 4395, 4396, 4398, 4399,
  4640, 4641, 4740, 4741, 4840, 4841, 4850, 4851, 4854, 4855, 4950, 4952, 4955,
  5040, 5041, 5050, 5062, 5063, 5150, 5151,
]
const busyPorts = []
for (const port of TEST_PORTS) {
  await new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') busyPorts.push(port)
      resolve()
    })
    server.listen(port, '127.0.0.1', () => server.close(resolve))
  })
}
if (busyPorts.length) {
  console.error('测试端口被占用：' + busyPorts.join(', ') + '。请先停止开发/冒烟服务后重试。')
  process.exit(1)
}
let failed = 0
for (const t of tests) {
  console.log('\n===== ' + t + ' =====')
  const r = spawnSync(process.execPath, [path.join(dir, t)], { stdio: 'inherit', timeout: 240000 })
  if (r.status !== 0) { failed++; console.log('FAILED: ' + t) }
}
console.log(`\n${tests.length - failed}/${tests.length} suites passed`)
process.exit(failed ? 1 : 0)
