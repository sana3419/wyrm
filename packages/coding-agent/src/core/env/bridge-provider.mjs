// BridgeProvider：经 BridgeConnection 访问远端资源。与 LocalProvider 同一契约。
// 平台差异在 Bridge 内；这里只做协议映射与 base64 编解码。
import { envError, pathRules, MAX_READ_CHUNK, MAX_TEXT_PREVIEW } from "./provider.mjs";
import { newChannelId } from "./connection.mjs";
import { StringDecoder } from "node:string_decoder";

const b64 = (buf) => Buffer.from(buf).toString("base64");
const unb64 = (s) => Buffer.from(s || "", "base64");
const typeOf = (x) => (x.isSymlink ? "symlink" : x.isDir ? "dir" : x.isFile ? "file" : "other");
const statFrom = (x) => ({ type: typeOf(x), size: x.size, mode: x.mode, mtime: x.mtime, nlink: x.nlink, symlinkTarget: x.linkTarget });

export class BridgeProvider {
  constructor(env, conn) {
    this.environmentId = env.id;
    this.kind = "bridge";
    this.env = env;
    this.conn = conn;
    const ci = conn.info || {};
    const osName = ci.os || (process.platform === "win32" ? "windows" : process.platform);
    this.info = {
      os: osName, arch: ci.arch, home: ci.home,
      user: ci.user, shell: ci.shell, hostname: ci.hostname,
      pathSep: osName === "windows" ? "\\" : "/", tmpdir: ci.tmpdir || "",
    };
    this.paths = pathRules(this.info.os);
  }
  refreshInfo() {
    const ci = this.conn.info || {};
    if (!ci.os) return;
    this.info = { os: ci.os, arch: ci.arch, home: ci.home, user: ci.user, shell: ci.shell, hostname: ci.hostname, pathSep: ci.os === "windows" ? "\\" : "/", tmpdir: ci.tmpdir || "" };
    this.paths = pathRules(this.info.os);
  }

  status() {
    return { connection: this.conn.closed ? "disconnected" : "connected", bridge: { version: this.conn.info?.version, pid: this.conn.info?.pid } };
  }
  async close() { this.conn.close(); }

  req(method, params, opts) { return this.conn.request(method, params, opts); }

