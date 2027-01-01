// Workspace 实体：environmentId + path 唯一标识工作区。禁止仅以 cwd 字符串标识项目。
// Host 自身数据，存 WYRM_HOME/workspaces.json。删除工作区记录 ≠ 删除真实文件。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { LOCAL_ENV_ID } from "./environments.mjs";

const FILE = "workspaces.json";
function file(home) { return path.join(home, FILE); }

// 复合键：环境 id + 路径。不同环境同名路径是不同工作区。
export function workspaceKey(environmentId, cwd) {
  return (environmentId || LOCAL_ENV_ID) + "::" + String(cwd || "");
}

export function readWorkspaces(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(file(home), "utf8"));
    if (Array.isArray(raw?.workspaces)) return raw.workspaces.filter((w) => w && w.id && w.path);
  } catch { /* 缺失/损坏 → 空列表，不破坏原文件 */ }
  return [];
}

function writeWorkspaces(home, list) {
  const tmp = file(home) + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, workspaces: list }, null, 2));
  fs.renameSync(tmp, file(home));
}

export function findWorkspace(home, environmentId, cwd) {
  const envId = environmentId || LOCAL_ENV_ID;
  return readWorkspaces(home).find((w) => (w.environmentId || LOCAL_ENV_ID) === envId && w.path === cwd) || null;
}

// 幂等：按 (envId, path) 查找或创建；使用时刷新 lastUsedAt。
export function ensureWorkspace(home, environmentId, cwd, name) {
  if (!cwd) return null;
  const envId = environmentId || LOCAL_ENV_ID;
  const list = readWorkspaces(home);
  let ws = list.find((w) => (w.environmentId || LOCAL_ENV_ID) === envId && w.path === cwd);
  if (ws) {
    ws.lastUsedAt = Date.now();
    if (name && !ws.name) ws.name = name;
  } else {
    ws = {
      id: "ws-" + crypto.randomBytes(6).toString("hex"),
      environmentId: envId, path: cwd,
      name: name || path.basename(cwd) || cwd,
      createdAt: Date.now(), lastUsedAt: Date.now(),
    };
    list.push(ws);
  }
  writeWorkspaces(home, list);
  return ws;
}

export function renameWorkspace(home, environmentId, cwd, name) {
  const list = readWorkspaces(home);
  const ws = list.find((w) => (w.environmentId || LOCAL_ENV_ID) === (environmentId || LOCAL_ENV_ID) && w.path === cwd);
  if (ws) { ws.name = name; writeWorkspaces(home, list); }
  return ws || null;
}

export function removeWorkspaceByPath(home, environmentId, cwd) {
  const list = readWorkspaces(home);
  const next = list.filter((w) => !((w.environmentId || LOCAL_ENV_ID) === (environmentId || LOCAL_ENV_ID) && w.path === cwd));
  if (next.length !== list.length) writeWorkspaces(home, next);
}

export function removeWorkspace(home, id) {
  const list = readWorkspaces(home);
  const ws = list.find((w) => w.id === id);
  if (!ws) throw new Error("工作区不存在");
  writeWorkspaces(home, list.filter((w) => w.id !== id));
  return ws; // 只删记录；会话与真实文件保留
}

export function recentWorkspaces(home, limit = 12) {
  return readWorkspaces(home).sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0)).slice(0, limit);
}

// 懒迁移：旧 projects（纯 cwd 列表）归并为 local 环境工作区。可重复执行，不删旧数据。
export function migrateLegacyProjects(home, projects) {
  if (!Array.isArray(projects)) return;
  const list = readWorkspaces(home);
  let changed = false;
  for (const p of projects) {
    const cwd = typeof p === "string" ? p : p?.cwd || p?.path;
    if (!cwd) continue;
    // 尊重项目自带的环境标识：远程项目绝不归并为本机工作区。
    const envId = (typeof p === "object" && p.environmentId) || LOCAL_ENV_ID;
    if (!list.some((w) => (w.environmentId || LOCAL_ENV_ID) === envId && w.path === cwd)) {
      list.push({
        id: "ws-" + crypto.randomBytes(6).toString("hex"),
        environmentId: envId, path: cwd,
        name: (typeof p === "object" && p.name) || path.basename(cwd) || cwd,
        createdAt: Date.now(), lastUsedAt: (typeof p === "object" && p.lastUsedAt) || 0,
      });
      changed = true;
    }
  }
  if (changed) writeWorkspaces(home, list);
}