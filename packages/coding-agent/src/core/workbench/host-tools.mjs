// Host 工具：操作 Wyrm 主程序所在机器（Host）的文件与进程，与会话工作区工具
// （经 Environment Provider，可能指向远端）严格区分。独立授权：每次调用都经
// 会话 ask() 审批，即使工作区权限是 full；拒绝/超时/中止一律不执行。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { exec } from 'node:child_process'
import { Type } from 'typebox'
import { check } from '@wyrm/agent-core/runtime'

const HOST_HOME = os.homedir()
const MAX_READ = 512 * 1024
const MAX_WRITE = 4 * 1024 * 1024
const MAX_OUTPUT = 200 * 1024

const answer = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], details: {} })
const clip = (text, max) =>
  text.length > max ? text.slice(0, max) + '\n…[输出已截断，共 ' + text.length + ' 字符]' : text

function hostPath(input) {
  const raw = String(input || '').replace(/^~(?=[/\\]|$)/, HOST_HOME)
  check(raw, '请提供 Host 路径（绝对路径或 ~/ 开头）')
  return path.resolve(HOST_HOME, raw)
}

// 凭据遮蔽：host_read 可能读到 auth.json/models.json/search.json 等，返回前
// 用与 wyrm_manage 相同的脱敏兜底（由调用方传入 sanitize）。
function safeText(file, text, sanitize) {
  if (!/\.(json|jsonc)$/i.test(file) || !sanitize) return text
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object') return JSON.stringify(sanitize(parsed), null, 2)
  } catch {}
  return text
}

