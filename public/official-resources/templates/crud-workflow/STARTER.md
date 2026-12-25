# 企业级多页面增删改查业务流样板 (CRUD Workflow)

本样板为企业级 SaaS 与后台工具最核心的 3 页面连贯业务链路，采用纯净白亮色体系（`#ffffff` 顶栏 + `#f8fafc` 画布 + `#2563eb` 皇家蓝主色）与顶部水平导航架构（`.top-nav` / `.nav-links`）：

1. **列表检索与批量台账 (`index.html`)**
   - 包含复合搜索框 `#searchInput`、分类下拉 `#categoryFilter`、状态筛选 `#statusFilter`、数据表 `#assetTableBody`、全选复选框 `#selectAll`、删除确认弹窗 `#deleteModal`、右侧快速预览抽屉 `#quickDrawer` 及导出按钮 `#btnExportAll`；
2. **实体详情与审计轨迹 (`detail.html`)**
   - 包含资产规格卡片、维保进度、Tab 选项卡切换（基本属性 / 操作审计流水 / 关联拓扑）及状态流转操作；
3. **分步登记与创建表单 (`create.html`)**
   - 包含网格化必填项校验、部门与分类下拉、草稿暂存与入库提交反馈跳转。

所有页面均无外网依赖，并通过 `localStorage` 保持跨页面新增、编辑、删除与详情查看的数据一致性与 `#toast` 状态反馈。
