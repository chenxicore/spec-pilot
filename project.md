# 多入口 AI 产品到代码工作台方案

## 一、产品定位

本产品不是单纯的“需求生成器”，也不是单纯的“代码生成器”。

它的定位是：

> 从任意形态的产品输入出发，将用户的想法、文档、原型、现有代码，逐步转化为可开发、可执行、可测试、可验收的软件项目。

用户可以提供不同类型的输入：

```text
1. 一句话想法
2. 简单需求描述
3. 完整需求文档
4. 详细设计文档
5. 原型图 / HTML 原型 / Figma 截图
6. 前端项目代码
7. 后端项目代码
8. 数据库设计
9. 接口文档
10. 测试用例或验收标准
```

系统不要求用户一开始材料完整，而是自动判断：

```text
用户已经提供了什么
还缺什么
哪些内容冲突
哪些内容需要确认
下一步应该生成什么
```

最终目标是形成完整闭环：

```text
需求输入
  ↓
需求澄清
  ↓
PRD 整理
  ↓
原型生成 / 原型解析
  ↓
技术设计
  ↓
开发计划
  ↓
连接本地 Coding Agent
  ↓
修改真实项目代码
  ↓
测试验收
  ↓
交付报告
```

---

## 二、核心理念

传统 AI 开发工具通常从“写代码”开始，但真实开发不是这样的。

真实项目通常有多种起点：

```text
有的人只有一句想法
有的人已经有需求文档
有的人已经画了原型
有的人已经有前端项目
有的人已经有后端项目
有的人已经做到一半，需要继续开发
```

所以系统不能只支持一种流程，而应该支持 **多入口、多阶段、可回退、可补齐**。

核心理念是：

> 用户给什么，系统就从哪里开始；缺什么，系统就补什么；已有的，系统就复用；冲突的，系统就提示确认。

---

## 三、产品名称建议

可以暂定为：

```text
SpecPilot
```

含义：

```text
Spec = 需求规格 / 设计规格 / 开发规格
Pilot = 引导、驾驶、协助完成流程
```

完整定位：

> SpecPilot：AI Product-to-Code Workbench

中文可以叫：

```text
AI 产品到代码工作台
```

---

## 四、用户输入模式设计

## 1. 一句话模式

### 输入示例

```text
我想做一个仓库管理系统
```

### 系统处理方式

系统判断这是低信息输入，不直接生成代码，而是进入需求引导模式。

### 处理流程

```text
一句话想法
  ↓
AI 需求引导
  ↓
生成需求草稿
  ↓
用户确认
  ↓
生成 PRD
  ↓
生成原型
  ↓
生成技术设计
  ↓
生成开发计划
```

### 适合用户

```text
创业者
业务人员
不会写需求的用户
早期想法验证用户
```

---

## 2. 简单需求描述模式

### 输入示例

```text
我要做一个员工考勤系统，需要员工打卡、请假、加班、审批、考勤统计，管理员可以查看所有人的考勤记录。
```

### 系统处理方式

系统先提取已有信息，再只追问关键缺失点。

### 处理流程

```text
简单需求
  ↓
AI 提取模块
  ↓
识别缺失信息
  ↓
只追问关键问题
  ↓
生成 PRD
  ↓
生成原型和开发计划
```

### 关键点

系统不能重复问用户已经说过的内容。

例如用户已经说了“需要请假审批”，系统不应该再问：

```text
是否需要请假功能？
```

而应该追问：

```text
请假审批是一级审批还是多级审批？
```

---

## 3. 完整需求文档模式

### 输入示例

用户上传：

```text
requirement.md
需求说明书.docx
业务需求文档.pdf
```

### 系统处理方式

系统进入文档解析模式，不再从零引导。

### 处理流程

```text
需求文档
  ↓
文档解析
  ↓
模块提取
  ↓
页面提取
  ↓
角色权限提取
  ↓
字段提取
  ↓
业务规则提取
  ↓
生成结构化 PRD
  ↓
生成缺失项和冲突项报告
```

### 输出内容

```text
1. 已识别功能模块
2. 已识别页面
3. 已识别角色
4. 已识别字段
5. 已识别业务流程
6. 已识别接口需求
7. 缺失信息
8. 冲突信息
9. 建议补充问题
```

