# SpecPilot API 设计

## Provider 就绪

### GET `/api/runtime/readiness`

返回当前工作台是否可以运行：

```json
{
  "status": "ready | no-provider | provider-unavailable",
  "activeProviderId": "codex",
  "activeProviderName": "Codex",
  "providers": [
    {
      "id": "codex",
      "available": true,
      "diagnostics": [
        { "id": "command", "label": "命令路径", "status": "passed", "detail": "/usr/local/bin/codex" },
        { "id": "version", "label": "版本", "status": "passed", "detail": "codex-cli 1.0.0" },
        { "id": "authentication", "label": "登录状态", "status": "passed", "detail": "Codex 登录状态可用" }
      ]
    }
  ]
}
```

`no-provider` 和 `provider-unavailable` 都会阻断项目分析，不会转入本地规则生成。

当 `defaultProviderId` 指定了具体 Agent 时，该 Agent 不可用会直接返回 `provider-unavailable`，不会静默切换到其他 Provider。

### POST `/api/runtime/providers/:id/test`

对指定 Agent 发起真实连通测试。内置 Agent 会调用模型接口；CLI Agent 会先检查命令和登录状态，再发送只读最小请求。

```json
{
  "providerId": "codex",
  "providerName": "Codex",
  "ok": true,
  "message": "Codex 已完成真实请求",
  "latencyMs": 45915,
  "testedAt": "2026-08-21T06:43:24.918Z",
  "diagnostics": [
    { "id": "request", "label": "真实请求", "status": "passed", "detail": "Agent 已返回内容" }
  ]
}
```

## 项目流程

### POST `/api/projects/analyze`

输入 `idea`、`projectType` 和真实 `materials`，由可用 Provider 返回结构化项目分析。分析结果包含不超过 40 个字符的 `projectName`，项目创建直接采用 Agent 给出的简洁名称。分析成功后服务端创建独立的 `.specpilot/workspaces/<projectId>` 工作区并写入项目 Runtime，避免复用其他项目的可写路径。文件素材同时携带用于 Agent 阅读的真实文本 `content` 和用于原文件持久化的 `contentBase64`；缺少文本内容或只提供“二进制文件”占位的分析材料返回 `INVALID_PROJECT_INPUT`，不会进入 Provider。服务端为每个输入文件创建且只创建一项项目素材，返回结果包含真实素材 ID、不可变存储键和 `analysis.source`；响应不返回 `contentBase64`。

### PATCH `/api/projects/:id`

更新项目名称。请求体为 `{ "name": "新的项目名称" }`，名称去除首尾空格后需为 1 到 80 个字符；成功后更新项目 `updatedAt` 并持久化，项目分析来源和历史记录保持不变。

### POST `/api/projects/:id/deliverables`

根据已确认项目分析调用规划 Provider，返回 PRD、原型、技术方案、开发计划和 Agent 任务包。原型交付物同时包含 `artifact`：当前格式为 `kind=html`、`contractVersion=1`，保存入口路径、文件列表、MIME 类型、文件内容、生成时间和至少一项核心交互契约。文件可包含 HTML、CSS、JavaScript、SVG 等非空本地文本资源，并通过同一制品包内的相对路径引用；入口文件必须存在且 MIME 类型为 `text/html`。每项交互包含唯一 ID、说明、点击/输入/选择步骤和操作后的文字、值或属性断言；协议不完整或 ID 重复时返回 Provider 错误，不保存文字原型或不可验收页面冒充制品。协议错误信息包含最多三项具体字段路径，便于定位 Agent 输出问题。

### GET `/api/prototype-resources`

读取用于项目内原型生成的真实资源目录：`starters` 为可运行原型样板，`designSystems` 同时包含内置体系和已发布用户体系，`assetPacks` 为可直接写入原型的资源包。该目录与单项素材公开目录分离，资源包不依赖用户新建项目。

### POST `/api/projects/:id/prototype/generate`

基于项目真实需求生成或重新生成五项交付物。请求体支持 `{ "starterId", "designSystem": { "source": "official|design-system", "id" }, "assetPackIds", "request" }`。服务端校验样板、设计体系和资源包类型，向项目建立相应真实资源引用，并把文件、版本、来源与补充要求固化为 `PrototypeGenerationContext` 写入 `PrototypeArtifact`。已有交付物时创建新版本、保存历史、清空项目评审；后续修改请求默认继承此上下文。未知资源返回 `409 PROTOTYPE_RESOURCE_NOT_FOUND`。

