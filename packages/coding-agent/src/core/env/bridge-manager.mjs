// EnvironmentManager：统一管理所有运行环境的 Provider 与 Bridge 生命周期。
// 探测 → 版本/哈希校验 → 分块上传 → 原子替换 → 启动握手 → 自动重连 → 空闲回收。
// Bridge 无业务状态：删除后下次连接自动重新部署，Host 配置与会话不受影响。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { envError } from "./provider.mjs";
import { LocalProvider } from "./local-provider.mjs";
import { BridgeProvider } from "./bridge-provider.mjs";
import { BridgeConnection } from "./connection.mjs";
import { readEnvironments, getEnvironment, environmentView, LOCAL_ENV_ID } from "./environments.mjs";
import { runOnce, spawnBridgeProcess, probeEnvironment, uploadFile, shellQuote, hostPlatform, listWslDistros, sshArgs } from "./transport.mjs";
import { spawn } from "node:child_process";

const RECONNECT_DELAYS = [1000, 2000, 5000, 10000, 30000];
const IDLE_CLOSE_MS = 10 * 60 * 1000;

function findBridgeDir() {
  if (process.env.WYRM_BRIDGE_DIR) return process.env.WYRM_BRIDGE_DIR;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, "bridge", "bin");
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function hostVersion() {
  try {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 8; i++) {
      const pkg = path.join(dir, "package.json");
      if (fs.existsSync(pkg)) {
        const j = JSON.parse(fs.readFileSync(pkg, "utf8"));
        if (j.name === "wyrm" || j.workspaces) return j.version || "0.0.0";
      }
      dir = path.dirname(dir);
    }
  } catch {}
  return "0.0.0";
}

export class EnvironmentManager {
  constructor(home, { onState } = {}) {
    this.home = home;
    this.onState = onState;
    this.local = new LocalProvider();
    this.entries = new Map(); // envId → {provider, conn, state, error, info, bridge, lastUsed, retries}
    this.connecting = new Map();
    this.version = hostVersion();
    this._idle = setInterval(() => this._reclaimIdle(), 60000);
    this._idle.unref?.();
  }

  _entry(id) {
    if (!this.entries.has(id)) this.entries.set(id, { state: "idle", error: null, info: null, bridge: null, lastUsed: 0, retries: 0 });
    return this.entries.get(id);
  }

  _notify(id) {
    try { this.onState?.(id, this.stateView(id)); } catch {}
  }

  stateView(id) {
    const e = this._entry(id);
    return { connection: e.state, error: e.error, info: e.info, bridge: e.bridge };
  }

  views() {
    return readEnvironments(this.home).map((env) => environmentView(env, this.stateView(env.id)));
  }

  async wslDistros() { return listWslDistros(); }

  // 上层唯一入口：拿会话所属环境的 Provider。连接失败抛错，绝不静默回退本机。
  async getProvider(environmentId) {
    const id = environmentId || LOCAL_ENV_ID;
    if (id === LOCAL_ENV_ID) return this.local;
    const env = getEnvironment(this.home, id);
    if (!env) throw envError("EINVAL", `运行环境不存在（${id}）；历史会话仍可查看，请重新配置或切换环境`);
    const e = this._entry(id);
    e.lastUsed = Date.now();
    if (e.provider && e.conn && !e.conn.closed) return e.provider;
    return this.connect(id);
  }

  // 已连接时同步取用（工具热路径）；未连接返回 null，由调用方决定等待或报离线。
  peekProvider(environmentId) {
    const id = environmentId || LOCAL_ENV_ID;
    if (id === LOCAL_ENV_ID) return this.local;
    const e = this.entries.get(id);
    if (e?.provider && e.conn && !e.conn.closed) { e.lastUsed = Date.now(); return e.provider; }
    return null;
  }

  async connect(id, { force = false } = {}) {
    if (this.connecting.has(id)) return this.connecting.get(id);
    const env = getEnvironment(this.home, id);
    if (!env || env.type === "local") throw envError("EINVAL", "环境不存在或为本机");
    const task = this._connect(env, force).finally(() => this.connecting.delete(id));
    this.connecting.set(id, task);
    return task;
  }

