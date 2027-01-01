// createEnvironmentOperations：把 ResourceProvider 适配成工具层 Operations 契约。
// 远端会话的 read/write/edit/ls/find/grep/bash/powershell 全部经此访问目标环境；
// 本机（local）会话继续使用工具内置的本机 operations（同一契约的本机实现，零回归）。
// 文件历史快照经 ALS（withFileHistory 传入 provider）；完整输出持久化到目标环境临时目录。
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import { recordedWrite } from "../tools/file-history.mjs";

const MAX_READ_FILE = 32 * 1024 * 1024;
const SIGNAL_NUM = { SIGINT: 2, SIGKILL: 9, SIGTERM: 15, SIGHUP: 1, SIGQUIT: 3 };

async function readWhole(provider, p, cap = MAX_READ_FILE) {
  const st = await provider.fs.stat(p);
  if (st.type !== "file") { const e = new Error("不是普通文件"); e.code = "EINVAL"; throw e; }
  if (st.size > cap) { const e = new Error("文件过大"); e.code = "ETOOBIG"; throw e; }
  const chunks = [];
  let offset = 0;
  for (;;) {
    const r = await provider.fs.read(p, { offset, length: 256 * 1024 });
    chunks.push(r.data);
    offset += r.data.length;
    if (r.eof || r.data.length === 0) break;
  }
  return Buffer.concat(chunks);
}

function sniffImage(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && buf.toString("ascii", 0, 3) === "GIF") return "image/gif";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return "image/bmp";
  return null;
}

// rg/fd 可用性按环境缓存（一次探测）。
const toolProbe = new WeakMap();
async function hasRemoteTool(provider, name) {
  if (!toolProbe.has(provider)) toolProbe.set(provider, new Map());
  const cache = toolProbe.get(provider);
  if (cache.has(name)) return cache.get(name);
  const probe = provider.exec.run({ cmd: `command -v ${name}`, timeoutMs: 8000 }).then((r) => r.code === 0).catch(() => false);
  cache.set(name, probe);
  return probe;
}

// provider.exec.spawn 的 onExit 回调式 → 这里包一层等待器。
function spawnWithExit(provider, params) {
  let resolveExit;
  const exitPromise = new Promise((r) => { resolveExit = r; });
  const handle = provider.exec.spawn({
    ...params,
    onExit: (result) => { params.onExit?.(result); resolveExit(result); },
  });
  return { handle, exitPromise };
}

function bashOperations(provider, owner) {
  const isWin = provider.info.os === "windows";
  const file = isWin ? "powershell.exe" : "bash";
  const args = isWin ? ["-NoProfile", "-Command"] : ["-lc"];
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      if (signal?.aborted) throw new Error("aborted");
      let st;
      try { st = await provider.fs.stat(cwd); } catch { st = null; }
      if (!st || st.type !== "dir") throw new Error(`Working directory does not exist: ${cwd}\nCannot execute commands.`);
      const timeoutMs = timeout > 0 ? Math.floor(timeout * 1000) : undefined;
      let timedOut = false, exited = false;
      // 远端只传会话元数据（WYRM_*），绝不把 Host 完整环境（含密钥）发送到远端。
      const remoteEnv = env ? Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('WYRM_'))) : undefined
      const { handle, exitPromise } = spawnWithExit(provider, {
        argv: { file, args: [...args, command] }, cwd, env: remoteEnv, owner,
        onOutput: (_s, text) => { if (!exited) onData(Buffer.from(text)); },
      });
      const onAbort = () => handle.kill();
      signal?.addEventListener("abort", onAbort, { once: true });
      let timer;
      if (timeoutMs) { timer = setTimeout(() => { timedOut = true; handle.kill(); }, timeoutMs); timer.unref?.(); }
      try {
        const exit = await exitPromise;
        exited = true;
        if (exit.lost) { const e = new Error("连接断开，执行结果未知"); e.code = "ECONNLOST"; throw e; }
        if (signal?.aborted) throw new Error("aborted");
        if (timedOut) throw new Error(`timeout:${timeout}`);
        const code = exit.code ?? (exit.signal ? 128 + (SIGNAL_NUM[exit.signal] || 0) : 1);
        return { exitCode: code };
      } finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