  get fs() {
    const self = this;
    const call = (m, p, o) => self.req(m, p, o);
    return {
      stat: async (p, { lstat = false } = {}) => statFrom(await call("fs.stat", { path: p, lstat })),
      async read(p, { offset = 0, length = MAX_READ_CHUNK } = {}) {
        const r = await call("fs.read", { path: p, offset, length });
        return { data: unb64(r.data), eof: r.eof, size: r.size };
      },
      async readText(p, { maxBytes = MAX_TEXT_PREVIEW } = {}) {
        // 分块读取拼接，绝不整文件一次性 base64
        let text = "", offset = 0, size = 0, truncated = false;
        const decoder = new StringDecoder("utf8");
        for (;;) {
          const r = await call("fs.read", { path: p, offset, length: Math.min(MAX_READ_CHUNK, maxBytes - offset) });
          size = r.size;
          const chunk = unb64(r.data);
          if (offset === 0 && chunk.includes(0)) throw envError("EINVAL", "二进制文件");
          text += decoder.write(chunk);
          offset += chunk.length;
          if (r.eof || offset >= maxBytes) { truncated = !r.eof; break; }
          if (chunk.length === 0) break;
        }
        text += decoder.end();
        return { text, size, truncated };
      },
      async write(p, data, { mode = "overwrite", mkdirp = false, atomic = false, offset } = {}) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
        // 大内容分块：首块按模式写，后续 append；atomic 由 Bridge 端临时文件保证仅小块直写时退化为分块
        if (buf.length <= MAX_READ_CHUNK) {
          const r = await call("fs.write", { path: p, data: b64(buf), mode, mkdirp, atomic, offset });
          return { bytes: r.written ?? r.bytes ?? buf.length, mtime: r.mtime };
        }
        if (mode === "create" || atomic || offset != null) {
          if (mode === "create") {
            const exists = await call("fs.stat", { path: p }).then(() => true, () => false);
            if (exists) throw envError("EEXIST", "文件已存在");
          }
          // 需要原子/定位语义的大文件：分块写临时文件再 rename
          const tmp = p + ".wyrm-up-" + Date.now().toString(36);
          await call("fs.write", { path: tmp, data: b64(buf.subarray(0, MAX_READ_CHUNK)), mode: "create", mkdirp });
          for (let i = MAX_READ_CHUNK; i < buf.length; i += MAX_READ_CHUNK) {
            await call("fs.write", { path: tmp, data: b64(buf.subarray(i, i + MAX_READ_CHUNK)), mode: "append" });
          }
          await call("fs.rename", { path: tmp, to: p });
          const st = await call("fs.stat", { path: p });
          return { bytes: buf.length, mtime: st.mtime };
        }
        await call("fs.write", { path: p, data: b64(buf.subarray(0, MAX_READ_CHUNK)), mode, mkdirp });
        for (let i = MAX_READ_CHUNK; i < buf.length; i += MAX_READ_CHUNK) {
          await call("fs.write", { path: p, data: b64(buf.subarray(i, i + MAX_READ_CHUNK)), mode: "append" });
        }
        const st = await call("fs.stat", { path: p });
        return { bytes: buf.length, mtime: st.mtime };
      },
      list: async (p, { showHidden = false } = {}) => {
        const r = await call("fs.list", { path: p, showHidden });
        const entries = (r.entries || []).map((x) => ({ name: x.name, type: typeOf(x), size: x.size, mtime: x.mtime }));
        entries.sort((a, b) => (a.type === "dir" ? 0 : 1) - (b.type === "dir" ? 0 : 1) || a.name.localeCompare(b.name));
        return { entries, truncated: r.truncated };
      },
      mkdir: (p, { recursive = true } = {}) => call("fs.mkdir", { path: p, recursive }),
      remove: (p, { recursive = false } = {}) => call("fs.remove", { path: p, recursive }),
      chmod: (p, mode) => call("fs.chmod", { path: p, mode }),
      rename: (src, dst) => call("fs.rename", { path: src, to: dst }),
      copy: (src, dst, { recursive = false } = {}) => call("fs.copy", { path: src, to: dst, recursive }),
      realpath: async (p) => (await call("fs.realpath", { path: p })).path,
      hash: async (p) => (await call("fs.hash", { path: p })).sha256,
      search: async (root, { glob = "*", type, maxResults } = {}) => {
        const r = await call("fs.search", { path: root, glob, type, maxResults }, { timeoutMs: 120000 });
        return { matches: (r.results || []).map((x) => ({ path: x.path, type: x.isDir ? "dir" : "file" })), truncated: r.truncated };
      },
      grep: async (root, { pattern, glob, maxResults, context } = {}) => {
        const r = await call("fs.grep", { path: root, pattern, glob, maxResults, context }, { timeoutMs: 120000 });
        return { matches: (r.results || []).map((x) => ({ path: x.path, line: x.line, text: x.text, context: [...(x.before || []), x.text, ...(x.after || [])] })), truncated: r.truncated };
      },
    };
  }

  get exec() {
    const self = this;
    return {
      spawn({ argv, cmd, cwd, env, envMode, owner, signal, onOutput, onExit }) {
        const ch = newChannelId("x");
        let exited = false, onAbort = null;
        const detach = () => { if (onAbort) signal?.removeEventListener("abort", onAbort); };
        self.conn.registerChannel(ch, (ev, data) => {
          if (ev === "exec.out") onOutput?.(data.stream, unb64(data.data).toString("utf8"));
          else if (ev === "exec.exit") {
            if (exited) return;
            exited = true;
            detach();
            self.conn.unregisterChannel(ch);
            onExit?.({ code: data.code, signal: data.signal, timeout: data.timeout });
          } else if (ev === "connection_lost") {
            if (exited) return;
            exited = true;
            detach();
            onExit?.({ code: -1, signal: null, lost: true });
          }
        }, owner);
        const started = self.req("exec.run", { ch, argv, cmd, cwd, env, envMode }, { owner });
        started.catch((e) => {
          if (!exited) { exited = true; detach(); self.conn.unregisterChannel(ch); onOutput?.("stderr", e.message); onExit?.({ code: -1, signal: null, error: e }); }
        });
        const handle = {
          id: ch, pid: null, owner, started,
          write(data, close) { self.req("exec.stdin", { ch, data: b64(data), close: !!close }).catch(() => {}); },
          kill() { self.conn.cancel(ch); },
        };
        if (signal) {
          onAbort = () => handle.kill();
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
        }
        return handle;
      },
      async run({ argv, cmd, cwd, env, envMode, timeoutMs, owner, signal, onOutput, stdin }) {
        return new Promise((resolve, reject) => {
          const ch = newChannelId("x");
          let settled = false, onAbort = null;
          const detach = () => { if (onAbort) signal?.removeEventListener("abort", onAbort); };
          self.conn.registerChannel(ch, (ev, data) => {
            if (ev === "exec.out") onOutput?.(data.stream, unb64(data.data).toString("utf8"));
            else if (ev === "exec.exit") {
              if (settled) return;
              settled = true;
              detach();
              self.conn.unregisterChannel(ch);
              resolve({ code: data.code ?? -1, signal: data.signal, timeout: data.timeout });
            } else if (ev === "connection_lost") {
              if (settled) return;
              settled = true;
              detach();
              reject(envError("ECONNLOST", "连接断开，执行结果未知（不自动重发）"));
            }
          }, owner);
          onAbort = () => {
            if (settled) return;
            settled = true;
            detach();
            self.conn.cancel(ch);
            reject(envError("ECANCELLED", "已取消"));
          };
          if (signal) {
            signal.addEventListener("abort", onAbort, { once: true });
            if (signal.aborted) onAbort();
          }
          if (settled) return;
          self.req("exec.run", { ch, argv, cmd, cwd, env, envMode, timeoutMs }, { owner, timeoutMs: (timeoutMs || 0) + 3600000 })
            .then((r) => { if (stdin != null) self.req("exec.stdin", { ch, data: b64(stdin), close: true }).catch(() => {}); return r; })
            .catch((e) => { if (!settled) { settled = true; detach(); self.conn.unregisterChannel(ch); reject(e); } });
        });
      },
      async list() { return self.req("exec.list", {}); },
    };
  }

  get pty() {
    const self = this;
    return {
      open({ cwd, env, shell, cols = 100, rows = 30, owner, onData, onExit }) {
        const ch = newChannelId("t");
        let closed = false;
        self.conn.registerChannel(ch, (ev, data) => {
          if (ev === "pty.data") onData?.(unb64(data.data).toString("utf8"));
          else if (ev === "pty.exit") {
            if (closed) return;
            closed = true;
            self.conn.unregisterChannel(ch);
            onExit?.({ code: data.code ?? null });
          } else if (ev === "connection_lost") {
            if (closed) return;
            closed = true;
            onData?.("\r\n[连接已断开，远端终端状态未知]\r\n");
            onExit?.({ code: -1, lost: true });
          }
        }, owner);
        const started = self.req("pty.open", { ch, cwd, env, shell, cols, rows }, { owner });
        const handle = {
          id: ch, owner, started, closed: false, shell: shell || self.info.shell,
          input(data) { self.req("pty.input", { ch, data: b64(data) }).catch(() => {}); },
          resize(c, r) { self.req("pty.resize", { ch, cols: Math.trunc(c), rows: Math.trunc(r) }).catch(() => {}); },
          async cwd() { try { return (await self.req("pty.cwd", { ch })).cwd || null; } catch { return null; } },
          close() {
            if (closed) return;
            closed = true; handle.closed = true;
            self.conn.unregisterChannel(ch);
            self.req("pty.close", { ch }).catch(() => {});
          },
        };
        started.then((r) => { handle.pid = r.pid; handle.shell = r.shell || handle.shell; })
          .catch((e) => { if (!closed) { closed = true; handle.closed = true; self.conn.unregisterChannel(ch); onData?.(`\r\n[终端启动失败：${e.message}]\r\n`); onExit?.({ code: -1, error: e }); } });
        return handle;
      },
    };
  }
}