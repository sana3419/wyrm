// BridgeConnection：单连接多路复用 NDJSON 客户端。
// 请求/响应按 id 关联；事件按 ch 路由；owner 归属取消；心跳；在飞上限排队；断线语义。
// 断线时所有未完成请求以 ECONNLOST 拒绝——已发出但结果未知的写入/exec/git 不得自动重发。
import { EventEmitter } from "node:events";
import crypto from "node:crypto";
import readline from "node:readline";
import { envError } from "./provider.mjs";

const MAX_INFLIGHT = 64;
const REQUEST_TIMEOUT = 30000;
const PING_INTERVAL = 15000;

export function newChannelId(prefix = "ch") {
  return prefix + "-" + crypto.randomBytes(6).toString("hex");
}

export class BridgeConnection extends EventEmitter {
  constructor(child, { label = "bridge" } = {}) {
    super();
    this.child = child;
    this.label = label;
    this.pending = new Map();   // id → {resolve, reject, timer, method}
    this.channels = new Map();  // ch → {onEvent, owner}
    this.queue = [];
    this.inflight = 0;
    this.closed = false;
    this.info = null;
    this._seq = 0;
    this._rl = readline.createInterface({ input: child.stdout });
    this._rl.on("line", (line) => this._onLine(line));
    child.stderr?.on("data", (d) => this.emit("stderr", String(d)));
    child.stdin.on("error", () => {});
    const finish = (why) => this._shutdown(why);
    child.on("exit", (code, signal) => finish(`bridge 进程退出（code=${code} signal=${signal}）`));
    child.on("error", (e) => finish(`bridge 连接失败：${e.message}`));
    this._rl.on("close", () => { if (!this.closed) finish("bridge 输出流关闭"); });
    this._ping = setInterval(() => {
      this.request("ping", {}, { timeoutMs: 10000 }).catch(() => {
        if (!this.closed) this._shutdown("bridge 心跳超时");
      });
    }, PING_INTERVAL);
    this._ping.unref?.();
  }

  _onLine(line) {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.ev) {
      const ch = this.channels.get(msg.ch);
      if (ch) { try { ch.onEvent(msg.ev, msg.data || {}); } catch {} }
      return;
    }
    if (msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      this.inflight--;
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else {
        const e = new Error(msg.error?.message || "bridge 请求失败");
        e.code = msg.error?.code || "EINTERNAL";
        p.reject(e);
      }
      this._drain();
    }
  }

  _send(obj) {
    if (this.closed) throw envError("ECONNLOST", "bridge 连接已断开");
    this.child.stdin.write(JSON.stringify(obj) + "\n");
  }

  _drain() {
    while (this.inflight < MAX_INFLIGHT && this.queue.length) {
      const next = this.queue.shift();
      next.job();
    }
  }

  request(method, params = {}, { timeoutMs = REQUEST_TIMEOUT, owner } = {}) {
    if (this.closed) return Promise.reject(envError("ECONNLOST", "bridge 连接已断开（结果未知，不自动重发）"));
    return new Promise((resolve, reject) => {
      const job = () => {
        const id = "r" + (++this._seq);
        const timer = setTimeout(() => {
          if (this.pending.has(id)) {
            this.pending.delete(id);
            this.inflight--;
            reject(envError("ETIMEOUT", `bridge 请求超时：${method}`));
            this._drain();
          }
        }, timeoutMs);
        timer.unref?.();
        this.pending.set(id, { resolve, reject, timer, method });
        this.inflight++;
        try { this._send({ id, method, params, ...(owner ? { owner } : {}) }); }
        catch (e) {
          this.pending.delete(id);
          this.inflight--;
          clearTimeout(timer);
          reject(e);
        }
      };
      if (this.inflight < MAX_INFLIGHT) job();
      else this.queue.push({ job, reject });
    });
  }

  registerChannel(ch, onEvent, owner) {
    this.channels.set(ch, { onEvent, owner });
  }
  unregisterChannel(ch) { this.channels.delete(ch); }

  cancel(ch) {
    if (this.closed) return;
    this.request("cancel", { ch }).catch(() => {});
  }
  cancelOwner(owner) {
    if (this.closed || !owner) return;
    this.request("cancelOwner", { owner }).catch(() => {});
  }

  async hello(hostVersion) {
    const result = await this.request("hello", { protocol: 1, hostVersion }, { timeoutMs: 15000 });
    if (result?.protocol !== 1) throw envError("EINTERNAL", "bridge 协议版本不匹配");
    this.info = result;
    return result;
  }

  _shutdown(why) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this._ping);
    const err = () => envError("ECONNLOST", why + "（已发出的操作结果未知，不自动重发）");
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err()); }
    this.pending.clear();
    // 排队请求尚未发出，可安全拒绝（非结果未知）
    for (const q of this.queue.splice(0)) { q.reject(envError("ECANCELLED", "连接断开，请求未发出")); }
    this.inflight = 0;
    for (const [, ch] of this.channels) { try { ch.onEvent("connection_lost", { reason: why }); } catch {} }
    this.channels.clear();
    try { this.child.kill("SIGKILL"); } catch {}
    this.emit("disconnect", why);
  }

  close() {
    if (this.closed) return;
    try { this._send({ id: "bye", method: "shutdown", params: {} }); } catch {}
    setTimeout(() => this._shutdown("连接已关闭"), 500).unref();
  }
}