### 示例

如果文档写了：

```text
系统需要支持用户管理、角色管理、菜单管理。
```

但没有写字段，系统应该输出：

```text
已识别：
- 用户管理
- 角色管理
- 菜单管理

缺失：
- 用户列表字段未说明
- 新增用户表单字段未说明
- 角色权限粒度未说明
- 菜单层级规则未说明
```

然后系统只针对缺失项提问。

---

## 4. 原型图模式

### 输入示例

用户上传：

```text
Figma 截图
Axure 截图
HTML 原型
手绘原型图
页面截图
```

### 系统处理方式

系统进入原型解析模式。

### 处理流程

```text
原型图 / HTML 原型
  ↓
识别页面结构
  ↓
识别菜单
  ↓
识别表格
  ↓
识别表单
  ↓
识别按钮
  ↓
识别交互流程
  ↓
反推页面需求
  ↓
生成页面规格
```

### 输出内容

```text
1. 页面清单
2. 每个页面的布局
3. 表格字段
4. 表单字段
5. 按钮操作
6. 页面跳转关系
7. 可能需要的接口
8. 可能需要的数据表
```

### 注意

原型图不能完全等于需求。

例如原型里有“删除按钮”，但没有说明：

```text
是否需要二次确认？
是否物理删除？
是否软删除？
谁可以删除？
删除后是否记录日志？
```

所以系统需要根据原型反推需求，并生成待确认问题。

---

## 5. 现有前端项目模式

### 输入示例

用户选择本地前端项目目录：

```text
frontend/
```

### 系统处理方式

系统进入代码分析模式。

### 分析内容

```text
1. 技术栈
   - React / Vue / Angular / Next.js
   - TypeScript / JavaScript
   - Vite / Webpack
   - Ant Design / Element Plus / Tailwind

2. 路由结构
   - 页面路径
   - 菜单结构
   - 权限路由

3. UI 风格
   - 组件库
   - 颜色
   - 间距
   - 表格样式
   - 表单样式
   - 页面布局

4. 接口调用方式
   - axios / fetch
   - request 封装
   - API 文件结构

5. 状态管理
   - Redux
   - Zustand
   - Pinia
   - Vuex

6. 代码规范
   - 文件命名
   - 组件拆分方式
   - 目录结构
```

### 输出内容

```text
frontend-style-context.md
frontend-architecture-report.md
frontend-development-guidelines.md
```

### 作用

后续生成原型或修改代码时，不能凭空生成一套风格，而要基于现有前端项目风格继续做。

---

## 6. 现有后端项目模式

### 输入示例

用户选择本地后端项目目录：

```text
backend/
```

### 系统处理方式

系统进入后端代码分析模式。

### 分析内容

```text
1. 技术栈
   - Spring Boot
   - NestJS
   - Express
   - Django
   - FastAPI
   - Laravel

2. 模块结构
   - Controller
   - Service
   - Repository
   - Entity
   - DTO

3. 数据库访问方式
   - MyBatis
   - JPA
   - Prisma
   - TypeORM
   - Sequelize

4. 权限体系
   - JWT
   - Session
   - RBAC
   - 菜单权限
   - 按钮权限

5. 接口规范
   - URL 命名
   - 请求方式
   - 返回结构
   - 错误码

6. 数据库结构
   - 表
   - 字段
   - 关系
```

### 输出内容

```text
backend-architecture-report.md
api-style-context.md
database-analysis-report.md
```

### 作用

当原型需要某个接口，但后端没有时，系统可以基于现有后端风格补接口，而不是生成一套不兼容的后端代码。

---

## 7. 详细设计文档模式

### 输入示例

用户上传：

```text
详细设计说明书.docx
系统设计文档.md
数据库设计文档.xlsx
接口设计文档.md
```

### 系统处理方式

系统进入设计校验和开发计划模式。

### 处理流程

```text
详细设计文档
  ↓
解析技术方案
  ↓
解析接口
  ↓
解析数据库
  ↓
解析模块任务
  ↓
对照需求检查完整性
  ↓
生成开发计划
```

### 输出内容

```text
1. 技术设计摘要
2. 接口清单
3. 数据库表清单
4. 模块开发任务
5. 设计与需求对应关系
6. 缺失设计项
7. 风险项
```

