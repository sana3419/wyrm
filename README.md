# Wyrm

Wyrm 是独立维护的本地 Agent 工作台，提供会话、工具调用、工作流、多运行环境与 Electron 桌面版，以及 Android 原生轻客户端 Wyrm Remote（预览）。Flow 当前为技术预览。

## Windows

从 [Releases](https://github.com/sana3419/wyrm/releases) 下载：

- `Wyrm-Setup-<version>-x64.exe`：安装版
- `Wyrm-Portable-<version>-x64.exe`：便携版

安装版数据保存在 `%APPDATA%\Wyrm`，便携版保存在程序旁的 `WyrmData`。安装包不包含会话、模型配置、密钥或运行记录。

## Android 手机版（预览）

同版本 Release 提供 Android 原生轻客户端 **Wyrm Remote**（`Wyrm-Remote-<version>-android.apk`，附在 `SHA256SUMS` 中）。它只连接你在电脑 Wyrm 中明确选定的**一个本地会话**，不是远程桌面，也不能控制整台电脑；详细配对、关闭与隐私说明见 [docs/mobile.md](docs/mobile.md)。

- 电脑端在会话中主动开启分享，默认关闭且不持久化；手机伴侣仅监听电脑回环 `127.0.0.1:4319`，不向公网或局域网直接监听。
- 手机与电脑需通过你自行配置的私网 HTTPS（如 Tailscale Serve 仅私网，禁止 Funnel）或 SSH 回环端口转发连接；电脑必须保持在线且 Wyrm 正在运行。
- 手机可查看所选会话的正常对话纯文本与忙碌状态、发送文本提示（需电脑端明确允许后才启动任务）并精确停止该次工作；不能代替本机工具审批，不能调用斜杠命令或扩大权限。
- 配对码一次性且 5 分钟内有效，配对成功后失效；分享停止、超时、会话归档/删除或 Wyrm 重启后立即撤销。服务仅暴露固定白名单接口，不暴露 `/state`、`/api`、文件、终端、凭据、模型配置或系统提示。
- 当前为预览版，未做物理真机自动化实测；APK 由 CI 当次临时签名（非 debuggable），仓库与 Release 不上传私钥；后续若更换签名，Android 会要求先卸载旧版再安装。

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

## 项目规则（项目指令与项目配置）

Wyrm 可以把当前项目里的规则文件与少量白名单设置作为模型上下文发送。项目规则默认**不启用**：只有先在「设置 → 项目规则」中查看候选文件、来源、顺序、预算与诊断，并对当前项目显式启用后才会生效。启用只授权读取规则文件与白名单设置，不授权 shell、MCP、外部模型或凭据；规则会明确标注为项目指令（模型上下文数据），不能提升系统提示或工具权限。

### 规则文件与顺序

- 项目根：本地最近的 Git 根；非 Git 目录以当前会话工作目录为界，不跨项目。远端环境或无法确定项目根时显示「暂不可用」，不会回退读取本机目录。
- 每个目录只取一份通用规则文件，优先级：`AGENTS.override.md` > `AGENTS.md` > `CLAUDE.md`。
- 从项目根到当前工作目录（cwd）逐级查找上述文件，再补充 `WYRM.md` 与 `.wyrm/WYRM.md`；全局 `WYRM_HOME/WYRM.md` 可选（存在时在设置页标明来源）。
- 文件会去重并有界读取；超出预算时在设置页显示已用/上限并说明截断来源。

### 项目设置（`.wyrm/settings.json`）

- 可选的项目级白名单设置：`.wyrm/settings.json`（项目）与 `.wyrm/settings.local.json`（本机覆盖，建议不提交）。优先级：项目设置 < 本机覆盖 < 会话显式偏好。
- v1 仅支持以下字段（`version: 1`）：
  - `outputStyle`：输出风格；
  - `defaultThinking`：默认思考强度（可选 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，按当前模型支持级别适配；会话显式偏好优先）；
  - `context.maxInstructionChars`：规则预算，整数 1024–65536，默认 16384。
- 示例 `.wyrm/settings.json`：

```json
{
  "version": 1,
  "outputStyle": "concise",
  "defaultThinking": "medium",
  "context": { "maxInstructionChars": 16384 }
}
```

- 编辑器 Schema：统一 Schema 位于本仓库 `schemas/project-settings.schema.json`（随桌面版一起打包；`$id` 为 `https://wyrm.local/schemas/project-settings.schema.json`，不提供在线托管地址）。请把它复制到你的项目中再以相对路径引用，不要把 Wyrm 源码目录的相对路径直接写进其他用户项目的 `$schema`：

```sh
mkdir -p .wyrm
cp /path/to/wyrm/schemas/project-settings.schema.json .wyrm/project-settings.schema.json
```

```json
{
  "$schema": "./project-settings.schema.json",
  "version": 1,
  "outputStyle": "concise",
  "defaultThinking": "medium",
  "context": { "maxInstructionChars": 16384 }
}
```

（`.wyrm/settings.local.json` 与 `.wyrm/settings.json` 同目录时可用同一相对路径 `./project-settings.schema.json`；`$schema` 仅用于编辑器提示，不授予任何权限。）
- 未知字段、类型错误或 JSON 解析失败会在设置页给出诊断（不回显未知字段值），损坏的配置文件不会被覆盖。
- 项目设置不能包含密钥、端点、权限、工具或 hooks（这些仍只在全局设置/会话中配置），也不会授予任何权限。

### 启用、撤销与切换

- 授权按「运行环境 + 真实项目根」保存在 Wyrm 用户数据区；项目文件不能自授权，未授权时只显示候选名称/状态，不读取规则内容。
- 修改在下一轮对话生效，不改变正在运行的快照；撤销后新请求不再携带该项目规则（既有历史不篡改）。
- 切换项目不会串用规则；不同工作树/环境需分别授权。顶栏项目名旁的项目规则图标可快速查看当前项目的启用状态并打开设置页。

## 插件（声明式指令包）

「设置 → 插件管理」支持先预检本地 `manifest.json`，查看版本、来源、贡献与诊断，再显式安装/启用；预检只读解析，不执行安装脚本或任何代码。

### 声明式指令插件

纯数据包，只声明 Markdown 指令文件；安装默认关闭，显式启用后才把指令加入模型上下文。启用范围为**用户级**（对当前用户已授权的项目生效），版本升级后不会静默授予，需要重新确认启用：

```json
{
  "schemaVersion": 1,
  "kind": "instructions",
  "id": "instructions-demo",
  "name": "项目规则示例（声明式指令包）",
  "version": 1,
  "description": "纯声明式指令包示例：启用后把 rules.md 作为项目指令提供给模型。",
  "instructions": ["rules.md"]
}
```

- 包目录内放置 `manifest.json` 与 `instructions` 列出的 `.md` 文件（包内相对路径、无 `..`；不超过 16 个文件、单文件 256KB、总计 512KB）。
- 不允许可执行字段（`scripts`、`entry`、`runtime`、`nodes`、`hooks`、`events`、`main`、`bin`、`install`）。
- 示例包：`examples/plugin-instructions-demo/`（`manifest.json` + `rules.md`）。
- 在「设置 → 插件管理」中填写该目录进行预检，确认后安装并启用；禁用、重启、回滚或卸载后，其指令不再进入下一轮请求。原有工具 / Flow / MCP 插件保持兼容；可执行扩展的脚本仍需显式审批，内置扩展不会被自动启用或修改。

## 许可

许可证见 [LICENSE](LICENSE)。