// grep：远端有 rg 时直接流式跑 rg（与本机同一解析器）；没有时用 fs.grep 合成 rg JSON 事件。
function grepLaunch(provider, owner) {
  return (args, cwd) => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const emitter = new EventEmitter();
    let killed = false;
    const child = {
      stdout, stderr,
      get killed() { return killed; },
      kill() { killed = true; handle?.kill?.(); finish(1); },
      on: (ev, cb) => emitter.on(ev, cb),
    };
    let handle = null, finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      stdout.end(); stderr.end();
      queueMicrotask(() => emitter.emit("close", code));
    };
    (async () => {
      const useRg = await hasRemoteTool(provider, "rg");
      if (killed) return finish(1);
      if (useRg) {
        const spawned = spawnWithExit(provider, {
          argv: { file: "rg", args }, cwd, owner,
          onOutput: (stream, text) => { (stream === "stderr" ? stderr : stdout).write(text); },
        });
        handle = spawned.handle;
        const exit = await spawned.exitPromise;
        if (exit.lost) { stderr.write("连接断开\n"); return finish(2); }
        finish(exit.code ?? 1);
        return;
      }
      // 无 rg：解析工具构造的参数，用 Bridge 原生 fs.grep 合成同格式 JSON 流。
      try {
        const parsed = parseRgArgs(args);
        const searchRoot = cwd || provider.info.home;
        const target = parsed.path === "." ? searchRoot : parsed.path;
        let pattern = parsed.pattern;
        if (parsed.fixed) pattern = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (parsed.ignoreCase) pattern = "(?i)" + pattern;
        const r = await provider.fs.grep(target, {
          pattern, glob: parsed.glob, maxResults: parsed.limitHint || 1000, context: parsed.context || 0,
        });
        for (const m of r.matches) {
          if (killed) break;
          const rel = provider.paths.relative(target, m.path) || provider.paths.basename(m.path);
          stdout.write(JSON.stringify({ type: "match", data: { path: { text: rel }, line_number: m.line, lines: { text: m.text + "\n" } } }) + "\n");
        }
        finish(r.matches.length ? 0 : 1);
      } catch (e) {
        stderr.write(String(e.message || e));
        finish(2);
      }
    })();
    return child;
  };
}

function parseRgArgs(args) {
  const out = { ignoreCase: false, fixed: false, context: 0, glob: undefined, pattern: "", path: "." };
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--ignore-case") out.ignoreCase = true;
    else if (a === "--fixed-strings") out.fixed = true;
    else if (a === "--glob") out.glob = args[++i];
    else if (a === "--context") out.context = Number(args[++i]) || 0;
    else if (a === "--") { positional.push(...args.slice(i + 1)); break; }
  }
  out.pattern = positional[0] || "";
  out.path = positional[1] || ".";
  return out;
}

// find：远端有 rg 用 rg --files（尊重 .gitignore），否则 Bridge fs.search。
function findGlob(provider, owner) {
  return async (pattern, cwd, { ignore, limit }) => {
    if (await hasRemoteTool(provider, "rg")) {
      let out = "";
      const r = await provider.exec.run({
        argv: { file: "rg", args: ["--files", "--hidden", "--glob", pattern, "--glob", "!**/.git/**"] },
        cwd, owner, timeoutMs: 60000,
        onOutput: (s, t) => { if (s === "stdout") out += t; },
      });
      if (r.code === 0 || r.code === 1) {
        return out.split("\n").filter(Boolean).slice(0, limit);
      }
    }
    const r = await provider.fs.search(cwd, { glob: pattern, type: "file", maxResults: limit });
    return r.matches.map((m) => provider.paths.relative(cwd, m.path)).slice(0, limit);
  };
}

