import { reviseHostChecks } from "./provider-proposal-handoff";
import { callModelJson } from "./provider-model-client";
import { runCliJson } from "./provider-cli";
import { generationBudget } from "./provider-generation-budget";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { AppSettings, Deliverable, Project, PrototypeBrief, PrototypeGenerationContext, PrototypeRepairProgress, PrototypeVisualFinding, PrototypeVisualReview, WorkflowSkillSnapshot } from "../domain/project/types";
import { MAX_PROTOTYPE_INTERACTIONS } from "../domain/project/types";
import { checkGeneratedPrototype } from "../server/prototypeGenerationCheck";
import { distillRuleProposals, evolutionProposalsPath, evolutionSamplesPath, readEvolutionSamples, recordEvolutionSample, saveEvolutionProposals } from "./evolutionDistillation.js";
import { composeEnabledMcpInstructions } from "./mcpClient";
import { prototypeRunRoot } from "./projectServiceHelpers";
import { prototypeWiringSnapshot } from "./prototypeQuality";
import { fallbackPrototypeBrief, preparePrototypeWorkspace, prototypeBehaviorImplementationInstruction, prototypeCandidateChanged, prototypeRepairAssertionRequirements, prototypeStateScenarioInstruction, readAndRepairPrototype, restorePrototypeCandidate, seedTargetedPrototypeCandidate } from "./prototypeWorkspaceIO.js";
import { runPrototypeStudio, shouldPreservePrototypeAfterVisualRepairFailure } from './provider-cli';
import { type RoutedAgentProfile, PROTOTYPE_QUALITY_REPAIR_TIMEOUT_MS, PROTOTYPE_VISUAL_REPAIR_TIMEOUT_MS, providerSource } from './provider-config';
import { prototypeStudioPrompt } from './provider-prompts';
import { deliverableItemsSchema } from './provider-protocol';
import { finalizePrototypeWorkspace } from './provider-prototype-workspace';
import { resolveProvider } from './provider-readiness';
import { ProviderRuntimeError, throwIfCancelled } from './provider-runtime-error';
import { prototypeVisualRepairPrompt, reviewGeneratedPrototypeVisuals, visualReviewImproved, visualReviewNeedsAutomaticRepair, visualReviewRepairDocument } from './provider-visual-review';
import { appendRepairLedgerEntry, diffPrototypeCandidateFiles, formatRepairLedgerForPrompt, prototypeRepairLedgerPath, readRepairLedger } from "./repairLedger.js";
import { composeWorkflowInstructions, getWorkflowStageContext, projectSkillContext } from "./workflowRegistry";