---

## 五、统一输入识别层

系统需要有一个 Input Analyzer。

它负责判断用户当前给的是什么材料。

### 输入类型识别

```text
Input Analyzer
  ├── 一句话想法
  ├── 简单需求
  ├── 完整需求文档
  ├── 原型图
  ├── HTML 原型
  ├── 前端项目
  ├── 后端项目
  ├── 接口文档
  ├── 数据库设计
  └── 测试用例
```

### 输出统一格式

无论用户输入什么，系统都转成统一项目上下文：

```text
ProjectContext
  - projectName
  - businessGoal
  - userRoles
  - modules
  - pages
  - fields
  - permissions
  - workflows
  - apiRequirements
  - databaseRequirements
  - prototypeAssets
  - frontendContext
  - backendContext
  - existingCodeContext
  - assumptions
  - missingQuestions
  - conflicts
```

后续所有 Agent 都基于 ProjectContext 工作。

---

## 六、材料完整度评分

系统需要给项目打一个完整度评分。

### 示例评分维度

```text
需求完整度：70%
页面完整度：40%
接口完整度：20%
数据库完整度：10%
前端代码上下文：80%
后端代码上下文：60%
测试验收完整度：0%
```

### 作用

让用户知道：

```text
现在可以做什么
还不能做什么
需要补什么
哪些地方 AI 会使用假设
```

### 示例输出

```text
当前项目状态：

已具备：
- 基础需求文档
- 前端项目代码
- 后端项目代码

缺失：
- 原型页面
- 接口字段细节
- 数据库字段说明
- 验收标准

建议下一步：
先根据需求文档和现有前端风格生成 HTML 原型。
```

---

## 七、智能流程路由

系统不能固定流程，而是根据输入自动选择下一步。

## 场景 A：用户只有一句话

```text
进入需求引导
  ↓
生成 PRD
  ↓
生成原型
  ↓
生成开发计划
```

## 场景 B：用户有需求文档

```text
解析需求文档
  ↓
生成结构化 PRD
  ↓
检查缺失项
  ↓
生成原型
  ↓
生成开发计划
```

## 场景 C：用户有需求文档 + 前端项目

```text
解析需求文档
  ↓
分析前端项目风格
  ↓
生成 frontend-style-context.md
  ↓
生成贴近现有风格的 HTML 原型
  ↓
用户确认原型
  ↓
生成前端开发计划
```

## 场景 D：用户有需求文档 + 原型 + 前后端项目

```text
解析需求文档
  ↓
解析原型
  ↓
分析前端项目
  ↓
分析后端项目
  ↓
生成差异分析
  ↓
生成逐模块改造计划
  ↓
连接本地 Codex CLI 修改代码
  ↓
测试验收
```

## 场景 E：用户只有原型图

```text
解析原型
  ↓
反推页面需求
  ↓
生成待确认问题
  ↓
补充业务规则
  ↓
生成 PRD
  ↓
生成技术设计
```

## 场景 F：用户有现有系统，想按新需求改造

```text
解析新需求
  ↓
分析现有前后端代码
  ↓
生成现状分析
  ↓
生成差异清单
  ↓
生成改造计划
  ↓
逐模块修改
  ↓
测试回归
```

---

## 八、核心工作流设计

## 工作流 1：从想法到原型

适合只有一句话或简单需求的用户。

```text
输入想法
  ↓
AI 提问
  ↓
生成 PRD
  ↓
生成页面清单
  ↓
生成 HTML 原型
  ↓
用户调整
  ↓
确认原型
```

### 输出文件

```text
docs/requirement.md
docs/page-list.md
prototype/index.html
docs/prototype-review.md
```

---

## 工作流 2：从需求文档到原型

适合已经有需求文档的用户。

```text
上传需求文档
  ↓
解析需求
  ↓
结构化成模块和页面
  ↓
识别缺失字段
  ↓
生成待确认问题
  ↓
生成 HTML 原型
```

### 输出文件

```text
docs/requirement-structured.md
docs/missing-questions.md
docs/page-list.md
prototype/index.html
```

---

## 工作流 3：从原型到设计

适合已经确认原型的用户。

