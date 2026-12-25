import { designSystemLink, officialLink } from "./project-resource-links";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { analysisImageMimeType, decodeAnalysisImage } from "../domain/material/analysisImage";
import { getOfficialMaterial, getOfficialMaterialFile, officialMaterials, prototypeResourceMaterials } from "../domain/material/officialCatalog";
import { companyTemplateCapability, companyTemplateManifest, normalizeCompanyTemplateFiles } from "../domain/project/companyTemplate";
import { templateDeliverableIds } from "../domain/project/delivery-profile";
import { prototypeApprovalReadiness } from "../domain/project/prototypeReviewPolicy";
import type { CompanyTemplate, CompanyTemplateInput } from "../domain/project/types";
import { type DesignSystem, type Material, type OfficialMaterial, type Project, type ProjectTemplate, type PrototypeGenerationContext, type PrototypeGenerationInput, type PrototypeGenerationResource, type PrototypeStarter } from "../domain/project/types";
import { type PersistedState } from "../server/stateStore";
import type { ProjectRuntimeService } from './project-runtime-service';
import type { ProjectOperations } from './project-service-ports';
import { designSystemFiles, normalizeProjectTemplateContent, ProjectServiceError, prototypeResourceFromCompanyTemplate, prototypeResourceFromDesignSystem, prototypeResourceFromOfficial, prototypeResourceFromStarter, uniqueStrings, type DesignSystemContent, type ProjectTemplateContent } from "./projectServiceHelpers";
import { sanitizePrototypeStarter } from "./prototypeStarterSanitizer";
import { generateDesignSystemWithProvider, generateProjectTemplateWithProvider } from './provider-resource-generation';
import { ProviderRuntimeError } from './provider-runtime-error';

export type ProjectResourceServiceState = Pick<PersistedState, "companyTemplates" | "prototypeStarters" | "designSystems" | "projectTemplates" | "deliverables" | "reviews" | "projects">;
export type ProjectResourceServicePorts = Pick<ProjectOperations, "persistGlobals" | "get" | "persist"> & Pick<ProjectRuntimeService, "settingsForProject">;

export class ProjectResourceService {
  constructor(private readonly state: ProjectResourceServiceState, private readonly ports: ProjectResourceServicePorts) {}

  companyTemplates() { return structuredClone(this.state.companyTemplates); }

  saveCompanyTemplate(input: CompanyTemplateInput): CompanyTemplate {
    const name = input.name.trim();
    if (!name || name.length > 60) throw new ProjectServiceError("COMPANY_TEMPLATE_INVALID", "模板名称需在 1–60 字之间");
    const files = normalizeCompanyTemplateFiles(input.files);
    const capability = companyTemplateCapability(files);
    if (capability === "visual" && !files.some((file) => analysisImageMimeType(file.path, file.mimeType) && decodeAnalysisImage(file.path, file.mimeType, file.content))) throw new ProjectServiceError("COMPANY_TEMPLATE_INVALID", "视觉模板需包含有效的 PNG、JPEG 或 WebP 图片");
    const existing = this.state.companyTemplates.find((item) => item.name === name);
    const now = new Date().toISOString();
    const template: CompanyTemplate = {
      id: existing?.id || `company_template_${randomUUID()}`,
      name,
      version: (existing?.version || 0) + 1,
      capability,
      files,
      manifest: companyTemplateManifest(files, input),
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    this.state.companyTemplates = existing ? this.state.companyTemplates.map((item) => item.id === existing.id ? template : item) : [template, ...this.state.companyTemplates];
    this.ports.persistGlobals();
    return structuredClone(template);
  }

  removeCompanyTemplate(templateId: string) {
    const exists = this.state.companyTemplates.some((item) => item.id === templateId);
    if (!exists) return undefined;
    this.state.companyTemplates = this.state.companyTemplates.filter((item) => item.id !== templateId);
    this.ports.persistGlobals();
    return { templateId };
  }

  prototypeGenerationOptions(projectId?: string) {
    const companyTemplate = projectId ? this.ports.get(projectId)?.companyTemplate : undefined;
    return {
      starters: [
        ...(companyTemplate ? [prototypeResourceFromCompanyTemplate(companyTemplate)] : []),
        ...prototypeResourceMaterials.filter((item) => item.category === "page-kit").map((item) => prototypeResourceFromOfficial(item, "starter")),
        ...this.state.prototypeStarters.filter((item) => item.status === "published").map(prototypeResourceFromStarter)
      ],
      designSystems: [
        ...prototypeResourceMaterials.filter((item) => item.category === "theme-kit").map((item) => ({ source: "official" as const, item: structuredClone(item) })),
        ...this.state.designSystems.filter((item) => item.status === "published").map((item) => ({ source: "design-system" as const, item: structuredClone(item) }))
      ],
      assetPacks: prototypeResourceMaterials.filter((item) => item.category === "asset-kit").map((item) => structuredClone(item))
    };
  }

  designSystems() { return [...this.state.designSystems].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).map((item) => structuredClone(item)); }

