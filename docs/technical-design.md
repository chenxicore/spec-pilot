# SpecPilot 技术方案

## 当前原型修复边界（2026-09-09）

- 局部修复只处理选中问题，单次编辑最多 240 秒；协议不完整时最多追加一次 90 秒修正。成功保存新的文件版本并设置 `artifact.visualReviewPending`，不继承上一版截图或评分。
- 视觉评审是独立只读任务，绑定当前文件版本；截图每个视口最多 20 秒，Provider 请求最多 120 秒。失败可针对同一版本重试，既不重新生成文件，也不增加文件版本号。
- `visualReviewPending` 阻止批准与样板发布。成功执行评审不等于视觉通过，`failed` 评审结果照实保存，继续由质量门禁判断。
- 任务阶段和错误写入现有状态文件；服务重启标记 `interrupted`，不声称自动恢复执行。失败的编辑工作区保留用于排查，成功任务的临时目录清理；持久化文件版本是复评的数据来源。
- 真实摄影资源缺失是输入缺口，预约缺少后端时保留准确反馈，避免用措辞掩盖未实现功能。

## 文件化工作流补充

`src/services/workflowRegistry.ts` 负责工作流校验、Skill frontmatter 解析、参考资料收集、SHA-256 checksum 和项目本地暂存。`ProjectAnalysis.source.workflow`、`Deliverable.source.workflow` 和 `AgentTask.workflow` 记录执行依据；任务快照包含正文和 references，因此后续编辑 Skill 不会改变已创建任务。

## 运行边界
- 项目分析、交付物生成和代码执行必须使用已就绪并可调用的 Agent 或模型。
- 未配置 Provider 时，API 返回就绪错误，前端停留在连接引导页；不使用本地规则兜底。
- Gemini 不在当前 Provider Registry 中。

