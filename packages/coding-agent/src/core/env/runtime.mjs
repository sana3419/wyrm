// Flow 运行环境：只读发现、审批后准备/安装、内容寻址缓存与安全清理。
// 该模块只依赖 ResourceProvider 契约；真实安装由 runtime_install 显式审批后执行。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { envError } from './provider.mjs'

const OWNER = 'wyrm-flow-runtime'
const MARKER = '.wyrm-runtime.json'
const RUNTIME_ROOT = path.posix.join('.wyrm', 'flow-runtimes')
const DEFAULT_TTL = 7 * 24 * 60 * 60 * 1000
const LANGUAGE_ALIASES = new Map([
  ['py', 'python'], ['python', 'python'], ['python3', 'python'],
  ['js', 'javascript'], ['node', 'javascript'], ['javascript', 'javascript'],
  ['sh', 'shell'], ['bash', 'shell'], ['zsh', 'shell'], ['shell', 'shell'],
])
const MANIFESTS = Object.freeze({
  python: Object.freeze(['requirements.txt', 'requirements.lock', 'pyproject.toml', 'Pipfile', 'poetry.lock', 'uv.lock']),
  javascript: Object.freeze(['package.json']),
  shell: Object.freeze([]),
})
const LOCKS = Object.freeze({
  python: Object.freeze(['requirements.lock', 'requirements.txt', 'poetry.lock', 'Pipfile.lock', 'uv.lock']),
  javascript: Object.freeze(['package-lock.json', 'npm-shrinkwrap.json']),
  shell: Object.freeze([]),
})

function clean(value) { return typeof value === 'string' ? value.trim() : '' }
function canonicalLanguage(value) {
  const language = LANGUAGE_ALIASES.get(clean(value).toLowerCase())
  if (!language) throw envError('EINVAL', '不支持的运行语言: ' + clean(value))
  return language
}
function safeEnvKey(value) {
  const key = clean(value) || 'default'
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(key) || key.includes('..')) {
    throw envError('EINVAL', 'envKey 无效')
  }
  return key
}
function normalizeHash(value, label) {
  if (value == null || value === '') return null
  const hash = clean(value).toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(hash)) throw envError('EINVAL', label + ' 必须是 SHA-256')
  return hash
}
export function normalizeRuntimeSpec(input = {}) {
  const installPolicy = clean(input.installPolicy) || 'detect-only'
  if (!['detect-only', 'manual'].includes(installPolicy)) throw envError('EINVAL', 'installPolicy 仅支持 detect-only/manual')
  return {
    environmentId: clean(input.environmentId) || 'local',
    language: canonicalLanguage(input.language || 'python'),
    interpreter: clean(input.interpreter) || null,
    manifestHash: normalizeHash(input.manifestHash, 'manifestHash'),
    lockHash: normalizeHash(input.lockHash, 'lockHash'),
    envKey: safeEnvKey(input.envKey),
    installPolicy,
  }
}