### POST `/api/projects/:id/prototype/generate/async`

长耗时原型生成的后台入口。请求体与同步生成相同，接口立即返回 `202 { "job": { "id", "status", "phase", "startedAt", "updatedAt" } }`；同一项目已有 `queued/running` 任务时返回 `409 PROTOTYPE_GENERATION_RUNNING` 并带当前任务摘要。后台任务完成后才写入项目版本，失败保留原项目交付物。

### GET `/api/projects/:id/prototype/generate/jobs/:jobId`

读取后台生成任务状态。`phase` 为 `queued`、`planning`、`prototype`、`review`、`completed` 或 `failed`；完成状态包含原同步接口的 `result`，失败状态包含 `error.code` 和 `error.message`。前端每 2 秒轮询，任务 ID 同步保存在浏览器本地，刷新页面后恢复查询。

### GET `/api/projects/:id/deliverables/prototype/artifact/files/*`

读取当前原型交付物中的真实制品文件。默认按文件 MIME 类型内联返回，HTML 会注入 SpecPilot 原型运行时桥接脚本；`?runtime=1` 作为 iframe 运行地址，`?download=1` 返回原始附件。由于每个文件都有独立 URL，入口 HTML 中的相对 CSS、JavaScript、SVG 和其他页面可以继续从同一目录加载。响应设置 `X-Content-Type-Options: nosniff`；项目、原型制品或指定文件不存在时返回 `404 PROTOTYPE_ARTIFACT_FILE_NOT_FOUND`。

### POST `/api/projects/:id/deliverables/prototype/validate`

保存当前原型版本的核心交互验收结果。请求体为 `{ "version": 2, "results": [{ "interactionId": "start", "status": "passed", "message": "交互和结果断言通过" }] }`。服务端校验版本号、结果数量和交互 ID 必须与当前 `contractVersion=1` 契约完全一致，再将 `prototypeValidation` 写入当前原型交付物；任一失败项会使整体验收失败。版本不一致或结果不匹配返回 `409`，历史原型没有交互契约时返回 `404 PROTOTYPE_INTERACTION_CONTRACT_NOT_FOUND`。

### PUT `/api/projects/:id/deliverables/:deliverableId`

保存交付物标题和结构化内容，自动创建新版本并将状态设为 `review`。

### POST `/api/projects/:id/deliverables/:deliverableId/approve`

批准当前交付物版本。`contractVersion=1` 的原型必须先存在绑定当前版本且全部通过的 `prototypeValidation`，否则返回 `409 PROTOTYPE_INTERACTION_VALIDATION_REQUIRED`。历史原型没有交互契约时保留原批准路径。

### GET `/api/projects/:id/deliverables/:deliverableId/versions`

读取当前交付物及历史版本。

### GET `/api/projects/:id/deliverables/:deliverableId/compare?from=1&to=2`

比较两个交付物版本，返回标题和结构化内容的行级差异摘要。

### POST `/api/projects/:id/deliverables/:deliverableId/versions/:version/restore`

将历史交付物恢复为新的当前版本。恢复保留全部历史记录，当前版本号继续递增；任务包恢复后清空旧任务关联和执行状态。

### GET/POST `/api/projects/:id/deliverables/:deliverableId/comments`

读取或新增交付物评论。评论固化提交时的交付物版本号，便于后续追溯评审上下文。

### POST `/api/projects/:id/deliverables/:deliverableId/request-changes`

填写原因并退回当前交付物版本，状态变为 `changes-requested`。再次编辑或恢复历史版本后进入 `review`，批准后清除退回原因。

### GET `/api/projects/:id/export?format=markdown|html|json`

下载当前项目交付记录。Markdown 和 HTML 面向开发阅读与本地查看，JSON 保留项目、交付物、修改记录和项目评审数据。

### POST `/api/projects/:id/deliverables/task/agent-tasks`

