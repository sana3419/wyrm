// LocalProvider：本机运行环境。直接调用本机 OS API，不经 Bridge。
// 与 BridgeProvider 实现同一 ResourceProvider 契约（见 provider.mjs）。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import {
  envError, pathRules, MAX_READ_CHUNK, MAX_TEXT_PREVIEW,
  SEARCH_CAP, GREP_CAP, LIST_CAP, SKIP_DIRS, globMatch, looksBinary,
} from "./provider.mjs";
import { LOCAL_ENV_ID } from "./environments.mjs";
import { fileURLToPath } from "node:url";
import { BridgeConnection } from "./connection.mjs";
import { BridgeProvider } from "./bridge-provider.mjs";

function mapErr(e) {
  if (e && ["ENOENT", "EACCES", "EEXIST", "EINVAL", "EPERM", "ENOTDIR", "EISDIR"].includes(e.code)) {
    if (e.code === "EPERM") e.code = "EACCES";
    return e;
  }
  return e;
}

async function walk(root, visit, { maxEntries = 200000, followSymlinks = false } = {}) {
  const queue = [root];
  let seen = 0, truncated = false;
  while (queue.length) {
    const dir = queue.shift();
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); }
    catch { continue; }
    for (const ent of entries) {
      if (++seen > maxEntries) { truncated = true; return { truncated }; }
      const full = path.join(dir, ent.name);
      let isDir = ent.isDirectory();
      if (ent.isSymbolicLink()) {
        if (!followSymlinks) { await visit(full, ent, false); continue; }
        try { isDir = (await fsp.stat(full)).isDirectory(); } catch { isDir = false; }
      }
      const stop = await visit(full, ent, isDir);
      if (stop === false) continue;
      if (isDir && !SKIP_DIRS.has(ent.name)) queue.push(full);
    }
  }
  return { truncated };
}

export class LocalProvider {
  constructor() {
    this.environmentId = LOCAL_ENV_ID;
    this.kind = "local";
    this.info = {
      os: process.platform === "win32" ? "windows" : process.platform,
      arch: process.arch === "x64" ? "amd64" : process.arch,
      home: os.homedir(), user: os.userInfo().username,
      shell: process.env.SHELL || (process.platform === "win32" ? "powershell.exe" : "/bin/bash"),
      hostname: os.hostname(), pathSep: path.sep, tmpdir: os.tmpdir(),
      path: process.env.PATH || '',
    };
    this.paths = pathRules(this.info.os);
    this._execs = new Map();
    this._ptys = new Map();
    this._seq = 0;
  }

  status() { return { connection: "connected" }; }
  async close() {
    for (const h of this._execs.values()) { try { h.kill(); } catch {} }
    for (const p of this._ptys.values()) { try { p.close(); } catch {} }
  }