function expandHome(provider, value) {
  const raw = clean(value)
  if (raw === '~') return provider.info.home
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return provider.paths.resolve(provider.info.home, raw.slice(2))
  return raw
}
function comparable(provider, value) {
  const normalized = provider.paths.normalize(value)
  return provider.info.os === 'windows' ? normalized.toLowerCase() : normalized
}
function within(provider, root, target) {
  const r = comparable(provider, root), t = comparable(provider, target)
  return t === r || t.startsWith(r.endsWith(provider.paths.sep) ? r : r + provider.paths.sep)
}
async function realWithin(provider, root, target, label) {
  let realRoot, realTarget
  try { realRoot = await provider.fs.realpath(root) } catch { realRoot = provider.paths.normalize(root) }
  try { realTarget = await provider.fs.realpath(target) } catch (e) { throw e }
  if (!within(provider, realRoot, realTarget)) throw envError('EACCES', label + ' 越出允许目录')
  return realTarget
}
function runtimeRoot(provider) {
  if (!provider.paths.isAbsolute(provider.info.home)) throw envError('EINVAL', '运行环境 home 必须是绝对路径')
  return provider.paths.resolve(provider.info.home, RUNTIME_ROOT)
}
function interpreterRoots(provider) {
  const home = provider.info.home
  const pathRoots = clean(provider.info.path).split(provider.info.os === 'windows' ? ';' : ':').filter(Boolean)
  if (provider.info.os === 'windows') {
    return [...new Set([runtimeRoot(provider), home, ...pathRoots, 'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData'])]
  }
  return [...new Set([runtimeRoot(provider), home, ...pathRoots, '/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/local/bin', '/usr/local/sbin', '/opt'])]
}
function defaultPath(provider) {
  if (provider.info.os === 'windows') return 'C:\\Windows\\System32;C:\\Windows;C:\\Program Files\\nodejs'
  return '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
}
export function executionEnv(provider, extra = {}) {
  const env = {
    HOME: provider.info.home,
    USER: provider.info.user || '',
    LOGNAME: provider.info.user || '',
    PATH: clean(provider.info.path) || defaultPath(provider),
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
  }
  if (provider.info.tmpdir) {
    env.TMPDIR = provider.info.tmpdir
    env.TMP = provider.info.tmpdir
    env.TEMP = provider.info.tmpdir
  }
  for (const [key, value] of Object.entries(extra || {})) {
    if (value != null) env[String(key)] = String(value)
  }
  return env
}
export function defaultInterpreter(provider, language) {
  if (language === 'python') return provider.info.os === 'windows' ? 'python.exe' : 'python3'
  if (language === 'javascript') return provider.info.os === 'windows' ? 'node.exe' : 'node'
  return provider.info.shell || (provider.info.os === 'windows' ? 'powershell.exe' : '/bin/sh')
}

async function runCaptured(provider, params) {
  let stdout = '', stderr = ''
  const result = await provider.exec.run({
    ...params,
    onOutput: (stream, text) => {
      if (stream === 'stderr') stderr += text
      else stdout += text
      params.onOutput?.(stream, text)
    },
  })
  return { ...result, stdout, stderr }
}
async function resolveWithShell(provider, command, cwd, signal) {
  if (!/^[A-Za-z0-9._+-]+$/.test(command)) throw envError('EINVAL', '解释器名称无效')
  let result
  if (provider.info.os === 'windows') {
    result = await runCaptured(provider, { argv: { file: 'where.exe', args: [command] }, cwd, timeoutMs: 8000, signal, env: executionEnv(provider), envMode: 'replace' })
  } else {
    const shell = provider.info.shell || '/bin/sh'
    result = await runCaptured(provider, {
      argv: { file: shell, args: ['-c', 'command -v -- "$1"', 'wyrm-runtime', command] },
      cwd, timeoutMs: 8000, signal, env: executionEnv(provider), envMode: 'replace',
    })
  }
  if (result?.code !== 0) throw envError('ENOENT', '找不到解释器: ' + command)
  const resolved = clean(result.stdout).split(/\r?\n/).filter(Boolean).at(-1)
  if (!resolved) throw envError('ENOENT', '找不到解释器: ' + command)
  return resolved
}
export async function resolveExecutable(provider, command, { cwd, signal } = {}) {
  const requested = expandHome(provider, command)
  if (!requested) throw envError('EINVAL', '解释器不能为空')
  const candidate = provider.paths.isAbsolute(requested)
    ? requested
    : await resolveWithShell(provider, requested, cwd, signal)
  const real = await provider.fs.realpath(candidate)
  const st = await provider.fs.stat(real)
  if (st.type !== 'file') throw envError('EINVAL', '解释器不是文件: ' + requested)
  const allowed = interpreterRoots(provider).some((root) => within(provider, root, real))
  if (!allowed) throw envError('EACCES', '解释器不在允许目录: ' + real)
  return real
}