## 总体架构
- 前端：React 完整项目工作区展示项目分析、五项实施上下文、原型、自动实施、运行结果、评审、Agent 执行和 Provider 设置。主入口可在实施上下文生成后直接选择目标技术栈并启动完整项目，不要求逐项批准；原有批准门禁只用于人工从任务包创建任务、正式评审和模板发布。
- 创建入口在提交前读取 Runtime Readiness，仅在存在真实可用 Provider 时开放分析；连接入口复用设置页，API 仍作为最终校验边界。
- 创建材料真实性：首页只开放浏览器可读取并能原样发送给 Agent 的 Markdown、文本、JSON、结构化配置、HTML、CSS、SVG 和源码格式。文件选择后同时保存真实文本与原始 Base64；PDF、Word、Figma、Sketch、Axure、图片截图和压缩包在没有解析器或多模态链路时不显示为已支持。分析接口再次校验每项材料包含真实文本，拒绝二进制占位内容，避免绕过前端后把文件名误当作需求。
- 后端：Express Local Bridge，负责 Provider 就绪、项目持久化、交付物生成和任务执行。
- 原型制品：五项文字实施上下文与原型分开生成，避免一份 JSON 同时承载规划和大体积 HTML。planning Provider 先返回五项结构化上下文和 `Prototype Brief`；随后 execution Provider 进入 `.specpilot/prototype-runs/<projectId>/<runId>` 临时制品工作区，读取项目说明、Brief、质量清单、样板、设计体系、资源、当前原型版本、交互契约模板和构图手册，并把多文件结果写入 `artifact/`。生成请求可携带自动判断、编辑式、产品工作台或主题表达构图，选择结果进入 `PrototypeGenerationContext` 和原型版本。内置模型通过工作区工具读写文件，CLI Agent 通过 workspace-write 模式执行。服务端读取 `artifact/specpilot-interactions.json`、`artifact/specpilot-brief.json` 和真实制品文件，执行 Zod 协议与基础质量检查，校验页面地图和 HTML 文件是否对齐；首次失败会把具体问题写回工作区并让 Agent 修复一次，仍失败则不保存该版本。成功后由 review Provider 读取桌面/手机截图和原型文件，输出视觉层级、项目匹配、完成度和响应式评审；失败或存在具体可修复问题的 attention 结果最多交回 execution Provider 修复两轮。截图能力依赖本机 Playwright，浏览器不可用时保留结构和交互检查，不伪造视觉证据。成功后清理临时目录并把制品、Brief、视觉评审、来源和资源快照持久化。Local Bridge 为每个制品文件提供独立 URL，使相对 CSS、JavaScript、SVG 和页面文件可以正常加载；HTML 响应注入轻量运行时桥接脚本，前端 iframe 通过 `postMessage` 触发验收并接收结果。历史交付物缺少制品或交互契约时显示真实缺口，不渲染固定示例或补造验收结果。
- Provider JSON 解析只接受对象或数组作为结构化结果；处理 CLI 的 Markdown 包裹或多行 JSON 时忽略 HTML、脚本和契约中的独立数字、布尔值或字符串行，避免把制品内容中的原始值误识别为整个 Agent 响应。协议校验失败时返回具体字段路径，而不是只给笼统格式错误。
- 原型交互的属性断言标准格式为 `{name,value}`；为兼容 Agent 常见输出，协议入口会把 `name=value`、`name:value` 或 JSON 对象字符串正规化为同一对象，再执行字段长度和结果断言校验。
- Agent：内置 Agent 直接调用 OpenAI-compatible `chat/completions`，由项目自身维护最多 16 轮的工具调用循环；Codex、Claude Code 和 OpenCode 通过 CLI Adapter 接入，不依赖 oh-my-pi 或 Pi Agent 运行时。CLI 子进程清除宿主桌面的 `CODEX_THREAD_ID` 与 `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`，避免内嵌执行错误继承当前 Codex 任务上下文。
- 数据：项目、分析来源、交付物版本、评审状态、任务状态、文件变更和设置写入 `.specpilot/state/app-state.json`。`StateStore` 先写入并校验同目录临时文件，再通过原子重命名替换主文件；每次写入前保留上一份有效 `.bak`。启动读取失败时从备份恢复并保留 `.corrupt-<timestamp>` 副本，主文件和备份均不可读时抛出明确错误，不返回空状态覆盖原数据。
- 项目生命周期：用户重命名只更新 `Project.name` 和 `updatedAt`，不改写 Agent 原始分析；删除项目会一次清理项目记录及其交付物、Agent 状态与检查点、修改记录、评审、素材历史、项目本地存储目录和匹配托管工作区根目录 `<workspaceRoot>/<projectId>` 的工作区。用户指定的外部工作区、工作区共享素材、设置与其他项目保持不变。项目库按真实更新时间排序，不计算不存在的项目完成度。
- 项目工作区分配：每个新项目在分析成功后创建独立的 `<workspaceRoot>/<projectId>` 工作区，并同时写入 `Project.workspacePath` 与项目 Runtime。默认根目录位于操作系统用户数据目录（macOS `~/Library/Application Support/SpecPilot/workspaces`、Windows `%APPDATA%/SpecPilot/workspaces`、Linux `$XDG_DATA_HOME/specpilot/workspaces` 或 `~/.local/share/specpilot/workspaces`）；`SPECPILOT_PROJECT_WORKSPACE_DIR` 优先覆盖，`SPECPILOT_DATA_DIR/workspaces` 次之。新项目不继承平台全局测试/构建命令；Agent 优先使用项目显式配置，其次根据目标 `package.json`、Cargo、Go 或 pytest/build 清单选择命令，没有可识别命令时不运行测试/构建脚本。已有项目的保存路径与明确配置保持不变；旧项目缺少运行配置时仍沿用既有全局 lint/typecheck 设置。
- 项目备份：`ProjectService.backupProject` 生成版本化、自包含 JSON，收集项目材料、材料历史、任务快照和 Agent 状态检查点引用的全部本地文件并编码进 `files`。导入先验证所有文件引用，再写入新的项目目录，并按新项目 ID 创建独立工作区、重写项目 Runtime 与历史任务工作区路径；文件、工作区或状态持久化失败时删除本轮目录且不修改当前状态。
- 项目导入：始终生成新项目 ID 并重映射项目、修改记录、评审、Agent 状态和检查点的 `projectId`；所有存储键改写到新项目目录，工作区引用去除 `workspaceMaterialId` 后成为本地副本。运行中任务改为 `interrupted`，任务检查点清空，工作区回滚关闭。
- 项目恢复：打开已保存项目时并行读取交付物与 `/api/projects/:id/revisions`，前端使用持久化 `ProjectRevision` 展示真实请求、时间和受影响交付物数量，不根据数组位置伪造版本号。
- 项目对话时间线：打开项目时从现有项目分析、资料、交付物版本、修改记录、项目评审、交付物评论和 Agent 状态派生事件，按真实时间排序；交付物事件携带版本，评论、验证、一致性检查和文件 Diff 事件携带可定位的版本、任务或文件路径，不额外复制一套消息状态。
- 对话资料补充：固定输入区复用 `POST /api/projects/:id/materials/upload`，只接受创建分析阶段已经支持的文本资料、HTML/CSS/SVG 和源码。每个文件先按 `constraint` 用途写入项目素材，全部上传请求结束前禁用修改提交；未支持的二进制文件在前端拦截，不调用素材上传或 planning Provider。
- 对话资源引用：资源选择器并行读取 `/api/materials`、`/api/official-materials` 和 `/api/design-systems`，在当前项目内搜索“我的素材”、公开图片/按钮/图标和已发布用户设计体系。加入动作分别复用工作区素材引用、内置素材固化和设计体系应用接口；内置素材只固化非预览文件并使用 `asset` 用途，设计体系继续使用发布时的只读文件快照。资源加入成功后更新当前 `Project.materials`，不在对话组件复制资源内容。
- 交付物变更：`POST /api/projects/:id/revisions` 把修改要求传入 planning Provider。生成结果通过同一交付物协议校验后，先将当前五项交付物写入历史，再按各自当前版本号递增保存；原型同步替换真实 HTML 制品与交互契约，并清空旧版本的交互验收结果。提交成功会清空项目级评审勾选并回到待评审，Provider 失败则保持当前版本和评审状态不变。
- 工作区：Agent 执行使用项目级工作区路径；项目 Readiness 实时区分已包含项目条目、空目录、路径缺失和非目录四种状态。缺失或非目录在任务状态改变前阻断执行，空目录允许新项目从零生成；已有完成任务但工作区为空时显示历史产物无法从现存文件确认。执行前创建检查点，执行后扫描文件变更并支持真实恢复。前端只有在 `rollback.canRollback`、`rollback.checkpointId` 和 `rollback.workspacePath` 同时存在时才开放恢复操作，并在恢复前二次确认；旧状态仅有展示用版本号时明确标记检查点不可用。文件恢复成功后，关联任务转为已取消并从实现阶段重新执行，已接受文件统一标记为已拒绝，旧验证和原型一致性结果清空，任务包执行状态同步回阻塞。
- 工作区静态预览：`workspace-preview` 按 `dist/index.html → build/index.html → out/index.html → index.html` 选择入口，优先真实构建成果。若候选入口仍引用 TSX、JSX、Vue 或 Svelte 源码，则不标记可运行并提示先构建。服务端把构建 HTML 与 CSS 中的根路径资源重写到对应项目和构建目录；文件出口限制为浏览器静态资源扩展名并拒绝隐藏路径与工作区外真实路径。HTML 的 CSP 允许同源脚本、样式、图片、字体和媒体，禁用网络连接，并禁止表单提交、子框架与对象嵌入。它不替代需要开发服务器、接口请求或后端进程的项目启动方式。
- 项目运行编排：`ProjectRuntimeConfig.startCommand` 和可选 `port` 描述真实启动入口；`pageCheckPath`、`apiHealthCheckPath` 和 `databaseCheckCommand` 描述运行后的观测入口。`projectRuntime.ts` 为每个项目维护一个本地子进程，使用项目工作区作为 cwd，捕获 stdout/stderr，持久化最近状态、有限日志和页面/API/数据库检查结果，并提供启动、停止、重跑检查和状态 API。静态预览继续作为构建成果查看入口，不与真实进程状态混用；服务重启后不恢复旧进程句柄。
- 工作区文件交付：`workspace-files` 从项目当前 Runtime 工作区实时列出最多 5000 个文件，排除 `node_modules`、`.git`、`.specpilot`、`.env*`、PEM/KEY 和常见私钥名；单文件下载再次执行路径、真实路径和敏感文件校验，并始终作为 `application/octet-stream` 附件返回。`workspace-archive` 复用同一遍扫描得到的允许文件和绝对源路径，通过 Archiver 流式写出 ZIP，不把整个工作区载入内存；扫描被截断时返回 `409`，避免交付残缺源码。执行中心只展示真实清单，搜索在当前返回文件中完成。“备份项目记录”继续表示现有 JSON 记录/素材备份；ZIP 不改变项目备份协议 v1 和导入语义。
- 素材版本：同名素材更新时将旧版本写入 `materialHistory`，原始文件使用不可变存储键保留。
- 用户共享状态：`workspaceMaterials` / `workspaceMaterialHistory` 保存“我的素材”；项目素材使用 `workspaceMaterialId` 建立引用并保留项目用途覆盖。
- 内置资源目录：`officialCatalog.ts` 从 `public/official-resources/` 读取只读资源。`prototypeResourceMaterials` 向项目内原型生成器提供原型样板、内置设计体系和资源包；每次选择由 `POST /api/projects/:id/prototype/generate` 解析为 `PrototypeGenerationContext` 并固化到 `PrototypeArtifact`。素材、设计体系和交付流程模板页面属于低频管理能力。资源包支持文件级快照，Provider 校验全部已选 `asset` 文件真实落入制品。单项资源通过 `POST /api/projects/:id/official-materials/:materialId/link` 固化到 `officialFiles`，Agent 任务继续使用不可变快照下载地址。
- 用户设计体系：`PersistedState.designSystems` 保存工作区级草稿和已发布体系。生成接口调用项目当前 Runtime 的 planning Provider，模型只返回经过 Zod 校验的名称、说明、标签、独立预览 HTML、CSS Token 和 Markdown 规范；不使用本地规则补全。草稿可编辑三个文件，发布后只读。应用到项目时创建带 `designSystemId` 的 `reference` 素材，并把三个文件写入 `officialFiles`，沿用项目素材文件下载和 Agent 快照链路。
- 设计体系前端独立读取 `/api/runtime/readiness`；未就绪时生成按钮切换为设置入口，避免先发起必然失败的 Agent 请求。
- 用户原型样板：`PersistedState.prototypeStarters` 保存由“已批准 + 当前交互验收通过”的真实原型创建的多文件样板，发布后合并到 `GET /api/prototype-resources` 的 `starters`，通过独立文件接口供预览。
- 用户项目模板：`PersistedState.projectTemplates` 保存工作区模板草稿和已发布模板。服务端发布前检查项目评审及五项交付物批准状态，再由 planning Provider 生成经过 Zod 校验的脱敏模板。模板包含项目类型、创建提示、通用范围及五项交付物骨架；发布后只读。前端使用模板时仅回填项目输入与类型，仍走正常项目分析请求。
- 工作区资源包：`backupWorkspaceResources` 收集 `workspaceMaterials`、`workspaceMaterialHistory`、`designSystems`、`projectTemplates` 和所有工作区真实文件并编码为版本化 JSON。导入先验证所有 `storageKey` 都有对应文件，再为素材 ID、存储键及冲突的设计体系/模板 ID 重新映射；文件写入或状态持久化失败时删除本轮写入文件。设置、Provider 凭据、项目和 Agent 状态不参与迁移。
- 项目命名：分析协议要求 Provider 返回最多 40 字的 `projectName`，项目创建优先使用该字段。兼容旧 Provider 响应时，从用户输入首个有效短语去除“我想/做一个/创建”等提示词前缀；读取旧状态时，仅对缺少 `analysis.projectName` 且超过 40 字的历史名称应用同一压缩规则。
- 共享同步：工作区版本更新同步项目引用和项目历史，但不改写已生成的 `materialSnapshots`；项目解除引用不删除共享文件，共享删除前检查项目引用。
- 执行快照：任务进入运行状态前固化 `materialSnapshots`，Provider 只读取该快照。
- 日志浏览：Agent 状态接口和 SSE 只返回最近 80 条日志，并附带 `logOffset`、`logStart`、`logTotal` 和 `hasEarlierLogs`。执行中心通过 `/api/projects/:id/agent/logs` 使用绝对游标向前加载，每页最多 200 条；实时窗口到达时按绝对位置与已加载历史合并。格式化阶段保留完整日志行，当前状态最多保留 5000 条、单行最多 4000 字符，执行检查点只保留最近 200 条，避免长期运行持续放大状态文件和实时消息。
- 日志搜索：`GET /api/projects/:id/agent/logs/search?q=&limit=` 在当前真实保留窗口内按不区分大小写的文本搜索，返回匹配日志及绝对位置；前端点击结果时按位置加载对应 80 条上下文并高亮目标。空查询返回空结果，搜索范围不会超出已保留日志。
- 素材治理：素材库聚合当前版本、历史版本和任务快照的存储占用；历史版本可恢复为新版本、单独删除并与当前版本比较。
- 任务闭环：完整项目入口把当前任务图按条目生成 `delivery + automatic` 任务，冻结五项实施上下文、原型制品、目标技术栈和验收标准；后台只连续执行自动任务，遇到失败、取消、中断、人工审阅或维护任务边界即停止。人工从已批准任务包创建任务的旧流程继续保留，作为 `delivery + manual` 的精细审阅入口。
- 自动文件保留：自动完整项目任务在验证和原型一致性检查后把本轮真实文件变更标记为已接受，同时保留执行前检查点；维护任务与人工交付任务仍进入逐文件审阅。任务状态与 `verificationStatus` 分离，未配置命令或一致性关注项记录为 `gaps`，不冒充全部验证通过。
- 交付画布收尾：总览根据任务包 `executionStatus` 展示排队、执行中、待文件审阅、阻塞或已完成状态。已完成时不再显示“第一版骨架”，而是明确说明真实任务、验证和文件审阅已经闭环，并提供直达执行证据的入口；其他交付物的批准进度继续独立展示，避免把任务完成误写成五项交付物全部批准。
- 评审执行入口：完整项目工作区的自动实施入口不受五项批准状态阻塞；评审页仍保留“当前原型与任务包批准后创建人工任务”的门禁。五项全部批准表示正式评审或模板发布就绪，不再被描述为完整项目开始施工的必要条件。窄屏下工作区路径、时间线、任务文本和文件审阅网格允许收缩或内部滚动。
- 主链路可读性：首页、项目对话工作区、评审、执行中心、设置和项目库统一把正文/主要操作提升到 12px、元信息与标签提升到 11px；文件类型字母、勾选和警示符号等不承载完整语义的紧凑标记可保留 10px。素材缩略图内部模拟界面不参与主工作区字号基准。
- 原型到前端：创建任务时如果项目有原型，服务端只接受已批准且带真实 HTML 制品的原型，并把 `sourcePrototypeVersion`、`prototypeArtifact` 深拷贝和 `implementationTarget` 写入 `AgentTask`。目标支持 `auto | html | react | next | vue`；`auto` 要求 Agent 保持已批准技术方案和当前工作区框架，其他值形成明确的框架验收条件。执行 Prompt 将目标技术栈、冻结入口路径、文件列表和内容作为前端实现依据；原型或任务包后续产生新版本时不会改写已创建任务。
- 原型一致性检查：仅对明确涉及前端页面、界面交互、响应式或端到端用户流程的实施任务执行。实现 Provider 完成文件修改且测试、Lint、类型检查和构建通过后，testing Provider 读取当前工作区、冻结原型、目标技术栈和本次真实 Diff，按页面结构、核心交互、关键状态输出结构化结果。数据库、API、迁移和基础设施任务不把原型一致性作为完成门槛，避免后端任务被无关的界面检查阻塞。`passed` 与 `attention` 允许进入文件审阅，`failed` 保留 Diff 供用户查看，但所有文件接受后仍把任务置为失败并从实现阶段重试；检查协议异常同样按执行失败处理，不使用本地关键词规则补结果。
- 变更审阅：成功执行且产生文件修改的任务进入 `awaiting-review`；接受保留文件，拒绝通过任务检查点局部恢复。只要存在拒绝项，重新验证后任务仍进入 `failed` 并从实现阶段重试；只有全部文件接受才回写任务包完成状态。
- 验证矩阵：项目运行配置分别保存 `testCommand`、`lintCommand`、`typecheckCommand` 和 `buildCommand`；每次执行按测试、Lint、类型检查、构建顺序运行并持久化独立结果，未配置项记为跳过。执行中心可逐项展开任务真实保存的输出行；没有输出时明确显示 `0` 行，不从日志或状态补造验证证据。面板底部的通过、失败、跳过数量直接按当前任务四类验证项状态计算，不复用测试命令内部解析出的用例数量。
- 项目 Readiness：`settingsForProject` 把项目 `providerId`、工作区和验证命令覆盖到全局设置，再复用 Provider Registry 的真实诊断，并附加当前工作区健康状态。执行中心加载 `/api/projects/:id/runtime/readiness`，保存项目配置后重新检查，并在每次提交执行前再次确认；指定 Provider 不可用时不自动换用其他 Agent，工作区缺失或不是目录时不创建素材快照、检查点或运行记录。
- 任务 Provider：`executeWithProvider` 返回本次实际解析到的 `providerId/providerName`，Runner 在执行结果进入状态前写回 `AgentTask.agent`。服务启动时把历史已结束任务中的 `selected-agent` 或 `auto` 按项目 Provider 名称迁移，排队任务继续保留当前尚未解析的选择状态。
- 任务运行记录：任务进入一次执行时写入 `startedAt`，Provider 解析后立即写入 `providerId`、`providerName` 和模型（模型 Provider）；执行成功、失败或取消时在 `finally` 写入 `finishedAt` 与 `durationMs`。验证阶段续跑也有自己的真实计时，但不会覆盖已解析的 Provider。服务异常退出时只恢复任务状态，不推断未知的结束时间和耗时。
- 交付物审阅：交付物历史支持行级比较和恢复为新版本；评论按交付物与版本记录，退回原因保存在当前版本状态中。
- 原型交互验收：运行时桥接只接收来自宿主的 `run-suite` 消息，按契约顺序执行 DOM 点击、输入和选择，并断言目标文字、值或属性。前端把完整结果提交到 `POST /api/projects/:id/deliverables/prototype/validate`；服务端再次核对当前版本和交互 ID 后持久化。`contractVersion=1` 原型只有当前版本全部通过后才能批准，编辑、恢复或 Agent 生成新版本都会清空旧结果。当前为本地优先单用户产品，结果由本机浏览器运行并提交，不作为远端不可信环境的防篡改证明。
- 交付记录导出：Local Bridge 从当前项目真实状态生成 Markdown、HTML 或 JSON 下载，不在前端拼接伪造内容；三种格式统一写入交接状态、项目检查、交付物批准进度、项目评审和修改记录，并读取 `AgentState` 写入任务状态、进度、验收标准、文件变更审阅、验证结果和运行日志。JSON 保留完整状态，Markdown 与 HTML 最多写入最近 30 条日志并标明总数，避免长日志让文档失控。
- 素材语义：`Material` 和 `MaterialSnapshot` 保存 `sourceKind`、`purpose` 和可选 `sourceUrl`；旧状态加载时补齐默认语义。
- Agent 素材协议：分析、规划和执行提示区分硬约束、直接资产和参考素材；任务执行使用固化素材快照下载地址。

