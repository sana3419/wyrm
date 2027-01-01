# Wyrm

Wyrm 是独立维护的本地 Agent 工作台，提供会话、工具调用、工作流、多运行环境与 Electron 桌面版。Flow 当前为技术预览。

## Windows

从 [Releases](https://github.com/sana3419/wyrm/releases) 下载：

- `Wyrm-Setup-<version>-x64.exe`：安装版
- `Wyrm-Portable-<version>-x64.exe`：便携版

安装版数据保存在 `%APPDATA%\Wyrm`，便携版保存在程序旁的 `WyrmData`。安装包不包含会话、模型配置、密钥或运行记录。

## 本地运行

需要 Node.js 22.19+：

```sh
npm ci
npm start
```

默认地址为 <http://127.0.0.1:4317>，可用 `PORT` 指定。

## 桌面开发

```sh
npm run desktop:start
```

## Windows 打包

```sh
npm run dist:win
```

生成便携版。Windows 上可运行 `npm run dist:win:all` 同时生成安装包和便携版；推送 `v*` 标签后也会由 GitHub Actions 自动构建并发布 Release。构建 Bridge 需要 Go 工具链，GitHub Actions 会自动安装。

## 更新

桌面版在「设置 → 关于 Wyrm」中检查更新。安装版支持下载并重启安装；便携版会打开 GitHub Release 下载页。

## 许可

许可证见 [LICENSE](LICENSE)。
