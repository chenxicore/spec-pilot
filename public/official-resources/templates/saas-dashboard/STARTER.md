# SaaS 综合运营与监控大盘样板 (Midnight Telemetry Console)

本样板面向企业级全链路可观测性、SRE 运维监控与多维指标大盘场景，采用午夜深蓝黑沉浸式遥测控制台布局（`#080c16` 主背景 + `#38bdf8` 电光青 / `#818cf8` 霓虹紫高亮）。

## 核心布局与 DOM 契约

1. **主导航与顶栏 (`.app` / `.side` / `.topbar`)**
   - 左侧导航容器：`<nav class="nav">`，支持注入多级路由与 `.nav-item.active` 高亮；
   - 顶部工具栏：包含面包屑 `.crumbs`、实时检索框 `#globalSearch`、严重度下拉 `#severityFilter`、视图切换器 `#viewToggle`（支持 `[data-view="table"]` 与 `[data-view="kanban"]`）及导出按钮 `#exportCsv`。
2. **多维遥测指标与趋势区 (`.metrics-grid` / `.telemetry-grid`)**
   - 4 栏核心 SLI/SLO 指标卡（含 SVG 迷你趋势折线）；
   - 双轴吞吐量与错误率趋势 SVG 图表 + 实时告警事件流 `#eventStream`。
3. **事件响应台账与详情抽屉 (`#tableView` / `#kanbanView` / `#drawer`)**
   - 列表视图 `#issueRows` 与看板视图 `#kanbanView` 共享同一套数据源；
   - 点击任意行打开右侧详情抽屉 `#drawer`，支持追加诊断备注 `#noteInput` 并通过 `#saveNote` 保存且触发 `#toast` 状态反馈。

生成新原型时，应在不引入外网依赖的前提下保留上述关键选择器与真实交互状态变化。
