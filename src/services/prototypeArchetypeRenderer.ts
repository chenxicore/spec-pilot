import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Project, PrototypeGenerationContext } from "../domain/project/types.js";
import { prototypeRouteToHref, sanitizePrototypeRouteToPath } from "./prototypeQuality.js";

const SAAS_ARCHETYPE_STARTER_IDS = new Set([
  "official_template_saas_dashboard",
  "official_template_okr_operations",
  "official_template_analytics_bi",
  "official_template_kanban_project",
  "official_template_triage_workbench",
  "official_template_admin_console",
  "official_template_auth_portal",
  "official_template_emerald_slate_workbench",
  "official_template_crud_workflow",
  "official_template_od_github_dashboard",
  "official_template_od_live_dashboard",
  "official_template_od_pulse_dashboard",
  "official_template_od_trading_dashboard",
  "official_template_od_team_settings",
  "official_template_od_ai_chat_agent",
]);

export function isSaaSArchetypeStarter(starter?: PrototypeGenerationContext["starter"]): boolean {
  if (!starter || (starter.source && starter.source !== "official")) return false;
  return SAAS_ARCHETYPE_STARTER_IDS.has(starter.id);
}

export function resolveSaaSPageArchetypeTemplate(page: { id?: string; title?: string; purpose?: string; route?: string }, index = 0): string {
  const route = (page.route || "").replace(/^\//, "").toLowerCase();
  if (route === "index.html" || (!route && index === 0)) return "saas-dashboard";
  const matchHint = (hint: string): string | undefined => {
    if (/(?:\bauth\b|\blogin\b|\bsecurity\b|\bpassword\b|\baccount\b|\bsso\b|登录|改密|认证|安全|账户)/.test(hint)) return "auth-portal";
    if (/(?:\badmin\b|\bsystem\b|\bconfig\b|\bsetting\b|\brole\b|\brbac\b|\bconnector\b|系统|配置|连接器|权限|字典)/.test(hint)) return "admin-console";
    if (/(?:\bresponsibility\b|\btriage\b|\bassign\b|\bduty\b|\bclaim\b|责任|认领|分派|流转|界定)/.test(hint)) return "triage-workbench";
    if (/(?:\banalytics\b|\bbi\b|\bstat\b|\bstats\b|\bchart\b|\btrend\b|统计|分析|大盘|报表)/.test(hint)) return "analytics-bi";
    if (/(?:\bdashboard\b|\bokr\b|\bcockpit\b|\bpersonal\b|驾驶舱|个人|待办)/.test(hint)) return "okr-operations";
    if (/(?:\bpoc\b|\brisk\b|\bkanban\b|\bboard\b|\bmatrix\b|\bsprint\b|风险|看板|矩阵|专项)/.test(hint)) return "kanban-project";
    return undefined;
  };
  const primaryHint = `${route} ${page.id || ""} ${page.title || ""}`.toLowerCase();
  return matchHint(primaryHint) || matchHint(`${primaryHint} ${(page.purpose || "").toLowerCase()}`) || "okr-operations";
}

export function resolveSaaSStarterSeed(context?: PrototypeGenerationContext) {
  const files = context?.starter?.files || [];
  const html = files.find((file) => file.path === "index.html" && /html/i.test(file.mimeType || ""))?.content;
  const stylesheet = files.find((file) => ["styles.css", "shell.css"].includes(file.path) && /css/i.test(file.mimeType || ""));
  const script = files.find((file) => file.path === "app.js" && /javascript|ecmascript/i.test(file.mimeType || ""));
  return {
    sourceId: context?.starter?.id,
    sourceLabel: context?.starter?.label,
    html,
    stylesheet: stylesheet?.content,
    stylesheetPath: stylesheet?.path,
    script: script?.content,
    scriptPath: script?.path
  };
}

export interface NavPageLike {
  id: string;
  title: string;
  purpose?: string;
  route: string;
  section?: string;
  parent?: string;
  isNavHidden?: boolean;
}

export function declaredPrototypeLoginRoute(pages: Pick<NavPageLike, "id" | "title" | "route">[]) {
  const page = pages.find((item) => /^(?:login|signin|auth-login)$/.test(item.id)
    || /(?:^|\/)(?:login|signin|sign-in|auth-login)\.html$/.test(sanitizePrototypeRouteToPath(item.route))
    || /^(?:登录|用户登录|账号登录|系统登录)$/.test(item.title.trim()));
  return page ? prototypeRouteToHref(page.route) : undefined;
}

export function buildHierarchicalNavigationHtml(
  allPages: NavPageLike[],
  currentPage: NavPageLike,
  projectName?: string
): string {
  const rawCurrentRoute = prototypeRouteToHref(currentPage.route);

  // 1. Normalize routes and map indices
  const normalizedPages = allPages.map((item, idx) => ({
    ...item,
    cleanRoute: prototypeRouteToHref(item.route),
    originalIndex: idx
  }));

  const isStandaloneAuthEntry = (p: typeof normalizedPages[0]): boolean => {
    if (p.isNavHidden) return true;
    if (p.id === "login" || p.id === "logout" || p.id === "signin" || p.id === "register" || p.id === "auth-login") return true;
    if (p.cleanRoute === "login.html" || p.cleanRoute === "logout.html" || p.cleanRoute === "signin.html" || p.cleanRoute === "register.html" || p.cleanRoute === "auth-login.html") return true;
    if (/^(?:登录|退出登录|登出|注销|用户登录|账号登录|系统登录|注册|密码找回|邮箱密码登录)$/.test(p.title.trim())) return true;
    return false;
  };

  const hasDedicatedWorkspacePage = normalizedPages.some(
    (p) => p.id !== "index" && !isStandaloneAuthEntry(p) && !p.parent && (p.id === "workspace" || p.id === "home" || p.title === "主工作台")
  );

  const isHiddenFromNav = (p: typeof normalizedPages[0]): boolean => {
    if (isStandaloneAuthEntry(p)) return true;
    if (hasDedicatedWorkspacePage && p.id === "index" && p.cleanRoute === "index.html" && p.title === "工作总览") return true;
    return false;
  };

  const visiblePages = normalizedPages.filter((p) => !isHiddenFromNav(p));

  // 2. Identify parents and children
  const parentMap = new Map<string, typeof normalizedPages[0]>();
  for (const p of visiblePages) {
    parentMap.set(p.id, p);
    parentMap.set(p.cleanRoute, p);
    parentMap.set(p.cleanRoute.replace(/\.html$/i, ""), p);
  }

  const findParent = (page: typeof normalizedPages[0]): typeof normalizedPages[0] | undefined => {
    if (page.parent) {
      const direct = parentMap.get(page.parent)
        || parentMap.get(sanitizePrototypeRouteToPath(page.parent))
        || parentMap.get(page.parent.replace(/^\//, ""));
      if (direct && direct.id !== page.id) return direct;
    }

    const route = page.cleanRoute;
    const routeBase = route.replace(/\.html$/i, "");

    // Route-prefix hierarchy (e.g. workspace-personal.html -> workspace.html, operations-audit-platform.html -> operations-audit.html)
    const prefixCandidates = visiblePages
      .filter((p) => p.id !== page.id && !p.parent)
      .filter((p) => {
        const candidateBase = p.cleanRoute.replace(/\.html$/i, "");
        return candidateBase.length > 0 && routeBase.startsWith(`${candidateBase}-`);
      })
      .sort((a, b) => b.cleanRoute.length - a.cleanRoute.length);
    if (prefixCandidates.length > 0) {
      return prefixCandidates[0];
    }

    if (/(?:-new|-create|-add|-detail|-.*?Id|\/:id)\.html$/i.test(route) || /\/(?:new|create|add|:.*)$/i.test(page.route)) {
      const baseRoutePrefix = route.replace(/(?:-(?:new|create|add|detail|[a-zA-Z]+Id))\.html$/i, "");
      const candidate = visiblePages.find((p) => p.cleanRoute === `${baseRoutePrefix}.html` || p.id === baseRoutePrefix);
      if (candidate && candidate.id !== page.id) return candidate;
    }
    if (page.id.includes("publish") || page.id.includes("create") || page.id.includes("new")) {
      const parentCandidate = visiblePages.find((p) => p.id === "versions" || p.id === "version-list");
      if (parentCandidate && parentCandidate.id !== page.id) return parentCandidate;
    }
    if (page.id === "version-detail" || page.id.includes("detail")) {
      if (page.id.includes("version")) {
        const parentCandidate = visiblePages.find((p) => p.id === "versions" || p.id === "version-list");
        if (parentCandidate && parentCandidate.id !== page.id) return parentCandidate;
      }
      if (page.id.includes("device")) {
        const parentCandidate = visiblePages.find((p) => p.id === "devices" || p.id === "device-list");
        if (parentCandidate && parentCandidate.id !== page.id) return parentCandidate;
      }
      if (page.id.includes("catalog")) {
        const parentCandidate = visiblePages.find((p) => p.id === "catalog" || p.id === "catalog-list");
        if (parentCandidate && parentCandidate.id !== page.id) return parentCandidate;
      }
      if (page.id.includes("sync")) {
        const parentCandidate = visiblePages.find((p) => p.id === "hw-sync");
        if (parentCandidate && parentCandidate.id !== page.id) return parentCandidate;
      }
    }
    if (page.id === "operation-logs" || page.id === "download-logs") {
      const parentCandidate = visiblePages.find((p) => p.id === "audit-logs" || p.id === "audit");
      if (parentCandidate && parentCandidate.id !== page.id) return parentCandidate;
    }
    if (page.id === "personal-dashboard" || page.id === "analytics-dashboard") {
      const parentCandidate = visiblePages.find((p) => p.id === "workspace" || p.cleanRoute === "workspace.html" || p.cleanRoute === "dashboard.html");
      if (parentCandidate && parentCandidate.id !== page.id) return parentCandidate;
    }
    if (page.id === "account-security" || page.cleanRoute === "security-account.html") {
      const parentCandidate = visiblePages.find((p) => p.id === "users" || p.cleanRoute === "security-users.html");
      if (parentCandidate && parentCandidate.id !== page.id) return parentCandidate;
    }
    return undefined;
  };

  const rawParentById = new Map<string, typeof normalizedPages[0]>();
  for (const page of visiblePages) {
    const p = findParent(page);
    if (p && p.id !== page.id) {
      rawParentById.set(page.id, p);
    }
  }

  // Flatten deeper chains to top-level ancestor so 2-level sidebar never loses grandchildren
  const resolveRootParent = (page: typeof normalizedPages[0]): typeof normalizedPages[0] | undefined => {
    let curr = rawParentById.get(page.id);
    const seen = new Set<string>([page.id]);
    while (curr && rawParentById.has(curr.id)) {
      const next = rawParentById.get(curr.id)!;
      if (seen.has(next.id)) break;
      seen.add(curr.id);
      curr = next;
    }
    return curr;
  };

  const childrenByParentId = new Map<string, Array<typeof normalizedPages[0]>>();
  const topLevelPages: Array<typeof normalizedPages[0]> = [];

  for (const page of visiblePages) {
    const parent = resolveRootParent(page);
    if (parent) {
      const list = childrenByParentId.get(parent.id) || [];
      list.push(page);
      childrenByParentId.set(parent.id, list);
    } else {
      topLevelPages.push(page);
    }
  }

  // If currentRoute is index.html and index.html is aliased to the primary workspace page, highlight the first top-level workspace item
  const currentRoute = (rawCurrentRoute === "index.html" && !visiblePages.some((p) => p.cleanRoute === "index.html") && topLevelPages.length > 0)
    ? topLevelPages[0].cleanRoute
    : rawCurrentRoute;

  // 3. Section classification
  const getSectionName = (page: typeof normalizedPages[0]): string => {
    if (page.section) return page.section;
    const hint = `${page.id} ${page.cleanRoute} ${page.title} ${page.purpose || ""}`.toLowerCase();
    if (/(?:login|auth|安全|认证|会话|密码)/.test(hint)) return "安全与认证";
    if (/(?:index|dashboard|analytics|overview|workspace|大盘|概览|工作台|监控|报表)/.test(hint)) return "工作台与监控";
    if (/(?:version|catalog|rule|release|patch|版本|目录|发布|规则|补丁)/.test(hint)) return "版本发布中心";
    if (/(?:device|hw|sync|asset|设备|资产|硬件|同步)/.test(hint)) return "设备资产与同步";
    if (/(?:admin|system|audit|role|user|权限|系统|审计|配置)/.test(hint)) return "系统运维与审计";
    return "业务功能矩阵";
  };

  const sections = new Map<string, Array<typeof normalizedPages[0]>>();
  for (const page of topLevelPages) {
    const section = getSectionName(page);
    const list = sections.get(section) || [];
    list.push(page);
    sections.set(section, list);
  }

  const getNavIconHtml = (p: typeof normalizedPages[0]): string => {
    const hint = `${p.id} ${p.cleanRoute} ${p.title} ${p.purpose || ""}`.toLowerCase();
    if (/(?:login|auth|安全|认证|密码|账户)/.test(hint)) {
      return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
    }
    if (/(?:analytics|stat|大盘|统计|报表)/.test(hint)) {
      return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`;
    }
    if (/(?:personal|user|member|个人|团队)/.test(hint)) {
      return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>`;
    }
    if (/(?:version|catalog|release|patch|版本|目录|发布)/.test(hint)) {
      return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`;
    }
    if (/(?:device|asset|设备|资产)/.test(hint)) {
      return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>`;
    }
    if (/(?:sync|channel|hw|硬件|同步|通道)/.test(hint)) {
      return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`;
    }
    if (/(?:audit|log|history|审计|日志|记录)/.test(hint)) {
      return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`;
    }
    if (/(?:admin|system|config|运维|系统|配置|权限)/.test(hint)) {
      return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
    }
    return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>`;
  };

  const getParentSubLabel = (title: string): string => {
    const clean = title.replace(/(?:管理|中心)$/, "");
    if (/(?:工作台|总览|概览|首页|驾驶舱)/.test(title)) return title.includes("总览") || title.includes("概览") ? title : "工作台总览";
    if (/(?:同步|配置|设置|权限|安全)/.test(title)) return `${clean}概览`;
    if (/(?:日志|审计|记录)/.test(title)) return `${clean}总览`;
    if (title.endsWith("列表")) return title;
    return `${clean}列表`;
  };

  // 4. Render HTML lines
  const lines: string[] = [];
  const renderSections = sections.size > 1 || visiblePages.length > 5;

  for (const [sectionName, pages] of sections.entries()) {
    if (renderSections) {
      lines.push(`        <div class="side-section">${sectionName}</div>`);
    }

    for (const item of pages) {
      const children = childrenByParentId.get(item.id) || [];
      const isParentActive = item.cleanRoute === currentRoute || (!currentRoute && item.originalIndex === 0);
      const isChildActive = children.some((c) => c.cleanRoute === currentRoute);
      const isExpanded = isParentActive || isChildActive;
      const iconSvg = getNavIconHtml(item);

      if (children.length > 0) {
        const parentActiveClass = isParentActive ? " active" : isChildActive ? " parent-active" : "";
        lines.push(`        <div class="nav-group${isExpanded ? " expanded" : ""}">`);
        lines.push(`          <a href="${item.cleanRoute}" class="nav-item has-sub${parentActiveClass}" data-page="${item.id}">`);
        lines.push(`            ${iconSvg}`);
        lines.push(`            <span class="nav-dot"></span>`);
        lines.push(`            <span>${item.title}</span>`);
        lines.push(`            <span class="nav-arrow">▾</span>`);
        lines.push(`          </a>`);
        lines.push(`          <div class="nav-sub">`);

        const parentSubLabel = getParentSubLabel(item.title);
        lines.push(`            <a href="${item.cleanRoute}" class="nav-item nav-sub-item${isParentActive ? " active" : ""}" data-page="${item.id}-list">`);
        lines.push(`              <span class="sub-dot"></span>`);
        lines.push(`              <span>${parentSubLabel}</span>`);
        lines.push(`            </a>`);

        for (const child of children) {
          const childActive = child.cleanRoute === currentRoute;
          lines.push(`            <a href="${child.cleanRoute}" class="nav-item nav-sub-item${childActive ? " active" : ""}" data-page="${child.id}">`);
          lines.push(`              <span class="sub-dot"></span>`);
          lines.push(`              <span>${child.title}</span>`);
          lines.push(`            </a>`);
        }

        lines.push(`          </div>`);
        lines.push(`        </div>`);
      } else {
        const activeClass = isParentActive ? " active" : "";
        lines.push(`        <a href="${item.cleanRoute}" class="nav-item${activeClass}" data-page="${item.id}">`);
        lines.push(`          ${iconSvg}`);
        lines.push(`          <span class="nav-dot"></span>`);
        lines.push(`          <span>${item.title}</span>`);
        lines.push(`        </a>`);
      }
    }
  }

  return lines.join("\n");
}

export function adaptArchetypeContentToProject(
  content: string,
  projectName: string,
  projectSummary: string,
  page: NavPageLike,
  allPages: NavPageLike[]
): string {
  if (projectName.includes("网上问题")) return content;
  const pageDesc = page.purpose || projectSummary || `${projectName} · ${page.title}核心业务管理与实时监控`;
  const visibleModules = allPages
    .filter((p) => !p.isNavHidden && p.id !== "login" && p.route !== "login.html" && p.id !== "index")
    .slice(0, 4);
  const mod1 = visibleModules[0]?.title || page.title;
  const mod2 = visibleModules[1]?.title || "核心目录管理";
  const mod3 = visibleModules[2]?.title || "版本与规则发布";
  const mod4 = visibleModules[3]?.title || "现网设备与同步";

  let out = content;
  // Replace global brand and search hints across all starter and archetype templates
  out = out.replace(/网上问题分析管理工作台|企业级综合运营管理工作台|全链路可观测性与事件运营中枢|云原生服务网格与资源拓扑中心|企业级设备与基础设施全生命周期台账/g, projectName);
  out = out.replace(/全局检索问题与模块\.\.\./g, `检索${page.title}与业务记录...`);
  out = out.replace(/搜索工单号、客户、摘要、负责人 \(⌘K\)\.\.\./g, `搜索编号、模块、状态或负责人 (⌘K)...`);

  // Replace topbar product pills
  out = out.replace(/全部产品 \(128\)/g, `全部范围 (1,284)`);
  out = out.replace(/<div class="kpi-val">28<\/div>/g, `<div class="kpi-val">1,284</div>`);
  out = out.replace(/all">全部工单</g, `all">全部记录<`);
  out = out.replace(/p1">仅看 P0\/P1 高优</g, `p1">仅看重点关注<`);
  out = out.replace(/overdue">SLA 预警 \(3\)</g, `overdue">待处理任务 (3)<`);

  // Replace KPI labels so they match the project/page context
  out = out.replace(/存量待闭环问题/g, `${page.title}核心记录`);
  out = out.replace(/SLA 按期闭环率/g, `业务指标达成率`);
  out = out.replace(/平均定位耗时 \(MTTR\)/g, `平均处理响应耗时`);
  out = out.replace(/高频回归模块/g, `核心业务模块`);
  out = out.replace(/CoreEngine 引擎|RayScan 引擎/g, `${mod1} / ${mod2}`);
  out = out.replace(/占全量问题 42\.1%/g, `运行覆盖率 96.4%`);

  // Replace dashboard / OKR specific strings
  out = out.replace(/PERSONAL &amp; SQUAD COCKPIT · 2026 Q4/g, `${projectName.toUpperCase()} · ${page.title}`);
  out = out.replace(/李明的个人工作台与 SLA 目标追踪/g, `${page.title} · 授权范围与核心指标`);
  out = out.replace(/当前负责：(?:CoreEngine 核心平台架构组|RayScan 核心引擎组) · 待办工单 4 项 · 本周已完成复盘 7 项 · 团队按期闭环率排名第 1/g, pageDesc);
  out = out.replace(/个人 SLA 达成率 · 高于基线 4\.2%/g, `授权范围健康度 · 实时同步`);
  out = out.replace(/名下待定位问题/g, `待审核业务任务`);
  out = out.replace(/待填写复盘报告/g, `待处理异常事项`);
  out = out.replace(/本月累计闭环单量/g, `本月已完成事项`);
  out = out.replace(/SLA 关键目标 01 · 客户现场阻塞清零/g, `核心业务目标 01 · ${page.title}标准化闭环`);
  out = out.replace(/保障 (?:CoreEngine|RayScan) 8\.0\.x 金融与政务重点客户现场问题 24h 内根因闭环/g, pageDesc);
  out = out.replace(/P0\/P1 现场问题 2 小时内响应率/g, `${mod1}自动化校验通过率`);
  out = out.replace(/高并发导入进度停滞问题补丁验证 \((?:BUG|TASK)-4688\)/g, `${mod2}与基线配置一致性核验`);
  out = out.replace(/历史遗留疑难问题根因复盘归档率/g, `${mod3}全链路审计归档覆盖率`);

  // Replace table headers & sample rows cleanly using dynamic project modules
  out = out.replace(/<th>问题单 \/ 产品模块<\/th>/g, `<th>记录编号 / 所属模块</th>`);
  out = out.replace(/<th>问题摘要与客户现场<\/th>/g, `<th>${page.title}事项与状态说明</th>`);
  out = out.replace(/<th>流转阶段<\/th>/g, `<th>当前状态</th>`);
  out = out.replace(/<th>SLA \/ 影响版本<\/th>/g, `<th>基线版本 / 校验状态</th>`);

  out = out.replace(/(?:BUG|TASK)-4688/g, "REL-2026-088");
  out = out.replace(/(?:BUG|TASK)-4685/g, "REL-2026-085");
  out = out.replace(/(?:BUG|TASK)-4679/g, "REL-2026-079");
  out = out.replace(/(?:BUG|TASK)-4672/g, "REL-2026-072");
  out = out.replace(/(?:BUG|TASK)-4664/g, "REL-2026-064");
  out = out.replace(/(?:BUG|TASK)-4610/g, "REL-2026-061");
  out = out.replace(/(?:BUG|TASK)-4592/g, "REL-2026-059");
  out = out.replace(/(?:BUG|TASK)-4550/g, "REL-2026-055");
  out = out.replace(/(?:BUG|TASK)-4518/g, "REL-2026-051");

  out = out.replace(/高并发导入资产时任务进度偶发停留在 99% 无法自动收尾/g, `${mod1}核心规则发布与完整性校验`);
  out = out.replace(/客户：华东某城商行 POC · (?:同步中心|禅道) #19402 · 复现率 3\/10/g, `模块：${mod1} · 关联节点 54 个 · 校验通过`);
  out = out.replace(/自定义端口配置在跨小版本升级后未自动迁移至新节点配置表/g, `${mod2}节点配置基线核对与自动分发任务`);
  out = out.replace(/客户：某头部券商生产环境 · (?:同步中心|禅道) #19388 · 已提供临时脚本/g, `模块：${mod2} · 兼容基线 >= v2.4.0`);
  out = out.replace(/多租户大屏离线(?:数据报表|周报)导出 PDF 时中文字体偶发回退为方块/g, `${mod3}综合管理组件策略灰度下发`);
  out = out.replace(/客户：省级政务云平台 · (?:同步中心|禅道) #19351 · 容器镜像缺少思源黑体/g, `模块：${mod3} · 覆盖 42 个活跃实例`);
  out = out.replace(/麒麟 V10 SP3 内核升级后白名单强控模式偶发探针心跳抖动/g, `${mod4}索引自动生成与增量同步任务`);
  out = out.replace(/客户：某能源央企信创专区 · (?:同步中心|禅道) #19340 · 需内核组联合定位/g, `模块：${mod4} · 自动化归档已完成`);
  out = out.replace(/自定义 POC 策略批量导入时校验提示信息优化完成并验证通过/g, `${projectName} · 周期性健康巡检与审计归档`);
  out = out.replace(/客户：内部质量保障专项 · (?:同步中心|禅道) #19290 · 五问法复盘已归档/g, `模块：${mod1} · 全量校验与审计记录已归档`);

  // Replace remaining sample terms across other archetypes
  out = out.replace(/企业主数据同步网关 \(Sync Hub\)|禅道旗舰版 \(ZenTao Pro\)/g, `${projectName} · 核心分发与同步网关`);
  out = out.replace(/双向同步 Bug 单、严重度、指派人与解决版本状态/g, `同步模块目录树、配置版本、校验指纹与运行状态数据`);
  out = out.replace(/禅道增量轮询间隔|增量同步轮询间隔/g, `状态心跳与增量同步轮询间隔`);
  out = out.replace(/禅道同步与字典配置|数据同步与字典配置/g, `同步通道与目录字典配置`);
  out = out.replace(/禅道 API 个人令牌|平台 API 访问令牌/g, `平台安全访问令牌 (Token)`);
  out = out.replace(/禅道/g, `平台中心`);
  out = out.replace(/五问法 \(5-Why\) 复盘结论/g, `配置兼容性与完整性校验报告`);
  out = out.replace(/根因五问法复盘与跟进记录/g, `${page.title} · 审核与操作审计记录`);
  out = out.replace(/五问法复盘/g, `版本校验归档`);
  out = out.replace(/网上问题/g, page.title);
  out = out.replace(/问题单/g, `业务记录`);
  out = out.replace(/工单/g, `任务`);

  const routeClean = sanitizePrototypeRouteToPath(page.route).toLowerCase();
  const pageHint = `${routeClean} ${page.id || ""} ${page.title || ""}`.toLowerCase();
  if (routeClean !== "index.html" && routeClean !== "login.html") {
    if (/(?:versions-new|version-create|version-publish|发布新版本|版本发布|新建版本)/.test(pageHint)) {
      const wizardPageHtml = `<div class="page">
        <div class="page-head">
          <div>
            <h1>${page.title}</h1>
            <p>${pageDesc}</p>
          </div>
          <div class="page-actions">
            <a class="btn btn-secondary" href="versions.html">返回版本列表</a>
            <button type="button" class="btn btn-secondary" data-action="sync">重新校验包体</button>
            <button type="button" class="btn btn-primary" id="submitRelease" data-action="save">确认并提交发布</button>
          </div>
        </div>
        <div class="chip-row" style="margin-bottom:14px;" aria-label="发布步骤">
          <span class="chip active">1. 上传发布包与格式校验</span>
          <span class="chip">2. 版本号与指纹核验</span>
          <span class="chip">3. 兼容性矩阵与适用范围</span>
          <span class="chip">4. 发布策略与定时窗口</span>
          <span class="chip">5. 二次确认与发布归档</span>
        </div>
        <div class="two-col" style="display:grid;grid-template-columns:1.4fr 1fr;gap:16px;margin-bottom:16px;">
          <section class="card" data-prototype-surface="data">
            <div class="card-head"><strong>1. 发布包上传与基础元数据</strong><span class="pill info">必填校验项</span></div>
            <div style="border:1px dashed var(--line-strong);border-radius:8px;padding:14px;margin:10px 0;background:var(--surface-tint);">
              <input id="releaseFile" class="field" type="text" value="release-package-v2.4.0-build20261018.zip" aria-label="发布包文件" style="width:100%;margin-bottom:6px;" />
              <div style="font-size:12px;color:var(--ink-muted);">支持 .zip / .tar.gz / .bin 发布包 · 自动计算 SHA256 与 MD5 指纹并比对签名</div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
              <label style="font-size:12.5px;">所属模块与二级目录<select id="releaseProduct" class="field" style="width:100%;margin-top:4px;"><option>${mod1} / 标准发布包</option><option>${mod2} / 规则配置包</option><option>${mod3} / 增量特征包</option></select></label>
              <label style="font-size:12.5px;">目标版本号<input id="releaseVersion" class="field" value="2.4.0" style="width:100%;margin-top:4px;" /></label>
              <label style="font-size:12.5px;">最低兼容基线版本<input class="field" value=">= 2.3.0" style="width:100%;margin-top:4px;" /></label>
              <label style="font-size:12.5px;">计划生效时间<input class="field" value="2026-10-18 22:00 (立即/定时)" style="width:100%;margin-top:4px;" /></label>
            </div>
          </section>
          <aside class="card" data-prototype-surface="data">
            <div class="card-head"><strong>2. 自动化预检与发布确认</strong><span class="pill ok" id="releaseState">预检通过</span></div>
            <ul style="list-style:none;padding:0;margin:10px 0;font-size:13px;display:grid;gap:8px;">
              <li id="formatCheck">包体格式与签名校验：<strong style="color:#16a34a;">ZIP 结构完整 · 校验匹配 (9e107d9d)</strong></li>
              <li>版本号递增规范：<strong style="color:#16a34a;">2.4.0 高于现网主版本 2.3.8</strong></li>
              <li>兼容性与依赖冲突：<strong style="color:#16a34a;">覆盖 54 个在线节点，0 个冲突</strong></li>
              <li>发布范围策略：<strong>先灰度 10% 节点，观察 30 分钟后全量分发</strong></li>
            </ul>
            <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;margin-top:10px;">
              <input id="confirmRelease" type="checkbox" checked /> 我已核对兼容性矩阵与回滚预案，确认提交本次版本发布
            </label>
          </aside>
        </div>
        <div class="state-container" data-prototype-surface="data">
          <div class="card state-loading" data-prototype-state="loading" hidden role="status">正在校验发布包格式、版本号递增规则与签名指纹...</div>
          <div class="card state-error" id="releaseError" data-prototype-state="error" hidden role="alert">校验未通过：发布包签名或版本号低于基线（请求编号：REL-CHK-409），请修正后重试。</div>
          <div class="card state-empty" data-prototype-state="empty" hidden>请先选择所属模块目录并上传发布包文件</div>
          <div class="card" id="releaseSuccess" data-prototype-state="success" data-prototype-state-populated="true">版本 <strong id="releaseResult">2.4.0</strong> 预检已就绪，点击右上角“确认并提交发布”即可生成正式发布单并写入审计流水。</div>
        </div>
      </div>`;
      out = out.replace(/<div class="page">[\s\S]*?<\/div>\s*<\/main>/i, `${wizardPageHtml}\n    </main>`);
    } else if (/(?:catalog|directory|产品目录|目录树)/.test(pageHint)) {
      const catalogPageHtml = `<div class="page">
        <div class="page-head">
          <div>
            <h1>${page.title}</h1>
            <p>${pageDesc}</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn btn-secondary" data-action="sync">刷新目录树与节点计数</button>
            <button type="button" class="btn btn-primary" data-action="save">新增目录节点</button>
          </div>
        </div>
        <div class="state-container" data-prototype-surface="collection">
          <div class="card state-loading" data-prototype-state="loading" hidden role="status">正在加载多级目录树与关联绑定关系...</div>
          <div class="card state-error" data-prototype-state="error" hidden role="alert">目录树加载失败（请求编号：CAT-ERR-502），请点击“刷新目录树与节点计数”重试。</div>
          <div class="card state-empty" data-prototype-state="empty" hidden>当前筛选条件下暂无匹配的目录节点</div>
          <div class="state-populated" data-prototype-state="populated">
            <div class="table-wrap">
              <table class="table">
                <thead>
                  <tr>
                    <th>多级目录层级（业务域 / 模块 / 一级目录 / 二级目录）</th>
                    <th>目录编码与类型</th>
                    <th>校验 / 同步策略</th>
                    <th>有效版本数 / 活跃节点</th>
                    <th>节点状态与操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>${projectName} → ${mod1} → 核心发布目录 → 主程序包</strong><div class="bug-sub">第 1–4 级完整映射 · 支持主程序与容器镜像平滑升级</div></td>
                    <td><span class="mono-id">CAT-MOD-SYS-01</span></td>
                    <td><span class="pill info">标准哈希校验</span></td>
                    <td>12 个版本 · 54 节点在线</td>
                    <td><span class="pill ok">启用中</span> · 编辑 / 新增子级</td>
                  </tr>
                  <tr>
                    <td><strong>${projectName} → ${mod2} → 规则配置目录 → 策略特征包</strong><div class="bug-sub">第 1–4 级完整映射 · 适配分布式节点增量更新</div></td>
                    <td><span class="mono-id">CAT-MOD-RULE-02</span></td>
                    <td><span class="pill info">标准哈希校验</span></td>
                    <td>18 个版本 · 38 节点在线</td>
                    <td><span class="pill ok">启用中</span> · 编辑 / 新增子级</td>
                  </tr>
                  <tr>
                    <td><strong>${projectName} → ${mod3} → 联动同步目录 → 索引归档包</strong><div class="bug-sub">第 1–4 级完整映射 · 绑定源目录与目标目录双向同步</div></td>
                    <td><span class="mono-id">CAT-MOD-SYNC-03</span></td>
                    <td><span class="pill warn">双向绑定目录 (生成索引 + 压缩包)</span></td>
                    <td>24 个版本 · 42 节点在线</td>
                    <td><span class="pill ok">启用中</span> · 配置同步路径</td>
                  </tr>
                  <tr>
                    <td><strong>${projectName} → ${mod4} → 基礎资产目录 → 基线快照包</strong><div class="bug-sub">第 1–4 级完整映射 · 支撑边缘节点周期性拉取</div></td>
                    <td><span class="mono-id">CAT-MOD-SNAP-04</span></td>
                    <td><span class="pill info">标准哈希校验</span></td>
                    <td>9 个版本 · 32 节点在线</td>
                    <td><span class="pill ok">启用中</span> · 编辑 / 归档</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>`;
      out = out.replace(/<div class="page">[\s\S]*?<\/div>\s*<\/main>/i, `${catalogPageHtml}\n    </main>`);
    } else if (/(?:hw-sync|sync|同步管理|同步详情|规则库同步)/.test(pageHint)) {
      const syncPageHtml = `<div class="page">
        <div class="page-head">
          <div>
            <h1>${page.title}</h1>
            <p>${pageDesc}</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn btn-secondary" id="retrySync" data-action="sync">重试失败任务</button>
            <button type="button" class="btn btn-primary" id="startSync" data-action="save">立即执行同步</button>
          </div>
        </div>
        <section class="kpis" aria-label="同步流水线步骤">
          <article class="kpi"><div class="kpi-top"><span class="kpi-label">步骤 1 · 目录与文件校验</span><span class="pill ok">已完成</span></div><div class="kpi-val">100%</div><div class="kpi-foot"><span class="card-sub">源目录校验通过</span></div></article>
          <article class="kpi"><div class="kpi-top"><span class="kpi-label">步骤 2 · 差异包体复制</span><span class="pill ok">已完成</span></div><div class="kpi-val">14 项</div><div class="kpi-foot"><span class="card-sub">已同步至目标分发目录</span></div></article>
          <article class="kpi"><div class="kpi-top"><span class="kpi-label">步骤 3 · 生成索引清单</span><span class="pill ok">已完成</span></div><div class="kpi-val">manifest.ini</div><div class="kpi-foot"><span class="card-sub">包含版本号、时间戳与文件指纹</span></div></article>
          <article class="kpi"><div class="kpi-top"><span class="kpi-label">步骤 4 · 打包归档 .zip</span><span class="pill warn">1 项待重试</span></div><div class="kpi-val">96.8%</div><div class="kpi-foot"><span class="card-sub">异常批次：SYNC-20261018-09</span></div></article>
        </section>
        <div class="state-container" data-prototype-surface="collection">
          <div class="card state-loading" data-prototype-state="loading" hidden role="status">正在执行源目录校验、复制、索引生成与打包...</div>
          <div class="card state-error" data-prototype-state="error" hidden role="alert">打包步骤超时（请求编号：SYNC-ERR-209），请点击“重试失败任务”恢复。</div>
          <div class="card state-empty" data-prototype-state="empty" hidden>当前时间窗口暂无同步任务记录</div>
          <div class="state-populated" id="syncSuccess" data-prototype-state="populated">
            <div class="table-wrap">
              <table class="table">
                <thead>
                  <tr>
                    <th>同步任务号 / 关联模块</th>
                    <th>源目录 → 目标分发路径</th>
                    <th>流水线阶段（校验 / 复制 / 索引 / 打包）</th>
                    <th>最近结果与耗时</th>
                    <th>状态与审计操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>SYNC-20261018-10 · ${mod1}</strong><div class="bug-sub">自动定时同步 · 产出包体 sync-bundle-v2.4.zip</div></td>
                    <td><span class="mono-id">/data/source/mod1 → /data/target/mod1</span></td>
                    <td>校验通过 → 复制完成 → 索引已生成 → zip 已归档</td>
                    <td>同步完成 · 耗时 18.4s</td>
                    <td><span class="pill ok">同步完成</span> · 查看日志</td>
                  </tr>
                  <tr>
                    <td><strong>SYNC-20261018-09 · ${mod2}</strong><div class="bug-sub">手动触发同步 · 磁盘锁等待超时，支持断点重试</div></td>
                    <td><span class="mono-id">/data/source/mod2 → /data/target/mod2</span></td>
                    <td>校验通过 → 复制完成 → 索引已生成 → 打包中断</td>
                    <td>错误码 E_ZIP_LOCK · 待重试</td>
                    <td><span class="pill warn">待重试</span> · 点击右上角重试</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>`;
      out = out.replace(/<div class="page">[\s\S]*?<\/div>\s*<\/main>/i, `${syncPageHtml}\n    </main>`);
    }
  }

  return out;
}

export function renderSaaSArchetypePage(
  rawTemplateOrProjectName: string,
  projectOrPage: Project | NavPageLike,
  pageOrAllPages: NavPageLike | NavPageLike[],
  allPagesOrIndex?: NavPageLike[] | number
) {
  let rawTemplate: string;
  let projectName: string;
  let projectSummary = "";
  let page: NavPageLike;
  let allPages: NavPageLike[];
  if (Array.isArray(pageOrAllPages)) {
    projectName = rawTemplateOrProjectName;
    page = projectOrPage as NavPageLike;
    allPages = pageOrAllPages;
    const pageIdx = typeof allPagesOrIndex === "number" ? allPagesOrIndex : 0;
    const archetypeDir = resolveSaaSPageArchetypeTemplate(page, pageIdx);
    const candidatePath = resolve(`public/official-resources/templates/${archetypeDir}/index.html`);
    const fallbackPath = resolve("public/official-resources/templates/saas-dashboard/index.html");
    const legacyPath = resolve(`public/official-resources/templates/${archetypeDir}/template.html`);
    rawTemplate = readFileSync(existsSync(candidatePath) ? candidatePath : existsSync(legacyPath) ? legacyPath : fallbackPath, "utf8");
  } else {
    rawTemplate = rawTemplateOrProjectName;
    projectName = (projectOrPage as Project).name;
    projectSummary = (projectOrPage as Project).summary || "";
    page = pageOrAllPages;
    allPages = (allPagesOrIndex as NavPageLike[]) || [];
  }
  const hierarchicalNav = buildHierarchicalNavigationHtml(allPages, page, projectName);
  let content = rawTemplate;
  if (/<div class="side-section">[\s\S]*?<\/div>\s*<nav class="nav">/i.test(content)) {
    content = content.replace(/<div class="side-section">[\s\S]*?<\/div>\s*<nav class="nav">[\s\S]*?<\/nav>/, `<nav class="nav">\n${hierarchicalNav}\n      </nav>`);
  } else if (/<nav class="nav">/i.test(content)) {
    content = content.replace(/<nav class="nav">[\s\S]*?<\/nav>/, `<nav class="nav">\n${hierarchicalNav}\n      </nav>`);
  } else if (/<nav class="sidebar-nav">/i.test(content)) {
    const emeraldNav = hierarchicalNav
      .replace(/class="side-section"/g, 'class="nav-section-title side-section"')
      .replace(/class="nav-item/g, 'class="nav-link nav-item');
    content = content.replace(/<nav class="sidebar-nav">[\s\S]*?<\/nav>/, `<nav class="sidebar-nav">\n${emeraldNav}\n      </nav>`);
  } else if (/<nav class="nav-links">/i.test(content)) {
    const currentRoute = prototypeRouteToHref(page.route);
    const visiblePages = (allPages.length ? allPages : [page]).filter((p) => !p.isNavHidden && p.route !== "login.html");
    const topLinks = visiblePages
      .map((p) => {
        const route = prototypeRouteToHref(p.route);
        const isActive = route === currentRoute;
        return `          <a href="${route}" class="nav-tab nav-link nav-item${isActive ? " active" : ""}">${p.title}</a>`;
      })
      .join("\n");
    content = content.replace(/<nav class="nav-links">[\s\S]*?<\/nav>/, `<nav class="nav-links">\n${topLinks}\n        </nav>`);
  }
  const loginRoute = declaredPrototypeLoginRoute(allPages);
  // Starter account controls are examples, not additional product requirements.
  content = content.replace(/<a\b[^>]*(?:\bclass=["'][^"']*\bside-logout\b[^"']*["']|\bdata-action=["']logout["'])[^>]*>[\s\S]*?<\/a>/gi,
    (link) => loginRoute ? link.replace(/href=["'][^"']*["']/i, `href="${loginRoute}"`) : "");
  if (loginRoute && !content.includes('class="side-logout"') && !content.includes('data-action="logout"')) {
    if (content.includes('class="side-user"')) {
      content = content.replace(
        /(<div class="side-user">[\s\S]*?)(\s*<\/div>\s*<\/aside>)/,
        `$1\n        <a href="${loginRoute}" class="side-logout" data-action="logout" title="退出登录">退出登录</a>$2`
      );
    } else if (content.includes('class="sidebar-footer"')) {
      content = content.replace(
        /(<div class="sidebar-footer">[\s\S]*?)(\s*<\/div>\s*<\/aside>)/,
        `$1\n        <a href="${loginRoute}" class="side-logout" data-action="logout" title="退出登录" style="font-size:12px;color:#10b981;text-decoration:none;">退出登录</a>$2`
      );
    } else if (content.includes('class="nav-actions"')) {
      content = content.replace(
        /(<div class="nav-actions">[\s\S]*?)(\s*<\/div>\s*<\/div>\s*<\/header>)/,
        `$1\n        <a href="${loginRoute}" class="btn-secondary side-logout" data-action="logout" title="退出登录">退出登录</a>$2`
      );
    }
  }
  if (!content.includes('id="sidebarToggleBtn"')) {
    content = content.replace(
      /<header class="topbar">/,
      `<header class="topbar">\n        <button type="button" class="side-toggle-btn" id="sidebarToggleBtn" title="折叠/展开侧边栏" aria-label="切换侧边栏">\n          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/></svg>\n        </button>`
    );
  }
  content = content.replace(/<title>.*?<\/title>/, `<title>${page.title} · ${projectName}</title>`);
  content = content.replace(/<div class="crumbs">[\s\S]*?<\/div>/, `<div class="crumbs">\n          <span>${projectName}</span>\n          <span>${page.title}</span>\n        </div>`);
  content = content.replace(/<div class="breadcrumbs">[\s\S]*?<\/div>/, `<div class="breadcrumbs">\n          <span>${projectName}</span>\n          <span>/</span>\n          <strong>${page.title}</strong>\n        </div>`);
  content = content.replace(/<span>工作台<\/span>/g, `<span>${projectName}</span>`);
  content = content.replace(/<span>网上问题主表<\/span>/g, `<span>${page.title}</span>`);
  content = content.replace(/<h1>.*?<\/h1>/, `<h1>${page.title}</h1>`);
  const pageDescription = page.purpose || projectSummary;
  if (pageDescription) {
    content = content.replace(/<div class="page-head">\s*<div>\s*<h1>.*?<\/h1>\s*<p>.*?<\/p>/s, `<div class="page-head">\n          <div>\n            <h1>${page.title}</h1>\n            <p>${pageDescription}</p>`);
    content = content.replace(/<div class="page-title-group">\s*<h2>.*?<\/h2>\s*<p>.*?<\/p>/s, `<div class="page-title-group">\n        <h2>${page.title}</h2>\n        <p>${pageDescription}</p>`);
    content = content.replace(/<span><strong>智能诊断摘要：<\/strong>.*?<\/span>/s, `<span><strong>业务摘要：</strong>${pageDescription}</span>`);
    content = content.replace(/<span><strong>智能分派引擎建议：<\/strong>.*?<\/span>/s, `<span><strong>业务摘要：</strong>${pageDescription}</span>`);
  }
  content = content.replace(/<span id="syncStatusText">.*?<\/span>/, `<span id="syncStatusText">${projectName} · 实时运行监控中</span>`);
  content = adaptArchetypeContentToProject(content, projectName, projectSummary, page, allPages);
  return content;
}