从已批准的当前 Agent 任务包创建真实执行任务。请求体支持 `{ "implementationTarget": "react", "materialIds": [] }`；目标值只接受 `auto | html | react | next | vue`，省略时使用 `auto`。任务包每一条内容生成一个任务，并固化目标技术栈、来源交付物版本、验收标准和可选素材范围；如果项目存在原型交付物，还要求原型已批准且包含真实 HTML 制品，并把原型入口、文件内容和原型版本冻结到任务记录。同一任务包版本重复调用不会重复创建任务；非法目标返回 `400 INVALID_TASK_PACKAGE`，原型未批准返回 `409 PROTOTYPE_NOT_APPROVED`，批准版本缺少制品返回 `409 PROTOTYPE_ARTIFACT_REQUIRED`。

任务状态中的 `prototypeReview` 保存适用任务的原型一致性检查：`overall`、页面结构/核心交互/关键状态三项检查、证据、问题、建议、检查时间及 Provider。只有明确涉及前端页面、界面交互、响应式或端到端用户流程的任务执行该检查；数据库、API、迁移和基础设施任务依靠自身工程验证完成。适用任务 `overall=failed` 时不会进入完成状态。

### POST `/api/projects/:id/implementation/start`

从当前 Agent 任务图直接启动完整项目实施。请求体为 `{ "implementationTarget": "auto|html|react|next|vue" }`，服务端先检查项目 Provider 与工作区 Readiness，再从任务图每一条内容创建 `mode=delivery`、`reviewMode=automatic` 的真实任务。

该入口不要求五项交付物逐项批准，但要求当前项目已经生成任务图；存在原型交付物时还必须包含真实原型制品。每个任务冻结五项实施上下文、当前原型文件、目标技术栈和验收标准。创建成功返回 `202` 并在后台连续执行自动任务；任务失败、取消、中断、进入人工审阅或队列遇到维护任务时停止。重复启动同一任务图版本不会重复创建任务，返回已有任务关联。

自动任务完成验证后将本轮文件标记为已接受并保留执行前检查点。任务同时记录 `verificationStatus`：`passed` 表示已配置验证与一致性检查通过，`gaps` 表示存在未配置验证项或一致性关注项，`failed` 表示验证或一致性失败。

### POST `/api/projects/:id/materials`

向项目素材库加入一项素材。文本素材内容会持久化，二进制素材保留文件名、类型和大小等元数据。

素材可附带：

- `sourceKind`: `document | repository | prototype | asset | link | note`
- `purpose`: `constraint | asset | reference`
- `sourceUrl`: 外部链接或仓库地址

旧客户端不传用途时默认使用 `constraint`。

### 工作区素材 `/api/materials`

- `GET /api/materials`：列出本地工作区共享素材。
- `POST /api/materials`：保存共享链接或文字说明；同名素材更新为新版本。
- `POST /api/materials/upload`：上传共享文件，字段与项目上传一致，文件写入 `.specpilot/materials/_workspace/`。
- `GET /api/materials/storage`：读取共享素材、历史版本和相关任务快照的真实存储统计。
- `GET /api/materials/:materialId/references`：列出引用该共享素材的项目。
- `GET /api/materials/:materialId/versions`、`compare`、`download`、`restore` 和历史版本删除：提供与项目素材一致的版本管理能力。
- `DELETE /api/materials/:materialId`：删除共享素材；仍被项目引用时返回 `409 WORKSPACE_MATERIAL_IN_USE` 和引用项目清单。

### POST `/api/projects/:id/materials/:materialId/link`

将工作区素材引用到项目。请求可传项目用途 `purpose`。引用沿用工作区素材的文件存储键，不复制原文件；工作区更新会同步项目引用，项目移除该素材只解除关联。

### 内置资源 `/api/official-materials`

- `GET /api/official-materials`：读取随产品发布的单项内置资源目录；客户端用于低频素材、设计体系和交付流程模板管理。原型样板、设计体系和资源包由 `/api/prototype-resources` 提供给项目生成动作。
- `GET /api/official-materials/:materialId/download`：下载资源包的默认预览文件；`?inline=1` 用于界面预览。
- `GET /api/official-materials/:materialId/files/*`：预览或下载资源包中的指定文件。
- `POST /api/projects/:id/official-materials/:materialId/link`：将内置资源用于项目，可覆盖项目用途。单文件素材传递唯一文件路径，多文件素材传递用户选择的路径；服务端验证 `filePaths` 并只把对应文件写入 `officialFiles`。项目保存 `officialMaterialId`，不复制内置文件。

### 用户设计体系 `/api/design-systems`