## Provider 协议
- `GET /api/runtime/readiness`：检查启用 Provider 的模型配置或 CLI 命令，分别返回配置、命令解析、版本和登录状态诊断。
- `POST /api/runtime/providers/:id/test`：向指定 Provider 发送最小真实请求，返回延迟、结果和包含真实请求项的结构化诊断。
- `POST /api/projects/analyze`：同一请求先把真实文件内容交给分析 Provider；Provider 同时返回简洁 `projectName`，项目创建不再把整段需求当作名称；随后通过项目素材服务逐项写入原文件，分析创建是首次持久化的唯一入口，不再追加第二轮上传。
- `POST /api/projects/:id/deliverables`：调用规划 Provider，输出五类交付物以及经过协议校验的多文件 HTML 原型制品与核心交互契约并记录来源。
- `POST /api/projects/:id/implementation/start`：检查项目 Runtime 后，从当前任务图创建并后台连续运行完整项目自动实施任务。
- `GET /api/projects/:id/deliverables/prototype/artifact/files/*`：按当前原型交付物读取独立制品文件；HTML 内联响应注入运行时，`?download=1` 下载原文件。
- `POST /api/projects/:id/deliverables/prototype/validate`：核对并保存绑定当前原型版本的核心交互验收结果。
- `POST /api/projects/:id/agent/run`：调用执行 Provider，运行任务、记录日志并执行验证命令。
- `GET/PUT /api/projects/:id/runtime`：管理项目级执行配置。
- `PUT /api/projects/:id/deliverables/:deliverableId`：保存交付物新版本。
- `GET /api/projects/:id/deliverables/:deliverableId/compare`：比较两个交付物版本。
- `POST /api/projects/:id/deliverables/:deliverableId/versions/:version/restore`：恢复历史版本并创建新版本。
- `GET /api/projects/:id/export`：生成完整交付包。
- `POST /api/projects/:id/agent/rollback`：恢复真实工作区检查点。
- `GET /api/projects/:id/workspace-preview`：检查当前工作区是否有真实静态入口。
- `GET /api/projects/:id/runtime/process`、`POST /api/projects/:id/runtime/start`、`POST /api/projects/:id/runtime/check`、`POST /api/projects/:id/runtime/stop`：读取、启动、检查和停止项目真实运行进程。
- `GET /api/projects/:id/workspace-preview/files/*`：以内联方式读取受限的工作区静态页面与相对资源。
- `GET /api/projects/:id/workspace-archive`：流式下载经过统一过滤的当前工作区 ZIP。
- `GET /api/projects/:id/workspace-files`：读取当前真实工作区文件清单。
- `GET /api/projects/:id/workspace-files/*`：下载经过路径与敏感文件校验的单个工作区文件。

