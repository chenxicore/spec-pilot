import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { MaterialPurpose, MaterialSourceKind, MaterialType, OfficialMaterial, OfficialMaterialCategory, OfficialMaterialFile, PrototypeGenerationResource } from "../project/types";

const releasedAt = "2026-08-31T00:00:00.000Z";
const root = `${resolve("public/official-resources")}/`;

type FileDefinition = Omit<OfficialMaterialFile, "size" | "content">;
type MaterialDefinition = {
  id: string;
  category: OfficialMaterialCategory;
  label: string;
  description: string;
  tags: string[];
  itemCount: number;
  itemLabel: string;
  dimensions?: string;
  basePath: string;
  previewPath: string;
  files: FileDefinition[];
  listed?: boolean;
  type?: MaterialType;
  purpose?: MaterialPurpose;
  sourceKind?: MaterialSourceKind;
};

const templateProfiles: Record<string, NonNullable<OfficialMaterial["templateProfile"]>> = {
  official_template_marketing_home: { category: "website", useCase: "产品发布与线索转化", interactionFocus: ["导航", "转化入口"], mobileSupport: true },
  official_template_saas_dashboard: { category: "data", useCase: "企业运营监控", interactionFocus: ["状态筛选", "指标查看"], mobileSupport: true },
  official_template_emerald_slate_workbench: { category: "saas", useCase: "企业日常工作台", interactionFocus: ["工作项", "数据概览"], mobileSupport: true },
  official_template_crud_workflow: { category: "saas", useCase: "资产和记录管理", interactionFocus: ["列表", "增删改查"], mobileSupport: true },
  official_template_od_github_dashboard: { category: "collaboration", useCase: "研发协作与版本管理", interactionFocus: ["仓库导航", "活动列表"], mobileSupport: true },
  official_template_od_live_dashboard: { category: "data", useCase: "实时服务监控", interactionFocus: ["指标", "时间筛选"], mobileSupport: true },
  official_template_od_pulse_dashboard: { category: "data", useCase: "经营数据分析", interactionFocus: ["图表", "指标切换"], mobileSupport: true },
  official_template_od_trading_dashboard: { category: "data", useCase: "交易与高密度台账", interactionFocus: ["台账", "数据筛选"], mobileSupport: true },
  official_template_od_docs_page: { category: "collaboration", useCase: "产品文档与 API 手册", interactionFocus: ["目录", "内容检索"], mobileSupport: true },
  official_template_od_orbit_notion: { category: "collaboration", useCase: "知识库与团队协作", interactionFocus: ["页面导航", "协作内容"], mobileSupport: true },
  official_template_od_pricing_page: { category: "website", useCase: "订阅套餐展示", interactionFocus: ["套餐对比", "购买入口"], mobileSupport: true },
  official_template_od_editorial_showcase: { category: "website", useCase: "品牌与作品展示", interactionFocus: ["作品浏览", "内容导航"], mobileSupport: true },
  official_template_od_mobile_app: { category: "mobile", useCase: "移动端多页面应用", interactionFocus: ["多 Tab", "移动导航"], mobileSupport: true },
  official_template_od_gamified_app: { category: "mobile", useCase: "闯关与习惯打卡", interactionFocus: ["关卡", "进度反馈"], mobileSupport: true },
  official_template_od_ai_chat_agent: { category: "ai", useCase: "AI 对话与任务助手", interactionFocus: ["会话", "任务状态"], mobileSupport: true },
  official_template_od_ecommerce_flow: { category: "commerce", useCase: "商品选购与结算", interactionFocus: ["商品列表", "购物车"], mobileSupport: true },
  official_template_od_team_settings: { category: "saas", useCase: "团队与权限配置", interactionFocus: ["成员管理", "设置表单"], mobileSupport: true },
  official_template_interactive: { category: "mobile", useCase: "益智答题与互动流程", interactionFocus: ["答题", "结果反馈"], mobileSupport: true }
};

const designFiles: FileDefinition[] = [
  { path: "components.html", label: "界面预览", mimeType: "text/html", role: "preview" },
  { path: "tokens.css", label: "设计变量", mimeType: "text/css", role: "tokens" },
  { path: "DESIGN.md", label: "使用规范", mimeType: "text/markdown", role: "spec" }
];

const controlKitFiles: FileDefinition[] = [
  { path: "components/controls/components.html", label: "控件套件预览", mimeType: "text/html", role: "preview" },
  { path: "components/button/component.html", label: "按钮", mimeType: "text/html", role: "component" },
  { path: "components/text-field/component.html", label: "文本输入", mimeType: "text/html", role: "component" },
  { path: "components/status-badges/component.html", label: "状态反馈", mimeType: "text/html", role: "component" }
];

const dataKitFiles: FileDefinition[] = [
  { path: "components/data-display/components.html", label: "数据套件预览", mimeType: "text/html", role: "preview" },
  { path: "components/metric-card/component.html", label: "指标卡", mimeType: "text/html", role: "component" },
  { path: "components/data-table/component.html", label: "数据表格", mimeType: "text/html", role: "component" }
];