- `GET /api/design-systems`：读取当前工作区的设计体系草稿和已发布体系。
- `POST /api/projects/:id/design-systems/generate`：使用项目配置的 Agent / 模型从真实项目上下文生成设计体系草稿；未配置 Provider 时返回 Runtime 错误，不使用规则兜底。
- `PUT /api/design-systems/:designSystemId`：保存草稿名称、说明、标签、`previewHtml`、`tokensCss` 和 `designMarkdown`；已发布体系返回 `409`。
- `POST /api/design-systems/:designSystemId/publish`：把草稿明确发布为只读设计体系。
- `DELETE /api/design-systems/:designSystemId`：删除草稿；已发布体系返回 `409`。
- `GET /api/design-systems/:designSystemId/files/*`：预览或下载 `preview.html`、`tokens.css`、`DESIGN.md`。
- `POST /api/projects/:id/design-systems/:designSystemId/link`：把已发布体系作为 `reference` 素材应用到项目；草稿不可应用。

### 用户项目模板 `/api/project-templates`

- `GET /api/project-templates`：读取工作区项目模板草稿和已发布模板。
- `GET /api/projects/:id/project-template-readiness`：检查项目评审和五项交付物是否满足模板发布条件。
- `POST /api/projects/:id/project-templates/generate`：由项目 Provider 生成脱敏模板草稿；资格未满足返回 `409 PROJECT_TEMPLATE_NOT_READY`，Agent 未就绪返回 Runtime 错误。
- `PUT /api/project-templates/:templateId`：保存草稿名称、说明、标签、项目类型、创建提示、范围和五项交付物骨架。
- `POST /api/project-templates/:templateId/publish`：把草稿发布为只读模板。
- `DELETE /api/project-templates/:templateId`：删除草稿；已发布模板返回 `409`。

### 工作区资源包 `/api/workspace`

- `GET /api/workspace/backup`：下载版本化、自包含的工作区资源 JSON，包含我的素材及历史真实文件、用户设计体系和项目模板。
- `POST /api/workspace/import`：multipart 字段 `backup` 导入资源包。素材、设计体系和模板始终新增并重映射 ID；导入成功返回各类资源数量，格式或文件缺失返回 `400 WORKSPACE_IMPORT_INVALID`。
- 项目素材和 Agent 任务快照分别通过对应的 `/files/*` 地址读取固化资源文件。

### 本地存储健康 `/api/storage/health`

- `GET /api/storage/health`：返回 `memory | empty | ok | recovered` 状态、上一份有效备份是否可用，以及发生自动恢复时的恢复时间。接口不返回本地绝对路径或状态文件内容。

### 删除项目 `DELETE /api/projects/:id`

删除已存在项目，并同步清理该项目的交付物、Agent 任务与检查点、修改记录、评论、评审、素材历史、项目本地素材文件及由 SpecPilot 分配的独立工作区。用户手动配置的外部工作区不会被删除；工作区共享素材、内置资源、设置及其他项目不受影响。项目不存在时返回 `404 PROJECT_NOT_FOUND`。

### 项目备份与导入

- `GET /api/projects/:id/backup`：下载 `<项目名>.specpilot-project.json`。格式标识为 `specpilot-project-backup`、版本为 `1`，包含项目完整状态和所有被引用本地文件的 Base64 内容。
- `POST /api/projects/import`：使用 multipart 字段 `backup` 上传备份文件，单文件上限 500MB。导入成功返回新项目并使用 `201`，同时为新项目分配独立 `.specpilot/workspaces/<newProjectId>` 工作区，不复用备份中的可写路径；格式、版本或文件引用不完整时返回 `400 INVALID_PROJECT_BACKUP`。
- 导入不会覆盖原项目，也不会修改工作区共享素材；相同备份可重复导入并生成不同项目 ID。

### Agent 任务续跑

