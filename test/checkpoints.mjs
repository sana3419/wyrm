// v1.0 第一波 · B：命名检查点（独立模块 + 复用 file-history 已验证恢复路径）。
// 语义：检查点 = 命名轮「完成时」的版本；恢复把命名后记录到的文件还原到命名时版本（不改对话、不倒退命名轮本身）；
// 磁盘外部修改一律阻止覆盖；无后续变更时无需恢复。
import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const fh = await import(ROOT + 'packages/coding-agent/src/core/tools/file-history.mjs')
const cps = await import(ROOT + 'packages/coding-agent/src/core/workbench/checkpoints.mjs')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cp-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cp-proj-'))
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, typeof x === 'string' ? x : JSON.stringify(x).slice(0, 500)) } }
const read = (rel) => fs.existsSync(path.join(proj, rel)) ? fs.readFileSync(path.join(proj, rel), 'utf8') : null
const uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const mkTurn = async (n, files) => {
  const msg = { id: uid(n), role: 'user', text: 'turn ' + n, turnId: 'turn-' + n, fileHistory: { cwd: proj, environmentId: 'local', files: [] } }
  await fh.withFileHistory(home, msg, async () => { for (const [rel, content] of Object.entries(files)) await fh.recordedWrite(path.join(proj, rel), content) }, undefined)
  msg.turnChanges = fh.finishTurnChanges(home, msg, [])
  return msg
}
const asst = (n) => ({ id: uid(n), role: 'assistant', text: 'ok' })
const resetProj = () => { fs.writeFileSync(path.join(proj, 'a.txt'), 'v0\n'); for (const f of ['b.txt', 'c.txt', 'd.txt']) fs.rmSync(path.join(proj, f), { force: true }) }
const expectErr = async (label, re, fn) => { let m = ''; try { await fn() } catch (e) { m = e.message } ok(label, re.test(m), m) }
try {
  console.log('— 创建语义：一轮完成后命名；对应轮次与覆盖范围 —')
  resetProj()
  const m1 = await mkTurn(1, { 'a.txt': 'v1\n' })
  await expectErr('未完成的轮次（尚无回复/仍进行中）不能保存检查点', /尚未完成/, () => cps.create(home, { id: 'sess-open', cwd: proj, environmentId: 'local', messages: [m1] }, { messageId: m1.id, name: '过早' }))
  const m2 = await mkTurn(2, { 'a.txt': 'v2\n', 'b.txt': 'new\n' })
  const s1 = { id: 'sess-cp-1', cwd: proj, environmentId: 'local', messages: [m1, asst(101), m2, asst(102)] }
  let err = ''
  try { cps.create(home, s1, { messageId: m1.id, name: '   ' }) } catch (e) { err = e.message }
  ok('空名称被拒绝', /请填写检查点名称/.test(err), err)
  await expectErr('名称超过 60 字符被拒绝', /最多 60/, () => cps.create(home, s1, { messageId: m1.id, name: 'x'.repeat(61) }))
  await expectErr('非用户消息不能作为检查点轮次', /轮次不存在/, () => cps.create(home, s1, { messageId: asst(101).id, name: '助手消息' }))
  const cp1 = cps.create(home, s1, { messageId: m1.id, name: '  第一轮后  ' })
  const cp2 = cps.create(home, s1, { messageId: m2.id, name: '第二轮后' })
  ok('创建检查点：名称 trim、对应轮次/归属字段', cp1.name === '第一轮后' && cp1.messageId === m1.id && cp1.messageIndex === 0 && cp1.turnKey === 'turn-1' && cp1.sessionId === 'sess-cp-1' && cp1.environmentId === 'local' && cp1.cwd === proj && cp1.id.startsWith('cp-'), cp1)
  ok('覆盖范围：命名轮之后记录到的文件为恢复候选（a.txt、b.txt），并说明仅覆盖有记录的 write/edit、不含任意 Git/shell 改动', cp1.coverage.fileCount === 2 && cp1.coverage.restoreCandidates === 2 && cp1.coverage.files.map((f) => f.path).sort().join(',') === 'a.txt,b.txt' && cp1.coverage.scopeNote.includes('不包含任意 Git 操作或 shell 命令') && cp1.coverage.scopeNote.includes('命名轮完成时的版本'), cp1.coverage)
  ok('cp2（最后一轮后）无恢复候选', cp2.coverage.restoreCandidates === 0 && cp2.coverage.checkpointFiles === 2, cp2.coverage)
  ok('存储位于用户数据区 home/checkpoints.json，不写项目目录', fs.existsSync(path.join(home, 'checkpoints.json')) && !fs.existsSync(path.join(proj, '.wyrm')) && !fs.readdirSync(proj).some((n) => n.startsWith('checkpoint')))
  ok('列表按会话隔离并保持创建顺序', cps.list(home, 'sess-cp-1').map((x) => x.id).join(',') === cp1.id + ',' + cp2.id && cps.list(home, 'other').length === 0)
  const renamed = cps.rename(home, 'sess-cp-1', cp2.id, '第二轮后（改名）')
  ok('重命名生效并持久化', renamed.name === '第二轮后（改名）' && JSON.parse(fs.readFileSync(path.join(home, 'checkpoints.json'), 'utf8')).sessions['sess-cp-1'].length === 2)

  console.log('— 无后续变更：不倒退命名轮次 —')
  const p2 = await cps.preview(home, s1, cp2.id, undefined)
  ok('cp2 无后续变更：无需恢复、无冲突、不倒退（a=v2、b=new 不变）', p2.ok && p2.canRestore === false && p2.files.length === 0 && p2.conflicts.length === 0 && p2.reason.includes('没有记录到文件变更') && read('a.txt') === 'v2\n' && read('b.txt') === 'new\n', p2)
  await expectErr('无后续变更时确认恢复被拒绝且文件不变', /无需恢复/, () => cps.restore(home, s1, cp2.id, { token: p2.token }, undefined))
  ok('拒绝后文件仍为命名时版本（未倒退）', read('a.txt') === 'v2\n' && read('b.txt') === 'new\n')

  console.log('— 命名后再次修改再恢复：回到命名时的版本（不是命名轮开始前）；同文件多轮 —')
  // 命名后继续两轮修改（同文件 a.txt 经第 2、3 轮连续修改 + 新增 b/c），再从命名点恢复
  const m3 = await mkTurn(3, { 'a.txt': 'v3\n', 'c.txt': 'c-new\n' })
  s1.messages.push(m3, asst(103))
  ok('前置：命名后同文件多轮修改（a.txt v2→v3、新增 c.txt，b.txt 仍在）', read('a.txt') === 'v3\n' && read('b.txt') === 'new\n' && read('c.txt') === 'c-new\n')
  const p1 = await cps.preview(home, s1, cp1.id, undefined)
  ok('预览 cp1（命名在第一轮完成时）：a.txt 回到 v1（不是 v0）、b.txt 与 c.txt 删除，无冲突', p1.ok && p1.canRestore && p1.token && p1.files.length === 3 && p1.files.find((f) => f.path === 'a.txt')?.action === 'replace' && p1.files.find((f) => f.path === 'b.txt')?.action === 'delete' && p1.files.find((f) => f.path === 'c.txt')?.action === 'delete' && p1.conflicts.length === 0, p1)
  ok('预览只读：文件与对话未变', read('a.txt') === 'v3\n' && read('b.txt') === 'new\n' && s1.messages.length === 6)
  const msgsBefore = JSON.stringify(s1.messages)
  let committed = 0
  const r1 = await cps.restore(home, s1, cp1.id, { token: p1.token }, undefined, () => { committed++ })
  ok('确认恢复 cp1：a.txt=v1、b.txt/c.txt 删除（回到命名时版本，不改对话）', r1.restored === 3 && read('a.txt') === 'v1\n' && read('b.txt') === null && read('c.txt') === null && JSON.stringify(s1.messages) === msgsBefore && committed === 1, { r1, a: read('a.txt'), b: read('b.txt'), c: read('c.txt') })
  const p1b = await cps.preview(home, s1, cp1.id, undefined)
  ok('恢复后二次预览：已无需要恢复的文件（canRestore=false，明确原因）', p1b.ok && p1b.files.length === 0 && p1b.canRestore === false && p1b.reason.includes('没有记录到文件变更'), p1b)
  await expectErr('恢复后二次确认被拒绝', /无需恢复/, () => cps.restore(home, s1, cp1.id, { token: p1b.token }, undefined))
  // 恢复更早检查点后，磁盘已不是 cp2 命名时版本（a=v2）：cp2 预览必须如实冲突/阻止，不误还原
  const p2b = await cps.preview(home, s1, cp2.id, undefined)
  ok('已恢复更早检查点后：cp2（命名时 a=v2）预览检测到当前文件不符并阻止，不误还原', p2b.ok && p2b.canRestore === false && p2b.conflicts.includes('a.txt') && p2b.reason.includes('已阻止覆盖'), p2b)
  await expectErr('该状态下恢复 cp2 被拒绝且文件不变', /已阻止覆盖/, () => cps.restore(home, s1, cp2.id, { token: p2b.token }, undefined))
  ok('拒绝后 a.txt 仍为 v1、b.txt 仍不存在', read('a.txt') === 'v1\n' && read('b.txt') === null)

  console.log('— 磁盘外部变化必须阻止覆盖（不弱化冲突判断，无 overwrite 绕过）—')
  resetProj()
  const t1 = await mkTurn(21, { 'a.txt': 'v1\n' })
  const s2 = { id: 'sess-cp-2', cwd: proj, environmentId: 'local', messages: [t1, asst(201)] }
  const kOnly = cps.create(home, s2, { messageId: t1.id, name: '仅命名轮文件' })
  fs.writeFileSync(path.join(proj, 'a.txt'), 'external-after-checkpoint\n')
  const pkOnly = await cps.preview(home, s2, kOnly.id, undefined)
  ok('命名轮记录的文件在命名后被外部修改：预览标记冲突并禁止恢复（不能假装回到命名时版本）', pkOnly.ok && pkOnly.canRestore === false && pkOnly.conflicts.includes('a.txt') && pkOnly.files.find((f) => f.path === 'a.txt')?.action === 'blocked' && pkOnly.reason.includes('已阻止覆盖'), pkOnly)
  await expectErr('该状态下确认恢复被拒绝，文件保持外部内容', /已阻止覆盖/, () => cps.restore(home, s2, kOnly.id, { token: pkOnly.token, overwrite: true }, undefined))
  ok('外部内容未被覆盖', read('a.txt') === 'external-after-checkpoint\n')
  fs.writeFileSync(path.join(proj, 'a.txt'), 'v1\n')
  const pkOk = await cps.preview(home, s2, kOnly.id, undefined)
  ok('外部修改恢复为命名时内容后：无需恢复（不倒退）', pkOk.ok && pkOk.canRestore === false && pkOk.conflicts.length === 0 && pkOk.files.length === 0, pkOk)

  resetProj()
  const u1 = await mkTurn(31, { 'a.txt': 'v1\n' })
  const u2 = await mkTurn(32, { 'a.txt': 'v2\n', 'b.txt': 'new\n' })
  const s3 = { id: 'sess-cp-3', cwd: proj, environmentId: 'local', messages: [u1, asst(301), u2, asst(302)] }
  const k3 = cps.create(home, s3, { messageId: u1.id, name: '外部冲突测试' })
  const pk = await cps.preview(home, s3, k3.id, undefined)
  ok('外部变化前：可恢复（a.txt 将回 v1、b.txt 删除）', pk.ok && pk.canRestore && read('a.txt') === 'v2\n', pk)
  fs.writeFileSync(path.join(proj, 'a.txt'), 'external-edit\n')
  fs.writeFileSync(path.join(proj, 'c.txt'), 'untracked\n')
  await expectErr('旧预览后磁盘文件变化：即使带 overwrite:true 也阻止覆盖，文件保持外部内容', /已阻止覆盖/, () => cps.restore(home, s3, k3.id, { token: pk.token, overwrite: true }, undefined))
  ok('旧预览失效：外部修改未被覆盖，未记录文件 c.txt 未被触碰', read('a.txt') === 'external-edit\n' && read('c.txt') === 'untracked\n' && read('b.txt') === 'new\n')
  const pk2 = await cps.preview(home, s3, k3.id, undefined)
  ok('重新预览标记冲突并禁止确认（canRestore=false）', pk2.ok && pk2.canRestore === false && pk2.conflicts.includes('a.txt') && pk2.files.find((f) => f.path === 'a.txt')?.conflict === true && pk2.reason.includes('外部修改'), pk2)
  await expectErr('冲突状态下确认恢复被拒绝且不改动任何文件', /已阻止覆盖/, () => cps.restore(home, s3, k3.id, { token: pk2.token }, undefined))
  ok('覆盖范围不含未记录的外部/shell 改动（c.txt 不在列表）', !k3.coverage.files.some((f) => f.path === 'c.txt') && k3.coverage.scopeNote.includes('不包含任意 Git 操作或 shell 命令'))
  fs.writeFileSync(path.join(proj, 'a.txt'), 'v2\n')
  const pk3 = await cps.preview(home, s3, k3.id, undefined)
  ok('外部修改恢复一致后重新预览可恢复', pk3.ok && pk3.canRestore === true && pk3.conflicts.length === 0, pk3)
  await expectErr('预览令牌不符时拒绝（请重新预览）且不写文件', /请重新预览/, () => cps.restore(home, s3, k3.id, { token: 'stale-token' }, undefined))
  ok('令牌不符后文件未变', read('a.txt') === 'v2\n')
  await expectErr('缺少预览令牌时拒绝', /缺少恢复预览令牌/, () => cps.restore(home, s3, k3.id, {}, undefined))

  console.log('— 重启后还原（新模块实例读取同一用户数据区）—')
  const cps2 = await import(ROOT + 'packages/coding-agent/src/core/workbench/checkpoints.mjs?restart=' + Date.now())
  const pRestart = await cps2.preview(home, s3, k3.id, undefined)
  ok('重启后（重新加载模块）检查点仍可预览', pRestart.ok && pRestart.canRestore === true && pRestart.token, pRestart)
  await cps2.restore(home, s3, k3.id, { token: pRestart.token }, undefined, () => {})
  ok('重启后确认恢复：a.txt=v1、b.txt 删除', read('a.txt') === 'v1\n' && read('b.txt') === null)

  console.log('— 归属隔离 / 删除 / 上限 —')
  await expectErr('其他会话不能预览/恢复该检查点', /不属于当前会话/, () => cps.preview(home, { ...s3, id: 'sess-cp-1' }, k3.id, undefined))
  await expectErr('不同工作目录不能恢复', /其他工作目录/, () => cps.preview(home, { ...s3, cwd: '/tmp/other' }, k3.id, undefined))
  await expectErr('不同运行环境不能恢复（不回落本机）', /其他运行环境/, () => cps.preview(home, { ...s3, environmentId: 'env-remote' }, k3.id, undefined))
  await expectErr('检查点对应轮次已不存在（回退/分叉后）拒绝', /轮次已不存在/, () => cps.preview(home, { ...s3, messages: [asst(301)] }, k3.id, undefined))
  ok('跨环境/跨目录拒绝不会改动本机文件', read('a.txt') === 'v1\n')
  await expectErr('其他会话不能删除该检查点', /不存在/, () => cps.remove(home, 'sess-cp-1', k3.id))
  const rm = cps.remove(home, 'sess-cp-1', cp1.id)
  ok('删除检查点生效（仅当前会话条目）', rm.removed === true && cps.list(home, 'sess-cp-1').map((x) => x.id).join(',') === cp2.id && cps.list(home, 'sess-cp-3').length === 1)
  await expectErr('删除不存在的检查点报错', /不存在/, () => cps.remove(home, 'sess-cp-1', cp1.id))
  const s4 = { id: 'sess-cp-4', cwd: proj, environmentId: 'local', messages: [u1, asst(401)] }
  for (let i = 0; i < 100; i++) cps.create(home, s4, { messageId: u1.id, name: '点 ' + i })
  await expectErr('每会话最多 100 个检查点（超出明确拒绝）', /最多保存 100/, () => cps.create(home, s4, { messageId: u1.id, name: '第 101 个' }))
  ok('上限拒绝后已有 100 个仍在；存储无残留临时文件', cps.list(home, 'sess-cp-4').length === 100 && !fs.readdirSync(home).some((n) => n.startsWith('checkpoints.json.tmp')))
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
}
console.log('结果: ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