export async function validateExecutionPaths(provider, opts = {}, ctx = {}) {
  const rootRaw = ctx.workspaceRoot || ctx.root || ctx.cwd || null
  const root = rootRaw ? await provider.fs.realpath(expandHome(provider, rootRaw)) : null
  if (root && (await provider.fs.stat(root)).type !== 'dir') throw envError('EINVAL', '工作区根目录无效')
  let cwdRaw = expandHome(provider, opts.cwd || ctx.cwd || provider.info.home)
  if (!provider.paths.isAbsolute(cwdRaw)) {
    if (!root) throw envError('EINVAL', 'cwd 必须是绝对路径')
    cwdRaw = provider.paths.resolve(root, cwdRaw)
  }
  const cwd = await realWithin(provider, root || cwdRaw, cwdRaw, 'cwd')
  if ((await provider.fs.stat(cwd)).type !== 'dir') throw envError('EINVAL', 'cwd 不是目录')
  let scriptPath = null
  if (opts.scriptPath) {
    const raw = expandHome(provider, opts.scriptPath)
    const candidate = provider.paths.isAbsolute(raw) ? raw : provider.paths.resolve(cwd, raw)
    scriptPath = await realWithin(provider, cwd, candidate, 'scriptPath')
    if ((await provider.fs.stat(scriptPath)).type !== 'file') throw envError('EINVAL', 'scriptPath 不是文件')
  }
  const language = canonicalLanguage(opts.language || 'python')
  const interpreter = await resolveExecutable(provider, opts.interpreter || defaultInterpreter(provider, language), { cwd, signal: ctx.signal })
  return { language, cwd, root, scriptPath, interpreter }
}

function versionArgs(provider, language, interpreter) {
  if (language === 'python' || language === 'javascript') return ['--version']
  if (provider.info.os === 'windows' || /powershell(?:\.exe)?$/i.test(interpreter)) {
    return ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()']
  }
  if (/(?:^|\/)(?:ba|z)?sh$/.test(interpreter)) return ['--version']
  return ['-c', 'printf "%s" "${BASH_VERSION:-${ZSH_VERSION:-sh}}"']
}
export async function detectRuntime(provider, options = {}) {
  const language = canonicalLanguage(options.language || 'python')
  const requested = clean(options.interpreter) || defaultInterpreter(provider, language)
  let cwd = expandHome(provider, options.cwd || provider.info.home)
  if (!provider.paths.isAbsolute(cwd)) throw envError('EINVAL', 'cwd 必须是绝对路径')
  cwd = await provider.fs.realpath(cwd)
  try {
    const interpreter = await resolveExecutable(provider, requested, { cwd, signal: options.signal })
    const r = await runCaptured(provider, {
      argv: { file: interpreter, args: versionArgs(provider, language, interpreter) },
      cwd, timeoutMs: 8000, signal: options.signal, env: executionEnv(provider), envMode: 'replace',
    })
    return {
      language, interpreter, requestedInterpreter: requested, available: r.code === 0,
      version: r.code === 0 ? clean(r.stdout || r.stderr) || null : null,
      ...(r.code === 0 ? {} : { error: clean(r.stderr).slice(-1000) || ('退出码 ' + r.code) }),
    }
  } catch (error) {
    return { language, interpreter: null, requestedInterpreter: requested, available: false, version: null, error: error.message, errorCode: error.code || 'ENOENT' }
  }
}

async function firstFile(provider, cwd, names) {
  for (const name of names) {
    const file = provider.paths.join(cwd, name)
    const st = await provider.fs.stat(file).catch(() => null)
    if (st?.type === 'file') return file
  }
  return null
}
async function hashFile(provider, file) {
  if (!file) return null
  const hash = await provider.fs.hash(file)
  return normalizeHash(hash, '文件哈希')
}
function requirementNames(text) {
  const names = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('-')) continue
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line)
    if (match && !names.includes(match[1])) names.push(match[1])
  }
  return names
}
async function findMissingDependencies(provider, { language, cwd, interpreter, environmentDir, manifestFile, lockFile }) {
  if (language === 'javascript') {
    if (!manifestFile) return []
    const pkg = JSON.parse((await provider.fs.readText(manifestFile)).text)
    const roots = [environmentDir, cwd].filter(Boolean).map((dir) => provider.paths.join(dir, 'node_modules'))
    const missing = []
    for (const name of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) })) {
      const found = await Promise.all(roots.map((root) => provider.fs.stat(provider.paths.join(root, ...name.split('/'), 'package.json')).catch(() => null)))
      if (!found.some(Boolean)) missing.push(name)
    }
    return missing
  }
  if (language !== 'python' || !manifestFile || !/requirements(?:\.lock|\.txt)$/.test(manifestFile)) return []
  const text = (await provider.fs.readText(manifestFile)).text
  const names = requirementNames(text)
  if (!names.length || !interpreter) return names
  const script = 'import importlib.metadata as m,json,sys\nnames=json.load(sys.stdin)\nout={}\nfor n in names:\n try: out[n]=m.version(n)\n except Exception: out[n]=None\nprint(json.dumps(out))\n'
  const r = await runCaptured(provider, {
    argv: { file: interpreter, args: ['-c', script] }, cwd, stdin: JSON.stringify(names), timeoutMs: 8000,
    env: executionEnv(provider), envMode: 'replace',
  }).catch(() => null)
  if (!r || r.code !== 0) return names
  try {
    const versions = JSON.parse(r.stdout)
    return names.filter((name) => !versions[name])
  } catch { return names }
}