- `POST /api/projects/:id/agent/tasks/:taskId/retry`：把失败、已中断或已取消任务重新加入队列，同时保留 `resumeFrom`。实现阶段任务保留原检查点供执行器先恢复工作区；验证阶段任务保留修改、素材快照和已通过验证。
- `POST /api/projects/:id/agent/run`：开始执行队列。请求会再次检查项目 Provider 和工作区；工作区路径缺失或不是目录时返回 `409 WORKSPACE_UNAVAILABLE`，任务保持排队状态。前端“重新执行 / 从测试继续 / 从 Lint 继续 / 从类型检查继续 / 从构建继续”会先调用 retry，再立即调用 run。
- Agent 运行验证命令通过 `sh -c` 执行并保留 stdout/stderr 实时日志；原型一致性结果会统一为受支持的 `overall` 状态，并补齐可由检查项推导的证据和空问题数组。实现完成后若一致性协议异常，任务重试从 build/review 阶段继续，保留工作区 Diff、验证结果和检查点。
- Agent 任务状态中的 `startedAt`、`finishedAt` 和 `durationMs` 由一次真实执行生命周期写入；`providerId`、`providerName` 和 `model` 在 Provider 解析后写入。服务重启导致的 `interrupted` 任务不补写未知的结束时间和耗时；旧任务缺失字段时原样返回。

### 交付记录导出

- `GET /api/projects/:id/export?format=markdown|html|json`：下载当前项目、交付物、修改记录、评审和 Agent 执行状态。
- JSON 返回完整 Agent 状态和当前保留日志；Markdown 与 HTML 展示任务、验收、文件变更、验证结果和最近 30 条运行日志，并标明完整日志总数。
- 三种格式使用同一真实数据源，文件名统一为 `<项目名>-handoff.<format>`；其他格式返回 `400 INVALID_EXPORT_FORMAT`。

### POST `/api/projects/:id/materials/upload`

使用 `multipart/form-data` 上传单个项目素材，字段为 `file`、`type`、`purpose` 和可选 `sourceKind`。单文件上限 50MB，服务端直接写入项目素材目录；文本文件提取前 100KB 作为 Agent 上下文。

### DELETE `/api/projects/:id/materials/:materialId`

从项目素材库删除一项已持久化素材。素材被任务引用时返回 `409 MATERIAL_IN_USE`；确认后可使用 `?force=1` 删除。

### GET `/api/projects/:id/materials/:materialId/references`

读取引用该素材的 Agent 任务，用于删除前提示。

### GET `/api/projects/:id/materials/:materialId/download`

下载或预览项目素材。默认以附件下载，添加 `?inline=1` 后按原始 MIME 类型内联返回，供图片和 PDF 预览。

### GET `/api/projects/:id/materials/:materialId/versions`

读取素材当前版本和最近 20 个历史版本。同名文件再次上传会提升版本号，并保留旧文件。

### GET `/api/projects/:id/materials/:materialId/versions/:version/download`

下载指定历史版本的原始文件。

### GET `/api/projects/:id/materials/storage`

返回当前素材数、历史版本数、任务快照数、本地文件数和实际占用字节。文件按不可变 `storageKey` 去重，内联文本按持久化内容大小计入。

### GET `/api/projects/:id/materials/:materialId/compare?from=1&to=2`

比较两个素材版本。文本文件返回行级 `-` / `+` 差异；二进制文件返回大小和 SHA-256 摘要变化。

### POST `/api/projects/:id/materials/:materialId/versions/:version/restore`

将指定历史版本恢复为新的当前版本。恢复不会覆盖或删除原历史记录，例如当前为 v3 时恢复 v1 会生成 v4。

### DELETE `/api/projects/:id/materials/:materialId/versions/:version`

删除一个历史版本。当前版本返回 `409 CURRENT_MATERIAL_VERSION`；若文件仍被 Agent 任务快照引用，仅删除历史索引并保留快照文件。

### POST `/api/projects/:id/revisions`

提交修改要求，重新调用规划 Provider 生成五项新版本交付物。服务端先完成 Agent 返回校验，再一次性保存各交付物的下一版本；原型版本继续保存新的真实多文件 HTML 制品、交互契约和当前版本的 `PrototypeGenerationContext`，旧版本进入历史记录，新版本不继承旧 `prototypeValidation`。成功后项目评审检查清空并回到 `pending`，避免旧批准或验收结果覆盖新版本；Agent 生成失败时不写入本次变更或新版本。

## Agent 执行

### GET `/api/projects/:id/agent`

读取真实任务、时间线、日志、验证结果和回滚状态。

### POST `/api/projects/:id/agent/tasks`

向项目 Agent 队列加入已有项目维护任务。可选传入 `materialIds`，将任务限定到指定项目素材；省略时兼容为使用全部项目素材。此类任务记录为 `mode=maintenance`、`reviewMode=manual`，文件变更继续逐项人工审阅，不参与自动完整项目连续队列。

