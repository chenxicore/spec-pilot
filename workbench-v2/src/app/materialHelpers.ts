import { analysisImageMimeType } from "../../../src/domain/material/analysisImage";
import { extractDocxToMarkdown, extractXlsxToMarkdown, isOfficeDocument } from "../../../src/domain/material/officeDocument";
import type {
  AgentTask,
  Deliverable,
  DesignSystem,
  ImplementationTarget,
  MaterialPurpose,
  MaterialSourceKind,
  MaterialType,
  OfficialMaterial,
  OfficialMaterialCategory,
  ProjectTemplate,
  ProjectType,
  PrototypeGenerationInput,
  PrototypeStarter
} from "../../../src/domain/project/types";

export type IntakeSourceKind = "document" | "prototype" | "repository";
export type DesignSystemEditor = { name: string; description: string; tags: string; previewHtml: string; tokensCss: string; designMarkdown: string };
export type ProjectTemplateEditor = { name: string; description: string; tags: string; projectType: ProjectType; starterPrompt: string; scope: string; deliverables: ProjectTemplate["deliverables"] };
export type PrototypeStarterEditor = { name: string; description: string; tags: string };

export const materialSourceOptions: Array<{ id: MaterialSourceKind; title: string; description: string }> = [
  { id: "document", title: "文档与说明", description: "Markdown、文本、JSON 和结构化资料" },
  { id: "repository", title: "代码仓库", description: "GitHub 地址、本地代码或压缩包" },
  { id: "prototype", title: "原型文件", description: "HTML、CSS、SVG 和交互说明" },
  { id: "asset", title: "图片 / 图标 / 音频", description: "最终产品可以使用的资产文件" },
  { id: "link", title: "外部链接", description: "在线文档、竞品页面或参考地址" },
  { id: "note", title: "文字说明", description: "直接补充事实、限制或风格要求" }
];

export const materialPurposeOptions: Array<{ id: MaterialPurpose; title: string; description: string }> = [
  { id: "constraint", title: "必须遵守", description: "项目事实、需求和技术约束" },
  { id: "asset", title: "最终直接使用", description: "允许 Agent 下载并写入最终项目" },
  { id: "reference", title: "仅供参考", description: "只提取风格和方向，不作为事实" }
];

export const prototypeCheckLabels = [["structure", "页面结构"], ["interactions", "核心交互"], ["states", "关键状态"]] as const;

export function materialTypeForSource(sourceKind: MaterialSourceKind): "document" | "prototype" | "code" | "asset" | "idea" {
  return sourceKind === "repository" ? "code" : sourceKind === "prototype" ? "prototype" : sourceKind === "asset" ? "asset" : sourceKind === "note" ? "idea" : "document";
}

export function materialUploadTypeForSource(sourceKind: MaterialSourceKind): "document" | "prototype" | "code" | "asset" {
  return sourceKind === "repository" ? "code" : sourceKind === "prototype" ? "prototype" : sourceKind === "asset" ? "asset" : "document";
}

export function materialSourceLabel(sourceKind?: MaterialSourceKind) {
  return materialSourceOptions.find((option) => option.id === sourceKind)?.title || "项目资料";
}

export function materialPurposeLabel(purpose?: MaterialPurpose) {
  return materialPurposeOptions.find((option) => option.id === (purpose || "constraint"))?.title || "必须遵守";
}

export function materialDisplayName(material: { label: string; name?: string; officialMaterialId?: string; officialFiles?: OfficialMaterial["files"] }) {
  return material.officialMaterialId || material.officialFiles?.length ? material.label : material.name || material.label;
}

export function officialCategoryLabel(category: OfficialMaterialCategory) {
  return category === "asset-kit" ? "素材包" : category === "image" || category === "illustration" ? "图片" : category === "icon" ? "图标" : category === "ui-kit" ? "按钮" : category === "page-kit" ? "页面模板" : "视觉体系";
}

export function officialMaterialMeta(material: OfficialMaterial) {
  const format = material.mimeType?.includes("svg") ? "SVG" : material.mimeType?.includes("html") ? "HTML" : material.mimeType || "文件";
  return [officialCategoryLabel(material.category), ...(["image", "illustration", "icon", "ui-kit"].includes(material.category) ? [format, material.dimensions] : [`${material.itemCount}${material.itemLabel}`, format, material.dimensions])].filter(Boolean).join(" · ");
}

export function officialFileRoleLabel(role: OfficialMaterial["files"][number]["role"]) {
  return role === "preview" ? "效果预览" : role === "spec" ? "设计规范" : role === "tokens" ? "设计变量" : role === "component" ? "组件代码" : role === "template" ? "页面模板" : "设计资产";
}

export function officialFileUrl(materialId: string, path: string, inline = false) {
  return `/api/official-materials/${encodeURIComponent(materialId)}/files/${path.split("/").map(encodeURIComponent).join("/")}${inline ? "?inline=1" : ""}`;
}

export function officialThumbnailUrl(material: Pick<OfficialMaterial, "thumbnailPath">) {
  return material.thumbnailPath ? `/official-resources/${material.thumbnailPath.split("/").map(encodeURIComponent).join("/")}` : "";
}