export async function generatePrototypeArtifactWithProvider(executionProvider: RoutedAgentProfile, reviewProvider: RoutedAgentProfile | undefined, settings: AppSettings, project: Project, deliverables: z.infer<typeof deliverableItemsSchema>, revision?: string, generationContext?: PrototypeGenerationContext, previousArtifact?: Deliverable["artifact"], brief?: PrototypeBrief, prototypeWorkflow?: WorkflowSkillSnapshot, reviewWorkflow?: WorkflowSkillSnapshot, options: { deferVisualReview?: boolean; deadlineAt?: number; targetedRepair?: boolean; seedFromPrevious?: boolean; repairFindings?: PrototypeVisualFinding[]; onProgress?: (progress: PrototypeRepairProgress) => void; signal?: AbortSignal } = {}) {
  const budget = generationBudget(options.signal, options.deadlineAt);
  options = { ...options, signal: budget.signal };
  const workspace = join(prototypeRunRoot(project.id), `${Date.now()}-${randomUUID().slice(0, 8)}`);
  let completed = false;
  try {
    mkdirSync(workspace, { recursive: true });
    const reportActivity = (summary: string) => {
      if (!options.signal?.aborted) options.onProgress?.({ phase: "editing", workspace, activity: { summary, at: new Date().toISOString() } });
    };
    options.onProgress?.({ phase: "preparing", workspace });
    const effectiveBrief = brief || fallbackPrototypeBrief(project);
    const editingSkill = prototypeWorkflow || getWorkflowStageContext("prototype", projectSkillContext(project, "prototype"), settings).snapshot;
    const referenceImagePaths = preparePrototypeWorkspace(workspace, project, deliverables, generationContext, previousArtifact, effectiveBrief, editingSkill, Boolean(options.targetedRepair));
    if ((options.targetedRepair || options.seedFromPrevious) && previousArtifact) seedTargetedPrototypeCandidate(workspace);
    const hostChecks = effectiveBrief.version === 2 && effectiveBrief.hostChecks;
    options.onProgress?.({ phase: "editing", workspace });
    try {
      const prompt = hostChecks ? `阅读 PROJECT.md 和 prototype-brief.json。在 artifact/ 实现业务和 hostChecks 约定的控件与可观察结果。保留已选样板布局、设计体系和素材。有当前候选时按要求局部编辑。\n${revision || ""}` : options.targetedRepair
        ? `这是现有制品的局部文件修复，不是重新设计。系统已经把 current-artifact/ 原子复制为 artifact/ 初始候选；直接在 artifact/ 原地修改，禁止重新复制或清空目录。只读 PROJECT.md、prototype-brief.json 和本次涉及文件，只处理下面的问题；未涉及文件和交互 ID 原样保留。更新受影响的交互步骤与断言，并同步维护其 moduleIds/fileDependencies；共享文件必须保留在所有依赖它的交互中，最多 ${MAX_PROTOTYPE_INTERACTIONS} 个交互。viewports 只能写在交互上，禁止写在单个 step 上；当桌面和手机需要不同前置步骤时，拆成带 -desktop / -mobile 稳定 ID 的两条交互，并分别声明 viewports。缺失的必需输入记录为产品缺口，不编造事实或资产。面向用户的结果必须符合 Prototype Brief；本地、预览、模拟或测试相关文案仅在它们确实属于该产品时出现。成功状态必须呈现符合业务的持久结果、状态、标识或明确下一步。集合空状态必须由真实业务动作可达并能一步恢复，不要为了测试增加虚假分类。写完文件立即结束，由系统独立截图复评，不自行开启评审循环。\n\n${revision || ""}`
        : prototypeStudioPrompt(project, revision, generationContext, { hasPreviousArtifact: Boolean(previousArtifact && options.seedFromPrevious), starterSeeded: !previousArtifact && existsSync(join(workspace, "artifact", "index.html")), brief: effectiveBrief }) + composeEnabledMcpInstructions(settings) + (referenceImagePaths.length ? "\n本次附有与 VISUAL-INPUTS.json 一一对应的真实原型图片。先观察图片并继承其布局结构、视觉层级和组件特征，再按 Prototype Brief 补齐真实可运行交互；不要把截图里未展示的业务细节当成事实。" : "");
      const terminalEvidence = options.targetedRepair ? prototypeRepairAssertionRequirements(previousArtifact?.interactions) : [];
      const scopedPrompt = hostChecks ? prompt : (options.targetedRepair ? prototypeBehaviorImplementationInstruction(effectiveBrief) + prototypeStateScenarioInstruction(effectiveBrief) + (terminalEvidence.length ? `\n冻结终态业务证据 assertionRequirements：${JSON.stringify(terminalEvidence)}。保留原输入值，在最后一次实际操作之后核对完整结果；可迁移结果选择器或追加断言，不以通用前缀、输入框回显或更早结果替代。\n` : "") : "") + prompt + composeWorkflowInstructions(editingSkill, "workspace");
      await runPrototypeStudio(executionProvider, settings, workspace, scopedPrompt, options.targetedRepair || hostChecks ? budget.stageTimeout(240_000) : budget.initialEditTimeout(), options.targetedRepair || hostChecks ? 1 : undefined, options.signal, referenceImagePaths, reportActivity);
    } catch (error) {
      throwIfCancelled(options.signal);
      if (hostChecks) throw error;
      await recoverPrototypeEditTimeout(error, workspace, Boolean(options.targetedRepair), () => runPrototypeStudio(executionProvider, settings, workspace, "当前 artifact/ 已经有原型页面，但上一轮在收尾前超时。不要重新设计、删除或重写任何页面，不要读取无关文件。只读取 artifact/ 下 HTML 的交互元素，为当前真实存在且可操作的 3-8 个按钮、链接、表单或状态写入 artifact/specpilot-interactions.json，并将现有 prototype-brief.json 原样复制为 artifact/specpilot-brief.json（没有可复制内容时不创建该文件）。交互契约中的 selector、文字和状态必须来自当前 HTML。写完两个文件后立即结束。", budget.recoveryTimeout(), 1, options.signal, [], reportActivity));
    }
    const readAndRepair = () => {
      throwIfCancelled(options.signal);
      options.onProgress?.({ phase: "validating", workspace });
      const requiredWiring = options.targetedRepair && previousArtifact && (project.analysis.projectKind === "existing-project" || project.type === "existing")
        ? prototypeWiringSnapshot(previousArtifact)
        : undefined;
      return readAndRepairPrototype(workspace, (prompt) => runPrototypeStudio(executionProvider, settings, workspace, prompt, budget.stageTimeout(PROTOTYPE_QUALITY_REPAIR_TIMEOUT_MS), 1, options.signal, [], reportActivity), { previousSecurityFiles: options.targetedRepair || options.seedFromPrevious ? previousArtifact?.files : undefined, brief: effectiveBrief, generationContext, project, repairRequest: options.targetedRepair ? revision : undefined, repairFindings: options.targetedRepair ? options.repairFindings : undefined, frozenInteractions: options.targetedRepair ? previousArtifact?.interactions : undefined, requiredInteractionIds: options.targetedRepair ? previousArtifact?.interactions?.map(item => item.id) : undefined, requiredWiring, signal: options.signal, checkRuntime: async (artifact, checkOptions) => {
        const result = await checkGeneratedPrototype(artifact, { signal: options.signal, evidenceDirectory: join(workspace, "runtime-check"), timeoutMs: checkOptions?.diagnostic ? 30_000 : undefined, diagnostic: checkOptions?.diagnostic });
        return result.issues;
      } });
    };
    let artifact = await readAndRepair();
    if (options.targetedRepair || options.deferVisualReview || hostChecks) {
      budget.remaining();
      completed = true;
      return { ...artifact, visualReviewPending: { requestedAt: new Date().toISOString(), reason: "已完成生成阶段的运行检查，待独立视觉复评" } };
    }
    options.onProgress?.({ phase: "reviewing", workspace });
    reviewProvider ??= await resolveProvider(settings, "testing", "review");
    let visualReview: PrototypeVisualReview | undefined;
    let visualRepairUnavailable: string | undefined;
    try {
      visualReview = await reviewGeneratedPrototypeVisuals(reviewProvider, settings, project, workspace, artifact, reviewWorkflow, options.signal);
    } catch (error) {
      throwIfCancelled(options.signal);
      if (!shouldPreservePrototypeAfterVisualRepairFailure(error)) throw error;
      visualRepairUnavailable = error instanceof Error ? error.message.split("\n").slice(-1)[0] : String(error);
    }
    // Full generation retains its visual improvement loop; scoped repairs return above.
    const maxVisualRepairAttempts = 2;
    const ledgerPath = prototypeRepairLedgerPath(workspace);
    for (let attempt = 1; visualReview && visualReviewNeedsAutomaticRepair(visualReview) && attempt <= maxVisualRepairAttempts; attempt += 1) {
      const previousReview = visualReview;
      writeFileSync(join(workspace, "VISUAL-REVIEW.md"), visualReviewRepairDocument(previousReview, attempt), "utf8");
      const visualLedger = appendRepairLedgerEntry(ledgerPath, {
        stage: "prototype-visual",
        code: "PROTOTYPE_VISUAL_REPAIR",
        summary: previousReview.issues.slice(0, 4).join("；") || "视觉评审存在需修复代码项",
        modifiedFiles: diffPrototypeCandidateFiles(workspace)
      });
      const visualLedgerSection = formatRepairLedgerForPrompt(visualLedger);
      const visualCheckpoint = join(workspace, ".visual-repair-checkpoint");
      rmSync(visualCheckpoint, { recursive: true, force: true });
      cpSync(join(workspace, "artifact"), visualCheckpoint, { recursive: true, force: true, preserveTimestamps: true });
      try {
        await runPrototypeStudio(executionProvider, settings, workspace, prototypeVisualRepairPrompt(previousReview, artifact) + visualLedgerSection, budget.stageTimeout(PROTOTYPE_VISUAL_REPAIR_TIMEOUT_MS), 1, options.signal, [], reportActivity);
      } catch (error) {
        restorePrototypeCandidate(workspace, visualCheckpoint, ".failed-visual-repair");
        throwIfCancelled(options.signal);
        if (!shouldPreservePrototypeAfterVisualRepairFailure(error)) throw error;
        visualRepairUnavailable = error instanceof Error ? error.message.split("\n").slice(-1)[0] : String(error);
        break;
      }
      try {
        artifact = await readAndRepair();
        rmSync(visualCheckpoint, { recursive: true, force: true });
      } catch (error) {
        restorePrototypeCandidate(workspace, visualCheckpoint, ".failed-visual-repair");
        throwIfCancelled(options.signal);
        visualRepairUnavailable = error instanceof Error ? error.message.split("\n")[0] : String(error);
        break;
      }
      try {
        visualReview = await reviewGeneratedPrototypeVisuals(reviewProvider, settings, project, workspace, artifact, reviewWorkflow, options.signal);
      } catch (error) {
        throwIfCancelled(options.signal);
        if (!shouldPreservePrototypeAfterVisualRepairFailure(error)) throw error;
        visualRepairUnavailable = error instanceof Error ? error.message.split("\n").slice(-1)[0] : String(error);
        visualReview = undefined;
        break;
      }
      if (visualReview && !visualReviewImproved(previousReview, visualReview)) {
        visualReview = { ...visualReview, recommendations: [...visualReview.recommendations, "自动修复已停止：复评中的代码问题重复或严重度没有下降，请人工确认需求或输入后再继续。"].slice(0, 12) };
        break;
      }
    }
    if (visualRepairUnavailable && visualReview) {
      visualReview = { ...visualReview, recommendations: [...visualReview.recommendations, `自动视觉修复暂不可用，已保留当前制品和评审问题：${visualRepairUnavailable}`].slice(0, 12) };
    } else if (visualReview?.overall === "failed" && visualReviewNeedsAutomaticRepair(visualReview)) {
      throw new ProviderRuntimeError("PROTOTYPE_VISUAL_REVIEW_FAILED", `原型视觉评审仍未通过：${visualReview.issues.slice(0, 4).join("；")}`);
    }
    budget.remaining();
    completed = true;
    try {
      const ledger = readRepairLedger(prototypeRepairLedgerPath(workspace));
      if (ledger.entries.length >= 2 && visualReview?.overall === "passed") {
        recordEvolutionSample(evolutionSamplesPath(), {
          projectId: project.id,
          projectName: project.name,
          targetKind: "prototype",
          targetIdentifier: artifact.entryPath || "index.html",
          source: "multi-attempt-repair",
          repairAttempts: ledger.entries.length,
          initialErrors: ledger.entries.map((e) => `${e.stage}: ${e.summary}`),
          resolvedDiffSummary: artifact.files.map((f) => f.path),
          context: {
            skillName: "interactive-prototype",
            starterId: generationContext?.starter?.id,
            projectKind: project.analysis?.projectKind,
            capabilities: projectSkillContext(project, "prototype").capabilities
          }
        });
        const samples = readEvolutionSamples(evolutionSamplesPath());
        const proposals = distillRuleProposals(samples);
        saveEvolutionProposals(evolutionProposalsPath(), proposals);
      }
    } catch { /* evolution sample recording is non-blocking */ }
    return {
      ...artifact,
      ...(visualReview ? { visualReview } : {
        visualReviewPending: {
          requestedAt: new Date().toISOString(),
          reason: `视觉复评暂不可用（${visualRepairUnavailable || "服务未就绪"}），已保留通过质量门禁的完整原型`
        }
      })
    };
  } catch (error) {
    if (error instanceof ProviderRuntimeError && error.diagnostic) {
      try {
        writeFileSync(join(workspace, "PROVIDER-FAILURE.md"), `# Provider failure\n\nCode: ${error.code}\n\nMessage: ${error.message}\n\n## Diagnostic tail\n\n\`\`\`text\n${error.diagnostic}\n\`\`\`\n`, "utf8");
      } catch { /* keep the original failure when diagnostics cannot be persisted */ }
    }
    if (error instanceof ProviderRuntimeError && !error.workspace) {
      const enriched = new ProviderRuntimeError(error.code, error.message, workspace, error.diagnostic);
      enriched.stack = error.stack;
      throw enriched;
    }
    throw error;
  } finally {
    budget.dispose();
    // Scoped candidates still need service-level version/scope checks. Keep
    // their files and runtime evidence for recovery if promotion is rejected.
    // Failed full generations are also evidence: retain them for diagnosis and
    // targeted recovery instead of deleting the candidate on the error path.
    finalizePrototypeWorkspace(workspace, Boolean(options.targetedRepair || options.deferVisualReview), completed);
  }
}

