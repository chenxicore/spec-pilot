# SpecPilot

**中文** | [English](./README.en.md)

SpecPilot 是一款面向个人开发者与小型工程团队的**本地多 Agent 研发工作台**，将多个本地 Coding CLI（Codex、Antigravity、Claude Code、OpenCode、Pi）整合到同一界面中，提供可观测、可隔离、可独立验收、可恢复的端到端代码协作与跨端远程控制能力。

---

## 核心特性

### 1. 多 Agent 动态团队编排（Playbooks）
- **主控跟随主会话或按需固定**：默认由当前主会话的 Agent 担任主控（Lead），无缝延续对话上下文；也可为特定团队显式固定主控模型与思考强度。
- **三档清晰成员权限**：每个团队可自由组合 `0~6` 名成员，明确区分为**仅调研（只读）**、**可实施（按需调研或隔离写入）**和**独审（全新只读会话）**；未用到的成员停用不阻塞整队启动。
- **确定性引擎门禁**：
  - **实施前确认计划**：主控派发写入任务前暂停等待用户确认，纯问答与只读调研不拦截。
  - **变更必须独审**：所有产生实际代码改动的 Worktree 分支必须通过绑定实时 checkpoint 与宿主测试证据的独立只读审查（`PASS`），否则禁止合并；驳回（`CHANGES_REQUESTED`）自动回原编码会话返工，方案缺陷（`PLAN_INVALID`）退回主控修正。
- **任务级临时换人接手**：单个写手或独审节点遇到限流、断连或阻塞时，可一键由另一具备对应读写能力的内置 Agent 接手同一 Worktree、原任务目标与历史证据，不修改团队配置，也不重跑其他兄弟分支。

### 2. 多模式单人与并行协作
- **单会话直连**：日常开发零编排开销，支持本地目录直写或隔离 Git Worktree 开发、内联 Diff 批注与一键撤回。
- **多模型隔离赛马（`/race`）**：为多个模型并行分配独立 Worktree 同题实现，可视化对比改动与运行结果后择优合入。
- **多 Agent 只读讨论（`/discuss`）**：多模型围绕架构或疑难问题做只读研讨与结论综合，不触碰工作区文件。
- **项目长期记忆**：旁路提取并管理用户明确作出的项目级决策，支持撤销、替代与漂移检测，不依赖私有会话历史窗口。

### 3. 安全隔离与工程可靠性
- **隔离开发与宿主验证**：每个写手任务运行在独立 Git Worktree，独审前由宿主在受限环境中执行验证命令并绑定 checkpoint。
- **静默超时与进程回收**：以持续输出/思考/工具活动自动续时，审批等待暂停计时；取消或超时等待整个子进程组彻底退出（`ESRCH`）后落盘终态。
- **统一安全边界**：控制 API 仅绑定本机回环（`127.0.0.1`），HTML 预览运行在签名隔离源（`*.preview.localhost`），全链路共享凭据检测与脱敏规则；命令执行支持 macOS `sandbox-exec` 与 Linux `bubblewrap`。

### 4. 跨端远程控制与应用内更新
- **远程配对与移动触控**：通过一次性配对码与 HTTPS 反代（如 Tailscale）安全连接主控主机，在手机浏览器（iOS Safari / Android Chrome）或另一台电脑上随时审批、看 Diff、派发任务。
- **应用内更新校验**：桌面端支持后台静默检查与手动「检查更新」，校验官方安装包 SHA-256 一致后再拉起安装或打开镜像。

---

## 平台支持

| 平台 | 形态 | 说明 |
|---|---|---|
| **macOS (Apple Silicon)** | 完整桌面端（`.dmg`） | 内置本机 Bridge 与完整多 Agent 编排、预览、终端能力 |
| **Windows (x64)** | 完整桌面端（待 Windows 验收） | 本分支默认启动本机 Bridge，无需 WSL2；`--thin` 仅连接远程主机 |
| **Linux (x86_64 / arm64)** | 命令行主机（CLI） | 通过 `specpilot serve` 托管无界面工作台，配合桌面端或手机浏览器远程控制 |
| **iOS / Android** | 移动浏览器 / PWA | 配对连接已开启远程访问的 Mac、Windows 完整版或 Linux 主机，适配触控与窄屏布局 |

---

## 安装与快速开始

### 方式一：macOS 使用 Homebrew 安装（推荐）

