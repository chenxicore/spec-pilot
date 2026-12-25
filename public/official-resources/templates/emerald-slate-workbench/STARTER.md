# 翡翠青深岩企业工作台样板 (OKLCH Emerald-Slate Workbench)

本样板采用 OKLCH 色彩空间的深岩灰黑侧栏（`#0b0f17`）+ 翠玉白工作区（`#f2f7f5`）+ 霓虹翡翠绿主色（`#10b981`），面向云原生服务网格、集群容量治理、微服务拓扑与金丝雀发布配置中心。

## 核心布局与 DOM 契约

1. **深岩侧栏与顶栏 (`.app-shell` / `.sidebar` / `.top-bar`)**
   - 左侧导航容器：`<nav class="sidebar-nav">`，使用 `.nav-link` 与 `.nav-link.active` 标识当前模块；
   - 顶部控制栏：包含集群环境选择器 `#clusterSelect`、服务检索框 `#serviceSearch` 与发布按钮 `#btnDeployRelease`。
2. **集群健康度与流量分配横幅 (`.mesh-overview-grid`)**
   - 左侧 SVG 环形健康度仪表盘（展示健康实例占比与活跃节点数）；
   - 右侧多环境金丝雀流量进度条矩阵与网关吞吐指标。
3. **微服务治理矩阵与金丝雀调配抽屉 (`#serviceTableBody` / `#configDrawer`)**
   - 状态过滤标签组 `#statusFilter`（支持 `all` / `healthy` / `canary` / `degraded` 实时筛选）；
   - 点击表格行或「调配」按钮打开右侧抽屉 `#configDrawer`，可通过滑块 `#replicaRange` 与 `#canaryRange` 实时调整副本数和金丝雀权重，点击 `#btnSaveConfig` 保存并触发 `#toast` 反馈。