默认 Provider 由 `defaultProviderId` 指定。明确选择后采用严格模式：所选 Provider 不可用时阻断流程；只有自动选择模式才会使用第一个可用 Provider。

Agent 运行采用后台任务模式：启动接口快速返回，状态、日志、文件变更和验证结果通过 SSE 事件流实时推送；浏览器不支持 SSE 或连接异常时降级为 Agent 状态接口轮询，避免长任务占用前端请求。

运行中取消由项目级 AbortController 管理。CLI 子进程和验证命令收到终止信号后退出，内置 Agent 同时停止自身执行循环和当前工作区命令；服务端将任务收敛为 `cancelled` 并推送最终状态。

## 内置 Agent 工具
- `read_file`、`list_files`、`write_file`、`run_command`。
- 文件路径必须位于配置工作区内。
- 内置 Agent Loop 使用项目自身的 OpenAI-compatible `tools` / `tool_calls` 协议，工具按顺序执行，最多 16 轮。

## 项目运行自动修复

`ProjectRuntimeProcess.repair` 保存自动修复状态、当前次数、最多次数、关联任务和起止时间。最近一次页面、接口或数据库检查失败后，运行编排器创建 `maintenance + automatic + runtimeRepair` 任务，并继续使用现有 Agent Runner 的工作区检查点、Diff、验证和回滚能力。