```bash
# 首次安装
brew install --cask chenxicore/tap/specpilot

# 后续升级
brew upgrade --cask specpilot
```

> 说明：当前 macOS 安装包采用本地临时签名，未经 Apple 公证；如遇系统拦截，可使用 `brew install --cask --no-quarantine chenxicore/tap/specpilot` 或在「系统设置 → 隐私与安全性」中允许打开。

### 方式二：下载预编译安装包

前往 [GitHub Releases](https://github.com/chenxicore/spec-pilot/releases/latest) 下载对应平台安装包及 `.sha256` 校验文件：

- **macOS (Apple Silicon)**：下载 `SpecPilot-<version>-macOS-arm64.dmg`，核对 SHA-256 后将 `SpecPilot.app` 拖入「应用程序」。
- **Windows (x64)**：下载 `SpecPilot-Setup-<version>-Windows-x64.exe`，核对 SHA-256 后双击安装（用户目录免提权；安装包未签名，首次运行可能需通过 Windows SmartScreen 确认）。

> 请先核对发布说明，旧版安装包仍是精简客户端。完整版需安装 Git for Windows 和已登录的原生 CLI（Codex、Claude Code 或 Antigravity）。登录链接可能需要符号链接权限。在「设置 → 远程与主机」配置 Tailscale Serve 供手机连接，或切换到 Mac / Linux / WSL2 主机。

### 方式三：从源码运行与构建

环境要求：Node.js `>= 22.13`（推荐 24）、`corepack` / `pnpm`、Git，以及至少一个已安装并登录的本地 Coding CLI（如 Codex、Antigravity、Claude Code、OpenCode、Pi）。

```bash
# 1. 安装依赖
corepack enable
corepack pnpm install --frozen-lockfile

# 2. 构建桌面端与运行时包
corepack pnpm run desktop:build

# 3. 启动桌面端（macOS）
corepack pnpm --dir packages/desktop run start
```

### Linux 命令行主机模式

在 Linux 服务器或 WSL2 环境中以无界面主机模式运行：

```bash
# 启动远程托管服务（仅监听回环端口，建议配合 Tailscale HTTPS 反代暴露）
node packages/cli/dist/index.mjs serve --port 4318

# 在另一终端生成一次性配对码供手机或 Windows 客户端连接
node packages/cli/dist/index.mjs pair --scope admin
```

---

## 开发与验证

```bash
# 桌面全包类型检查
corepack pnpm run desktop:typecheck

# 桌面全包构建
corepack pnpm run desktop:build

# 桌面全包串行回归测试
pnpm_config_workspace_concurrency=1 corepack pnpm run desktop:test

# 根目录与 legacy workbench 类型检查
corepack pnpm exec tsc --noEmit && corepack pnpm --dir workbench-v2 exec tsc --noEmit
```

---

## 项目结构

```text
packages/
  core-runtime/   多 Provider 协议适配、静默时钟、热会话池与沙箱封装
  orchestrator/   动态编排引擎、DAG 调度、Worktree 管理、团队 Playbooks、项目记忆与 Bridge 服务
  ui/             React 桌面与移动端自适应工作台界面
  desktop/        Electron 壳、原生预览隔离、主机管理、应用内更新校验与打包脚本
  cli/            本地及 Linux 远程主机命令行入口（status / serve / pair / devices / webhooks）
src/              底层安全边界、凭据脱敏、执行沙箱与持久监督进程基础设施
.github/          macOS & Windows 自动构建与 Release 校验工作流
```

---

## 安全说明

- SpecPilot 仅在受控本机工作区运行，默认控制端口仅绑定 `127.0.0.1`。
- 开启远程访问时，跨机流量要求通过可信 HTTPS 反向代理（如 Tailscale Serve），采用一次性配对码、HttpOnly Cookie、CSRF 校验与管理员/操作员分级权限。
- macOS / Linux 沙箱边界：Codex 写入模式默认关闭工具网络与共享临时目录；其他写入型 CLI 使用宿主文件隔离与私有临时目录，仍保留 Provider 通信所需网络访问。对高敏项目建议使用独立系统账户或容器运行。
- Windows 仅运行可信项目：`auto` 保留路径检查、私有临时目录和执行限额，不提供 OS 文件或网络隔离。只读审核依赖 Agent 协议和工具权限。`SPECPILOT_EXECUTION_SANDBOX=required` 时拒绝缺少 OS 隔离的执行。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
