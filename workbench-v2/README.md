# SpecPilot 工作台 · React + Ant Design

此目录是 SpecPilot 工作台的前端源码。首页、项目库、需求理解、原型与交付物、执行、评审、资源库和设置都走原有服务接口。

工作台使用 Ant Design 6 的 `Layout`、`Sider`、`Flex`、栅格和 `Card` 组织页面。导航和视图切换使用 `Menu`、`Tabs`、`Dropdown`、`Segmented` 和 `Steps`。项目、任务列表使用 `Listy`，任务审阅按需使用 `Collapse` 展示差异。表单、确认框、弹层、状态、空态和加载状态使用对应的 Ant Design 组件，素材导入使用 `Upload.Dragger`。

主题集中在 `src/main.tsx`。`src/app/antd-controls.tsx` 为原有表单和文件处理逻辑适配组件库的接口。`src/app/workbench.css` 和各业务样式表负责现有视觉细节、响应式布局、原型画布、代码差异和对话排版。

在仓库根运行 `corepack pnpm run dev`，然后打开 [本地工作台](http://127.0.0.1:5192/)。

运行 `corepack pnpm --filter @specpilot/workbench-v2 build` 构建到仓库根目录的 `dist/`，运行 `corepack pnpm --filter @specpilot/workbench-v2 test` 执行前端回归。
