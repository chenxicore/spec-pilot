export type Page = "home" | "project" | "projects" | "materials" | "design-systems" | "templates" | "review" | "agent" | "settings";
export type Stage = "start" | "understanding" | "preparation" | "delivery";
export type SettingsSection = "execution" | "rules-memory" | "skills-design" | "integrations" | "workspace-data" | "preferences";
const executionTabs = ["overview", "tasks", "compare"] as const;
export type AgentExecutionTab = typeof executionTabs[number];
export type AgentExecutionView = { tab?: AgentExecutionTab; taskId?: string; filePath?: string };
export type NavigationRoute = {
  page: Page;
  projectId?: string;
  stage?: Stage;
  tab?: string;
  section?: SettingsSection;
  execution?: AgentExecutionView;
};
const pages: Page[] = ["home", "project", "projects", "materials", "design-systems", "templates", "review", "agent", "settings"];
const stages: Stage[] = ["start", "understanding", "preparation", "delivery"];
const tabs = ["overview", "prototype", "prd", "technical", "plan", "task", "changes"];
const sections: SettingsSection[] = ["execution", "rules-memory", "skills-design", "integrations", "workspace-data", "preferences"];

export function readRoute(hash = window.location.hash): NavigationRoute {
  const [path, query] = hash.replace(/^#\/?/, "").split("?");
  const page = pages.includes(path as Page) ? path as Page : "home";
  const params = new URLSearchParams(query);
  const projectId = params.get("project") || undefined;
  const stage = params.get("stage") as Stage;
  const section = params.get("section") as SettingsSection;
  const tab = params.get("tab") || "";
  const route: NavigationRoute = { page, projectId,
    stage: stages.includes(stage) ? stage : undefined,
    tab: page !== "agent" && tabs.includes(tab) ? tab : undefined,
    section: sections.includes(section) ? section : undefined };
  if (page === "agent" && projectId) {
    const retired = ["runtime", "files", "logs"].includes(tab);
    const executionTab = retired ? (params.get("task") ? "tasks" : "overview") : executionTabs.find(value => value === tab);
    const taskId = params.get("task") || undefined;
    const filePath = taskId && (tab === "files" || tab === "tasks") ? params.get("file") || undefined : undefined;
    if (executionTab || taskId) route.execution = { tab: executionTab, taskId, filePath };
  }
  return route;
}

export function routeHash(route: NavigationRoute): string {
  const params = new URLSearchParams();
  if (route.projectId) params.set("project", route.projectId);
  if (route.page === "project" && route.stage) params.set("stage", route.stage);
  if (route.page === "project" && route.tab) params.set("tab", route.tab);
  if (route.page === "settings" && route.section) params.set("section", route.section);
  if (route.page === "agent" && route.projectId && route.execution) {
    const { tab, taskId, filePath } = route.execution;
    if (tab) params.set("tab", tab);
    if (taskId) params.set("task", taskId);
    if (taskId && filePath) params.set("file", filePath);
  }
  return `#/${route.page}${params.size ? `?${params}` : ""}`;
}
