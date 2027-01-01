// Transport：stdio 传输。SSH 复用系统客户端与 ~/.ssh/config、SSH Agent；WSL 经 wsl.exe（Windows Host）。
// 平台差异收敛在此：上层只见「一条可靠的字节管道 + 一次性命令执行」。
import { spawn } from "node:child_process";
import fs from "node:fs";
import { envError } from "./provider.mjs";

export function hostPlatform() {
  return process.platform === "win32" ? "windows" : process.platform;
}

export function sshTarget(env) {
  const c = env.config || {};
  return c.user ? `${c.user}@${c.host}` : c.host;
}

export function sshArgs(env, { command, extra = [] } = {}) {
  const c = env.config || {};
  const args = [
    "-T",
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=3",
    ...extra,
  ];
  if (c.port) args.push("-p", String(c.port));
  if (c.identityFile) args.push("-i", c.identityFile, "-o", "IdentitiesOnly=yes");
  args.push(sshTarget(env));
  if (command != null) args.push(command);
  return args;
}

export function wslArgs(env, { argv, command } = {}) {
  const c = env.config || {};
  const args = ["-d", c.distro];
  if (argv) args.push("--", ...argv);
  else args.push("--", "sh", "-c", command);
  return args;
}

// 一次性命令执行（探测/校验/上传附属命令）。返回 {code, stdout, stderr}。
export function runOnce(env, command, { timeoutMs = 20000, stdin } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    if (env.type === "ssh") child = spawn("ssh", sshArgs(env, { command }), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    else if (env.type === "wsl") {
      if (hostPlatform() !== "windows") return reject(envError("EUNSUPPORTED", "WSL 环境需要 Wyrm 运行在 Windows Host"));
      child = spawn("wsl.exe", wslArgs(env, { command }), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } else return reject(envError("EINVAL", "本机环境不需要传输"));
    let out = "", err = "", done = false;
    const timer = setTimeout(() => { if (!done) { done = true; try { child.kill("SIGKILL"); } catch {} reject(envError("ETIMEOUT", "连接超时")); } }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (d) => { out += d; if (out.length > 1e6) out = out.slice(0, 1e6); });
    child.stderr.on("data", (d) => { err += d; if (err.length > 1e6) err = err.slice(0, 1e6); });
    child.on("error", (e) => { if (!done) { done = true; clearTimeout(timer); reject(envError("EINTERNAL", `无法启动传输：${e.message}`)); } });
    child.on("exit", (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, stdout: out, stderr: err }); } });
    child.stdin.on("error", () => {});
    if (stdin != null) { child.stdin.write(stdin); }
    child.stdin.end();
  });
}