// 完整输出持久化到目标环境临时目录（分块 append，内存有界）。
function remoteOutputFiles(provider) {
  const tmp = provider.info.tmpdir || (provider.info.os === "windows" ? provider.info.home : "/tmp");
  return {
    createFileStream(prefix, extension) {
      const p = provider.paths.join(tmp, `${prefix}-${randomBytes(8).toString("hex")}${extension}`);
      let result = { kind: "saved", path: p };
      let chain = Promise.resolve();
      let first = true;
      const CH = 256 * 1024;
      return {
        get result() { return result; },
        write(data) {
          if (result.kind === "failed") return;
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
          // 增量分块 append，内存有界；失败只标记，不抛（与本机输出流语义一致）。
          for (let i = 0; i < buf.length; i += CH) {
            const piece = buf.subarray(i, i + CH);
            const isFirst = first;
            first = false;
            chain = chain.then(() => provider.fs.write(p, piece, isFirst ? { mode: "create", mkdirp: true } : { mode: "append" }))
              .catch((e) => { if (result.kind === "saved") result = { kind: "failed", error: String(e.message || e) }; });
          }
        },
        async close() {
          await chain;
          return result;
        },
      };
    },
    async readOutputFile(p, maxBytes) {
      const st = await provider.fs.stat(p);
      if (st.size <= maxBytes) {
        const buf = await readWhole(provider, p, maxBytes);
        return { content: buf.toString("utf8"), truncated: false };
      }
      const head = Math.floor(maxBytes / 2);
      const tail = maxBytes - head;
      const h = await provider.fs.read(p, { offset: 0, length: Math.min(head, 256 * 1024) });
      const t = await provider.fs.read(p, { offset: st.size - tail, length: Math.min(tail, 256 * 1024) });
      const omitted = st.size - h.data.length - t.data.length;
      return { content: `${h.data.toString("utf8")}\n\n[... ${omitted} bytes omitted ...]\n\n${t.data.toString("utf8")}`, truncated: true };
    },
  };
}

export function createEnvironmentOperations(provider, { owner } = {}) {
  const pathContext = { home: provider.info.home, environmentId: provider.environmentId };
  const fs = provider.fs;
  const access = async (p) => { await fs.stat(p); };
  const bash = bashOperations(provider, owner);
  return {
    pathContext,
    read: {
      pathContext,
      operations: {
        readFile: (p) => readWhole(provider, p),
        access,
        async detectImageMimeType(p) {
          try { const r = await fs.read(p, { offset: 0, length: 64 }); return sniffImage(r.data); }
          catch { return null; }
        },
        async *createReadStream(p, { signal } = {}) {
          const st = await fs.stat(p);
          let offset = 0;
          const end = st.size;
          while (offset < end) {
            if (signal?.aborted) return;
            const r = await fs.read(p, { offset, length: Math.min(256 * 1024, end - offset) });
            if (r.data.length === 0) return;
            yield r.data;
            offset += r.data.length;
            if (r.eof) return;
          }
        },
      },
    },
    write: { pathContext, operations: { writeFile: recordedWrite, mkdir: (d) => fs.mkdir(d, { recursive: true }) } },
    edit: {
      pathContext,
      operations: {
        readFile: (p) => readWhole(provider, p),
        writeFile: recordedWrite,
        access: async (p) => { const st = await fs.stat(p); if (st.type !== "file") { const e = new Error("不是普通文件"); e.code = "EINVAL"; throw e; } },
      },
    },
    ls: {
      pathContext,
      operations: {
        exists: async (p) => { try { await fs.stat(p); return true; } catch { return false; } },
        stat: async (p) => { const st = await fs.stat(p); return { isDirectory: () => st.type === "dir" }; },
        readdir: async (p) => (await fs.list(p, { showHidden: true })).entries.map((e) => e.name),
      },
    },
    find: { pathContext, operations: { exists: async (p) => { try { await fs.stat(p); return true; } catch { return false; } }, glob: findGlob(provider, owner) } },
    grep: { pathContext, operations: { isDirectory: async (p) => (await fs.stat(p)).type === "dir", launch: grepLaunch(provider, owner) } },
    bash: { operations: bash, outputFiles: remoteOutputFiles(provider) },
    powershell: { operations: bash, outputFiles: remoteOutputFiles(provider) },
  };
}

// 远端环境上下文（系统提示词用）：真实 OS/shell/用户/目录/路径规则。
export function environmentContextText(provider, envName) {
  const i = provider.info;
  const osLabel = { linux: "Linux", darwin: "macOS", windows: "Windows" }[i.os] || i.os;
  const lines = [
    `运行环境：${envName || provider.environmentId}（${provider.kind === "local" ? "本机" : "远程"}）`,
    `操作系统：${osLabel} ${i.arch || ""}`.trim(),
    `用户：${i.user || "未知"}　主机：${i.hostname || "未知"}`,
    `默认 Shell：${i.shell || (i.os === "windows" ? "powershell" : "bash")}`,
    `主目录：${i.home}`,
    `路径规则：${i.os === "windows" ? "Windows（盘符、反斜杠）" : "POSIX（正斜杠、区分大小写）"}`,
    `文件、命令、搜索、Git 与终端都发生在该环境；不要生成本机（Host）路径或另一操作系统的命令。`,
  ];
  return lines.join("\n");
}