const iconKitFiles: FileDefinition[] = [
  { path: "icons/essential/icons.svg", label: "图标总览", mimeType: "image/svg+xml", role: "preview" },
  { path: "icons/home/icon.svg", label: "首页", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/search/icon.svg", label: "搜索", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/folder/icon.svg", label: "文件夹", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/check-circle/icon.svg", label: "完成", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/settings/icon.svg", label: "设置", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/sparkles/icon.svg", label: "智能生成", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/download/icon.svg", label: "下载", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/history/icon.svg", label: "历史", mimeType: "image/svg+xml", role: "asset" }
];

const puzzleKitFiles: FileDefinition[] = [
  { path: "collections/puzzle-game/preview.svg", label: "套装预览", mimeType: "image/svg+xml", role: "preview" },
  { path: "backgrounds/night-orbit/background.svg", label: "夜幕轨道背景", mimeType: "image/svg+xml", role: "asset" },
  { path: "illustrations/puzzle-board/illustration.svg", label: "拼图关卡插画", mimeType: "image/svg+xml", role: "asset" },
  { path: "illustrations/success-state/illustration.svg", label: "通关反馈插画", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/sparkles/icon.svg", label: "提示图标", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/check-circle/icon.svg", label: "完成图标", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/refresh/icon.svg", label: "重玩图标", mimeType: "image/svg+xml", role: "asset" }
];

const saasKitFiles: FileDefinition[] = [
  { path: "collections/saas-workspace/preview.svg", label: "套装预览", mimeType: "image/svg+xml", role: "preview" },
  { path: "backgrounds/soft-grid/background.svg", label: "工作区浅色背景", mimeType: "image/svg+xml", role: "asset" },
  { path: "illustrations/data-insight/illustration.svg", label: "数据洞察插画", mimeType: "image/svg+xml", role: "asset" },
  { path: "illustrations/empty-workspace/illustration.svg", label: "空工作区插画", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/search/icon.svg", label: "搜索图标", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/folder/icon.svg", label: "项目图标", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/settings/icon.svg", label: "设置图标", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/download/icon.svg", label: "导出图标", mimeType: "image/svg+xml", role: "asset" }
];

const contentKitFiles: FileDefinition[] = [
  { path: "collections/content-site/preview.svg", label: "套装预览", mimeType: "image/svg+xml", role: "preview" },
  { path: "illustrations/abstract-banner/illustration.svg", label: "品牌首屏背景", mimeType: "image/svg+xml", role: "asset" },
  { path: "backgrounds/warm-paper/background.svg", label: "暖纸内容背景", mimeType: "image/svg+xml", role: "asset" },
  { path: "illustrations/editorial-shape/illustration.svg", label: "内容主视觉", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/arrow-right/icon.svg", label: "引导箭头", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/sparkles/icon.svg", label: "亮点图标", mimeType: "image/svg+xml", role: "asset" }
];

const stateKitFiles: FileDefinition[] = [
  { path: "collections/product-states/preview.svg", label: "套装预览", mimeType: "image/svg+xml", role: "preview" },
  { path: "illustrations/empty-workspace/illustration.svg", label: "空状态", mimeType: "image/svg+xml", role: "asset" },
  { path: "illustrations/loading-state/illustration.svg", label: "加载状态", mimeType: "image/svg+xml", role: "asset" },
  { path: "illustrations/success-state/illustration.svg", label: "成功状态", mimeType: "image/svg+xml", role: "asset" },
  { path: "illustrations/warning-state/illustration.svg", label: "异常状态", mimeType: "image/svg+xml", role: "asset" }
];

const backgroundKitFiles: FileDefinition[] = [
  { path: "collections/backgrounds/preview.svg", label: "套装预览", mimeType: "image/svg+xml", role: "preview" },
  { path: "backgrounds/soft-grid/background.svg", label: "柔光网格", mimeType: "image/svg+xml", role: "asset" },
  { path: "backgrounds/night-orbit/background.svg", label: "夜幕轨道", mimeType: "image/svg+xml", role: "asset" },
  { path: "illustrations/abstract-banner/illustration.svg", label: "流光渐变", mimeType: "image/svg+xml", role: "asset" },
  { path: "backgrounds/warm-paper/background.svg", label: "暖纸纹理", mimeType: "image/svg+xml", role: "asset" }
];

const expandedIconKitFiles: FileDefinition[] = [
  { path: "collections/interface-icons/preview.svg", label: "套装预览", mimeType: "image/svg+xml", role: "preview" },
  ...iconKitFiles.slice(1),
  { path: "icons/arrow-right/icon.svg", label: "向右箭头", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/plus/icon.svg", label: "添加", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/close/icon.svg", label: "关闭", mimeType: "image/svg+xml", role: "asset" },
  { path: "icons/refresh/icon.svg", label: "刷新", mimeType: "image/svg+xml", role: "asset" }
];

const puzzleIconDefinitions: MaterialDefinition[] = ([
  ["puzzle-play", "开始", "开始关卡、继续游戏或进入下一局的图标。", ["图标", "益智", "开始"]],
  ["puzzle-pause", "暂停", "暂停当前关卡并保留进度的图标。", ["图标", "益智", "暂停"]],
  ["puzzle-restart", "重玩", "重新开始关卡或清空当前尝试的图标。", ["图标", "益智", "重玩"]],
  ["puzzle-hint", "提示", "显示线索、辅助步骤或可用提示次数的图标。", ["图标", "益智", "提示"]],
  ["puzzle-star", "星星", "关卡评分、奖励和成就的图标。", ["图标", "益智", "评分"]],
  ["puzzle-heart", "生命", "生命次数、机会或状态值的图标。", ["图标", "益智", "生命"]],
  ["puzzle-lock", "锁定", "未解锁关卡、锁定状态或进度门槛的图标。", ["图标", "益智", "锁定"]],
  ["puzzle-check", "正确", "正确答案、完成步骤或通过状态的图标。", ["图标", "益智", "正确"]],
  ["puzzle-close", "错误", "错误答案、关闭反馈或移除选择的图标。", ["图标", "益智", "错误"]],
  ["puzzle-arrow-right", "下一关", "进入下一关或推进游戏流程的图标。", ["图标", "益智", "下一步"]],
  ["puzzle-arrow-left", "上一关", "返回上一关或回到上一步的图标。", ["图标", "益智", "上一步"]],
  ["puzzle-trophy", "奖杯", "通关奖励、排行榜或挑战成就的图标。", ["图标", "益智", "成就"]]
] satisfies Array<[string, string, string, string[]]>).map(([directory, label, description, tags]) => ({
  id: `official_icon_${directory}`,
  category: "icon",
  label,
  description,
  tags,
  itemCount: 1,
  itemLabel: "个文件",
  dimensions: "24 × 24",
  basePath: `icons/${directory}`,
  previewPath: "icon.svg",
  files: [{ path: "icon.svg", label: `${label}图标`, mimeType: "image/svg+xml", role: "asset" as const }],
  listed: false,
  type: "asset" as const,
  purpose: "asset" as const,
  sourceKind: "asset" as const
}));

const definitions: MaterialDefinition[] = [
  { id: "official_asset_pack_puzzle", category: "asset-kit", label: "益智游戏素材包", description: "关卡背景、拼图主视觉、通关反馈、提示、完成和重玩图标。", tags: ["益智游戏", "关卡", "反馈"], itemCount: 6, itemLabel: "项素材", dimensions: "多尺寸", basePath: ".", previewPath: "collections/puzzle-game/preview.svg", files: puzzleKitFiles, listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_pack_saas", category: "asset-kit", label: "SaaS 工作台素材包", description: "工作区背景、数据与空状态插画，以及搜索、项目、设置和导出图标。", tags: ["SaaS", "工作台", "数据"], itemCount: 7, itemLabel: "项素材", dimensions: "多尺寸", basePath: ".", previewPath: "collections/saas-workspace/preview.svg", files: saasKitFiles, listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_pack_content_site", category: "asset-kit", label: "内容网站素材包", description: "品牌首屏背景、暖纸内容背景、编辑式主视觉、引导箭头和亮点图标。", tags: ["内容网站", "品牌", "编辑"], itemCount: 5, itemLabel: "项素材", dimensions: "多尺寸", basePath: ".", previewPath: "collections/content-site/preview.svg", files: contentKitFiles, listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_pack_backgrounds", category: "image", label: "背景与纹理", description: "柔光网格、夜幕轨道、流光渐变和暖纸纹理四张背景。", tags: ["背景", "纹理", "深色", "浅色"], itemCount: 4, itemLabel: "张背景", dimensions: "1200 × 720", basePath: ".", previewPath: "collections/backgrounds/preview.svg", files: backgroundKitFiles, listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_pack_states", category: "illustration", label: "产品状态插画", description: "空状态、加载、成功和异常四张产品反馈插画。", tags: ["状态", "反馈", "插画"], itemCount: 4, itemLabel: "张插画", dimensions: "800 × 600", basePath: ".", previewPath: "collections/product-states/preview.svg", files: stateKitFiles, listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_pack_icons", category: "icon", label: "通用界面图标", description: "导航、搜索、文件、状态、设置、下载和常用操作共十二枚图标。", tags: ["图标", "线性", "界面"], itemCount: 12, itemLabel: "枚图标", dimensions: "24 × 24", basePath: ".", previewPath: "collections/interface-icons/preview.svg", files: expandedIconKitFiles, listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_abstract_banner", category: "image", label: "流光渐变背景", description: "适合作为封面、首屏或内容区底图的柔和渐变图片。", tags: ["图片", "背景", "渐变"], itemCount: 1, itemLabel: "个文件", dimensions: "1200 × 520", basePath: "illustrations/abstract-banner", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "流光渐变背景", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_soft_grid", category: "image", label: "柔光网格背景", description: "带低对比网格和柔和光晕的浅色背景图片。", tags: ["图片", "背景", "浅色"], itemCount: 1, itemLabel: "个文件", dimensions: "1200 × 720", basePath: "backgrounds/soft-grid", previewPath: "background.svg", files: [{ path: "background.svg", label: "柔光网格背景", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_night_orbit", category: "image", label: "夜幕轨道背景", description: "带轨道线与光点的深色背景图片。", tags: ["图片", "背景", "深色"], itemCount: 1, itemLabel: "个文件", dimensions: "1200 × 720", basePath: "backgrounds/night-orbit", previewPath: "background.svg", files: [{ path: "background.svg", label: "夜幕轨道背景", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_warm_paper", category: "image", label: "暖纸纹理背景", description: "适合内容页、阅读页和编辑式界面的暖色纸张背景。", tags: ["图片", "背景", "纹理"], itemCount: 1, itemLabel: "个文件", dimensions: "1200 × 720", basePath: "backgrounds/warm-paper", previewPath: "background.svg", files: [{ path: "background.svg", label: "暖纸纹理背景", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_puzzle_paper", category: "image", label: "棋盘纸张背景", description: "适合棋盘、数字牌和轻量关卡界面的浅色背景。", tags: ["背景", "益智", "浅色"], itemCount: 1, itemLabel: "个文件", dimensions: "1200 × 720", basePath: "backgrounds/puzzle-paper", previewPath: "background.svg", files: [{ path: "background.svg", label: "棋盘纸张背景", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_level_night", category: "image", label: "关卡夜景背景", description: "适合关卡地图、挑战模式和深色游戏界面的背景。", tags: ["背景", "益智", "深色"], itemCount: 1, itemLabel: "个文件", dimensions: "1200 × 720", basePath: "backgrounds/level-night", previewPath: "background.svg", files: [{ path: "background.svg", label: "关卡夜景背景", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_candy_grid", category: "image", label: "糖果棋盘背景", description: "适合轻量关卡、彩色方块和休闲益智玩法的浅色背景。", tags: ["背景", "益智", "休闲"], itemCount: 1, itemLabel: "个文件", dimensions: "1200 × 720", basePath: "backgrounds/candy-grid", previewPath: "background.svg", files: [{ path: "background.svg", label: "糖果棋盘背景", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_maze_blueprint", category: "image", label: "星图迷宫背景", description: "适合迷宫、路径规划和挑战模式的深色背景。", tags: ["背景", "益智", "迷宫"], itemCount: 1, itemLabel: "个文件", dimensions: "1200 × 720", basePath: "backgrounds/maze-blueprint", previewPath: "background.svg", files: [{ path: "background.svg", label: "星图迷宫背景", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_success_state", category: "illustration", label: "完成状态插画", description: "用于任务完成、提交成功和关卡通过等反馈场景。", tags: ["插画", "成功", "反馈"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/success-state", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "完成状态插画", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_puzzle_board", category: "illustration", label: "益智拼图插画", description: "用于益智游戏、挑战入口和关卡选择等场景。", tags: ["插画", "益智", "游戏"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/puzzle-board", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "益智拼图插画", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_empty_state", category: "illustration", label: "空状态插画", description: "用于列表为空、首次使用和暂无内容等状态。", tags: ["图片", "插画", "空状态"], itemCount: 1, itemLabel: "个文件", dimensions: "900 × 560", basePath: "illustrations/empty-workspace", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "空状态插画", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_data_insight", category: "illustration", label: "数据洞察插画", description: "历史状态资源。", tags: ["兼容"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/data-insight", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "数据洞察插画", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_loading_state", category: "illustration", label: "加载状态插画", description: "用于等待处理、同步数据和生成内容等状态。", tags: ["图片", "插画", "加载"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/loading-state", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "加载状态插画", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_warning_state", category: "illustration", label: "异常状态插画", description: "用于异常、警告和需要用户重新操作的状态。", tags: ["图片", "插画", "异常"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/warning-state", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "异常状态插画", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_editorial_shape", category: "illustration", label: "编辑式主视觉", description: "历史状态资源。", tags: ["兼容"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/editorial-shape", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "编辑式主视觉", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_level_map", category: "illustration", label: "关卡地图插画", description: "关卡路径、节点和解锁状态的视觉资源。", tags: ["插画", "益智", "关卡"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/level-map", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "关卡地图插画", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_number_tiles", category: "illustration", label: "数字牌组插画", description: "数字方块、牌面和轻量棋盘的视觉资源。", tags: ["插画", "益智", "数字"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/number-tiles", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "数字牌组插画", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_hint_card", category: "illustration", label: "提示卡片插画", description: "提示入口、线索和辅助操作的视觉资源。", tags: ["插画", "益智", "提示"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/hint-card", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "提示卡片插画", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_mistake_state", category: "illustration", label: "错误反馈插画", description: "错误选择、重新思考和即时反馈的视觉资源。", tags: ["插画", "益智", "反馈"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/mistake-state", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "错误反馈插画", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_score_badge", category: "illustration", label: "挑战徽章插画", description: "通关、评分和成就反馈的视觉资源。", tags: ["插画", "益智", "成就"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", basePath: "illustrations/score-badge", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "挑战徽章插画", mimeType: "image/svg+xml", role: "asset" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_asset_linear_icons", category: "icon", label: "基础线性图标", description: "历史图标资源包。", tags: ["兼容"], itemCount: 8, itemLabel: "枚图标", basePath: ".", previewPath: "icons/essential/icons.svg", files: iconKitFiles, listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_component_controls", category: "ui-kit", label: "表单与操作控件", description: "按钮、文本输入和状态反馈组成的通用操作套件。", tags: ["表单", "按钮", "状态"], itemCount: 3, itemLabel: "类控件", basePath: ".", previewPath: "components/controls/components.html", files: controlKitFiles, listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_component_data_display", category: "ui-kit", label: "数据展示组件", description: "指标卡和数据表格组成的数据界面套件。", tags: ["数据", "指标", "表格"], itemCount: 2, itemLabel: "类组件", basePath: ".", previewPath: "components/data-display/components.html", files: dataKitFiles, listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_marketing_home", category: "page-kit", label: "产品介绍首页", description: "多文件产品首页样板，包含页面入口、样式、交互入口和使用契约。", tags: ["产品介绍", "首页", "转化"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/marketing-home", previewPath: "index.html", files: [{ path: "index.html", label: "首页入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_saas_dashboard", category: "page-kit", label: "SaaS 综合运营与监控大盘", description: "企业级多维监控、指标与数据工作台样板，包含页面入口、响应式侧栏、状态筛选与使用契约。", tags: ["数据", "后台", "SaaS", "监控大盘"], itemCount: 5, itemLabel: "个样板文件", basePath: "templates/saas-dashboard", previewPath: "index.html", files: [{ path: "index.html", label: "工作台入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "shell.css", label: "Shell 样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_okr_operations", category: "page-kit", label: "目标追踪与个人驾驶舱", description: "Open Design 个人与团队驾驶舱样板，包含暗色渐变目标横幅、SLA 进度条矩阵、待办表格与右侧实时脉搏栏。", tags: ["驾驶舱", "OKR", "SaaS"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/okr-operations", previewPath: "index.html", files: [{ path: "index.html", label: "驾驶舱入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_analytics_bi", category: "page-kit", label: "BI 经营与统计大盘", description: "Open Design 数据分析大盘样板，包含多维筛选、SVG 趋势面积图、根因占比分布条与全宽对比表。", tags: ["BI", "统计大盘", "图表"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/analytics-bi", previewPath: "index.html", files: [{ path: "index.html", label: "分析大盘入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_kanban_project", category: "page-kit", label: "敏捷看板与风险矩阵", description: "Open Design 阶段看板样板，包含成员头像组、四栏进度卡片看板与风险台账主表。", tags: ["看板", "风险矩阵", "项目管理"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/kanban-project", previewPath: "index.html", files: [{ path: "index.html", label: "看板入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_triage_workbench", category: "page-kit", label: "智能分派与责任界定台", description: "Open Design 左右分栏工作台样板，包含归因置信度队列、规则命中依据与跨组转派审计流。", tags: ["分派", "工作台", "工单"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/triage-workbench", previewPath: "index.html", files: [{ path: "index.html", label: "分派台入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_admin_console", category: "page-kit", label: "系统配置与权限后台", description: "Open Design 企业管理后台样板，包含连接器健康卡片、RBAC 角色权限矩阵与参数策略表单。", tags: ["系统配置", "RBAC", "后台"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/admin-console", previewPath: "index.html", files: [{ path: "index.html", label: "配置后台入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_auth_portal", category: "page-kit", label: "企业认证与安全门户", description: "Open Design 双栏安全认证门户样板，包含域账号安全策略面板与角色切换/口令修改表单。", tags: ["登录", "认证", "安全"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/auth-portal", previewPath: "index.html", files: [{ path: "index.html", label: "安全门户入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_emerald_slate_workbench", category: "page-kit", label: "翡翠青深岩企业工作台", description: "OKLCH 深岩灰黑侧栏 + 霓虹翡翠绿主色 + 云原生服务网格工作台样板，包含集群健康环图、服务拓扑矩阵、金丝雀权重调配抽屉与部署模拟。", tags: ["工作台", "OKLCH", "翡翠青", "后台"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/emerald-slate-workbench", previewPath: "index.html", files: [{ path: "index.html", label: "工作台入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_crud_workflow", category: "page-kit", label: "企业资产台账 CRUD 业务流", description: "多页面连贯增删改查业务流样板，包含列表检索/状态筛选/抽屉/删除确认（index.html）、详情审计与规格（detail.html）、表单必填验证与入库（create.html）。", tags: ["CRUD", "多页面业务流", "增删改查", "后台", "资产管理"], itemCount: 6, itemLabel: "个样板文件", basePath: "templates/crud-workflow", previewPath: "index.html", files: [{ path: "index.html", label: "台账列表入口", mimeType: "text/html", role: "template" }, { path: "detail.html", label: "实体详情与审计", mimeType: "text/html", role: "template" }, { path: "create.html", label: "登记与创建表单", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面与组件样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "全链路交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "业务流样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_github_dashboard", category: "page-kit", label: "GitHub 研发工程工作台", description: "Open Design GitHub 风格工程工作台样板，采用冷灰蓝 1px 描边、高对比状态徽章与分栏资产列表。", tags: ["GitHub", "研发后台", "Open Design", "版本管理"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-github-dashboard", previewPath: "index.html", files: [{ path: "index.html", label: "研发台入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_live_dashboard", category: "page-kit", label: "Linear 极简实时监控台", description: "Open Design Linear 风格极简亮色实时监控样板，采用浅灰画布、纯白卡片与 Indigo 聚焦点缀。", tags: ["Linear", "实时监控", "Open Design", "极简"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-live-dashboard", previewPath: "index.html", files: [{ path: "index.html", label: "监控台入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_pulse_dashboard", category: "page-kit", label: "Pulse 靛蓝深色侧栏大盘", description: "Open Design Pulse 风格分析大盘样板，采用深色导航栏、Indigo-Violet 渐变强调色与毛玻璃卡片。", tags: ["Pulse", "分析大盘", "Open Design", "深色侧栏"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-pulse-dashboard", previewPath: "index.html", files: [{ path: "index.html", label: "分析大盘入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_trading_dashboard", category: "page-kit", label: "瑞士网格暖白青绿台账", description: "Open Design 瑞士网格风格高密度台账样板，采用暖白纸感背景、翡翠青强调色与等宽数字对齐表格。", tags: ["瑞士网格", "高密度台账", "Open Design", "翡翠青"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-trading-dashboard", previewPath: "index.html", files: [{ path: "index.html", label: "台账入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_docs_page", category: "page-kit", label: "技术文档与知识库手册", description: "Open Design 三栏技术文档样板，包含左侧章节导航树、正文代码高亮与提示框、右侧目录锚点（TOC）。", tags: ["文档", "知识库", "API手册", "Open Design"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-docs-page", previewPath: "index.html", files: [{ path: "index.html", label: "文档入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_orbit_notion", category: "page-kit", label: "Notion 风格协作工作区", description: "Open Design Notion 风格知识协作样板，采用暖白纸感排版、块级文档结构、内联属性表与侧边知识树。", tags: ["Notion", "协作空间", "Wiki", "Open Design"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-orbit-notion", previewPath: "index.html", files: [{ path: "index.html", label: "工作区入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_pricing_page", category: "page-kit", label: "SaaS 定价与套餐对比页", description: "Open Design 商业定价落地页样板，包含计费周期切换、三档梯度订阅卡、权益对比矩阵与 FAQ。", tags: ["定价页", "套餐对比", "转化", "Open Design"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-pricing-page", previewPath: "index.html", files: [{ path: "index.html", label: "定价页入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_editorial_showcase", category: "page-kit", label: "编辑级品牌与作品集展示站", description: "Open Design 杂志级编辑排版样板，采用经典衬线标题、高对比视觉叙事、精选作品画廊与留白网格。", tags: ["品牌官网", "作品集", "摄影画廊", "Open Design"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-editorial-showcase", previewPath: "index.html", files: [{ path: "index.html", label: "展示站入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_mobile_app", category: "page-kit", label: "移动端 App 标准多 Tab 样板", description: "Open Design 移动端应用样板，内置手机视口壳、状态栏、顶部导航、卡片流与底部 TabBar 切换。", tags: ["移动端", "App", "小程序", "Open Design"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-mobile-app", previewPath: "index.html", files: [{ path: "index.html", label: "移动应用入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_gamified_app", category: "page-kit", label: "游戏化闯关与打卡互动应用", description: "Open Design 游戏化互动样板，包含每日连胜激励、经验值进度条、关卡路径节点与成就徽章卡片。", tags: ["游戏化", "闯关打卡", "互动应用", "Open Design"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-gamified-app", previewPath: "index.html", files: [{ path: "index.html", label: "互动应用入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_ai_chat_agent", category: "page-kit", label: "AI 对话与 Agent 智能体工作台", description: "Open Design 现代智能体工作台样板，包含左侧会话历史、模型选择器、思考过程折叠块、代码块流式输出与参数抽屉。", tags: ["AI", "对话", "Agent", "智能体", "LLM", "Open Design"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-ai-chat-agent", previewPath: "index.html", files: [{ path: "index.html", label: "工作台入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "页面交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_ecommerce_flow", category: "page-kit", label: "现代电商选购与结算流", description: "Open Design 现代电商零售样板，包含商品筛选、动态购物车抽屉、满额包邮进度、优惠券抵扣与三步收银结算流。", tags: ["电商", "商城", "购物车", "结算", "交易流", "Open Design"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-ecommerce-flow", previewPath: "index.html", files: [{ path: "index.html", label: "商城首页", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "交互逻辑", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_od_team_settings", category: "page-kit", label: "SaaS 团队中台与组织设置中心", description: "Open Design 企业租户设置样板，包含团队成员列表、RBAC 角色权限分配、邀请弹窗、API 密钥与 Webhook 配置、套餐用量仪表盘及安全审计流水。", tags: ["SaaS", "团队中台", "RBAC", "API密钥", "组织设置", "Open Design"], itemCount: 4, itemLabel: "个样板文件", basePath: "templates/od-team-settings", previewPath: "index.html", files: [{ path: "index.html", label: "设置中心入口", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "页面样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "交互逻辑", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "样板契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_template_interactive", category: "page-kit", label: "益智答题流程", description: "开始、关卡、反馈与结算重玩的多页面可交互益智样板。", tags: ["益智", "答题", "互动"], itemCount: 6, itemLabel: "个样板文件", basePath: "templates/interactive-flow", previewPath: "index.html", files: [{ path: "index.html", label: "开始页", mimeType: "text/html", role: "template" }, { path: "game.html", label: "关卡页", mimeType: "text/html", role: "template" }, { path: "result.html", label: "结算页", mimeType: "text/html", role: "template" }, { path: "styles.css", label: "流程样式", mimeType: "text/css", role: "component" }, { path: "app.js", label: "答题交互", mimeType: "text/javascript", role: "component" }, { path: "STARTER.md", label: "交互契约", mimeType: "text/markdown", role: "spec" }], type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_design_agentic", category: "theme-kit", label: "Agentic 智能工作台", description: "深色命令界面、自动化信号和可追踪任务卡片，适合 AI Agent 与开发工具。", tags: ["AI", "深色", "开发工具"], itemCount: 3, itemLabel: "项规范", basePath: "design-systems/agentic", previewPath: "components.html", files: designFiles },
  { id: "official_design_bento", category: "theme-kit", label: "Bento 模块化主题", description: "模块化卡片网格、清晰层级和柔和留白，适合产品首页与功能总览。", tags: ["Bento", "卡片", "模块化"], itemCount: 3, itemLabel: "项规范", basePath: "design-systems/bento", previewPath: "components.html", files: designFiles },
  { id: "official_design_clean", category: "theme-kit", label: "Clean 极简主题", description: "克制配色、清晰字体和大面积留白，适合专业产品与内容工具。", tags: ["极简", "留白", "专业"], itemCount: 3, itemLabel: "项规范", basePath: "design-systems/clean", previewPath: "components.html", files: designFiles },
  { id: "official_design_clear_dashboard", category: "theme-kit", label: "清晰后台主题", description: "暗色数据界面、模块化指标和强数据层级，适合 SaaS 控制台与管理后台。", tags: ["后台", "SaaS", "数据"], itemCount: 3, itemLabel: "项规范", basePath: "design-systems/dashboard", previewPath: "components.html", files: designFiles },
  { id: "official_design_creative", category: "theme-kit", label: "Creative 创意主题", description: "表现力字体、鲜明图形和大胆构图，适合活动、创意工具与品牌页面。", tags: ["创意", "品牌", "表现力"], itemCount: 3, itemLabel: "项规范", basePath: "design-systems/creative", previewPath: "components.html", files: designFiles },
  { id: "official_design_warm_editorial", category: "theme-kit", label: "Editorial 编辑主题", description: "出版物式排版、内容优先的网格和精细文本层级。", tags: ["编辑", "内容", "排版"], itemCount: 3, itemLabel: "项规范", basePath: "design-systems/editorial", previewPath: "components.html", files: designFiles },

  { id: "official_component_primary_button", category: "ui-kit", label: "主操作按钮", description: "适合提交、创建和确认等页面主操作的 HTML/CSS 按钮。", tags: ["按钮", "主操作", "HTML"], itemCount: 1, itemLabel: "个组件", basePath: "components/button", previewPath: "component.html", files: [{ path: "component.html", label: "主操作按钮", mimeType: "text/html", role: "component" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_component_secondary_button", category: "ui-kit", label: "次操作按钮", description: "适合查看详情、取消和返回等次要操作的 HTML/CSS 按钮。", tags: ["按钮", "次操作", "HTML"], itemCount: 1, itemLabel: "个组件", basePath: "components/button-secondary", previewPath: "component.html", files: [{ path: "component.html", label: "次操作按钮", mimeType: "text/html", role: "component" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_component_icon_button", category: "ui-kit", label: "图标按钮", description: "适合工具栏和紧凑操作区的 HTML/CSS 图标按钮。", tags: ["按钮", "图标操作", "HTML"], itemCount: 1, itemLabel: "个组件", basePath: "components/button-icon", previewPath: "component.html", files: [{ path: "component.html", label: "图标按钮", mimeType: "text/html", role: "component" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_component_choice_button", category: "ui-kit", label: "选项按钮", description: "适合方案选择、答题和单选流程的 HTML/CSS 选项按钮。", tags: ["按钮", "选择", "HTML"], itemCount: 1, itemLabel: "个组件", basePath: "components/button-choice", previewPath: "component.html", files: [{ path: "component.html", label: "选项按钮", mimeType: "text/html", role: "component" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_component_text_field", category: "ui-kit", label: "文本输入框", description: "兼容的 HTML 界面组件。", tags: ["兼容"], itemCount: 1, itemLabel: "个组件", basePath: "components/text-field", previewPath: "component.html", files: [{ path: "component.html", label: "文本输入框", mimeType: "text/html", role: "component" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_component_status_badges", category: "ui-kit", label: "状态标签", description: "兼容的 HTML 界面组件。", tags: ["兼容"], itemCount: 1, itemLabel: "个组件", basePath: "components/status-badges", previewPath: "component.html", files: [{ path: "component.html", label: "状态标签", mimeType: "text/html", role: "component" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_component_metric_card", category: "ui-kit", label: "指标卡片", description: "兼容的 HTML 界面组件。", tags: ["兼容"], itemCount: 1, itemLabel: "个组件", basePath: "components/metric-card", previewPath: "component.html", files: [{ path: "component.html", label: "指标卡片", mimeType: "text/html", role: "component" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_component_data_table", category: "ui-kit", label: "数据表格", description: "兼容的 HTML 界面组件。", tags: ["兼容"], itemCount: 1, itemLabel: "个组件", basePath: "components/data-table", previewPath: "component.html", files: [{ path: "component.html", label: "数据表格", mimeType: "text/html", role: "component" }], listed: false, type: "asset", purpose: "asset", sourceKind: "asset" },
  ...puzzleIconDefinitions,
  { id: "official_icon_home", category: "icon", label: "首页", description: "用于主页、工作台和返回起点的线性图标。", tags: ["图标", "导航", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/home", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "首页图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_search", category: "icon", label: "搜索", description: "用于搜索、查找和筛选入口的线性图标。", tags: ["图标", "搜索", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/search", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "搜索图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_folder", category: "icon", label: "文件夹", description: "用于项目、文件和资源目录的线性图标。", tags: ["图标", "文件", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/folder", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "文件夹图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_check_circle", category: "icon", label: "完成", description: "用于成功、完成和通过状态的线性图标。", tags: ["图标", "状态", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/check-circle", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "完成图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_settings", category: "icon", label: "设置", description: "用于配置、偏好和管理入口的线性图标。", tags: ["图标", "设置", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/settings", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "设置图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_sparkles", category: "icon", label: "智能生成", description: "用于 AI、自动生成和增强操作的线性图标。", tags: ["图标", "AI", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/sparkles", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "智能生成图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_download", category: "icon", label: "下载", description: "用于下载、导出和保存文件的线性图标。", tags: ["图标", "下载", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/download", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "下载图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_history", category: "icon", label: "历史记录", description: "用于版本、记录和最近活动的线性图标。", tags: ["图标", "历史", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/history", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "历史记录图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_arrow_right", category: "icon", label: "向右箭头", description: "用于进入详情、下一步和向前导航的线性图标。", tags: ["图标", "导航", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/arrow-right", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "向右箭头图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_plus", category: "icon", label: "添加", description: "用于新建、添加和展开操作的线性图标。", tags: ["图标", "添加", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/plus", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "添加图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_close", category: "icon", label: "关闭", description: "用于关闭、取消和移除操作的线性图标。", tags: ["图标", "关闭", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/close", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "关闭图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" },
  { id: "official_icon_refresh", category: "icon", label: "刷新", description: "用于刷新、重试和重新加载操作的线性图标。", tags: ["图标", "刷新", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", basePath: "icons/refresh", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "刷新图标", mimeType: "image/svg+xml", role: "asset" }], listed: true, type: "asset", purpose: "asset", sourceKind: "asset" }
];

const materialCache = new Map<string, { signature: string; trackedPaths: string[]; material: OfficialMaterial }>();
let catalogSnapshot: {
  checkedAt: number;
  officialList: OfficialMaterial[];
  prototypeList: OfficialMaterial[];
} | null = null;

function computeMaterialSignature(basePath: string, relativePaths: string[]): string {
  const baseDir = resolve(root, basePath);
  const parts: string[] = [];
  try {
    const dirStat = statSync(baseDir);
    parts.push(`dir:${dirStat.mtimeMs}`);
  } catch {
    parts.push("dir:missing");
  }
  for (const relPath of relativePaths) {
    const fullPath = resolve(baseDir, relPath);
    try {
      const st = statSync(fullPath);
      parts.push(`${relPath}:${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push(`${relPath}:missing`);
    }
  }
  return parts.join("|");
}

function loadFile(basePath: string, definition: FileDefinition): OfficialMaterialFile {
  const path = `${root}${basePath}/${definition.path}`;
  return { ...definition, size: statSync(path).size, content: readFileSync(path, "utf8") };
}

function loadMaterial(definition: MaterialDefinition): OfficialMaterial {
  const cached = materialCache.get(definition.id);
  if (cached) {
    const currentSignature = computeMaterialSignature(definition.basePath, cached.trackedPaths);
    if (currentSignature === cached.signature) {
      return cached.material;
    }
  }
  const fileDefinitions = [...definition.files];
  if (definition.category === "page-kit") {
    const knownPaths = new Set(fileDefinitions.map((file) => file.path));
    for (const htmlFile of fileDefinitions.filter((file) => file.mimeType === "text/html")) {
      const htmlPath = resolve(root, definition.basePath, htmlFile.path);
      const html = readFileSync(htmlPath, "utf8");
      const resourceTags = html.match(/<(?:link|script)\b[^>]*>/gi) || [];
      for (const tag of resourceTags) {
        const isScript = /^<script\b/i.test(tag);
        const relation = tag.match(/\brel=["']([^"']+)["']/i)?.[1].toLowerCase();
        if (!isScript && relation !== "stylesheet") continue;
        const reference = tag.match(new RegExp(`\\b${isScript ? "src" : "href"}=["']([^"']+)["']`, "i"))?.[1];
        if (!reference || /^(?:[a-z]+:|\/|#)/i.test(reference)) continue;
        const resourcePath = join(dirname(htmlFile.path), reference.split(/[?#]/, 1)[0]);
        const baseDirectory = resolve(root, definition.basePath);
        const absolutePath = resolve(baseDirectory, resourcePath);
        const relativePath = relative(baseDirectory, absolutePath);
        if (relativePath.startsWith("..") || !existsSync(absolutePath) || knownPaths.has(relativePath)) continue;
        const extension = relativePath.split(".").pop()?.toLowerCase();
        const mimeType = extension === "css" ? "text/css" : extension === "js" || extension === "mjs" ? "text/javascript" : extension === "html" || extension === "htm" ? "text/html" : undefined;
        if (!mimeType) continue;
        fileDefinitions.push({ path: relativePath, label: basename(relativePath), mimeType, role: mimeType === "text/html" ? "template" : "component" });
        knownPaths.add(relativePath);
      }
    }
  }
  const files = fileDefinitions.map((file) => loadFile(definition.basePath, file));
  const preview = files.find((file) => file.path === definition.previewPath) || files[0];
  const thumbnailFile = definition.category === "page-kit" ? resolve(root, definition.basePath, "thumbnail.png") : "";
  const material: OfficialMaterial = {
    id: definition.id,
    category: definition.category,
    release: "2026.08",
    type: definition.type || "prototype",
    purpose: definition.purpose || "reference",
    sourceKind: definition.sourceKind || "prototype",
    label: definition.label,
    name: basename(preview.path),
    mimeType: preview.mimeType,
    description: definition.description,
    tags: definition.tags,
    itemCount: definition.category === "page-kit" ? files.length : definition.itemCount,
    itemLabel: definition.itemLabel,
    dimensions: definition.dimensions,
    previewPath: definition.previewPath,
    ...(templateProfiles[definition.id] ? { templateProfile: templateProfiles[definition.id] } : {}),
    ...(thumbnailFile && existsSync(thumbnailFile) ? { thumbnailPath: relative(root, thumbnailFile) } : {}),
    files,
    content: preview.content,
    size: files.reduce((total, file) => total + file.size, 0),
    version: 1,
    createdAt: releasedAt,
    updatedAt: releasedAt
  };
  const trackedPaths = files.map((file) => file.path);
  materialCache.set(definition.id, {
    signature: computeMaterialSignature(definition.basePath, trackedPaths),
    trackedPaths,
    material
  });
  return material;
}

function getCatalogSnapshot() {
  const now = Date.now();
  if (catalogSnapshot && now - catalogSnapshot.checkedAt < 50) {
    return catalogSnapshot;
  }
  const loaded = definitions.map(loadMaterial);
  const officialList = loaded.filter((material, index) => definitions[index].listed === true || (definitions[index].listed !== false && ["page-kit", "theme-kit"].includes(material.category)));
  const prototypeList = loaded.filter((material) => ["page-kit", "theme-kit", "asset-kit"].includes(material.category));
  catalogSnapshot = { checkedAt: now, officialList, prototypeList };
  return catalogSnapshot;
}

export function getOfficialMaterials(): OfficialMaterial[] {
  return getCatalogSnapshot().officialList;
}

export const officialMaterials: OfficialMaterial[] = new Proxy([] as OfficialMaterial[], {
  get(_target, prop, receiver) {
    const list = getCatalogSnapshot().officialList;
    const value = Reflect.get(list, prop, receiver);
    return typeof value === "function" ? value.bind(list) : value;
  }
});

export const prototypeResourceMaterials: OfficialMaterial[] = new Proxy([] as OfficialMaterial[], {
  get(_target, prop, receiver) {
    const list = getCatalogSnapshot().prototypeList;
    const value = Reflect.get(list, prop, receiver);
    return typeof value === "function" ? value.bind(list) : value;
  }
});

export function getOfficialMaterial(materialId: string) {
  const definition = definitions.find((item) => item.id === materialId);
  if (!definition) return undefined;
  return loadMaterial(definition);
}

export function getOfficialMaterialFile(materialId: string, filePath: string) {
  return getOfficialMaterial(materialId)?.files.find((file) => file.path === filePath);
}

export function defaultOfficialDesignSystemIdForKind(kind?: string): string {
  switch (kind) {
    case "website":
      return "official_design_warm_editorial";
    case "game":
      return "official_design_creative";
    case "mobile-app":
    case "mobile":
      return "official_design_bento";
    case "saas":
    case "web-app":
    case "existing-project":
    case "existing":
    default:
      return "official_design_clean";
  }
}

export function defaultOfficialDesignSystem(kind?: string): OfficialMaterial | undefined {
  return getOfficialMaterial(defaultOfficialDesignSystemIdForKind(kind));
}

export function defaultOfficialDesignSystemResource(kind?: string): PrototypeGenerationResource | undefined {
  const item = defaultOfficialDesignSystem(kind);
  if (!item) return undefined;
  return {
    id: item.id,
    source: "official",
    kind: "design-system",
    label: item.label,
    description: item.description,
    version: item.release,
    files: structuredClone(item.files)
  };
}

export function defaultOfficialStarterIdForKind(kind?: string): string {
  switch (kind) {
    case "website":
      return "official_template_marketing_home";
    case "game":
      return "official_template_interactive";
    case "mobile-app":
    case "mobile":
      return "official_template_od_mobile_app";
    case "tool":
    case "web-app":
      return "official_template_od_docs_page";
    case "saas":
    case "existing-project":
    case "existing":
    default:
      return "official_template_emerald_slate_workbench";
  }
}

export function defaultOfficialStarter(kind?: string): OfficialMaterial | undefined {
  return getOfficialMaterial(defaultOfficialStarterIdForKind(kind));
}

export function defaultOfficialStarterResource(kind?: string): PrototypeGenerationResource | undefined {
  const item = defaultOfficialStarter(kind);
  if (!item) return undefined;
  return {
    id: item.id,
    source: "official",
    kind: "starter",
    label: item.label,
    description: item.description,
    version: item.release,
    files: structuredClone(item.files)
  };
}