// 启动 Bridge 长连接进程（stdin/stdout 承载协议）。
export function spawnBridgeProcess(env, bridgePath) {
  if (env.type === "ssh") {
    return spawn("ssh", sshArgs(env, { command: `${shellQuote(bridgePath)} --stdio` }), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  }
  if (env.type === "wsl") {
    if (hostPlatform() !== "windows") throw envError("EUNSUPPORTED", "WSL 环境需要 Wyrm 运行在 Windows Host");
    return spawn("wsl.exe", wslArgs(env, { argv: [bridgePath, "--stdio"] }), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  }
  throw envError("EINVAL", "本机环境不需要 Bridge 进程");
}

export function shellQuote(p) {
  return "'" + String(p).replace(/'/g, "'\\''") + "'";
}

// 探测远端 OS/架构/主目录。unix 用 uname；失败再试 Windows（远端默认 shell 可能是 cmd/powershell）。
export async function probeEnvironment(env) {
  const unix = await runOnce(env, "uname -sm && printf 'HOME=%s\\nUSER=%s\\nSHELL=%s\\n' \"$HOME\" \"$(id -un)\" \"$SHELL\"").catch((e) => ({ code: -1, stdout: "", stderr: e.message }));
  if (unix.code === 0 && unix.stdout.trim()) {
    const lines = unix.stdout.trim().split(/\r?\n/);
    const [osName, archName] = lines[0].split(/\s+/);
    const kv = Object.fromEntries(lines.slice(1).map((l) => { const i = l.indexOf("="); return i > 0 ? [l.slice(0, i), l.slice(i + 1)] : null; }).filter(Boolean));
    const osMap = { Linux: "linux", Darwin: "darwin" };
    const archMap = { x86_64: "amd64", aarch64: "arm64", arm64: "arm64" };
    const os = osMap[osName];
    const arch = archMap[archName];
    if (!os || !arch) throw envError("EUNSUPPORTED", `暂不支持的远端平台：${lines[0]}`);
    return { os, arch, home: kv.HOME || "", user: kv.USER || "", shell: kv.SHELL || "/bin/sh", probe: "unix" };
  }
  const win = await runOnce(env, 'powershell -NoProfile -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output (\'windows \' + $env:PROCESSOR_ARCHITECTURE); Write-Output (\'HOME=\' + $env:USERPROFILE); Write-Output (\'USER=\' + $env:USERNAME); Write-Output \'SHELL=powershell.exe\'"').catch(() => ({ code: -1, stdout: "" }));
  if (win.code === 0 && /windows/i.test(win.stdout)) {
    const lines = win.stdout.trim().split(/\r?\n/);
    const archName = (lines[0].split(/\s+/)[1] || "").toLowerCase();
    const kv = Object.fromEntries(lines.slice(1).map((l) => { const i = l.indexOf("="); return i > 0 ? [l.slice(0, i), l.slice(i + 1)] : null; }).filter(Boolean));
    const arch = { amd64: "amd64", arm64: "arm64", x86: "386" }[archName];
    if (!arch) throw envError("EUNSUPPORTED", `暂不支持的远端架构：${archName}`);
    return { os: "windows", arch, home: kv.HOME || "", user: kv.USER || "", shell: "powershell.exe", probe: "windows" };
  }
  throw envError("EINTERNAL", `无法探测远端系统（SSH/WSL 连接失败或远端不可用）：${(unix.stderr || "").slice(0, 300)}`);
}

// 流式上传：专用一次性连接，二进制走 stdin（cat > tmp），不整文件 base64。
export async function uploadFile(env, localPath, remotePath, { onProgress, signal } = {}) {
  const size = fs.statSync(localPath).size;
  const dir = remotePath.slice(0, remotePath.lastIndexOf("/"));
  let child;
  if (env.type === "ssh") {
    child = spawn("ssh", sshArgs(env, { command: `mkdir -p ${shellQuote(dir)} && cat > ${shellQuote(remotePath)}` }), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  } else if (env.type === "wsl") {
    if (hostPlatform() !== "windows") throw envError("EUNSUPPORTED", "WSL 环境需要 Wyrm 运行在 Windows Host");
    child = spawn("wsl.exe", wslArgs(env, { command: `mkdir -p ${shellQuote(dir)} && cat > ${shellQuote(remotePath)}` }), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  } else throw envError("EINVAL", "本机环境不需要上传");
  await new Promise((resolve, reject) => {
    let err = "", done = false, sent = 0;
    const timer = setTimeout(() => { if (!done) { done = true; try { child.kill("SIGKILL"); } catch {} reject(envError("ETIMEOUT", "上传超时")); } }, Math.max(60000, size / 1024));
    timer.unref?.();
    const abort = () => { if (!done) { done = true; try { child.kill("SIGKILL"); } catch {} reject(envError("ECANCELLED", "上传已取消")); } };
    signal?.addEventListener("abort", abort, { once: true });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { if (!done) { done = true; clearTimeout(timer); reject(envError("EINTERNAL", e.message)); } });
    child.on("exit", (code) => {
      if (done) return;
      done = true; clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (code === 0) resolve();
      else reject(envError("EINTERNAL", `上传失败（code=${code}）：${err.slice(0, 300)}`));
    });
    child.stdin.on("error", () => {});
    const stream = fs.createReadStream(localPath, { highWaterMark: 256 * 1024 });
    stream.on("data", (chunk) => {
      sent += chunk.length;
      onProgress?.(sent, size);
      if (!child.stdin.write(chunk)) {
        stream.pause();
        child.stdin.once("drain", () => stream.resume());
      }
    });
    stream.on("end", () => child.stdin.end());
    stream.on("error", (e) => { abort(); });
  });
  return { bytes: size };
}

// Windows Host 自动发现 WSL 发行版（wsl.exe -l -q 输出 UTF-16LE）。
export async function listWslDistros() {
  if (hostPlatform() !== "windows") return [];
  return new Promise((resolve) => {
    const child = spawn("wsl.exe", ["-l", "-q"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const chunks = [];
    child.stdout.on("data", (d) => chunks.push(d));
    child.on("error", () => resolve([]));
    child.on("exit", () => {
      const buf = Buffer.concat(chunks);
      let text = buf.toString("utf16le");
      if (!text.includes("\n") && buf.length) text = buf.toString("utf8");
      resolve(text.split(/\r?\n/).map((s) => s.replace(/\0/g, "").trim()).filter(Boolean));
    });
    setTimeout(() => { try { child.kill(); } catch {} resolve([]); }, 8000).unref();
  });
}