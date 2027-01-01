// ResourceProvider 接口约定 + 目标环境路径语义。
// 上层业务只依赖本接口；平台差异只允许出现在 LocalProvider / BridgeProvider / Transport / Bridge 内。
//
// Provider 形状（鸭子类型，Local 与 Bridge 实现同一契约）：
// {
//   environmentId, kind: 'local'|'bridge',
//   info: {os, arch, home, user, shell, hostname, pathSep, tmpdir},
//   paths: PathRules,                       // 目标环境 OS 的路径语义（Host 不做跨平台字符串拼接）
//   status(): {connection, error?},
//   fs: {
//     stat(path, {lstat?}),                 // → {type:'file'|'dir'|'symlink'|'other', size, mode, mtime, symlinkTarget?}
//     read(path, {offset?, length?}),       // → {data: Buffer, eof, size}
//     readText(path, {maxBytes?}),          // → {text, size, truncated}
//     write(path, data, {mode?, mkdirp?, atomic?, offset?}), // → {bytes, mtime}
//     list(path, {showHidden?}),            // → {entries:[{name,type,size,mtime}], truncated}
//     mkdir(path, {recursive?}), remove(path, {recursive?}), rename(src,dst), copy(src,dst,{recursive?}),
//     realpath(path), hash(path),           // → sha256 hex
//     search(path, {glob, type?, maxResults?}), // → {matches:[{path,type}], truncated}
//     grep(path, {pattern, glob?, maxResults?, context?}), // → {matches:[{path,line,text,context?}], truncated}
//   },
//   exec: {
//     run({argv?|cmd?, cwd?, env?, envMode?:'merge'|'replace', timeoutMs?, owner?, signal?, onOutput?}), // → {code, signal, timeout?}
//     spawn({argv?|cmd?, cwd?, env?, envMode?:'merge'|'replace', owner?, signal?, onOutput, onExit}),    // → {pid, write(data,close?), kill()}
//     list(),                             // 运行中的执行通道
//   },
//   pty: {
//     open({cwd?, env?, shell?, cols?, rows?, owner?, onData, onExit}), // → {id, pid, shell, input, resize, close, cwd()}
//   },
//   close(),
// }
//
// 错误：统一抛 Error 且 err.code ∈ ENOENT/EACCES/EEXIST/EINVAL/ETIMEOUT/ECANCELLED/EUNSUPPORTED/ETOOBIG/EINTERNAL/ECONNLOST。
// ECONNLOST 表示已发出但结果未知（写入/exec/git 不得自动重发）。
import path from "node:path";

export function envError(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

// 目标环境的路径规则：Windows Host 处理 Linux 路径必须用 posix 语义，反之亦然。
export function pathRules(osName) {
  const impl = osName === "windows" ? path.win32 : path.posix;
  return {
    sep: impl.sep,
    isAbsolute: (p) => impl.isAbsolute(String(p || "")),
    join: (...parts) => impl.join(...parts),
    resolve: (...parts) => impl.resolve(...parts),
    dirname: (p) => impl.dirname(p),
    basename: (p) => impl.basename(p),
    extname: (p) => impl.extname(p),
    normalize: (p) => impl.normalize(p),
    relative: (a, b) => impl.relative(a, b),
    // 越界检查：target 必须位于 root 内（按目标环境语义规范化后比较）
    within(root, target) {
      const r = impl.resolve(root);
      const t = impl.resolve(r, target);
      if (t === r) return true;
      return t.startsWith(r.endsWith(impl.sep) ? r : r + impl.sep);
    },
  };
}

export const MAX_READ_CHUNK = 256 * 1024;
export const MAX_TEXT_PREVIEW = 1024 * 1024;
export const SEARCH_CAP = 2000;
export const GREP_CAP = 1000;
export const LIST_CAP = 5000;
export const SKIP_DIRS = new Set([".git", "node_modules"]);

// 简易 glob：支持 *.ext、**/ 前缀、{a,b} 不展开（保持与 Bridge 一致）。
// 匹配相对路径或 basename。
export function globMatch(pattern, relPath) {
  if (!pattern || pattern === "*") return true;
  const base = relPath.split(/[\\/]/).pop();
  const rx = globToRegExp(pattern);
  return rx.test(relPath) || rx.test(base);
}

export function globToRegExp(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        // **/ 或 ** ：跨目录
        if (pattern[i + 2] === "/" || pattern[i + 2] === "\\") { out += "(?:.*[/\\\\])?"; i += 2; }
        else { out += ".*"; i += 1; }
      } else out += "[^/\\\\]*";
    } else if (c === "?") out += "[^/\\\\]";
    else if ("\\^$.|+()[]{}".includes(c)) out += "\\" + c;
    else out += c;
  }
  return new RegExp("^" + out + "$");
}

export function looksBinary(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}