```text
确认原型
  ↓
生成接口设计
  ↓
生成数据库设计
  ↓
生成权限设计
  ↓
生成技术设计
```

### 输出文件

```text
docs/api-design.md
docs/database-design.md
docs/permission-design.md
docs/technical-design.md
```

---

## 工作流 4：从设计到开发计划

适合准备开发的用户。

```text
需求 + 原型 + 技术设计
  ↓
拆分模块
  ↓
拆分前后端任务
  ↓
拆分测试任务
  ↓
生成逐模块开发计划
```

### 输出文件

```text
docs/development-plan.md
docs/task-list.md
docs/acceptance-criteria.md
```

---

## 工作流 5：从开发计划到本地代码修改

适合已有本地项目的用户。

```text
选择本地项目
  ↓
连接本地 Codex CLI / Claude Code
  ↓
发送模块任务
  ↓
Agent 修改代码
  ↓
展示执行日志
  ↓
展示 Git Diff
  ↓
运行测试
  ↓
输出验收报告
```

### 输出文件

```text
reports/module-acceptance-report.md
reports/test-report.md
reports/code-review-report.md
```

---

## 九、本地 Coding Agent 连接方案

系统本身不需要重写一个 Coding Agent，而是通过 Local Bridge 接入用户本地已有的 CLI 工具。

### 架构

```text
SpecPilot Web / Desktop UI
        ↓
Local Bridge
        ↓
CLI Adapter Layer
        ↓
Codex CLI / Claude Code / Gemini CLI / OpenCode
        ↓
Local Project Files
```

### Local Bridge 职责

```text
1. 检测本机已安装的 CLI
2. 管理用户选择的项目目录
3. 限制 Agent 只能操作工作区
4. 接收前端任务
5. 调用 CLI 执行任务
6. 流式返回执行日志
7. 获取 Git Diff
8. 执行测试命令
9. 生成验收报告
```

### CLI Adapter

每种 CLI 一个 Adapter。

```text
adapters/
  codex-adapter.ts
  claude-adapter.ts
  gemini-adapter.ts
  opencode-adapter.ts
```

统一接口：

```text
AgentAdapter
  - detect()
  - getVersion()
  - runTask(prompt, workspace)
  - stopTask()
  - streamOutput()
```

### Codex CLI 示例

```text
用户任务：
根据最终原型实现用户管理模块。

系统包装后的任务：
你正在修改一个已有项目。
请基于 docs/requirement.md、prototype/index.html、docs/development-plan.md 实现用户管理模块。
要求只修改用户管理相关文件。
如果前后端接口不匹配，请同步修改后端。
完成后运行构建和测试。
最后输出修改文件、完成情况、风险点。
```

---

## 十、项目上下文组织

为了让 Codex CLI 或 Claude Code 稳定执行，系统需要提前生成上下文文件。

推荐目录：

```text
.specpilot/
  project-context.md
  requirement-context.md
  prototype-context.md
  frontend-style-context.md
  backend-style-context.md
  api-context.md
  database-context.md
  development-plan.md
  task-current.md
  acceptance-criteria.md
```

### 每次执行任务时传给 Coding Agent

```text
请先阅读以下上下文文件：
1. .specpilot/project-context.md
2. .specpilot/requirement-context.md
3. .specpilot/prototype-context.md
4. .specpilot/frontend-style-context.md
5. .specpilot/backend-style-context.md
6. .specpilot/task-current.md
7. .specpilot/acceptance-criteria.md
```

这样比在 prompt 里塞一大段内容更稳定。

---

## 十一、核心页面设计

## 1. 项目首页

展示项目状态：

```text
项目名称
当前阶段
材料完整度
下一步建议
最近任务
风险提示
```

示例：

```text
项目：仓库管理系统

当前阶段：已生成原型，待生成开发计划

完整度：
需求：85%
原型：90%
前端上下文：70%
后端上下文：60%
测试：10%

建议下一步：
生成逐模块开发计划。
```

---

## 2. 输入材料页面

支持添加多种材料：

```text
- 输入一句话想法
- 粘贴需求描述
- 上传需求文档
- 上传设计文档
- 上传原型图
- 导入 HTML 原型
- 选择前端项目
- 选择后端项目
- 导入接口文档
- 导入数据库文档
```