  get fs() {
    const self = this;
    return {
      async stat(p, { lstat = false } = {}) {
        try {
          const st = lstat ? await fsp.lstat(p) : await fsp.stat(p);
          const type = st.isFile() ? "file" : st.isDirectory() ? "dir" : st.isSymbolicLink() ? "symlink" : "other";
          let symlinkTarget;
          if (st.isSymbolicLink()) { try { symlinkTarget = await fsp.readlink(p); } catch {} }
          return { type, size: st.size, mode: st.mode, mtime: st.mtimeMs, nlink: st.nlink, symlinkTarget };
        } catch (e) { throw mapErr(e); }
      },
      async read(p, { offset = 0, length = MAX_READ_CHUNK } = {}) {
        if (length > MAX_READ_CHUNK) throw envError("ETOOBIG", "单次读取超过 256KiB 上限");
        let fh;
        try {
          fh = await fsp.open(p, "r");
          const st = await fh.stat();
          const buf = Buffer.alloc(Math.min(length, Math.max(0, st.size - offset)));
          const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
          return { data: buf.subarray(0, bytesRead), eof: offset + bytesRead >= st.size, size: st.size };
        } catch (e) { throw mapErr(e); }
        finally { await fh?.close(); }
      },
      async readText(p, { maxBytes = MAX_TEXT_PREVIEW } = {}) {
        try {
          const st = await fsp.stat(p);
          const fh = await fsp.open(p, "r");
          try {
            const buf = Buffer.alloc(Math.min(st.size, maxBytes));
            const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
            const data = buf.subarray(0, bytesRead);
            if (looksBinary(data)) throw envError("EINVAL", "二进制文件");
            return { text: new StringDecoder("utf8").write(data), size: st.size, truncated: st.size > bytesRead };
          } finally { await fh.close(); }
        } catch (e) { throw mapErr(e); }
      },
      async write(p, data, { mode = "overwrite", mkdirp = false, atomic = false, offset } = {}) {
        try {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
          if (mkdirp) await fsp.mkdir(path.dirname(p), { recursive: true });
          if (mode === "create" && fs.existsSync(p)) throw envError("EEXIST", "文件已存在");
          if (atomic && offset == null && mode !== "append") {
            const tmp = p + ".wyrm-tmp-" + crypto.randomBytes(4).toString("hex");
            await fsp.writeFile(tmp, buf);
            try { const st = await fsp.stat(p); await fsp.chmod(tmp, st.mode); } catch {}
            await fsp.rename(tmp, p);
          } else if (offset != null || mode === "append") {
            const fh = await fsp.open(p, mode === "append" ? "a" : fs.existsSync(p) ? "r+" : "w");
            try { await fh.write(buf, 0, buf.length, mode === "append" ? null : offset); }
            finally { await fh.close(); }
          } else {
            await fsp.writeFile(p, buf);
          }
          const st = await fsp.stat(p);
          return { bytes: buf.length, mtime: st.mtimeMs };
        } catch (e) { throw mapErr(e); }
      },
      async list(p, { showHidden = false } = {}) {
        try {
          const dirents = await fsp.readdir(p, { withFileTypes: true });
          const entries = [];
          let truncated = false;
          for (const ent of dirents) {
            if (!showHidden && ent.name.startsWith(".")) continue;
            if (entries.length >= LIST_CAP) { truncated = true; break; }
            let st = null;
            try { st = await fsp.stat(path.join(p, ent.name)); } catch {}
            entries.push({
              name: ent.name,
              type: ent.isDirectory() ? "dir" : ent.isSymbolicLink() ? "symlink" : ent.isFile() ? "file" : "other",
              size: st?.size ?? 0, mtime: st?.mtimeMs ?? 0,
            });
          }
          entries.sort((a, b) => (a.type === "dir" ? 0 : 1) - (b.type === "dir" ? 0 : 1) || a.name.localeCompare(b.name));
          return { entries, truncated };
        } catch (e) { throw mapErr(e); }
      },
      async mkdir(p, { recursive = true } = {}) {
        try { await fsp.mkdir(p, { recursive }); } catch (e) { throw mapErr(e); }
      },
      async remove(p, { recursive = false } = {}) {
        try {
          const st = await fsp.lstat(p);
          if (st.isDirectory() && !recursive) await fsp.rmdir(p);
          else await fsp.rm(p, { recursive, force: false });
        } catch (e) { throw mapErr(e); }
      },
      async chmod(p, mode) { try { await fsp.chmod(p, mode); } catch (e) { throw mapErr(e); } },
      async rename(src, dst) { try { await fsp.rename(src, dst); } catch (e) { throw mapErr(e); } },
      async copy(src, dst, { recursive = false } = {}) {
        try { await fsp.cp(src, dst, { recursive, errorOnExist: true, force: false }); }
        catch (e) { throw mapErr(e); }
      },
      async realpath(p) { try { return await fsp.realpath(p); } catch (e) { throw mapErr(e); } },
      async hash(p) {
        try {
          const h = crypto.createHash("sha256");
          const fh = await fsp.open(p, "r");
          try {
            const buf = Buffer.alloc(MAX_READ_CHUNK);
            for (;;) {
              const { bytesRead } = await fh.read(buf, 0, buf.length, null);
              if (!bytesRead) break;
              h.update(buf.subarray(0, bytesRead));
            }
          } finally { await fh.close(); }
          return h.digest("hex");
        } catch (e) { throw mapErr(e); }
      },
      async search(root, { glob = "*", type, maxResults = SEARCH_CAP } = {}) {
        const matches = [];
        let truncated = false;
        const cap = Math.min(maxResults, SEARCH_CAP);
        await walk(root, async (full, ent, isDir) => {
          const rel = path.relative(root, full);
          if (globMatch(glob, rel) && (!type || (type === "dir" ? isDir : !isDir && ent.isFile()))) {
            if (matches.length >= cap) { truncated = true; return false; }
            matches.push({ path: full, type: isDir ? "dir" : "file" });
          }
        }, { maxEntries: 100000 });
        return { matches, truncated };
      },
      async grep(root, { pattern, glob, maxResults = GREP_CAP, context = 0 } = {}) {
        let rx;
        try { rx = new RegExp(pattern); } catch { throw envError("EINVAL", "正则表达式无效"); }
        const matches = [];
        let truncated = false;
        const cap = Math.min(maxResults, GREP_CAP);
        const st = await fsp.stat(root).catch(() => null);
        const files = [];
        if (st?.isFile()) files.push(root);
        else await walk(root, async (full, ent, isDir) => {
          if (!isDir && ent.isFile() && (!glob || globMatch(glob, path.relative(root, full)))) files.push(full);
        }, { maxEntries: 100000 });
        for (const file of files) {
          if (matches.length >= cap) { truncated = true; break; }
          try {
            const stf = await fsp.stat(file);
            if (stf.size > 2 * 1024 * 1024) continue;
            const buf = await fsp.readFile(file);
            if (looksBinary(buf)) continue;
            const lines = buf.toString("utf8").split("\n");
            for (let i = 0; i < lines.length; i++) {
              if (!rx.test(lines[i])) continue;
              if (matches.length >= cap) { truncated = true; break; }
              const m = { path: file, line: i + 1, text: lines[i].slice(0, 500) };
              if (context > 0) {
                m.context = lines.slice(Math.max(0, i - context), Math.min(lines.length, i + context + 1)).map((t) => t.slice(0, 500));
              }
              matches.push(m);
            }
          } catch { /* 单文件失败不终止 */ }
        }
        return { matches, truncated };
      },
    };
  }