  async _connect(env, force) {
    const e = this._entry(env.id);
    const setState = (state, extra = {}) => { Object.assign(e, { state, ...extra }); this._notify(env.id); };
    try {
      setState("connecting", { error: null });
      const probe = await probeEnvironment(env);
      e.info = probe;
      const binDir = findBridgeDir();
      if (!binDir) throw envError("EINTERNAL", "找不到 Bridge 二进制目录（先运行 node scripts/build-bridge.mjs）");
      const binName = `wyrm-bridge-${probe.os}-${probe.arch}` + (probe.os === "windows" ? ".exe" : "");
      const binPath = path.join(binDir, binName);
      if (!fs.existsSync(binPath)) throw envError("EUNSUPPORTED", `缺少 ${probe.os}/${probe.arch} 的 Bridge 二进制（${binName}）`);
      const remoteDir = probe.os === "windows"
        ? `${probe.home}\\.wyrm\\bridge\\${this.version}`
        : `${probe.home}/.wyrm/bridge/${this.version}`;
      const remotePath = remoteDir + (probe.os === "windows" ? "\\wyrm-bridge.exe" : "/wyrm-bridge");
      setState("deploying");
      await this._ensureBridge(env, probe, binPath, remoteDir, remotePath, force, (p) => { e.deployProgress = p; this._notify(env.id); });
      e.bridge = { version: this.version, path: remotePath, os: probe.os, arch: probe.arch };
      const child = spawnBridgeProcess(env, remotePath);
      const conn = new BridgeConnection(child, { label: env.name });
      const info = await conn.hello(this.version);
      e.info = { ...probe, ...info };
      e.provider = new BridgeProvider(env, conn);
      e.conn = conn;
      e.retries = 0;
      e.lastUsed = Date.now();
      setState("connected", { error: null });
      conn.on("disconnect", (why) => {
        e.provider = null; e.conn = null;
        setState("disconnected", { error: why });
        this._scheduleReconnect(env.id);
      });
      this._cleanupOldVersions(env, probe).catch(() => {});
      return e.provider;
    } catch (err) {
      e.provider = null;
      setState("error", { error: err.message });
      throw err;
    }
  }

  async _ensureBridge(env, probe, binPath, remoteDir, remotePath, force, onProgress) {
    const expected = this.version;
    if (!force) {
      const checkCmd = probe.os === "windows"
        ? `powershell -NoProfile -Command "if (Test-Path '${remotePath}') { & '${remotePath}' --version } else { exit 1 }"`
        : `${shellQuote(remotePath)} --version 2>/dev/null`;
      const r = await runOnce(env, checkCmd).catch(() => ({ code: -1, stdout: "" }));
      if (r.code === 0 && r.stdout.trim() === expected) return;
    }
    const localHash = crypto.createHash("sha256").update(fs.readFileSync(binPath)).digest("hex");
    const tmpPath = remotePath + ".tmp";
    if (probe.os === "windows" && env.type === "ssh") {
      await this._sftpUpload(env, binPath, tmpPath, onProgress);
      await runOnce(env, `powershell -NoProfile -Command "$h=(Get-FileHash -Algorithm SHA256 '${tmpPath}').Hash.ToLower(); if ($h -ne '${localHash}') { exit 2 }; New-Item -ItemType Directory -Force -Path '${remoteDir}' | Out-Null; Move-Item -Force '${tmpPath}' '${remotePath}'"`);
    } else {
      await uploadFile(env, binPath, tmpPath, { onProgress: (s, t) => onProgress?.({ sent: s, total: t }) });
      const verify = await runOnce(env, `sha256sum ${shellQuote(tmpPath)} | cut -d' ' -f1`);
      if (verify.code !== 0 || verify.stdout.trim() !== localHash) {
        await runOnce(env, `rm -f ${shellQuote(tmpPath)}`).catch(() => {});
        throw envError("EINTERNAL", "Bridge 上传完整性校验失败（sha256 不匹配），已清理临时文件");
      }
      const finalize = await runOnce(env, `chmod +x ${shellQuote(tmpPath)} && mv -f ${shellQuote(tmpPath)} ${shellQuote(remotePath)} && ${shellQuote(remotePath)} --version`);
      if (finalize.code !== 0 || finalize.stdout.trim() !== expected) {
        throw envError("EINTERNAL", `Bridge 部署后自检失败：${(finalize.stderr || finalize.stdout).slice(0, 200)}`);
      }
    }
    onProgress?.(null);
  }