### POST `/api/projects/:id/agent/run`

启动队列中的下一项任务并立即返回 `202`。Agent 在 Local Bridge 后台执行。

### GET `/api/projects/:id/agent/events`

以 Server-Sent Events 推送当前 Agent 状态快照。连接建立后立即发送一次完整状态，之后在任务创建、进度更新、日志、验证、取消和完成时推送更新；连接断开后服务端清理订阅。前端在 SSE 不可用时降级为 `GET /api/projects/:id/agent` 每 2 秒轮询。

### POST `/api/projects/:id/agent/rollback`

使用执行前检查点恢复真实工作区文件。成功后关联任务转为已取消并可从实现阶段重新执行，任务文件审阅统一变为已拒绝，旧验证与原型一致性结果清空，任务包执行状态同步回阻塞。

### GET `/api/projects/:id/agent`

返回任务、时间线、验证、文件变更以及最近 80 条日志。日志窗口包含 `logOffset`、`logStart`、`logTotal` 和 `hasEarlierLogs`，不再随状态请求返回完整历史。

### GET `/api/projects/:id/agent/logs`

按绝对游标读取更早日志：`before` 表示当前窗口起点，`limit` 范围为 1–200。响应包含 `logs`、`start`、`end`、`total`、`retainedFrom` 和 `hasMore`。服务只保留最近 5000 条日志；早于 `retainedFrom` 的内容已经按存储上限清理。

### GET `/api/projects/:id/agent/logs/search`

在服务当前保留的日志窗口内搜索：`q` 是去除首尾空格后的文本，空查询返回空结果；`limit` 范围为 1–100，默认 50。响应包含 `query`、`results`、`total` 和 `retainedFrom`，每项 `results` 包含日志绝对位置 `position` 与完整 `log`。结果不会包含已被日志上限清理的内容。

### GET `/api/projects/:id/agent/events`

通过 SSE 推送 Agent 状态变化。每个事件只携带最近 80 条日志窗口，客户端需要保留已分页加载的历史并按日志绝对位置合并。

### GET/PUT `/api/projects/:id/runtime`

管理项目级 Agent、工作区、启动、测试、Lint、类型检查和构建命令，覆盖全局默认设置。`startCommand` 为空表示尚未配置运行进程；`port` 为可选的本地运行端口，保存后由启动接口注入 `PORT` 环境变量。

### GET `/api/projects/:id/runtime/process`

读取当前项目进程状态。返回 `idle | starting | running | stopped | failed`、启动命令、工作区、PID、端口、运行地址、开始/结束时间、退出信息和最近运行日志。进程本身不写入状态文件，服务重启后不会假装恢复原进程；持久化的运行记录保留在项目 Agent 状态中。

### POST `/api/projects/:id/runtime/start`

在项目配置的工作区内用 `sh -c <startCommand>` 启动一个真实项目进程。启动命令为空、工作区缺失或已有同项目进程时返回 `409`；成功返回 `202` 和 `starting` 状态。标准输出和标准错误按行写入运行日志，进程退出后状态更新为 `stopped` 或 `failed`。

### POST `/api/projects/:id/runtime/check`

对运行中的真实项目执行页面、接口和数据库检查。配置字段为 `pageCheckPath`（默认 `/`）、`apiHealthCheckPath` 和 `databaseCheckCommand`；后两项为空时记录为 `skipped`。响应返回 `runtime.checks`，每项包含状态、目标、消息、时间、耗时和可用的 HTTP 状态码或命令输出。启动进程成功生成后会自动触发同一套检查；检查结果同步写入 Agent 日志和项目执行时间线。检查正在执行或项目未运行时分别返回 `409 RUNTIME_CHECK_ALREADY_RUNNING` 或 `409 RUNTIME_NOT_RUNNING`。

### POST `/api/projects/:id/runtime/stop`

向当前项目运行进程发送 `SIGTERM`，一秒后仍未退出则发送 `SIGKILL`。成功返回当前运行状态；项目没有运行进程时返回 `409 RUNTIME_NOT_RUNNING`。

### POST `/api/projects/:id/runtime/repair`

仅在最近一次 `runtime.checks.status` 为 `failed` 时启动后台自动修复。接口要求当前项目 Agent 就绪，且没有运行中任务或待文件审阅任务；成功返回 `202` 和带 `runtime.repair` 的当前运行状态。