每个材料都有状态：

```text
已解析
解析失败
存在冲突
需要确认
```

---

## 3. 需求引导页面

用于低信息输入。

页面结构：

```text
左侧：已确认内容
中间：AI 当前问题
右侧：系统假设和待确认问题
```

---

## 4. PRD 页面

展示结构化需求：

```text
业务目标
角色
模块
页面
字段
权限
流程
验收标准
```

支持：

```text
编辑
重新生成
标记确认
导出 Markdown
```

---

## 5. 原型页面

展示 HTML 原型。

功能：

```text
预览页面
切换页面
查看字段来源
修改字段
增加按钮
删除页面
确认原型
```

---

## 6. 开发计划页面

展示模块任务：

```text
P0 基础框架
P1 用户管理
P2 商品管理
P3 库存管理
P4 报表统计
```

每个任务包含：

```text
前端任务
后端任务
数据库任务
接口任务
测试任务
验收标准
```

---

## 7. 本地 Agent 页面

连接本地 Codex CLI / Claude Code。

页面结构：

```text
左侧：任务列表
中间：Agent 执行日志
右侧：文件 Diff / 测试结果
```

功能：

```text
选择 Agent
选择项目目录
执行当前模块
暂停任务
查看 Diff
运行测试
生成验收报告
```

---

## 十二、核心数据模型

```text
Project
- id
- name
- status
- currentStage
- completenessScore
- createdAt
- updatedAt

ProjectInput
- id
- projectId
- type
- source
- status
- parsedResult
- createdAt

ProjectContext
- id
- projectId
- businessGoal
- roles
- modules
- pages
- fields
- permissions
- workflows
- assumptions
- conflicts
- missingQuestions

RequirementDocument
- id
- projectId
- version
- content
- status

Prototype
- id
- projectId
- type
- pages
- htmlContent
- status
- version

TechDesign
- id
- projectId
- apiDesign
- databaseDesign
- frontendDesign
- backendDesign
- permissionDesign

DevelopmentPlan
- id
- projectId
- phases
- tasks
- status

DevelopmentTask
- id
- projectId
- moduleName
- priority
- frontendTasks
- backendTasks
- databaseTasks
- testTasks
- acceptanceCriteria
- status

LocalWorkspace
- id
- projectId
- frontendPath
- backendPath
- selectedAgent
- gitBranch
- status

AgentRun
- id
- projectId
- taskId
- agentType
- prompt
- status
- logs
- changedFiles
- testResult
- createdAt

AcceptanceReport
- id
- projectId
- taskId
- requirementCoverage
- testResult
- issues
- conclusion
```

---

## 十三、AI Agent 设计

## 1. Input Analyzer Agent

负责识别输入材料类型。

输出：

```text
输入类型
信息密度
可提取内容
缺失内容
建议下一步
```

---

## 2. Requirement Agent

负责需求引导、需求解析、PRD 生成。

输入：

```text
一句话
简单需求
需求文档
原型反推需求
```

输出：

```text
结构化 PRD
待确认问题
系统假设
需求覆盖矩阵
```

---

## 3. Prototype Agent

负责生成或解析原型。

输入：

```text
PRD
页面清单
前端风格上下文
原型图
HTML 原型
```

输出：

```text
页面结构
HTML 原型
页面字段说明
交互说明
```

---

## 4. Architecture Agent

负责技术设计。

输入：

```text
PRD
原型
现有前端上下文
现有后端上下文
```

输出：

```text
接口设计
数据库设计
权限设计
前端设计
后端设计
```

---

## 5. Planning Agent

负责开发计划。

输入：

```text
PRD
原型
技术设计
现有代码分析
```

输出：

```text
逐模块开发计划
任务优先级
验收标准
测试计划
```

---

## 6. Local Coding Agent Orchestrator

负责调用本地 Codex CLI / Claude Code。

它不直接写代码，而是：

```text
1. 组织上下文
2. 生成任务 prompt
3. 调用本地 CLI
4. 监控执行过程
5. 收集 diff
6. 触发测试
7. 生成验收报告
```

---

## 7. QA Agent

负责测试和验收。

检查内容：