export function designSystemFileUrl(designSystemId: string, path: string, inline = false) {
  return `/api/design-systems/${encodeURIComponent(designSystemId)}/files/${encodeURIComponent(path)}${inline ? "?inline=1" : ""}`;
}

export function prototypeStarterFileUrl(starterId: string, path: string, inline = false) {
  return `/api/prototype-starters/${encodeURIComponent(starterId)}/files/${path.split("/").map(encodeURIComponent).join("/")}${inline ? "?inline=1" : ""}`;
}

export function designSystemFileContent(system: DesignSystem, path: string) {
  return system.files.find((file) => file.path === path)?.content || "";
}

export function designSystemEditorValue(system: DesignSystem): DesignSystemEditor {
  return { name: system.name, description: system.description, tags: system.tags.join("，"), previewHtml: designSystemFileContent(system, "preview.html"), tokensCss: designSystemFileContent(system, "tokens.css"), designMarkdown: designSystemFileContent(system, "DESIGN.md") };
}

export function designSystemEditorInput(editor: DesignSystemEditor) {
  return { name: editor.name.trim(), description: editor.description.trim(), tags: editor.tags.split(/[，,]/).map((tag) => tag.trim()).filter(Boolean), previewHtml: editor.previewHtml, tokensCss: editor.tokensCss, designMarkdown: editor.designMarkdown };
}

export function prototypeStarterEditorValue(starter: PrototypeStarter): PrototypeStarterEditor {
  return { name: starter.name, description: starter.description, tags: starter.tags.join("，") };
}

export function prototypeStarterEditorInput(editor: PrototypeStarterEditor) {
  return { name: editor.name.trim(), description: editor.description.trim(), tags: editor.tags.split(/[，,]/).map((tag) => tag.trim()).filter(Boolean) };
}

export function projectTemplateEditorValue(template: ProjectTemplate): ProjectTemplateEditor {
  return { name: template.name, description: template.description, tags: template.tags.join("，"), projectType: template.projectType, starterPrompt: template.starterPrompt, scope: template.scope.join("\n"), deliverables: structuredClone(template.deliverables) };
}

export function projectTemplateEditorInput(editor: ProjectTemplateEditor) {
  return { name: editor.name.trim(), description: editor.description.trim(), tags: editor.tags.split(/[，,]/).map((tag) => tag.trim()).filter(Boolean), projectType: editor.projectType, starterPrompt: editor.starterPrompt.trim(), scope: editor.scope.split("\n").map((line) => line.trim()).filter(Boolean), deliverables: editor.deliverables };
}

export function projectIntakeAccept(sourceKind?: IntakeSourceKind) {
  if (sourceKind === "document") return ".docx,.xlsx,.md,.txt,.csv,.json,.yaml,.yml,.xml";
  if (sourceKind === "prototype") return ".html,.css,.js,.svg,.json,.png,.jpg,.jpeg,.webp";
  if (sourceKind === "repository") return ".ts,.tsx,.js,.jsx,.mjs,.cjs,.css,.html,.py,.go,.rs,.java,.json,.yaml,.yml,.md,.txt,.sh,.sql,.toml,.ini,.vue,.svelte";
  return ".docx,.xlsx,.md,.txt,.csv,.json,.yaml,.yml,.xml,.html,.css,.js,.svg,.png,.jpg,.jpeg,.webp,.ts,.tsx,.jsx,.mjs,.cjs,.py,.go,.rs,.java,.sh,.sql,.toml,.ini,.vue,.svelte";
}

export function materialAccept(sourceKind: MaterialSourceKind) {
  return sourceKind === "document" ? projectIntakeAccept("document") : sourceKind === "repository" ? projectIntakeAccept("repository") : sourceKind === "prototype" ? projectIntakeAccept("prototype") : "image/*,audio/*,video/*,.svg,.woff,.woff2,.ttf,.otf";
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function materialTypeForIntakeSource(sourceKind: IntakeSourceKind): MaterialType {
  return sourceKind === "repository" ? "code" : sourceKind;
}

export function isReadableProjectInput(file: Pick<File, "name" | "type">) {
  return Boolean(analysisImageMimeType(file.name, file.type)) || isOfficeDocument(file.name, file.type) || file.type.startsWith("text/") || ["application/json", "application/xml", "image/svg+xml"].includes(file.type) || /\.(md|txt|csv|json|ya?ml|xml|html?|css|js|jsx|mjs|cjs|ts|tsx|py|go|rs|java|sh|sql|toml|ini|vue|svelte|svg)$/i.test(file.name);
}

export function intakeSourceForFile(name: string, mimeType = ""): IntakeSourceKind {
  if (mimeType.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|fig|sketch|xd|rp)$/i.test(name)) return "prototype";
  if (/\.(zip|tar|gz|tgz|ts|tsx|js|jsx|mjs|cjs|vue|svelte|css|html?|py|go|rs|java|yaml|yml|sh|sql|toml|ini)$/i.test(name)) return "repository";
  return "document";
}