  async generateDesignSystem(projectId: string) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const generated = await generateDesignSystemWithProvider(project, this.ports.settingsForProject(project));
    return this.createDesignSystemDraft(project, generated);
  }

  createDesignSystemDraft(project: Project, input: DesignSystemContent & { source: DesignSystem["source"] }) {
    const now = new Date().toISOString();
    const designSystem: DesignSystem = {
      id: `design_system_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: input.name.trim(), description: input.description.trim(), tags: uniqueStrings(input.tags).slice(0, 8), status: "draft",
      sourceProjectId: project.id, sourceProjectName: project.name,
      files: designSystemFiles(input), createdAt: now, updatedAt: now, source: input.source
    };
    this.state.designSystems = [designSystem, ...this.state.designSystems];
    this.ports.persistGlobals();
    return structuredClone(designSystem);
  }

  updateDesignSystem(designSystemId: string, input: DesignSystemContent) {
    const current = this.state.designSystems.find((item) => item.id === designSystemId);
    if (!current || current.status !== "draft") return undefined;
    current.name = input.name.trim(); current.description = input.description.trim(); current.tags = uniqueStrings(input.tags).slice(0, 8);
    current.files = designSystemFiles(input); current.updatedAt = new Date().toISOString();
    this.ports.persistGlobals();
    return structuredClone(current);
  }

  publishDesignSystem(designSystemId: string) {
    const current = this.state.designSystems.find((item) => item.id === designSystemId);
    if (!current) return undefined;
    if (current.status === "published") return structuredClone(current);
    current.status = "published"; current.publishedAt = new Date().toISOString(); current.updatedAt = current.publishedAt;
    this.ports.persistGlobals();
    return structuredClone(current);
  }

  removeDesignSystem(designSystemId: string) {
    const current = this.state.designSystems.find((item) => item.id === designSystemId);
    if (!current || current.status !== "draft") return undefined;
    this.state.designSystems = this.state.designSystems.filter((item) => item.id !== designSystemId);
    this.ports.persistGlobals();
    return { designSystemId };
  }

  downloadDesignSystemFile(designSystemId: string, filePath: string) {
    const file = this.state.designSystems.find((item) => item.id === designSystemId)?.files.find((item) => item.path === filePath);
    return file ? { content: Buffer.from(file.content, file.encoding || "utf8"), mimeType: file.mimeType, name: basename(file.path) } : undefined;
  }

  linkDesignSystem(projectId: string, designSystemId: string) {
    const project = this.ports.get(projectId);
    const source = this.state.designSystems.find((item) => item.id === designSystemId && item.status === "published");
    if (!project || !source) return undefined;
    const existing = project.materials.find((material) => material.designSystemId === designSystemId);
    const material = designSystemLink(source, existing?.createdAt);
    project.materials = existing ? project.materials.map((item) => item.designSystemId === designSystemId ? material : item) : [material, ...project.materials];
    project.updatedAt = new Date().toISOString();
    this.ports.persist(projectId);
    return project;
  }

  projectTemplates() { return [...this.state.projectTemplates].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).map((item) => structuredClone(item)); }

  prototypeStarters() { return [...this.state.prototypeStarters].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).map((item) => structuredClone(item)); }

  prototypeStarterReadiness(projectId: string) {
    const project = this.ports.get(projectId);
    const prototype = this.state.deliverables[projectId]?.find((item) => item.id === "prototype");
    const artifact = prototype?.artifact;
    if (!project || !prototype || !artifact?.files.some((file) => file.path === artifact.entryPath && file.mimeType === "text/html")) return { status: "not-ready" as const, reason: "项目没有可运行原型制品" };
    if (prototype.status !== "approved") return { status: "not-ready" as const, reason: "先批准当前原型版本" };
    const qualityReadiness = prototypeApprovalReadiness(prototype);
    if (qualityReadiness.status !== "ready") return { status: "not-ready" as const, reason: qualityReadiness.reason };
    return { status: "ready" as const };
  }

  createPrototypeStarter(projectId: string) {
    const project = this.ports.get(projectId);
    const readiness = this.prototypeStarterReadiness(projectId);
    const prototype = this.state.deliverables[projectId]?.find((item) => item.id === "prototype");
    if (!project || !prototype?.artifact) return undefined;
    if (readiness.status !== "ready") throw new ProjectServiceError("PROTOTYPE_STARTER_NOT_READY", readiness.reason || "原型尚未达到发布条件");
    const now = new Date().toISOString();
    const sanitized = sanitizePrototypeStarter(project, prototype.artifact);
    const starter: PrototypeStarter = {
      id: `prototype_starter_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: sanitized.name,
      description: sanitized.description,
      tags: sanitized.tags,
      status: "draft",
      sourceProjectId: project.id,
      sourceProjectName: project.name,
      artifact: sanitized.artifact,
      createdAt: now,
      updatedAt: now,
      source: prototype.source || project.analysis.source,
      isSanitized: true,
      sanitizationSummary: sanitized.summary,
    };
    this.state.prototypeStarters = [starter, ...this.state.prototypeStarters];
    this.ports.persist(projectId, true);
    return structuredClone(starter);
  }

  updatePrototypeStarter(starterId: string, input: Pick<PrototypeStarter, "name" | "description" | "tags">) {
    const current = this.state.prototypeStarters.find((item) => item.id === starterId);
    if (!current || current.status !== "draft") return undefined;
    current.name = input.name.trim(); current.description = input.description.trim(); current.tags = uniqueStrings(input.tags).slice(0, 8); current.updatedAt = new Date().toISOString();
    this.ports.persistGlobals();
    return structuredClone(current);
  }

  publishPrototypeStarter(starterId: string) {
    const current = this.state.prototypeStarters.find((item) => item.id === starterId);
    if (!current) return undefined;
    if (current.status === "published") return structuredClone(current);
    current.status = "published"; current.publishedAt = new Date().toISOString(); current.updatedAt = current.publishedAt;
    this.ports.persistGlobals();
    return structuredClone(current);
  }

  removePrototypeStarter(starterId: string) {
    const current = this.state.prototypeStarters.find((item) => item.id === starterId);
    if (!current || current.status !== "draft") return undefined;
    this.state.prototypeStarters = this.state.prototypeStarters.filter((item) => item.id !== starterId);
    this.ports.persistGlobals();
    return { starterId };
  }

  downloadPrototypeStarterFile(starterId: string, filePath: string) {
    const file = this.state.prototypeStarters.find((item) => item.id === starterId)?.artifact.files.find((item) => item.path === filePath);
    return file ? { content: Buffer.from(file.content, file.encoding || "utf8"), mimeType: file.mimeType, name: basename(file.path) } : undefined;
  }

  projectTemplateReadiness(projectId: string) {
    const project = this.ports.get(projectId);
    if (!project) return { status: "not-ready" as const, reason: "项目不存在" };
    if (this.state.reviews[projectId]?.status !== "approved") return { status: "not-ready" as const, reason: "项目评审尚未通过" };
    const deliverables = this.state.deliverables[projectId] || [];
    const requiredIds = templateDeliverableIds(project, deliverables);
    if (!requiredIds.every((id) => deliverables.some((item) => item.id === id && item.status === "approved"))) return { status: "not-ready" as const, reason: "适用交付物尚未全部批准" };
    return { status: "ready" as const };
  }

  async generateProjectTemplate(projectId: string) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const readiness = this.projectTemplateReadiness(projectId);
    if (readiness.status !== "ready") throw new ProviderRuntimeError("PROJECT_TEMPLATE_NOT_READY", readiness.reason);
    const generated = await generateProjectTemplateWithProvider(project, this.state.deliverables[projectId], this.ports.settingsForProject(project));
    const now = new Date().toISOString();
    const template: ProjectTemplate = { id: `project_template_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, ...normalizeProjectTemplateContent(generated), status: "draft", sourceProjectId: project.id, sourceProjectName: project.name, createdAt: now, updatedAt: now, source: generated.source };
    this.state.projectTemplates = [template, ...this.state.projectTemplates];
    this.ports.persist(projectId, true);
    return structuredClone(template);
  }

  updateProjectTemplate(templateId: string, input: ProjectTemplateContent) {
    const current = this.state.projectTemplates.find((item) => item.id === templateId);
    if (!current || current.status !== "draft") return undefined;
    Object.assign(current, normalizeProjectTemplateContent(input), { updatedAt: new Date().toISOString() });
    this.ports.persistGlobals();
    return structuredClone(current);
  }

  publishProjectTemplate(templateId: string) {
    const current = this.state.projectTemplates.find((item) => item.id === templateId);
    if (!current) return undefined;
    if (current.status === "published") return structuredClone(current);
    current.status = "published"; current.publishedAt = new Date().toISOString(); current.updatedAt = current.publishedAt;
    this.ports.persistGlobals();
    return structuredClone(current);
  }

  removeProjectTemplate(templateId: string) {
    const current = this.state.projectTemplates.find((item) => item.id === templateId);
    if (!current || current.status !== "draft") return undefined;
    this.state.projectTemplates = this.state.projectTemplates.filter((item) => item.id !== templateId);
    this.ports.persistGlobals();
    return { templateId };
  }

  officialMaterials() { return officialMaterials.map((material) => structuredClone(material)); }

  resolvePrototypeGenerationContext(input: PrototypeGenerationInput, project?: Project): PrototypeGenerationContext | undefined {
    if (!input.starterId && project?.selectedStarter && !project.companyTemplate) input = { ...input, starterId: project.selectedStarter.id };
    const officialStarter = input.starterId ? getOfficialMaterial(input.starterId) : undefined;
    const userStarter = input.starterId ? this.state.prototypeStarters.find((item) => item.id === input.starterId && item.status === "published") : undefined;
    const companyStarter = project?.companyTemplate;
    if (companyStarter && input.starterId && input.starterId !== companyStarter.id) return undefined;
    if ((input.starterId && !officialStarter && !userStarter && !companyStarter) || (officialStarter && officialStarter.category !== "page-kit")) return undefined;
    let designSystem: PrototypeGenerationResource | undefined;
    if (input.designSystem) {
      if (input.designSystem.source === "official") {
        const item = getOfficialMaterial(input.designSystem.id);
        if (!item || item.category !== "theme-kit") return undefined;
        designSystem = prototypeResourceFromOfficial(item, "design-system");
      } else {
        const item = this.state.designSystems.find((system) => system.id === input.designSystem!.id && system.status === "published");
        if (!item) return undefined;
        designSystem = prototypeResourceFromDesignSystem(item);
      }
    }
    const requestedPackIds = [...new Set([...(input.assetPackIds || []), ...Object.keys(input.assetPackFilePaths || {})])];
    if (requestedPackIds.length > 6) return undefined;
    const assetPacks = requestedPackIds.map((id) => getOfficialMaterial(id));
    if (assetPacks.some((item) => !item || item.category !== "asset-kit")) return undefined;
    const assetPackFilePaths = input.assetPackFilePaths || {};
    const selectedPacks = assetPacks.filter((item): item is OfficialMaterial => Boolean(item)).map((item) => {
      const requestedPaths = assetPackFilePaths[item.id];
      if (!requestedPaths) return prototypeResourceFromOfficial(item, "asset-pack");
      const paths = [...new Set(requestedPaths)];
      const files = item.files.filter((file) => paths.includes(file.path));
      if (paths.length === 0 || files.length !== paths.length) return undefined;
      return { ...prototypeResourceFromOfficial(item, "asset-pack"), files };
    });
    if (selectedPacks.some((item) => !item)) return undefined;
    const starter = companyStarter
      ? prototypeResourceFromCompanyTemplate(companyStarter)
      : officialStarter
      ? prototypeResourceFromOfficial(officialStarter, "starter")
      : userStarter
        ? prototypeResourceFromStarter(userStarter)
        : undefined;
    return {
      selectedAt: new Date().toISOString(),
      ...(input.visualMode ? { visualMode: input.visualMode } : {}),
      ...(input.variantCount === 2 ? { variantCount: 2 as const } : {}),
      ...(input.request?.trim() ? { request: input.request.trim() } : {}),
      ...(starter ? { starter } : {}),
      ...(designSystem ? { designSystem } : {}),
      assetPacks: selectedPacks as PrototypeGenerationResource[]
    };
  }

  downloadOfficialMaterial(materialId: string, filePath?: string) {
    const material = getOfficialMaterial(materialId);
    if (!material) return undefined;
    const file = filePath ? getOfficialMaterialFile(materialId, filePath) : material.files.find((item) => item.path === material.previewPath);
    return file ? { content: Buffer.from(file.content, file.encoding || "utf8"), mimeType: file.mimeType, name: basename(file.path) } : undefined;
  }

  linkOfficialMaterial(projectId: string, officialMaterialId: string, purpose?: Material["purpose"], filePaths?: string[]) {
    const project = this.ports.get(projectId);
    const source = getOfficialMaterial(officialMaterialId);
    if (!project || !source) return undefined;
    const selectedFiles = filePaths === undefined ? source.files : source.files.filter((file) => filePaths.includes(file.path));
    if (filePaths !== undefined && (selectedFiles.length === 0 || selectedFiles.length !== new Set(filePaths).size)) return undefined;
    const existing = project.materials.find((material) => material.officialMaterialId === officialMaterialId);
    const linked = officialLink(source, selectedFiles, purpose || existing?.purpose, existing?.createdAt);
    project.materials = existing ? project.materials.map((material) => material.officialMaterialId === officialMaterialId ? linked : material) : [linked, ...project.materials];
    project.updatedAt = new Date().toISOString();
    this.ports.persist(projectId);
    return project;
  }

  syncOfficialMaterialLinks(projectId?: string) {
    let changed = false;
    this.state.projects.filter((project) => !projectId || project.id === projectId).forEach((project) => {
      project.materials = project.materials.map((material) => {
        if (!material.officialMaterialId) return material;
        const source = getOfficialMaterial(material.officialMaterialId);
        if (!source || ((material.version || 1) === source.version && material.content === source.content && material.name === source.name)) return material;
        changed = true;
        const selectedPaths = new Set(material.officialFiles?.map((file) => file.path) || []);
        const officialFiles = selectedPaths.size ? source.files.filter((file) => selectedPaths.has(file.path)) : source.files;
        return { ...structuredClone(source), id: source.id, officialMaterialId: source.id, officialFiles: structuredClone(officialFiles), purpose: material.purpose || source.purpose || "reference", createdAt: material.createdAt || source.createdAt };
      });
    });
    return changed;
  }
}
