// 代码节点：Python / JavaScript(Node) / Shell / 已有可执行程序。
// 三种来源：内联代码 / 目标工作区已有脚本 / 随工作流分发的代码包。
// 输入结构化 JSON，结果与日志分通道；print/console.log 不污染结果；Shell 用 argv 不拼接用户输入。
// 依赖默认"已有环境只检测不安装"；解释器/cwd/scriptPath 均 realpath+within 校验。
import { randomUUID } from 'node:crypto'
import { envError } from '../env/provider.mjs'
import { executionEnv, resolveExecutable, validateExecutionPaths } from '../env/runtime.mjs'
export { detectRuntime } from '../env/runtime.mjs'

function pyWrapper(userCode) {
  return userCode + '\n\nimport sys as _s, json as _j, traceback as _t\n' +
    '_result_out = _s.stdout\n' +
    'def _emit(_value):\n    _s.stdout = _result_out\n    _result_out.write(_j.dumps(_value, ensure_ascii=False))\n    _result_out.flush()\n' +
    'try:\n    _s.stdout = _s.stderr\n    _i = _j.load(_s.stdin)\n    _o = main(_i)\n    _emit({"ok": True, "outputs": _o})\n' +
    'except Exception as _e:\n    _t.print_exc(file=_s.stderr)\n    _emit({"ok": False, "error": str(_e)})\n'
}
function jsWrapper(userCode) {
  return `${userCode}

;(async () => {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const resultOut = process.stdout.write.bind(process.stdout)
  process.stdout.write = (...args) => process.stderr.write(...args)
  let inputs = {}
  try { inputs = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
  const emit = (value) => { process.stdout.write = resultOut; resultOut(JSON.stringify(value)) }
  try {
    const out = await main(inputs)
    emit({ ok: true, outputs: out ?? null })
  } catch (error) {
    console.error(error && error.stack || error)
    emit({ ok: false, error: String(error && error.message || error) })
  }
})();
`
}

export async function runCode(provider, opts, ctx = {}) {
  const language = opts.language || 'python'
  const checked = await validateExecutionPaths(provider, { ...opts, language }, ctx)
  const paths = provider.paths
  const workdir = checked.cwd
  const tmpName = '.wyrm-code-' + randomUUID().toString('hex')
  const tmpDir = opts.runtimeLease?.environmentDir || workdir
  let file, args, stdin = JSON.stringify(opts.inputs || {}), cleanup = null
  if (checked.language === 'python') {
    if (checked.scriptPath) return exec(provider, checked.interpreter, [checked.scriptPath], workdir, stdin, opts.timeoutMs, ctx, null)
    file = paths.join(tmpDir, tmpName + '.py')
    cleanup = file
    await provider.fs.write(file, pyWrapper(opts.code || ''), { mode: 'create', mkdirp: true }).catch(async (error) => {
      await provider.fs.remove(file, { recursive: false }).catch(() => {})
      throw error
    })
    args = [file]
  } else if (checked.language === 'javascript') {
    if (checked.scriptPath) return exec(provider, checked.interpreter, [checked.scriptPath], workdir, stdin, opts.timeoutMs, ctx, null)
    file = paths.join(tmpDir, tmpName + '.mjs')
    cleanup = file
    await provider.fs.write(file, jsWrapper(opts.code || ''), { mode: 'create', mkdirp: true }).catch(async (error) => {
      await provider.fs.remove(file, { recursive: false }).catch(() => {})
      throw error
    })
    args = [file]
  } else if (checked.language === 'shell') {
    // 结构化 argv；用户输入经 stdin，不拼接进命令。
    if (opts.argv) {
      const argvFile = await resolveExecutable(provider, opts.argv.file, { cwd: workdir, signal: ctx.signal })
      const argvArgs = Array.isArray(opts.argv.args) ? opts.argv.args.map(String) : []
      return exec(provider, argvFile, argvArgs, workdir, stdin, opts.timeoutMs, ctx, null)
    }
    file = paths.join(tmpDir, tmpName + '.sh')
    cleanup = file
    await provider.fs.write(file, opts.code || '', { mode: 'create', mkdirp: true }).catch(async (error) => {
      await provider.fs.remove(file, { recursive: false }).catch(() => {})
      throw error
    })
    args = [file]
  } else {
    throw envError('EINVAL', '不支持的语言: ' + checked.language)
  }
  return exec(provider, checked.interpreter, args, workdir, stdin, opts.timeoutMs, ctx, cleanup)
}

async function exec(provider, file, args, cwd, stdin, timeoutMs, ctx, cleanup) {
  let out = '', err = ''
  try {
    if (ctx.signal?.aborted) throw envError('ECANCELLED', '已取消')
    const env = executionEnv(provider, {
      ...(ctx.env || {}),
      ...(ctx.runtimeLease?.language === 'javascript' ? { NODE_PATH: provider.paths.join(ctx.runtimeLease.environmentDir, 'node_modules') } : {}),
    })
    const r = await provider.exec.run({
      argv: { file, args }, cwd, stdin, timeoutMs: timeoutMs ?? 30000, owner: ctx.owner,
      signal: ctx.signal, env, envMode: 'replace',
      onOutput: (stream, text) => {
        if (stream === 'stderr') err += text
        else out += text
      },
    })
    if (r.timeout) return { ok: false, error: '代码执行超时', logs: err.slice(-4000), outputs: null }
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