只有修复任务完成后才停止旧项目进程、按项目运行配置重新启动并等待新一轮运行检查。任一次检查全部通过即结束；连续 3 次仍失败、Agent 任务失败、重启失败或等待超时都会保留为失败状态。服务重启时，未完成的修复会收敛为失败，不自动续跑，也不把旧进程状态当成仍在运行。

## 风险项
- Runtime Readiness 只表示配置、命令和本机登录检查满足运行条件，不表述为真实连通；真实请求结果由 Provider 测试单独展示。Provider 就绪不等于模型额度充足，真实调用失败会直接返回错误并保留错误状态；内置模型请求默认 120 秒超时，用户取消与请求超时分别记录为不同原因。
- CLI 真实连通测试需要完成一次最小模型请求，耗时取决于 Provider；前端在请求期间展示测试中状态。
- CLI Profile 的 `command` 可填写 PATH 中的命令名或绝对可执行文件路径；设置保存后，Runtime Readiness 会展示解析后的路径、版本和登录检查结果。
- CLI Agent 的输出格式由 Adapter 解析，新增 Agent 需要补充连接检查和事件解析。
- Agent 状态事件总线按项目隔离订阅，SSE 客户端断开时释放监听器和心跳定时器。
- 工作区写入范围由本地路径控制，执行前应在设置中确认路径和验证命令。
- 检查点目录位于 SpecPilot 本地状态目录，需纳入备份策略并定期清理旧版本。
- 素材历史默认保留最近 20 个版本；被任务快照引用的文件在素材删除后仍保留。
- 素材恢复始终生成新的不可变存储键，不复用历史文件路径；删除历史索引前检查当前素材和任务快照引用，避免破坏既有执行记录。
- 文本版本比较提供面向审阅的行级变化；二进制比较仅提供大小和 SHA-256 摘要，不尝试解释文件内部结构。
- 局部拒绝文件后会重新运行测试、Lint、类型检查和构建；无论重新验证是否通过，任务都转为 `failed` 并要求从实现阶段重新执行，任务包执行状态转为阻塞，避免把“验证仍通过”误判为已满足被拒绝的需求。
- Agent 续跑：`AgentTask.resumeFrom` 保存 `implementation | test | lint | typecheck | build`。实现阶段重试先用原任务检查点恢复工作区，再创建新检查点并重新调用 Provider；验证阶段重试沿用已完成修改、任务素材快照和原检查点，仅从首个失败验证继续执行后续命令。
- 服务重启恢复：`ProjectService` 读取持久化状态后只处理仍为 `running` 的孤儿任务。尚未形成工作区变更或缺少检查点时从 `implementation` 继续；已有变更、检查点和工作区时按 test、lint、typecheck、build 推断首个未完成步骤。任务转为 `interrupted`、追加一次 WARN 日志和橙色时间线事件，并同步关联任务包为 `blocked`。再次启动不会重复写入恢复记录。
- 历史执行记录兼容：旧版已完成任务若详情仍停留在“等待查看变更”且未保存任务级 `changes` 或 `validations`，启动时只修正文案为历史结构化记录缺失，不补造数组或推断执行结果。前端对非排队任务仅展示真实 `materialSnapshots`；快照、变更或验证缺失时显示缺口并保留原始日志入口。
- 验证命令以进程退出码判断成功；即使没有 stderr，非零退出码也必须记录为失败，不能因命令已启动而标记通过。
- 验证子进程和 CLI 命令探测统一通过 `sh -c` 执行，不读取 login shell 的启动脚本，避免服务器选择的 Node/pnpm 工具链被交互式 PATH 覆盖；stdout/stderr 仍按行实时写入 Agent 日志。多行 CLI JSON 只接受对象或数组根节点，原型一致性检查兼容 `overall` 字符串/对象和缺省空数组；实现完成后的协议错误重试从 build/review 继续，不重复执行实现阶段。
- 交付格式保持轻量：Markdown 面向开发阅读，HTML 面向本地浏览，JSON 面向迁移和自动化处理。PDF 与 Word 不作为产品交付格式，避免引入与真实代码交付无关的分页、字体和 Office 兼容成本。