  get exec() {
    const self = this;
    // 子进程 'exit' 只表示进程结束，stdio 管道里可能还有未送达的数据（快速退出时尤其明显）。
    // 完成条件用 'close'（两条流都排空）；后代进程持有管道导致 close 迟迟不来时，从 exit 起
    // 有界等待，超时按显式失败结算（不把丢失的输出当成功空输出）。
    const STDIO_DRAIN_TIMEOUT_MS = 1000;
    return {
      spawn({ argv, cmd, cwd, env, envMode, owner, signal, onOutput, onExit }) {
        const file = argv?.file || (process.platform === "win32" ? "cmd.exe" : "sh");
        const args = argv?.args || (process.platform === "win32" ? ["/C", cmd] : ["-c", cmd]);
        const child = spawn(file, args, {
          cwd: cwd || undefined,
          env: envMode === "replace" ? (env || {}) : (env ? { ...process.env, ...env } : process.env),
          stdio: ["pipe", "pipe", "pipe"],
          detached: process.platform !== "win32",
          windowsHide: true,
        });
        const id = "lx-" + (++self._seq);
        const decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
        let exited = false, onAbort = null, drainTimer = null;
        const killGroup = () => {
          try {
            if (process.platform === "win32") spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true });
            else process.kill(-child.pid, "SIGKILL");
          } catch { try { child.kill("SIGKILL"); } catch {} }
        };
        const handle = {
          id, pid: child.pid, owner, child,
          write(data, close) { try { child.stdin.write(data); if (close) child.stdin.end(); } catch {} },
          kill() {
            if (exited) return;
            killGroup();
          },
        };
        self._execs.set(id, handle);
        child.stdout.on("data", (d) => { const t = decoders.stdout.write(d); if (t) onOutput?.("stdout", t); });
        child.stderr.on("data", (d) => { const t = decoders.stderr.write(d); if (t) onOutput?.("stderr", t); });
        child.stdin.on("error", () => {});
        // 防重复结算：exit / close / error / 排空超时 / 取消 都只结算一次。
        const finish = (code, exitSignal, failure) => {
          if (exited) return;
          exited = true;
          if (drainTimer) { clearTimeout(drainTimer); drainTimer = null; }
          if (onAbort) signal?.removeEventListener("abort", onAbort);
          self._execs.delete(id);
          const tail = decoders.stdout.end() + decoders.stderr.end();
          if (tail) onOutput?.("stdout", tail);
          onExit?.({ code, signal: exitSignal, ...(failure ? { error: failure } : {}) });
        };
        child.on("exit", (code, exitSignal) => {
          // 进程已结束：等 close 把两条流排空；若后代持有管道导致 close 不来，有界失败。
          if (drainTimer || exited) return;
          drainTimer = setTimeout(() => {
            drainTimer = null;
            if (exited) return;
            const failure = Object.assign(Error("stdio 排空超时：子进程已退出但输出流未关闭（可能有后代进程持有管道）"), { code: "ESTDIODRAIN" });
            onOutput?.("stderr", "\r\n[stdio 排空超时：子进程已退出但输出流未关闭，输出可能不完整]\r\n");
            killGroup();
            // 排空超时是显式失败：即使子进程退出码为 0，也不得按成功结算。
            finish(-1, exitSignal, failure);
          }, STDIO_DRAIN_TIMEOUT_MS);
          drainTimer.unref?.();
        });
        child.on("close", (code, exitSignal) => finish(code ?? null, exitSignal ?? null));
        child.on("error", (e) => { onOutput?.("stderr", String(e.message || e)); finish(-1, null, e); });
        if (signal) {
          onAbort = () => handle.kill();
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
        }
        return handle;
      },
      async run({ argv, cmd, cwd, env, envMode, timeoutMs, owner, signal, onOutput, stdin }) {
        return new Promise((resolve, reject) => {
          let timer = null, timedOut = false, settled = false, handle = null, onAbort = null;
          const cleanup = () => {
            if (timer) clearTimeout(timer);
            if (onAbort) signal?.removeEventListener("abort", onAbort);
          };
          const finish = (value) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(value);
          };
          handle = self.exec.spawn({
            argv, cmd, cwd, env, envMode, owner, onOutput,
            onExit: ({ code, signal: exitSignal, error }) => {
              const detail = error ? { error: error.message, ...(error.code === "ESTDIODRAIN" ? { stdioDrainTimeout: true } : {}) } : {};
              if (timedOut) finish({ code: code ?? -1, signal: exitSignal, timeout: true, ...detail });
              else finish({ code: code ?? -1, signal: exitSignal, ...detail });
            },
          });
          if (stdin != null) handle.write(stdin, true);
          if (timeoutMs > 0) {
            timer = setTimeout(() => { timedOut = true; handle.kill(); }, timeoutMs);
            timer.unref?.();
          }
          if (signal) {
            onAbort = () => {
              if (settled) return;
              settled = true;
              cleanup();
              handle.kill();
              reject(envError("ECANCELLED", "已取消"));
            };
            signal.addEventListener("abort", onAbort, { once: true });
            if (signal.aborted) onAbort();
          }
        });
      },
      list() {
        return [...self._execs.values()].map((h) => ({ ch: h.id, pid: h.pid, owner: h.owner || null }));
      },
    };
  }

  // 本机 PTY：Linux 用 script(1) 持有 master，stty 经 /proc 调整尺寸（与既有终端同机制）。
  // Windows 本机 ConPTY 由本地 Bridge 二进制承载（Phase 4 接线；此处如实报 EUNSUPPORTED）。
  // Windows 本机无 script(1)：复用本地 Bridge 的 ConPTY 实现（同一契约）。
  _winPty() {
    if (this._winProv) return this._winProv.pty;
    let dir = path.dirname(fileURLToPath(import.meta.url));
    let bin = null;
    for (let i = 0; i < 8; i++) {
      const cand = path.join(dir, "bridge", "bin", "wyrm-bridge-windows-amd64.exe");
      if (fs.existsSync(cand)) { bin = cand; break; }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    if (!bin) throw envError("EUNSUPPORTED", "缺少 Windows 本机 Bridge 二进制（先运行 node scripts/build-bridge.mjs）");
    const child = spawn(bin, ["--stdio"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const conn = new BridgeConnection(child, { label: "local-win" });
    this._winConn = conn;
    this._winProv = new BridgeProvider({ id: LOCAL_ENV_ID, type: "local", name: "本机" }, conn);
    conn.hello("local").then(() => this._winProv.refreshInfo()).catch(() => {});
    return this._winProv.pty;
  }

  get pty() {
    const self = this;
    return {
      open({ cwd, env, shell, cols = 100, rows = 30, owner, onData, onExit }) {
        if (process.platform === "win32") return self._winPty().open({ cwd, env, shell, cols, rows, owner, onData, onExit });
        const sh = shell || process.env.SHELL || "/bin/bash";
        const child = spawn("script", ["-qefc", 'exec "$SHELL"', "/dev/null"], {
          cwd: cwd || self.info.home,
          env: { ...process.env, ...(env || {}), SHELL: sh, TERM: "xterm-256color" },
          stdio: ["pipe", "pipe", "pipe"], detached: true,
        });
        const id = "lp-" + (++self._seq);
        const dec = { out: new StringDecoder("utf8"), err: new StringDecoder("utf8") };
        let closed = false;
        const shellProc = () => {
          try {
            const sp = fs.readFileSync(`/proc/${child.pid}/task/${child.pid}/children`, "utf8").trim().split(/\s+/)[0];
            if (!sp) return null;
            const proc = "/proc/" + sp;
            if (/^\/dev\/pts\/\d+$/.test(fs.readlinkSync(proc + "/fd/0"))) return proc;
          } catch {}
          return null;
        };
        const handle = {
          id, pid: child.pid, shell: sh, owner, closed: false,
          input(data) { if (!closed) { try { child.stdin.write(String(data)); } catch {} } },
          resize(c, r) {
            const proc = shellProc();
            if (!proc) return;
            let fd;
            try {
              fd = fs.openSync(proc + "/fd/0", fs.constants.O_RDONLY | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
              execFileSync("/usr/bin/stty", ["cols", String(Math.trunc(c)), "rows", String(Math.trunc(r))], { stdio: [fd, "ignore", "ignore"], timeout: 500 });
            } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
          },
          cwd() { const proc = shellProc(); try { return proc ? fs.readlinkSync(proc + "/cwd") : null; } catch { return null; } },
          close() {
            if (closed) return;
            closed = true; handle.closed = true;
            self._ptys.delete(id);
            try { child.stdin.end(); } catch {}
            try { process.kill(-child.pid, "SIGHUP"); } catch {}
            setTimeout(() => {
              try { if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGKILL"); } catch {}
            }, 300).unref();
          },
          // 目录占用检查（worktree 清理保护用）
          usesDirectory(under) {
            const pending = [child.pid], seen = new Set();
            while (pending.length) {
              const pid = pending.pop();
              if (seen.has(pid)) continue;
              seen.add(pid);
              if (seen.size > 1024) return true;
              try {
                if (under(fs.readlinkSync(`/proc/${pid}/cwd`))) return true;
                for (const c of fs.readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(/\s+/)) if (c) pending.push(Number(c));
              } catch (e) { if (!["ENOENT", "ESRCH"].includes(e.code)) return true; }
            }
            return false;
          },
        };
        self._ptys.set(id, handle);
        child.stdout.on("data", (d) => { if (!closed) { const t = dec.out.write(d); if (t) onData?.(t); } });
        child.stderr.on("data", (d) => { if (!closed) { const t = dec.err.write(d); if (t) onData?.(t); } });
        child.stdin.on("error", () => {});
        const finish = (code, error) => {
          if (closed) return;
          closed = true; handle.closed = true;
          self._ptys.delete(id);
          const tail = dec.out.end() + dec.err.end();
          if (tail) onData?.(tail);
          // 终端结束契约：退出码未知为 null（不伪装成 0）；启动失败带 error 供上层区分 failed。
          onExit?.({ code: code ?? null, ...(error ? { error } : {}) });
        };
        child.on("exit", (code) => finish(code));
        child.on("error", (error) => finish(null, error));
        if (cols !== 100 || rows !== 30) setTimeout(() => handle.resize(cols, rows), 150).unref();
        return handle;
      },
    };
  }
}