  async _sftpUpload(env, binPath, remotePath, onProgress) {
    // Windows 远端（默认 shell 非 unix）：走 sftp 二进制上传
    const c = env.config || {};
    const args = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
    if (c.port) args.push("-P", String(c.port));
    if (c.identityFile) args.push("-i", c.identityFile);
    args.push(c.user ? `${c.user}@${c.host}` : c.host);
    await new Promise((resolve, reject) => {
      const child = spawn("sftp", args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      let err = "";
      child.stderr.on("data", (d) => { err += d; });
      child.on("error", (e) => reject(envError("EINTERNAL", e.message)));
      child.on("exit", (code) => code === 0 ? resolve() : reject(envError("EINTERNAL", `sftp 上传失败：${err.slice(0, 200)}`)));
      const dir = remotePath.slice(0, remotePath.lastIndexOf("\\"));
      child.stdin.write(`-mkdir "${dir.replaceAll("\\", "/")}"\nput "${binPath}" "${remotePath.replaceAll("\\", "/")}"\nbye\n`);
      child.stdin.end();
      onProgress?.({ sent: 0, total: fs.statSync(binPath).size });
    });
  }

  async _cleanupOldVersions(env, probe) {
    if (probe.os === "windows") return;
    const base = `${probe.home}/.wyrm/bridge`;
    await runOnce(env, `cd ${shellQuote(base)} 2>/dev/null && ls -1 | grep -v '^${this.version}$' | while read d; do rm -rf -- "$d"; done; true`);
  }

  _scheduleReconnect(id) {
    const e = this._entry(id);
    if (e.retries >= RECONNECT_DELAYS.length) {
      e.state = "error";
      e.error = (e.error || "") + "（自动重连已停止，可手动重连）";
      this._notify(id);
      return;
    }
    const delay = RECONNECT_DELAYS[e.retries++];
    setTimeout(() => {
      const env = getEnvironment(this.home, id);
      if (!env) return;
      if (e.conn && !e.conn.closed) return;
      this.connect(id).catch(() => {});
    }, delay).unref?.();
  }

  _reclaimIdle() {
    const now = Date.now();
    for (const [id, e] of this.entries) {
      if (!e.conn || e.conn.closed) continue;
      if (e.conn.channels.size > 0 || e.conn.pending.size > 0) { e.lastUsed = now; continue; }
      if (now - e.lastUsed > IDLE_CLOSE_MS) {
        e.conn.close();
        e.provider = null; e.conn = null;
        e.state = "idle";
        this._notify(id);
      }
    }
  }

  async reconnect(id) {
    const e = this._entry(id);
    e.retries = 0;
    if (e.conn) { try { e.conn.close(); } catch {} }
    return this.connect(id);
  }

  async redeploy(id) {
    const e = this._entry(id);
    if (e.conn) { try { e.conn.close(); } catch {} }
    e.provider = null; e.conn = null;
    return this.connect(id, { force: true });
  }

  async clearBridge(id) {
    const env = getEnvironment(this.home, id);
    if (!env || env.type === "local") throw envError("EINVAL", "本机环境无 Bridge 缓存");
    const e = this._entry(id);
    if (e.conn) { try { e.conn.close(); } catch {} }
    e.provider = null; e.conn = null; e.state = "idle"; e.bridge = null;
    this._notify(id);
    const probe = e.info?.home ? e.info : await probeEnvironment(env);
    if (probe.os === "windows") {
      await runOnce(env, `powershell -NoProfile -Command "Remove-Item -Recurse -Force '${probe.home}\\.wyrm\\bridge' -ErrorAction SilentlyContinue"`);
    } else {
      await runOnce(env, `rm -rf -- ${shellQuote(probe.home + "/.wyrm/bridge")}`);
    }
    return { cleared: true };
  }

  disconnect(id) {
    const e = this.entries.get(id);
    if (e?.conn) { e.retries = RECONNECT_DELAYS.length; e.conn.close(); }
  }

  async close() {
    clearInterval(this._idle);
    for (const [, e] of this.entries) { if (e.conn) { e.retries = RECONNECT_DELAYS.length; try { e.conn.close(); } catch {} } }
    await this.local.close();
  }
}