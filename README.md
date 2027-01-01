# Wyrm

Wyrm 是基于 Pi 独立维护的本地 Agent 工作台，通过本机 HTTP 和 SSE 提供三栏界面。左栏管理会话、技能、MCP 和工作流，中栏显示对话与工具调用，右栏（会话检查器）显示权限、计划、子代理/分支、文件、Git 变更、产物和终端。

支持多运行环境：本机 / WSL / SSH。Agent 的文件、命令、Git、终端操作发生在会话所选环境；模型、会话、配置、附件由 Host 统一管理。远端仅部署一个无业务状态的 Go `wyrm-bridge`（自动分发/校验/更新），不含密钥与会话数据。

## 本地启动

Node.js 22.19+，仓库根目录：

```sh
npm ci
npm start
```

安装依赖时自动构建。默认 <http://127.0.0.1:4317>，可用 `PORT` 指定。首次使用在「设置 → 模型与供应商」添加模型。深度研究模板与内置 Web 搜索/抓取在首次启动自动播种，无需安装命令。

默认数据目录 `~/.wyrm`；用 `WYRM_HOME` 指定同一绝对路径以复用已有数据。演示数据仅 `WYRM_DEMO=1` 初始化。

## 运行环境与 Bridge

- 输入框下方三个联动选择器：工作目录 / 运行环境 / Git 分支。设置「运行环境」页管理本机/WSL/SSH 环境（SSH 复用系统 `~/.ssh/config` 与密钥，不存密码）。
- 选择远端环境时自动探测 OS/架构、传输并校验 Bridge、建立多通道连接；断开自动重连，离线时历史仍可查看，绝不静默回落本机。
- 构建 Bridge（需 Go 工具链，可用 `WYRM_GO_BIN` 指定）：`node scripts/build-bridge.mjs`，产出 linux-amd64/arm64、windows-amd64。源码包包含 Bridge 源码与构建脚本（不含二进制）。

## 聊天附件与协作

- 聊天附件存 Host（内容寻址去重），不写入项目目录；图片注入视觉模型、文本提取入上下文、二进制受控读取；远程会话附件仍由 Host 管理，必要时受控落地。
- 会话分支 / Git 分支 / Worktree / 子 Agent 职责分离；可创建独立 Worktree（运行中也可派生，不改动父目录）、可选继承未提交修改；成果查看/冲突预检/审批后应用。
- 主 Agent 可经 `create_branch / list_branches / wait_branch / stop_branch / send_message` 等自主委派与协调；等待为事件驱动，不轮询。
- `wyrm_manage` 统一管理接口按需发现（分类/Schema/权限/可用性），与 UI 复用同一业务服务；敏感操作需审批，凭据脱敏。

## Wyrm Flow

当前为技术预览：核心引擎、工作流数据统一、Agent 发布/插件生命周期、用途默认模型、媒体预设、异步任务状态机与运行时/依赖管理已完成；真实 ASR multipart、WSL 本地推理网络映射、旧 Bridge 的 `envMode=replace` 兼容与完整业务 UI 验收仍在整改。

- 工作流目录与 Flow 画布共用 `workflows/` 单一数据源；旧 `flows/` 仅在启动时回填缺失项，不覆盖既有工作流。保存自动归档不可变版本，支持版本读取/恢复、JSON 导入导出与中断运行恢复。
- 工作流目录「打开画布」进入原生宽画布：节点库拖放、端口连线、参数面板、验证/调试/运行/保存、撤销重做、缩放平移、自动布局。
- 控制流：IF/Switch/Loop/ForEach/Parallel/子流程/人工确认；表达式 `{{input.x}}`/`{{nodes.id.outputs}}`/`{{loop.item}}` 受限解析。循环条件按每轮结果求值。
- 模型节点复用 Host 已配置的对话模型并真实调用供应商接口；支持 chat/flow/title/summary 等用途默认，未配置模型时明确失败，不再返回模拟提示词。
- 代码节点：Python/JS/Shell，结构化输入、日志分离；默认复用已有环境（只检测不安装）。审批后可 prepare/install 隔离环境，Flow 代码节点按 envKey 自动 acquire/release 缓存租约。
- 产物节点：将文本/结构化输出写入 Host 资源库，记录 runId/sourceNode，可经 resource_list/resource_read 追溯。
- 人工节点：等待状态、工作流快照、运行参数和已完成结果落盘；支持 Host 重启后查询、继续审批与恢复，已完成节点不重复执行。
- 媒体：图片/视频/语音/识别适配器与服务预设；正式模式缺配置/凭据返回 `MEDIA_NOT_CONFIGURED`，不会自动模拟，mock 仅显式开发启用。视频任务支持幂等提交、轮询、下载、取消、对账与重启恢复；真实 ASR multipart 与 WSL 本地推理网络映射尚未完成。
- 插件：本地目录安装/启用/停用/回滚/卸载；备份位于 live 目录外，升级/回滚后能力始终唯一；工作流发布后可实际发现、描述并调用。在线索引预留。
- 示例流程：`examples/flows/research-dedup.json`、`storyboard-media.json` 可导入。
- Agent 经 `wyrm_manage` 编排：capability_search/flow_save/flow_debug/flow_run/flow_versions/flow_restore；恢复用 flow_run_get/flow_human_resolve/flow_resume。

## 使用与维护

- 右栏切换会话权限（只读/询问/计划/完全访问）。Workspace、Host、Internal 三作用域独立；完全访问不自动授予 Host/管理权限。勿把服务暴露到公网。
- `public/` 为界面源文件，修改后刷新即可；运行时在 `packages/*/src/`，修改后 `npm run build` 并重启（构建先写临时目录，全部编译成功再替换）。
- `python3 scripts/package.py` 生成源码与品牌压缩包（含 Bridge 源码，不含会话/凭据/依赖/二进制）。
- 测试：`npm run test:workbench`（隔离数据目录与临时 Git 仓库，不消耗真实模型额度）；`npm run verify:flow` 跑完整纵向 HTTP/进程重启/Agent 工具验收。

## 平台支持

Linux/WSL Host 已实测；Windows Host、wsl.exe 传输、ConPTY 与真实跨机 SSH 代码就绪并交叉编译，待相应环境端到端验证。详见 [PLAN-AGENT-WORKSPACE.md](PLAN-AGENT-WORKSPACE.md) 与 [docs/verification.md](docs/verification.md)。

上游许可见 [LICENSE.pi](LICENSE.pi)。