```text
1. PRD 是否覆盖
2. 原型页面是否实现
3. 接口是否存在
4. 字段是否匹配
5. 构建是否成功
6. 测试是否通过
7. 是否存在 TODO / mock / 未实现逻辑
```

---

## 十四、系统执行原则

为了避免 AI 乱改代码，系统必须遵守以下原则：

```text
1. 已有材料优先
   用户提供的需求、原型、设计、代码优先级高于 AI 假设。

2. 不确定内容显式标记
   不能偷偷补充需求，必须记录为系统假设。

3. 一次只处理一个模块
   不允许一次性改完整个系统。

4. 不重构无关代码
   只允许修改当前任务相关文件。

5. 前后端同步
   如果前端需要接口，后端没有，需要同步补后端。

6. 修改后必须验收
   每个模块完成后都要生成验收报告。

7. 所有代码变更可查看
   必须展示 Git Diff。

8. 支持回滚
   用户可以撤销本次 Agent 修改。
```

---

## 十五、MVP 版本设计

第一版不要做太大，建议做成 **多输入到开发计划**。

## MVP 目标

验证用户是否愿意把各种材料交给系统，系统是否能自动整理成清晰开发计划。

## MVP 支持输入

```text
1. 一句话想法
2. 粘贴需求文本
3. 上传需求文档
4. 上传原型截图
5. 选择前端项目目录
```

## MVP 输出

```text
1. 项目完整度分析
2. 结构化 PRD
3. 页面清单
4. HTML 原型
5. frontend-style-context.md
6. 逐模块开发计划
```

## MVP 暂不做

```text
1. 不直接自动改代码
2. 不接复杂权限系统
3. 不支持多人协作
4. 不做在线部署
5. 不做完整测试平台
```

---

## 十六、V1 版本设计

V1 开始接入本地 Coding Agent。

## V1 新增能力

```text
1. Local Bridge
2. Codex CLI 检测
3. Claude Code 检测
4. 项目目录选择
5. 当前任务发送到 CLI
6. 执行日志流式展示
7. Git Diff 展示
8. 测试命令运行
9. 单模块验收报告
```

## V1 目标

实现：

```text
从需求 / 原型 / 开发计划
到本地项目单模块代码修改
```

---

## 十七、V2 版本设计

V2 做完整开发闭环。

## V2 新增能力

```text
1. 前后端联动开发
2. 数据库迁移生成
3. API 联调检查
4. Playwright E2E 测试生成
5. 需求覆盖矩阵
6. 多模块连续执行
7. 回归测试
8. 交付文档生成
```

---

## 十八、推荐最小闭环

最建议你先做这个闭环：

```text
输入：一句话 / 需求文档 / 原型图
        ↓
系统识别输入类型
        ↓
生成项目完整度分析
        ↓
生成结构化 PRD
        ↓
生成 HTML 原型
        ↓
生成开发计划
        ↓
用户选择一个本地项目
        ↓
连接 Codex CLI
        ↓
执行一个模块
        ↓
展示 Diff 和验收报告
```

这个闭环跑通后，产品就成立了。

---

## 十九、产品核心卖点

```text
1. 支持多种需求入口
   不管用户是一句话、文档、原型，还是已有代码，都能开始。

2. 自动判断缺什么
   不是固定流程，而是根据当前材料智能推荐下一步。

3. 需求、原型、代码打通
   不只生成文档，还能进入真实项目执行。

4. 本地优先
   通过 Local Bridge 连接用户本地项目和本地 Coding Agent。

5. 兼容多种 Coding CLI
   不绑定某一个模型或工具，支持 Codex CLI、Claude Code、Gemini CLI 等。

6. 按模块安全开发
   每次只做一个模块，所有修改都可审查、可测试、可回滚。

7. 适合真实项目改造
   不只适合从零生成项目，也适合已有系统按新需求逐步改造。
```

---

## 二十、一句话总结

SpecPilot 是一个多入口 AI 产品到代码工作台。

用户可以从一句话、需求文档、原型图、设计文档或现有代码任意入口开始，系统自动整理需求、补齐缺失信息、生成原型和开发计划，并通过本地 Codex CLI / Claude Code 等工具按模块修改真实项目代码，最终完成测试和验收。