修复循环固定最多 3 次：根据失败检查创建 `maintenance + automatic + runtimeRepair` 任务，复用现有 Agent 执行、检查点、Diff、验证和回滚；任务完成后停止旧进程、重新启动项目并再次执行页面、接口和数据库检查。任一次全部通过即把 `repair.status` 置为 `passed`；达到上限仍失败则置为 `failed` 并保留最后检查、任务和日志。重复启动、没有失败检查或存在执行边界时分别返回 `RUNTIME_REPAIR_ALREADY_RUNNING`、`RUNTIME_REPAIR_NOT_REQUIRED`、`RUNTIME_REPAIR_BLOCKED`。

### GET `/api/projects/:id/runtime/readiness`

按项目运行配置检查当前所选 Provider，并额外返回 `workspace`：包含真实路径、`populated | empty | missing | not-directory` 状态、顶层项目条目数和诊断消息。项目明确选择的 Agent 不可用时返回 `provider-unavailable`，不自动切换其他 Provider；工作区缺失或不是目录时前端和执行 API 都阻止提交，空目录允许新项目从零生成。

`PUT /api/projects/:id/runtime` 修改 Provider、工作区、启动命令、端口、检查入口或验证命令后，会清空上一套配置产生的 `runtime.checks` 与 `runtime.repair`，并记录一条失效事件；运行状态和日志仍保留，用户需要按新配置重新启动检查。

### GET `/api/projects/:id/workspace-preview`

按 `dist/index.html`、`build/index.html`、`out/index.html`、根目录 `index.html` 的顺序检查项目当前 Runtime 工作区。返回 `available`、`entryPath` 和原因；候选入口仍引用 TSX、JSX、Vue 或 Svelte 源码时返回需先构建，不把开发入口、原型或其他文件当作最终页面。

### GET `/api/projects/:id/workspace-preview/files/*`

读取工作区构建/静态入口及其 CSS、JavaScript、JSON、SVG、图片、字体、音频和视频资源。服务端把构建 HTML/CSS 中 `/assets/...` 一类根路径重写到当前项目所选构建目录；接口拒绝隐藏路径、路径穿越、工作区外真实路径和未列入静态资源范围的源码文件。HTML 响应允许同源静态资源和媒体，禁用网络连接，并禁止表单提交、子框架和对象嵌入，同时使用 `no-store`，避免预览页面调用 SpecPilot API 或被旧缓存冒充当前成果。

### GET `/api/projects/:id/workspace-archive`

把项目当前 Runtime 工作区按 ZIP 流式下载。归档与工作区文件清单复用相同扫描和过滤规则，包含允许交付的真实相对路径，排除 `node_modules`、`.git`、`.specpilot`、`.env*`、PEM/KEY 和常见私钥文件。工作区不可用时返回 `404 WORKSPACE_UNAVAILABLE`；扫描超过 5000 项并被截断时返回 `409 WORKSPACE_ARCHIVE_TOO_LARGE`，不会生成缺文件的压缩包。该接口是当前源码交付，不改变 `specpilot-project-backup` v1，也不作为项目导入包。

### GET `/api/projects/:id/workspace-files`

返回项目当前 Runtime 工作区的真实文件清单：每项包含相对路径、字节数和修改时间，最多 5000 项，并返回 `truncated` 与 `omittedSensitive`。清单排除 `node_modules`、`.git`、`.specpilot`、`.env*`、PEM/KEY 和常见私钥文件；工作区不可用时返回 `404 WORKSPACE_UNAVAILABLE`。

### GET `/api/projects/:id/workspace-files/*`

把指定工作区文件作为 `application/octet-stream` 附件下载。请求路径和真实路径必须仍位于当前工作区，依赖/Git/SpecPilot 内部目录和敏感文件与清单使用相同禁用规则；不存在或不允许的文件返回 `404 WORKSPACE_FILE_NOT_FOUND`。

### POST `/api/projects/:id/agent/tasks/:taskId/retry`

将失败、中断或取消的任务重新加入队列。

### PUT `/api/projects/:id/agent/tasks/:taskId/materials`

更新排队任务的素材范围。任务进入运行状态后保留当次执行范围。

### POST `/api/projects/:id/agent/tasks/:taskId/changes/review`

