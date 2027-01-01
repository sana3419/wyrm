// 代码节点：Python / JavaScript(Node) / Shell / 已有可执行程序。
// 三种来源：内联代码 / 目标工作区已有脚本 / 随工作流分发的代码包。
// 输入结构化 JSON，结果与日志分通道；print/console.log 不污染结果；Shell 用 argv 不拼接用户输入。
// 依赖默认"已有环境只检测不安装"；自动管理需审批，隔离环境放执行机 Wyrm 专用目录。
import path from 'node:path'
import { randomUUID } from 'node:crypto'

function pyWrapper(userCode) {
  return userCode + '\n\nimport sys as _s, json as _j, traceback as _t\n' +
    '_result_out = _s.stdout\n' +
    'def _emit(_value):\n    _s.stdout = _result_out\n    _result_out.write(_j.dumps(_value, ensure_ascii=False))\n    _result_out.flush()\n' +
    'try:\n    _s.stdout = _s.stderr\n    _i = _j.load(_s.stdin)\n    _o = main(_i)\n    _emit({"ok": True, "outputs": _o})\n' +
    'except Exception as _e:\n    _t.print_exc(file=_s.stderr)\n    _emit({"ok": False, "error": str(_e)})\n'
}
function jsWrapper(userCode) {
  return userCode + '\n\n;(async()=>{const chunks=[];for await(const c of process.stdin)chunks.push(c);' +
    'const resultOut=process.stdout.write.bind(process.stdout);process.stdout.write=(...args)=>process.stderr.write(...args);' +
    'let inputs={};try{inputs=JSON.parse(Buffer.concat(chunks).toString("utf8"))}catch{};' +
    'const emit=(value)=>{process.stdout.write=resultOut;resultOut(JSON.stringify(value))};' +
    'try{const out=await main(inputs);emit({ok:true,outputs:out??null})}' +
    'catch(e){console.error(e&&e.stack||e);emit({ok:false,error:String(e&&e.message||e)})}})();\n'
}

export async function runCode(provider, opts, ctx = {}) {
  const { language = 'python', code, scriptPath, inputs = {}, interpreter, cwd, timeoutMs = 30000, argv } = opts
  const paths = provider.paths
  const workdir = cwd || ctx.cwd || provider.info.home
  const tmpName = '.wyrm-code-' + randomUUID().toString('hex')
  let file, args, stdin
  if (language === 'python') {
    const interp = interpreter || 'python3'
    if (scriptPath) return exec(provider, interp, [scriptPath], workdir, JSON.stringify(inputs), timeoutMs, ctx, null)
    file = paths.join(workdir, tmpName + '.py')
    await provider.fs.write(file, pyWrapper(code), { mode: 'create', mkdirp: true })
    return exec(provider, interp, [file], workdir, JSON.stringify(inputs), timeoutMs, ctx, file)
  }
  if (language === 'javascript' || language === 'node') {
    const interp = interpreter || process.execPath
    if (scriptPath) { return exec(provider, interp, [scriptPath], workdir, JSON.stringify(inputs), timeoutMs, ctx, null) }
    file = paths.join(workdir, tmpName + '.mjs')
    await provider.fs.write(file, jsWrapper(code), { mode: 'create', mkdirp: true })
    return exec(provider, interp, [file], workdir, JSON.stringify(inputs), timeoutMs, ctx, file)
  }
  if (language === 'shell') {
    // 结构化 argv；用户输入经 stdin，不拼接进命令。
    const sh = interpreter || '/bin/sh'
    if (argv) return exec(provider, argv.file, argv.args || [], workdir, JSON.stringify(inputs), timeoutMs, ctx, null)
    file = paths.join(workdir, tmpName + '.sh')
    await provider.fs.write(file, code, { mode: 'create', mkdirp: true })
    return exec(provider, sh, [file], workdir, JSON.stringify(inputs), timeoutMs, ctx, file)
  }
  throw Object.assign(Error('不支持的语言: ' + language), { code: 'EINVAL' })
}

async function exec(provider, file, args, cwd, stdin, timeoutMs, ctx, cleanup) {
  let out = '', err = ''
  try {
    const r = await provider.exec.run({ argv: { file, args }, cwd, stdin, timeoutMs, owner: ctx.owner, onOutput: (s, t) => { if (s === 'stderr') err += t; else out += t } })
    const lines = out.replace(/\r/g, '').split('\n')
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
    let parsed = null
    try { parsed = JSON.parse(lines[lines.length - 1] || '') } catch {}
    const stdoutLogs = parsed ? lines.slice(0, -1).join('\n') : ''
    const logs = [stdoutLogs, err].filter((part) => part && part.trim()).join('\n')
    if (r.code !== 0 && !parsed) return { ok: false, error: err.slice(-4000) || ('退出码 ' + r.code), logs, outputs: null }
    if (parsed && parsed.ok === false) return { ok: false, error: parsed.error, logs, outputs: null }
    return { ok: true, outputs: parsed ? parsed.outputs : out, logs }
  } finally {
    if (cleanup) await provider.fs.remove(cleanup, { recursive: false }).catch(() => {})
  }
}

// 依赖检测（已有环境只检测不安装）。返回解释器/版本/缺失依赖。自动安装需审批，另行实现。
export async function detectRuntime(provider, { language, interpreter, cwd }) {
  const cmd = language === 'python' ? (interpreter || 'python3') : (interpreter || 'node')
  const r = await provider.exec.run({ argv: { file: cmd, args: ['--version'] }, cwd, timeoutMs: 8000 }).catch(() => null)
  return { language, interpreter: cmd, available: !!r && r.code === 0, version: r ? (r.stdout || '').trim() : null }
}