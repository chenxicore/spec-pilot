# SpecPilot 数据与持久化设计

## 当前结论

SpecPilot 当前是本地优先、单用户工作台，不依赖关系型数据库。正式业务状态保存在 `.specpilot/state/app-state.json`，文件内容通过临时文件校验后原子替换，并保留上一份有效 `.bak`。

项目工作区、素材原文件和执行检查点使用文件系统保存；页面不从固定示例或本地规则补造业务记录。

## 持久化边界

### 状态文件

`PersistedState` 保存：

- `projects`：项目分析、范围、缺失信息、素材引用和项目运行配置。
- `deliverables`：PRD、原型、技术方案、开发计划和 Agent 任务包当前版本；原型制品可包含冻结的 `PrototypeGenerationContext`（样板、设计体系、资源包、文件与版本）。
- `deliverableHistory`、`deliverableComments`：交付物历史版本和评审评论。
- `reviews`：项目检查结果。
- `agents`、`agentCheckpoints`：任务、日志、验证、Diff、文件审阅、恢复点和执行时间线。完整项目任务还保存任务模式、审阅模式、验证状态和冻结的实施上下文。
- `revisions`：用户提交的项目修改要求。
- `materialHistory`、`workspaceMaterials`、`workspaceMaterialHistory`：项目素材、共享素材及其版本记录。
- `designSystems`、`projectTemplates`、`prototypeStarters`：用户生成的设计体系、兼容的交付流程模板和可复用原型样板。
- `settings`：Provider、模型、工作区和验证命令设置。
- `AgentState.runtime`：当前项目最近一次运行进程的真实状态、运行地址、退出信息和有限运行日志；`checks` 保存页面、接口和数据库检查，`repair` 保存最多 3 次自动修复的状态、次数、任务和时间；只持久化观测记录，不持久化不可恢复的进程句柄。

### 文件目录

- `.specpilot/workspaces/<projectId>/`：SpecPilot 为项目分配的真实可写工作区。
- `.specpilot/materials/<projectId>/`：项目素材原文件。
- `.specpilot/materials/_workspace/`：跨项目共享素材原文件。
- `.specpilot/checkpoints/<projectId>/<checkpointId>/`：Agent 执行前工作区快照和 manifest。
- `.specpilot/imports/`：导入请求的临时文件，请求结束后清理。

## 数据一致性规则

- 项目、交付物、任务和素材使用稳定 ID 关联，不依赖显示名称。
- 交付物编辑、恢复或 Agent 重新生成都会创建新版本，不覆盖历史。
- 原型交互验收只对记录中的原型版本有效。
- Agent 任务冻结来源任务包版本、原型版本、素材快照和五项实施上下文，后续项目更新不改写历史执行上下文。
- `mode=delivery` 表示由任务图派生的项目交付任务，`mode=maintenance` 表示用户在已有项目中追加的维护任务。
- `reviewMode=automatic` 的完整项目任务在验证后自动接受文件并保留回滚检查点；`reviewMode=manual` 的任务继续逐文件审阅。
- `verificationStatus=pending|passed|gaps|failed` 独立于任务执行状态保存，避免把任务结束等同于验证完整。
- 项目运行进程与自动修复循环由内存中的运行管理器持有；状态写入 `AgentState.runtime`，服务重启后历史 `running/starting` 状态收敛为可重新启动的 `stopped` 记录，进行中的 `repair` 收敛为 `failed`，不把旧 PID 或旧修复循环当作仍在运行。
- 文件接受保留工作区版本；文件拒绝只从该任务检查点恢复对应路径。
- 项目删除清理项目状态、项目素材和产品分配的工作区；共享素材和用户手动配置的外部工作区不随项目删除。
- 导入项目始终创建新项目 ID 和独立工作区，不覆盖来源项目。

## 容错与恢复

- 写入先落到同目录临时文件，JSON 解析通过后再替换主文件。
- 主文件写入前保留上一份有效备份。
- 主文件损坏时保留 `.corrupt-<timestamp>` 副本，并从备份恢复。
- 主文件与备份同时异常时返回明确错误，不用空状态覆盖原数据。
- 服务启动时将遗留 `running` 任务收敛为 `interrupted`，保留已有日志、Diff、检查点和可证明的续跑阶段。

## 后续数据库化边界

只有在出现多人协作、远程部署或大规模检索需求后再引入数据库。迁移时应保持现有领域结构和版本语义，文件正文继续使用对象存储或文件系统，不把大体积素材和工作区文件直接塞入关系表。