逐文件接受或拒绝 Agent 变更，请求体为 `{ "path": "src/file.ts", "decision": "accepted" | "rejected" }`。拒绝时仅从该任务执行前检查点恢复指定文件；全部文件处理后重新执行项目配置的测试、Lint、类型检查和构建命令，并将任务置为“需重新执行”，只有所有文件均接受时任务完成。

### GET `/api/projects/:id/agent/tasks/:taskId/materials/:materialId/download`

下载任务执行开始时固化的素材版本。素材后续更新或从项目素材库删除，不改变该任务快照。

### POST `/api/projects/:id/agent/tasks/:taskId/cancel`

取消排队任务，或终止正在运行的 Agent 进程。运行中取消会先发送终止信号，任务最终记录为 `cancelled`，并保留当前工作区变更和执行前检查点供审阅或回滚。

### GET/PUT `/api/projects/:id/review`

读取或保存项目评审清单和批准状态。

## 设置

### GET/PUT `/api/settings`

管理模型接口、模型名称、Agent Profile、CLI 命令名称或绝对路径、默认 Provider、工作区路径，以及测试、Lint、类型检查和构建默认命令。API Key 在响应中始终掩码。

## 原型样板与文件级资源

### `POST /api/projects/:id/prototype/generate`

请求体在原有字段上增加可选 `assetPackFilePaths`：`{ "assetPackFilePaths": { "assetPackId": ["path/to/file.svg"] } }`。未传该字段时表示选择资源包中的全部文件；传入后每个路径必须属于对应资源包且至少选中一项。响应中的 `generationContext.assetPacks[].files` 只保存实际选择的文件。所有选中 `asset` 文件必须出现在 Agent 返回的原型制品中，否则返回 `409 PROTOTYPE_RESOURCE_FILES_MISSING` 且不写入版本。

### 用户原型样板 `/api/prototype-starters`

- `GET /api/prototype-starters`：读取工作区的用户样板草稿和已发布版本。
- `GET /api/projects/:id/prototype-starter-readiness`：检查当前原型是否已批准、是否通过当前版本交互验收、是否包含真实 HTML 制品。
- `POST /api/projects/:id/prototype-starters`：从符合发布条件的当前原型创建样板草稿。
- `PUT /api/prototype-starters/:starterId`、`POST /api/prototype-starters/:starterId/publish`、`DELETE /api/prototype-starters/:starterId`：编辑、发布和删除草稿；发布后只读。
- `GET /api/prototype-starters/:starterId/files/*`：以内联或下载方式返回样板的真实制品文件。

`GET /api/prototype-resources` 会把已发布用户样板与内置样板合并到 `starters`；每项带来源、版本和真实文件，以便前端预览和生成时快照。

## 交付流程模板兼容

`/api/project-templates` 及其存储字段继续兼容旧数据，但产品名称为“交付流程模板”。该资源只用于低频的新项目输入与五项交付物流程骨架复用，不能作为 `/prototype/generate` 的 `starterId`。

### 原型局部修复任务

- `POST /api/projects/:id/prototype/repair/async`：立即返回 `202` 和任务摘要；不会同步阻塞页面。
- `GET /api/projects/:id/prototype/repair/jobs`：读取该项目最近的修复任务、阶段、错误码和结果版本。
- 任务阶段：`preparing`、`editing`、`validating`、`reviewing`、`saving`；服务重启会将未结束任务标记为 `interrupted`。
- 修复失败或交互契约丢失时保留旧版本，不自动合并未经 DOM 验证的交互。

### 原型独立视觉复评（2026-09-09）

- `POST /api/projects/:id/prototype/review/async`：请求 `{ "version": 4 }`，返回 `202 {job}`。与局部修复共享项目锁，重复任务返回 409，版本不匹配返回 `PROTOTYPE_REPAIR_STALE`。
- 沿用 `GET /api/projects/:id/prototype/repair/jobs` 查询状态；`kind: "visual-review"` 表示只做视觉复评，旧记录省略 kind 时视为文件修复。
- 文件修复完成后，制品带 `visualReviewPending`，且没有该版本的 `visualReview`。旧截图仅留在历史版本；待复评期间禁止批准或发布样板。
- 复评成功返回同一文件版本的真实截图和评审，不修改文件和交互验收；复评失败保留当前文件，记录错误，允许手动再次复评。评审期间内容变化则拒绝写回。
- 本节替代早期“超时继承旧评审并更新 checkedAt”的降级描述，该行为已移除。