function readState(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    return value?.version === 1 && value.entries && typeof value.entries === 'object' ? value : { version: 1, entries: {} }
  } catch { return { version: 1, entries: {} } }
}
function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex')
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
  fs.renameSync(tmp, file)
}
function cacheKey(spec, detected) {
  return crypto.createHash('sha256').update(JSON.stringify({
    environmentId: spec.environmentId,
    language: spec.language,
    interpreter: detected.interpreter,
    version: detected.version,
    manifestHash: detected.manifestHash,
    lockHash: detected.lockHash,
    envKey: spec.envKey,
  })).digest('hex')
}
function approved(options) {
  if (options?.approved !== true) throw envError('DENIED', '该运行环境操作需要独立审批')
}
function publicEntry(entry) {
  return {
    cacheKey: entry.cacheKey, environmentId: entry.environmentId, envKey: entry.envKey,
    language: entry.language, interpreter: entry.interpreter, environmentDir: entry.environmentDir,
    manifestHash: entry.manifestHash, lockHash: entry.lockHash, status: entry.status,
    refs: entry.refs, createdAt: entry.createdAt, lastUsedAt: entry.lastUsedAt, installedAt: entry.installedAt || null,
  }
}

export function createRuntimeManager({ home, environments }) {
  const stateFile = path.join(home, 'flow-runtimes.json')
  const state = readState(stateFile)
  // Host 重启后不存在仍持有缓存引用的旧进程；保留缓存但释放陈旧引用。
  for (const entry of Object.values(state.entries)) entry.refs = 0
  writeState(stateFile, state)
  const locks = new Map()
  const withLock = async (key, fn) => {
    const prior = locks.get(key) || Promise.resolve()
    const next = prior.catch(() => {}).then(fn)
    locks.set(key, next)
    try { return await next } finally { if (locks.get(key) === next) locks.delete(key) }
  }
  const providerFor = (environmentId) => environments.getProvider(environmentId || 'local')
  const save = () => writeState(stateFile, state)
  const envPaths = (provider, envKey) => {
    const root = runtimeRoot(provider)
    return { root, envRoot: provider.paths.join(root, envKey), current: provider.paths.join(root, envKey, 'current') }
  }
  const markerText = (key) => JSON.stringify({ owner: OWNER, cacheKey: key })
  async function assertOwned(provider, dir, key) {
    const { root } = envPaths(provider, safeEnvKey(key.envKey))
    const realRoot = await provider.fs.realpath(root)
    const realDir = await realWithin(provider, realRoot, dir, '运行环境目录')
    const marker = provider.paths.join(realDir, MARKER)
    let value
    try { value = JSON.parse((await provider.fs.readText(marker)).text) } catch { throw envError('EACCES', '拒绝清理非 Wyrm 运行环境目录') }
    if (value?.owner !== OWNER || value?.cacheKey !== key.cacheKey) throw envError('EACCES', '运行环境目录标记不匹配')
    return realDir
  }
  async function readCurrent(provider, envKey) {
    const file = envPaths(provider, envKey).current
    return clean((await provider.fs.readText(file).catch(() => ({ text: '' }))).text) || null
  }
  async function activate(provider, envKey, key) {
    const { envRoot, current } = envPaths(provider, envKey)
    await provider.fs.mkdir(envRoot, { recursive: true })
    await provider.fs.write(current, key, { mode: 'overwrite', atomic: true })
  }
  async function inspect(options = {}) {
    const spec = normalizeRuntimeSpec(options)
    const provider = await providerFor(spec.environmentId)
    const cwd = await provider.fs.realpath(expandHome(provider, options.cwd || provider.info.home))
    if ((await provider.fs.stat(cwd)).type !== 'dir') throw envError('EINVAL', 'cwd 不是目录')
    if (options.workspaceRoot) await realWithin(provider, expandHome(provider, options.workspaceRoot), cwd, 'cwd')
    const detected = await detectRuntime(provider, { language: spec.language, interpreter: spec.interpreter, cwd })
    const manifestFile = await firstFile(provider, cwd, MANIFESTS[spec.language])
    const lockFile = await firstFile(provider, cwd, LOCKS[spec.language])
    const manifestHash = await hashFile(provider, manifestFile)
    const lockHash = await hashFile(provider, lockFile)
    if (spec.manifestHash && spec.manifestHash !== manifestHash) throw envError('EHASH', 'manifestHash 与声明文件不一致')
    if (spec.lockHash && spec.lockHash !== lockHash) throw envError('EHASH', 'lockHash 与声明文件不一致')
    const current = await readCurrent(provider, spec.envKey)
    const entry = current ? state.entries[current] : null
    const activeEntry = entry?.environmentId === spec.environmentId && entry?.envKey === spec.envKey && entry?.language === spec.language ? entry : null
    const environmentDir = activeEntry?.environmentDir || null
    const missingDependencies = detected.available
      ? await findMissingDependencies(provider, { language: spec.language, cwd, interpreter: activeEntry?.interpreter || detected.interpreter, environmentDir, manifestFile, lockFile })
      : []
    return {
      ...spec, interpreter: detected.interpreter || spec.interpreter, requestedInterpreter: detected.requestedInterpreter,
      activeInterpreter: activeEntry?.interpreter || null,
      manifestHash, lockHash, available: detected.available, version: detected.version,
      missingDependencies, environmentDir, projectRoot: cwd, manifestFile, lockFile,
      readOnly: true, installPolicy: spec.installPolicy,
      ...(detected.error ? { error: detected.error, errorCode: detected.errorCode } : {}),
    }
  }
  async function prepare(options = {}) {
    approved(options)
    const spec = normalizeRuntimeSpec({ ...options, installPolicy: 'manual' })
    const provider = await providerFor(spec.environmentId)
    return withLock(spec.environmentId + '/' + spec.envKey, async () => {
      const discovered = await inspect({ ...options, ...spec, installPolicy: 'manual' })
      if (!discovered.available) throw envError('ENOENT', discovered.error || '解释器不可用')
      const key = cacheKey(spec, discovered)
      const paths = envPaths(provider, spec.envKey)
      const finalDir = provider.paths.join(paths.envRoot, key)
      await provider.fs.mkdir(paths.envRoot, { recursive: true })
      const existing = state.entries[key]
      if (existing) {
        await assertOwned(provider, existing.environmentDir, existing)
        existing.lastUsedAt = Date.now()
        await activate(provider, spec.envKey, key)
        save()
        return publicEntry(existing)
      }
      const orphan = await provider.fs.stat(finalDir).catch(() => null)
      if (orphan) {
        await assertOwned(provider, finalDir, { cacheKey: key, envKey: spec.envKey })
        await provider.fs.remove(finalDir, { recursive: true })
      }
      const staging = provider.paths.join(paths.envRoot, '.tmp-' + key + '-' + crypto.randomBytes(4).toString('hex'))
      await provider.fs.mkdir(staging, { recursive: true })
      await provider.fs.write(provider.paths.join(staging, MARKER), markerText(key), { mode: 'create' })
      let managedInterpreter = discovered.interpreter
      let renamed = false
      try {
        if (spec.language === 'javascript') {
          await provider.fs.mkdir(provider.paths.join(staging, 'node_modules'), { recursive: true })
          if (discovered.manifestFile) {
            const text = (await provider.fs.readText(discovered.manifestFile)).text
            await provider.fs.write(provider.paths.join(staging, 'package.json'), text, { mode: 'create' })
          }
          if (discovered.lockFile) {
            const text = (await provider.fs.readText(discovered.lockFile)).text
            await provider.fs.write(provider.paths.join(staging, provider.paths.basename(discovered.lockFile)), text, { mode: 'create' })
          }
        }
        await provider.fs.rename(staging, finalDir)
        renamed = true
        if (spec.language === 'python') {
          const r = await runCaptured(provider, {
            argv: { file: discovered.interpreter, args: ['-m', 'venv', finalDir] }, cwd: discovered.projectRoot,
            timeoutMs: 120000, env: executionEnv(provider), envMode: 'replace',
          })
          if (r.code !== 0) throw envError('EINTERNAL', '创建 Python venv 失败: ' + clean(r.stderr).slice(-2000))
          managedInterpreter = provider.paths.join(finalDir, provider.info.os === 'windows' ? 'Scripts' : 'bin', provider.info.os === 'windows' ? 'python.exe' : 'python')
        }
      } catch (error) {
        if (renamed) {
          await assertOwned(provider, finalDir, { cacheKey: key, envKey: spec.envKey }).catch(() => {})
          await provider.fs.remove(finalDir, { recursive: true }).catch(() => {})
        } else {
          await provider.fs.remove(staging, { recursive: true }).catch(() => {})
        }
        throw error
      }
      const entry = {
        cacheKey: key, environmentId: spec.environmentId, envKey: spec.envKey, language: spec.language,
        interpreter: managedInterpreter, environmentDir: finalDir,
        manifestHash: discovered.manifestHash, lockHash: discovered.lockHash,
        status: 'prepared', refs: 0, createdAt: Date.now(), lastUsedAt: Date.now(), installedAt: null,
      }
      state.entries[key] = entry
      await activate(provider, spec.envKey, key)
      save()
      return publicEntry(entry)
    })
  }
  async function install(options = {}) {
    approved(options)
    const spec = normalizeRuntimeSpec({ ...options, installPolicy: 'manual' })
    if (spec.installPolicy !== 'manual') throw envError('EINVAL', '默认策略仅检测，不安装')
    const provider = await providerFor(spec.environmentId)
    return withLock(spec.environmentId + '/' + spec.envKey, async () => {
      const discovered = await inspect({ ...options, ...spec, installPolicy: 'manual' })
      const current = await readCurrent(provider, spec.envKey)
      const entry = current ? state.entries[current] : null
      if (!entry || entry.environmentId !== spec.environmentId || entry.envKey !== spec.envKey) throw envError('ENOENT', '请先审批并准备运行环境')
      if (entry.manifestHash !== discovered.manifestHash || entry.lockHash !== discovered.lockHash) throw envError('EHASH', '声明或锁文件已变化，请重新 prepare')
      await assertOwned(provider, entry.environmentDir, entry)
      if (entry.status === 'installed') { entry.lastUsedAt = Date.now(); save(); return publicEntry(entry) }
      if (!discovered.lockFile) throw envError('ELOCKED', '安装依赖需要锁文件')
      let argv
      if (entry.language === 'python') {
        if (!/requirements(?:\.lock|\.txt)$/.test(discovered.lockFile)) throw envError('EUNSUPPORTED', 'Python 自动安装仅支持 requirements 锁文件')
        const lockCopy = provider.paths.join(entry.environmentDir, 'requirements.lock')
        await provider.fs.write(lockCopy, (await provider.fs.readText(discovered.lockFile)).text, { mode: 'overwrite', atomic: true })
        argv = { file: entry.interpreter, args: ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', lockCopy] }
      } else if (entry.language === 'javascript') {
        argv = { file: provider.info.os === 'windows' ? 'npm.cmd' : 'npm', args: ['ci', '--ignore-scripts', '--no-audit', '--no-fund'] }
      } else {
        throw envError('EUNSUPPORTED', 'Shell 无依赖安装步骤')
      }
      try {
        const r = await runCaptured(provider, {
          argv, cwd: entry.environmentDir, timeoutMs: Math.min(Math.max(Number(options.timeoutMs) || 1800000, 1000), 3600000),
          env: executionEnv(provider), envMode: 'replace',
        })
        if (r.code !== 0) throw envError('EINTERNAL', '依赖安装失败: ' + clean(r.stderr).slice(-4000))
      } catch (error) {
        entry.status = 'broken'
        if (await readCurrent(provider, spec.envKey) === entry.cacheKey) await provider.fs.remove(envPaths(provider, spec.envKey).current).catch(() => {})
        await provider.fs.remove(entry.environmentDir, { recursive: true }).catch(() => {})
        delete state.entries[entry.cacheKey]
        save()
        throw error
      }
      entry.status = 'installed'
      entry.installedAt = Date.now()
      entry.lastUsedAt = Date.now()
      save()
      return publicEntry(entry)
    })
  }
  async function runLifecycle(options = {}) {
    approved(options)
    const spec = normalizeRuntimeSpec({ ...options, installPolicy: 'manual' })
    const script = clean(options.script)
    if (!/^[A-Za-z0-9:_-]{1,80}$/.test(script)) throw envError('EINVAL', '生命周期脚本名无效')
    const provider = await providerFor(spec.environmentId)
    const current = await readCurrent(provider, spec.envKey)
    const entry = current ? state.entries[current] : null
    if (!entry || entry.language !== 'javascript' || entry.status !== 'installed') throw envError('EINVAL', '仅已安装的 Node 环境可运行生命周期脚本')
    await assertOwned(provider, entry.environmentDir, entry)
    const r = await runCaptured(provider, {
      argv: { file: provider.info.os === 'windows' ? 'npm.cmd' : 'npm', args: ['run', script] }, cwd: entry.environmentDir,
      timeoutMs: Math.min(Math.max(Number(options.timeoutMs) || 300000, 1000), 1800000), env: executionEnv(provider), envMode: 'replace',
    })
    if (r.code !== 0) throw envError('EINTERNAL', '生命周期脚本失败: ' + clean(r.stderr).slice(-4000))
    return { cacheKey: entry.cacheKey, script, code: r.code, stdout: r.stdout || '', stderr: r.stderr || '' }
  }
  async function acquire(options = {}) {
    const spec = normalizeRuntimeSpec(options)
    const provider = await providerFor(spec.environmentId)
    const key = clean(options.cacheKey) || await readCurrent(provider, spec.envKey)
    const entry = key ? state.entries[key] : null
    if (!entry || entry.environmentId !== spec.environmentId || entry.envKey !== spec.envKey) throw envError('ENOENT', '运行环境未准备')
    await assertOwned(provider, entry.environmentDir, entry)
    entry.refs++
    entry.lastUsedAt = Date.now()
    save()
    return publicEntry(entry)
  }
  async function release(options = {}) {
    const key = clean(typeof options === 'string' ? options : options.cacheKey)
    const entry = state.entries[key]
    if (!entry) return false
    entry.refs = Math.max(0, entry.refs - 1)
    entry.lastUsedAt = Date.now()
    save()
    return true
  }
  async function cleanup(options = {}) {
    approved(options)
    const environmentId = clean(options.environmentId) || 'local'
    const envKey = safeEnvKey(options.envKey)
    const provider = await providerFor(environmentId)
    const ttlValue = Number(options.ttlMs)
    const ttlMs = Number.isFinite(ttlValue) ? Math.max(0, ttlValue) : DEFAULT_TTL
    const now = Date.now(), removed = [], skipped = []
    for (const entry of Object.values(state.entries)) {
      if (entry.environmentId !== environmentId || entry.envKey !== envKey) continue
      if (options.cacheKey && entry.cacheKey !== options.cacheKey) continue
      if (entry.refs > 0 || (!options.all && now - entry.lastUsedAt < ttlMs)) { skipped.push(entry.cacheKey); continue }
      await assertOwned(provider, entry.environmentDir, entry)
      if (await readCurrent(provider, envKey) === entry.cacheKey) await provider.fs.remove(envPaths(provider, envKey).current).catch(() => {})
      await provider.fs.remove(entry.environmentDir, { recursive: true })
      delete state.entries[entry.cacheKey]
      removed.push(entry.cacheKey)
    }
    save()
    return { removed, skipped }
  }
  return { discover: inspect, prepare, install, cleanup, acquire, release, runLifecycle, normalizeRuntimeSpec }
}