export function fileToBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
    reader.onerror = () => reject(reader.error || new Error("文件读取失败"));
    reader.readAsDataURL(file);
  });
}

export function fileToText(file: File) {
  return new Promise<string>((resolve, reject) => {
    if (isOfficeDocument(file.name, file.type)) {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const buf = new Uint8Array(reader.result as ArrayBuffer);
          if (/\.xlsx$/i.test(file.name)) {
            resolve(extractXlsxToMarkdown(buf).markdown);
          } else {
            resolve(extractDocxToMarkdown(buf).markdown);
          }
        } catch (err) {
          reject(err || new Error("Office 文档解析失败"));
        }
      };
      reader.onerror = () => reject(reader.error || new Error("文件读取失败"));
      reader.readAsArrayBuffer(file);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("文件读取失败"));
    reader.readAsText(file);
  });
}

export function deliverableStatusLabel(status?: Deliverable["status"]) {
  return status === "approved" ? "已批准" : status === "changes-requested" ? "已退回" : status === "review" ? "待审阅" : "草案";
}

export function implementationTargetLabel(target?: ImplementationTarget) {
  return target === "html" ? "HTML / CSS / JavaScript" : target === "react" ? "React" : target === "next" ? "Next.js" : target === "vue" ? "Vue" : target === "auto" ? "按技术方案与工作区判断" : "历史任务未记录";
}

export function workflowLabel(task?: AgentTask) {
  return task?.workflow ? `完整项目交付 v${task.workflow.workflowVersion} · ${task.workflow.skillName} v${task.workflow.skillVersion}` : "历史任务未记录";
}

export function prototypeReviewLabel(status: NonNullable<AgentTask["prototypeReview"]>["overall"]) {
  return status === "passed" ? "通过" : status === "attention" ? "需关注" : "失败";
}

export function prototypeVisualModeLabel(mode: NonNullable<PrototypeGenerationInput["visualMode"]>) {
  return mode === "editorial" ? "编辑式构图" : mode === "product" ? "产品工作台构图" : mode === "expressive" ? "主题表达构图" : "自动视觉方向";
}

export function formatElapsed(startedAt: string, finishedAt?: string) {
  const endMs = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  const seconds = Math.max(0, Math.floor((endMs - new Date(startedAt).getTime()) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function userFacingScope(item: string) {
  const value = item.replace(/^(inScope|outOfScope|keyPages|implementationPlan|constraints)\s*:\s*/i, "").trim();
  return value || item;
}

export function summarizeUserFacingRequest(raw: string): { summary: string; rawPayload?: string } {
  const text = raw.trim();
  if (!text) return { summary: "" };
  const jsonStart = text.search(/\{\s*"(?:brief|legacyUnscoped|findings|interactions|request|filePaths|interactionIds)"\s*:/);
  const hasInternalRepairCopy = /先复制\s*current-artifact\/\s*到\s*artifact\/|specpilot-interactions\.json|修复范围（[\s\S]*此 JSON/.test(text);
  if (jsonStart === -1 && !hasInternalRepairCopy) return { summary: raw };
  const jsonCandidate = jsonStart !== -1 ? text.slice(jsonStart) : "";
  const requestMatch = jsonCandidate.match(/"request"\s*:\s*"([^"]+)"/);
  if (requestMatch) {
    return { summary: requestMatch[1], rawPayload: raw };
  }
  const prefix = (jsonStart !== -1 ? text.slice(0, jsonStart) : text)
    .replace(/修复范围（[\s\S]*$/u, "")
    .replace(/[：:\s]+$/u, "")
    .trim();
  const issues: string[] = [];
  const labels: string[] = [];
  const issueRegex = /"issue"\s*:\s*"([^"]+)"/g;
  const labelRegex = /"label"\s*:\s*"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = issueRegex.exec(jsonCandidate)) !== null && issues.length < 2) {
    if (!issues.includes(match[1])) issues.push(match[1]);
  }
  while ((match = labelRegex.exec(jsonCandidate)) !== null && labels.length < 2) {
    if (!labels.includes(match[1])) labels.push(match[1]);
  }
  const titleMatch = prefix.match(/「([^」]+)」/);
  const rawTitle = titleMatch ? titleMatch[1] : prefix;
  const shortTitle = rawTitle
    .replace(/先复制\s*current-artifact\/[\s\S]*$/u, "")
    .replace(/只处理下面选中的视觉问题[\s\S]*$/u, "")
    .replace(/[。；，,\s]+$/u, "")
    .trim() || "原型定向修复与交互校验";
  const suffixNote = /使旧实施上下文过期/.test(text) ? "（后续需求变更已使旧实施上下文过期）" : "";
  const detailParts = [
    issues.length ? `视觉问题：${issues.join("；")}` : "",
    labels.length ? `保留交互：${labels.join("、")}` : ""
  ].filter(Boolean);
  const summary = detailParts.length
    ? `${shortTitle}（${detailParts.join("；")}）${suffixNote}`
    : `${shortTitle}${suffixNote}`;
  return { summary, rawPayload: raw };
}
