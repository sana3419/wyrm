// EnvironmentRegistry：运行环境实体的持久化与校验。Host 自身数据，永远存 WYRM_HOME。
// 环境是独立实体：重命名不影响关联；删除环境不删除会话。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const LOCAL_ENV_ID = "local";
const FILE = "environments.json";

export function builtinLocal() {
  return { id: LOCAL_ENV_ID, type: "local", name: "本机", builtin: true, createdAt: 0 };
}

function file(home) { return path.join(home, FILE); }

export function readEnvironments(home) {
  let list = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file(home), "utf8"));
    if (Array.isArray(raw?.environments)) list = raw.environments.filter((e) => e && e.id && e.id !== LOCAL_ENV_ID);
  } catch { /* 缺失/损坏 → 只有内置 local，不破坏原文件 */ }
  return [builtinLocal(), ...list];
}

function writeEnvironments(home, list) {
  const remote = list.filter((e) => e.id !== LOCAL_ENV_ID);
  const tmp = file(home) + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, environments: remote }, null, 2));
  fs.renameSync(tmp, file(home));
}

export function getEnvironment(home, id) {
  return readEnvironments(home).find((e) => e.id === (id || LOCAL_ENV_ID)) || null;
}

export function validateEnvironmentInput(input, existing = null) {
  const type = input.type ?? existing?.type;
  if (!["local", "wsl", "ssh"].includes(type)) throw new Error("环境类型无效（local/wsl/ssh）");
  if (type === "local" && !existing?.builtin) throw new Error("本机环境为内置，不能新建");
  const name = String(input.name ?? existing?.name ?? "").trim();
  if (!name) throw new Error("环境名称不能为空");
  if (name.length > 60) throw new Error("环境名称过长");
  const config = { ...(existing?.config || {}), ...(input.config || {}) };
  if (type === "wsl") {
    config.distro = String(config.distro || "").trim();
    if (!config.distro) throw new Error("WSL 环境需要发行版名称");
  }
  if (type === "ssh") {
    config.host = String(config.host || "").trim();
    if (!config.host) throw new Error("SSH 环境需要主机（~/.ssh/config 别名或 user@host）");
    if (config.port != null && config.port !== "") {
      const p = Number(config.port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error("SSH 端口无效");
      config.port = p;
    } else delete config.port;
    for (const k of ["user", "identityFile"]) {
      if (config[k] != null) { config[k] = String(config[k]).trim(); if (!config[k]) delete config[k]; }
    }
  }
  const defaultCwd = input.defaultCwd != null ? String(input.defaultCwd).trim() : existing?.defaultCwd;
  return { type, name, config, ...(defaultCwd ? { defaultCwd } : {}) };
}

export function addEnvironment(home, input) {
  const v = validateEnvironmentInput(input);
  const list = readEnvironments(home);
  const env = { id: "env-" + crypto.randomBytes(6).toString("hex"), ...v, createdAt: Date.now() };
  writeEnvironments(home, [...list, env]);
  return env;
}

export function updateEnvironment(home, id, patch) {
  const list = readEnvironments(home);
  const idx = list.findIndex((e) => e.id === id);
  if (idx < 0) throw new Error("环境不存在");
  if (list[idx].builtin) {
    // 内置本机只允许改显示名与默认目录
    const next = { ...list[idx] };
    if (patch.name != null && String(patch.name).trim()) next.name = String(patch.name).trim().slice(0, 60);
    if (patch.defaultCwd != null) next.defaultCwd = String(patch.defaultCwd).trim() || undefined;
    list[idx] = next;
  } else {
    const v = validateEnvironmentInput(patch, list[idx]);
    list[idx] = { ...list[idx], ...v };
  }
  writeEnvironments(home, list);
  return list[idx];
}

export function removeEnvironment(home, id) {
  const list = readEnvironments(home);
  const env = list.find((e) => e.id === id);
  if (!env) throw new Error("环境不存在");
  if (env.builtin) throw new Error("内置本机环境不能删除");
  writeEnvironments(home, list.filter((e) => e.id !== id));
  return env; // 会话/工作区记录保留，离线可看
}

export function touchEnvironment(home, id) {
  if (!id || id === LOCAL_ENV_ID) return;
  const list = readEnvironments(home);
  const env = list.find((e) => e.id === id);
  if (!env) return;
  env.lastUsedAt = Date.now();
  writeEnvironments(home, list);
}

// 环境显示信息（不含敏感凭据；SSH 复用系统配置，不存密码）
export function environmentView(env, state = {}) {
  return {
    id: env.id, type: env.type, name: env.name, builtin: !!env.builtin,
    config: env.type === "ssh"
      ? { host: env.config?.host, port: env.config?.port, user: env.config?.user, identityFile: env.config?.identityFile }
      : { distro: env.config?.distro },
    defaultCwd: env.defaultCwd || null,
    lastUsedAt: env.lastUsedAt || null,
    connection: state.connection || (env.type === "local" ? "connected" : "idle"),
    bridge: state.bridge || null,
    info: state.info || null,
    error: state.error || null,
  };
}