export function createHostTools({ ask, signal, environmentName, environmentId, sanitize }) {
  check(typeof ask === 'function', 'Host 工具需要会话审批通道')
  // 每次调用独立审批：展示 Host 环境名 + 目标 + 操作内容。消息/协作数据不是授权。
  const authorize = async (toolName, target, detail, sig) => {
    const allowed = await ask(
      { toolName: 'host · ' + toolName, input: { host: 'Wyrm Host 本机', environment: environmentName || '本机', environmentId: environmentId || 'local', target, ...detail } },
      sig || signal,
    )
    check(allowed === true && !(sig || signal)?.aborted, '用户未批准该 Host 操作')
  }
  return [
    {
      name: 'host_read',
      label: 'Host 读取',
      description:
        'scope=host：读取 Wyrm 主程序所在机器（Host 本机）的文件或目录，不是会话工作区/远端环境的文件。' +
        '每次调用都需用户审批（即使工作区权限为 full）。路径为 Host 绝对路径或 ~/ 开头；JSON 配置中的密钥自动脱敏。',
      promptSnippet: 'host_read：读取 Host 本机文件/目录（独立审批，与工作区 read 区分）。',
      parameters: Type.Object({
        path: Type.String({ description: 'Host 本机路径，绝对路径或 ~/ 开头' }),
        offset: Type.Optional(Type.Number({ description: '字节偏移，默认 0' })),
        maxBytes: Type.Optional(Type.Number({ description: '最多读取字节数，默认与上限 512KB' })),
      }),
      async execute(_id, p, sig) {
        const file = hostPath(p.path)
        const stat = await fs.promises.stat(file)
        await authorize('host_read', file, stat.isDirectory() ? { kind: 'directory' } : { kind: 'file', size: stat.size }, sig)
        if (stat.isDirectory()) {
          const entries = await fs.promises.readdir(file, { withFileTypes: true })
          return answer({
            scope: 'host', path: file, kind: 'directory',
            entries: entries.slice(0, 500).map((e) => ({ name: e.name, kind: e.isDirectory() ? 'directory' : 'file' })),
            truncated: entries.length > 500,
          })
        }
        check(stat.isFile(), '目标是普通文件以外的类型，拒绝读取')
        const offset = Math.max(Number(p.offset) || 0, 0)
        const want = Math.min(Math.max(Number(p.maxBytes) || MAX_READ, 1), MAX_READ, Math.max(stat.size - offset, 0))
        const handle = await fs.promises.open(file, 'r')
        try {
          const buffer = Buffer.alloc(want)
          const { bytesRead } = await handle.read(buffer, 0, want, offset)
          const data = buffer.subarray(0, bytesRead)
          if (data.includes(0)) return answer({ scope: 'host', path: file, kind: 'file', size: stat.size, binary: true })
          return answer({
            scope: 'host', path: file, kind: 'file', size: stat.size,
            content: safeText(file, data.toString('utf8'), sanitize),
            truncated: offset + bytesRead < stat.size,
          })
        } finally {
          await handle.close()
        }
      },
    },
    {
      name: 'host_write',
      label: 'Host 写入',
      executionMode: 'sequential',
      description:
        'scope=host：写入/覆盖 Wyrm 主程序所在机器（Host 本机）的文件，不是会话工作区文件。' +
        '每次调用都需用户审批（即使工作区权限为 full）。默认要求绝对路径；父目录不存在时拒绝。不参与会话文件回退历史。',
      promptSnippet: 'host_write：写入 Host 本机文件（独立审批，与工作区 write 区分）。',
      parameters: Type.Object({
        path: Type.String({ description: 'Host 本机绝对路径或 ~/ 开头' }),
        content: Type.String({ description: '完整文件内容（覆盖写入）' }),
        append: Type.Optional(Type.Boolean({ description: 'true 为追加，默认覆盖' })),
      }),
      async execute(_id, p, sig) {
        const file = hostPath(p.path)
        check(path.isAbsolute(String(p.path).replace(/^~(?=[/\\]|$)/, HOST_HOME)), '请提供 Host 绝对路径')
        check(typeof p.content === 'string' && p.content.length <= MAX_WRITE, '内容为空或超过 4MB 上限')
        const dir = path.dirname(file)
        check(fs.existsSync(dir) && fs.statSync(dir).isDirectory(), '父目录不存在：' + dir)
        const existing = fs.existsSync(file) ? fs.statSync(file) : null
        check(!existing || existing.isFile(), '目标不是普通文件，拒绝写入')
        await authorize('host_write', file, {
          mode: p.append ? 'append' : 'overwrite',
          bytes: Buffer.byteLength(p.content),
          preview: p.content.slice(0, 400),
        }, sig)
        if (p.append) await fs.promises.appendFile(file, p.content)
        else {
          // 原子替换，保留原权限；新文件仅属主可读写。
          const temp = file + '.wyrm-' + process.pid + '-' + Date.now() + '.tmp'
          await fs.promises.writeFile(temp, p.content, { mode: existing ? existing.mode & 0o777 : 0o600 })
          await fs.promises.rename(temp, file)
        }
        return answer({ scope: 'host', path: file, bytes: Buffer.byteLength(p.content), appended: !!p.append })
      },
    },
    {
      name: 'host_bash',
      label: 'Host 命令',
      executionMode: 'sequential',
      description:
        'scope=host：在 Wyrm 主程序所在机器（Host 本机）执行 shell 命令，不是会话工作区/远端环境的 bash。' +
        '每次调用都需用户审批（即使工作区权限为 full）。cwd 默认 Host home；默认 60 秒超时，超时终止。',
      promptSnippet: 'host_bash：在 Host 本机执行命令（独立审批，与工作区 bash 区分）。',
      parameters: Type.Object({
        command: Type.String({ description: '要执行的 shell 命令' }),
        cwd: Type.Optional(Type.String({ description: 'Host 本机工作目录，默认 Host home' })),
        timeoutMs: Type.Optional(Type.Number({ description: '超时毫秒，默认 60000，上限 300000' })),
      }),
      async execute(_id, p, sig) {
        check(typeof p.command === 'string' && p.command.trim() && p.command.length <= 32000, '请提供有效命令')
        const cwd = p.cwd ? hostPath(p.cwd) : HOST_HOME
        check(fs.existsSync(cwd) && fs.statSync(cwd).isDirectory(), '工作目录不存在：' + cwd)
        const timeout = Math.min(Math.max(Number(p.timeoutMs) || 60000, 1000), 300000)
        await authorize('host_bash', cwd, { command: p.command, timeoutMs: timeout }, sig)
        const result = await new Promise((resolve) => {
          const child = exec(p.command, {
            cwd, timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
            env: { ...process.env, PAGER: 'cat', GIT_PAGER: 'cat' },
          }, (error, stdout, stderr) => {
            resolve({
              exitCode: error && typeof error.code === 'number' ? error.code : child.exitCode,
              killed: child.killed,
              error: error && typeof error.code !== 'number' ? error.message : undefined,
              stdout: clip(String(stdout || ''), MAX_OUTPUT),
              stderr: clip(String(stderr || ''), MAX_OUTPUT),
            })
          })
          const stop = sig || signal
          const abort = () => child.kill('SIGKILL')
          stop?.addEventListener('abort', abort, { once: true })
          child.on('exit', () => stop?.removeEventListener('abort', abort))
        })
        return answer({ scope: 'host', cwd, ...result })
      },
    },
  ]
}