export function prototypeRepairContext(context: PrototypeGenerationContext | undefined, request: string): PrototypeGenerationContext | undefined {
  if (!context) return undefined;
  // Legacy versions store resource references without file snapshots. Preserve
  // references but use current-artifact as the only source, never today's catalog.
  const resource = (item: NonNullable<PrototypeGenerationContext["starter"]>) => ({ ...item, files: Array.isArray(item.files) ? item.files : [] });
  return { ...context, variantCount: 1, request,
    starter: context.starter ? resource(context.starter) : undefined,
    designSystem: context.designSystem ? resource(context.designSystem) : undefined,
    assetPacks: (context.assetPacks || []).map(resource)
  };
}

export async function revisePrototypeDeliverableWithProvider(project: Project, settings: AppSettings, deliverables: Deliverable[], request: string, baseVersion?: number, onProgress?: (progress: PrototypeRepairProgress) => void, signal?: AbortSignal): Promise<Deliverable> {
  signal?.throwIfAborted();
  const current = deliverables.find(item => item.id === "prototype");
  if (!current?.artifact) throw new ProviderRuntimeError("PROTOTYPE_ARTIFACT_INVALID", "当前项目缺少原型文件");
  const executionProvider = await resolveProvider(settings, "implementation", "execution");
  let brief = current.artifact.brief;
  const budget = generationBudget(signal);
  try {
    if (brief?.version === 2 && brief.hostChecks) {
      const planner = await resolveProvider(settings, "planning", "thinking");
      brief = await reviseHostChecks(project, brief, current.artifact.generationContext, request, prompt =>
        planner.kind === "model" ? callModelJson(planner, settings, prompt, budget.signal) : runCliJson(planner, settings, prompt, "read-only", budget.signal, 1));
    }
    const reviewProvider = brief?.version === 2 && brief.hostChecks ? undefined : await resolveProvider(settings, "testing", "review");
    const workflow = getWorkflowStageContext("prototype", projectSkillContext(project, "prototype"), settings);
    const reviewWorkflow = getWorkflowStageContext("verification", projectSkillContext(project, "verification"), settings);
    const context = prototypeRepairContext(current.artifact.generationContext, request);
    const versionedRequest = baseVersion ? `基于原型 v${baseVersion} 修改：${request}` : request;
    const generated = await generatePrototypeArtifactWithProvider(executionProvider, reviewProvider, settings, project, deliverables, versionedRequest, context, current.artifact, brief, workflow.snapshot, reviewWorkflow.snapshot, { seedFromPrevious: true, onProgress, signal: budget.signal, deadlineAt: budget.deadlineAt });
    signal?.throwIfAborted();
    return { ...current, prototypeValidation: undefined, artifact: { ...generated, kind: "html", generationContext: context, generatedAt: new Date().toISOString() }, source: { ...providerSource(executionProvider, settings), workflow: workflow.reference } };
  } finally { budget.dispose(); }
}

