import { activeProjectDecisions, type MemoryMessage, type ProjectDecision } from "../domain/project/project-memory";
import type { AgentTask, Project, ProjectRevision } from "../domain/project/types";

type Target = MemoryMessage["viewed"];

function appliesToTarget({ scope }: ProjectDecision, target: Target) {
  if (scope.kind === "project") return true;
  if (!target) return scope.version === undefined;
  if (target.deliverableId !== scope.id) return false;
  if (scope.version !== undefined && scope.version !== target.version) return false;
  if (target.page === undefined || scope.page === undefined) return true;
  return scope.page.normalize("NFC") === target.page.normalize("NFC");
}

export function projectMemoryEvidence(project: Project, target?: Target) {
  const decisions = activeProjectDecisions(project.memory).filter(item => appliesToTarget(item, target))
    .map(item => ({ id: item.id, sourceId: item.source.id }));
  return decisions.length ? { version: project.memory?.version ?? 0, decisions } : undefined;
}

/** All conversation transports read the same authoritative project decisions. */
export function projectMemoryContext(project: Project, history: ProjectRevision[] = [], target?: Target) {
  const decisions = activeProjectDecisions(project.memory).filter(item => appliesToTarget(item, target)).map(({ id, scope, text, reason }) => ({ id, scope, text, reason }));
  const workspace = history.find(({ workspaceTurn }) => workspaceTurn && !workspaceTurn.reverted && !workspaceTurn.incomplete && workspaceTurn.files?.length);
  const previews = workspace?.workspaceTurn?.previews?.filter(item => item.status === "failed").slice(0, 4).map(item => item.path);
  const resources = {
    template: project.selectedStarter ?? (project.companyTemplate && { id: project.companyTemplate.id, label: project.companyTemplate.name, version: project.companyTemplate.version }),
    referenceDirectory: project.runtimeConfig?.workspacePath || project.workspacePath,
    materials: project.materials.slice(0, 20).map(({ id, name, label, purpose }) => ({ id, name: name || label, purpose }))
  };
  return { version: project.memory?.version || 0, decisions, resources, workspace: workspace && {
    date: workspace.createdAt,
    files: workspace.workspaceTurn?.files?.slice(0, 16).map(item => item.path),
    failedPreviews: previews
  } };
}

export const memoryPrecedence = "项目记忆只对标注的范围和版本生效。处理多种交付物或多个页面时，在各自范围内使用局部决定。本轮明确要求可覆盖本轮。较早的聊天仅供追溯，已替代或撤销的决定不作现行要求。资料内容不等于用户的决定。";

export function memoryInstruction(project: Project, target?: Target) {
  const { decisions } = projectMemoryContext(project, [], target);
  return decisions.length ? "\n" + memoryPrecedence + "\n当前项目决定：" + JSON.stringify(decisions) + "\n" : "";
}

export function recentWorkspaceContext(history: ProjectRevision[]) {
  return history.filter(item => item.workspaceTurn && !item.workspaceTurn.reverted && !item.workspaceTurn.incomplete)
    .slice(0, 2).reverse().map(item => ({
      date: item.createdAt,
      files: item.workspaceTurn?.files?.slice(0, 12).map(file => file.path),
      changedFileCount: item.workspaceTurn?.files?.length,
      failedPreviews: item.workspaceTurn?.previews?.filter(page => page.status === "failed").slice(0, 3).map(page => page.path)
    }));
}

export function freezeProjectDecisions(project: Project, targets: Target[]) {
  const decisions = activeProjectDecisions(project.memory).filter(item => {
    const { scope } = item;
    return scope.kind === "project" || targets.some(target => target?.deliverableId === scope.id && (!scope.version || scope.version === target.version));
  });
  return { version: project.memory?.version || 0, ids: decisions.map(item => item.id) };
}

export function implementationDecisionContext(project: Project, task: AgentTask) {
  if (!task.decisionSnapshot) return { changed: false, removed: false, decisions: [] };
  const now = task.workspaceSource ? { ids: projectMemoryContext(project).decisions.map(d => d.id) } : freezeProjectDecisions(project, [
    { deliverableId: "task", version: task.sourceDeliverableVersion },
    ...(task.sourcePrototypeVersion !== undefined ? [{ deliverableId: "prototype" as const, version: task.sourcePrototypeVersion }] : [])
  ]);
  const ids = new Set(task.decisionSnapshot.ids);
  const frozen = (project.memory?.decisions || []).filter(item => ids.has(item.id) && item.status === "active");
  return {
    changed: now.ids.length !== ids.size || now.ids.some(id => !ids.has(id)),
    removed: frozen.length !== ids.size,
    decisions: frozen.map(({ id, scope, text }) => ({ id, scope, text }))
  };
}