export async function repairPrototypeWithProvider(project: Project, settings: AppSettings, deliverables: Deliverable[], request: string, onProgress?: (progress: PrototypeRepairProgress) => void, repairFindings: PrototypeVisualFinding[] = [], signal?: AbortSignal): Promise<Deliverable> {
  signal?.throwIfAborted();
  const current = deliverables.find(item => item.id === "prototype");
  if (!current?.artifact) throw new ProviderRuntimeError("PROTOTYPE_ARTIFACT_INVALID", "当前项目缺少原型文件");
  const executionProvider = await resolveProvider(settings, "implementation", "execution");
  const reviewProvider = await resolveProvider(settings, "testing", "review");
  const workflow = getWorkflowStageContext("prototype", projectSkillContext(project, "prototype"), settings);
  const reviewWorkflow = getWorkflowStageContext("verification", projectSkillContext(project, "verification"), settings);
  const context = prototypeRepairContext(current.artifact.generationContext, request);
  const generated = await generatePrototypeArtifactWithProvider(executionProvider, reviewProvider, settings, project, deliverables, request, context, current.artifact, current.artifact.brief, workflow.snapshot, reviewWorkflow.snapshot, { targetedRepair: true, repairFindings, onProgress, signal });
  signal?.throwIfAborted();
  return { ...current, artifact: { ...generated, kind: "html", generationContext: context, generatedAt: new Date().toISOString() }, source: { ...providerSource(executionProvider, settings), workflow: workflow.reference } };
}

export function shouldRecoverPrototypeContract(error: unknown, workspace: string) {
  return error instanceof ProviderRuntimeError && error.code === "AGENT_TIMEOUT" && existsSync(join(workspace, "artifact", "index.html"));
}

export async function recoverPrototypeEditTimeout(error: unknown, workspace: string, targetedRepair: boolean, recoverContract: () => Promise<void>) {
  if (!shouldRecoverPrototypeContract(error, workspace)) throw error;
  // Scoped repairs already inherit the complete contract. Their candidate can
  // proceed directly to the shared quality/runtime gate and its one repair.
  if (targetedRepair) {
    if (!prototypeCandidateChanged(workspace)) throw new ProviderRuntimeError("PROTOTYPE_REPAIR_UNCHANGED", "Agent 超时前未修改原型候选，正式版本已保留");
    return;
  }
  await recoverContract();
}
