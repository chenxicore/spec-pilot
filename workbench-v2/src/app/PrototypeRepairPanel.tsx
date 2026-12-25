import { Alert } from "antd";
import { WorkbenchButton, WorkbenchViewport, WorkbenchCheckbox, WorkbenchDisclosure, WorkbenchTextArea } from "./antd-controls";
import { useEffect, useRef, useState } from "react";
import { RefreshCw, Wrench } from "lucide-react";
import type { Deliverable, ImprovementRun, PrototypeRepairActivity } from "../../../src/domain/project/types";
import { visualReviewManualConfirmation } from "../../../src/domain/project/prototypeReviewPolicy";
import { getDeliverableVersions, getImprovementRuns, getProjectDeliverables, getPrototypeRepairJobs, startPrototypeRepair, startPrototypeVisualReview } from "./api";

function isPrototypeCodeFile(file: { path: string; mimeType: string }) {
  return /^(text\/(?:html|css)|application\/(?:javascript|typescript))$/.test(file.mimeType) || /\.(?:html?|css|m?js|ts)$/i.test(file.path);
}

function defaultFunctionalFiles(artifact: Deliverable) {
  const prototype = artifact.artifact;
  if (!prototype) return [];
  const score = (path: string, mimeType: string) => path === prototype.entryPath ? 0 : /javascript|typescript/.test(mimeType) || /\.(?:m?js|ts)$/i.test(path) ? 1 : mimeType === "text/css" || /\.css$/i.test(path) ? 2 : mimeType === "text/html" || /\.html?$/i.test(path) ? 3 : 4;
  return prototype.files
    .filter(isPrototypeCodeFile)
    .sort((left, right) => score(left.path, left.mimeType) - score(right.path, right.mimeType) || left.path.localeCompare(right.path))
    .slice(0, 8)
    .map((file) => file.path);
}

export function PrototypeRepairPanel({ projectId, artifact, onUpdated }: { projectId: string; artifact: Deliverable; onUpdated: (value: Deliverable) => void }) {
  const review = artifact.artifact?.visualReview;
  const repair = artifact.artifact?.repair;
  const pendingReview = artifact.artifact?.visualReviewPending;
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [before, setBefore] = useState<Deliverable>();
  const [loading, setLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [retry, setRetry] = useState(0);
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [jobRefresh, setJobRefresh] = useState(0);
  const [jobMessage, setJobMessage] = useState("");
  const [activity, setActivity] = useState<PrototypeRepairActivity>();
  const [running, setRunning] = useState(false);
  const [checkingJobs, setCheckingJobs] = useState(true);
  const [improvementRun, setImprovementRun] = useState<ImprovementRun>();
  const [functionalRequest, setFunctionalRequest] = useState("");
  const [functionalFiles, setFunctionalFiles] = useState<string[]>(() => defaultFunctionalFiles(artifact));
  const [functionalInteractionIds, setFunctionalInteractionIds] = useState("");
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const updatedRef = useRef(onUpdated);
  updatedRef.current = onUpdated;
  const notifiedJob = useRef("");
  const findings = review?.findings || [];
  const manualConfirmation = visualReviewManualConfirmation(review);
  const textOnlyReview = Boolean(review && !manualConfirmation && findings.length === 0 && review.issues.length > 0);
  const repairableFindings = findings.filter(finding => !finding.resolution || finding.resolution === "code");
  const contextualFindings = findings.filter(finding => finding.resolution === "asset" || finding.resolution === "preference");
  const reviewFailed = review?.overall === "failed" || Boolean(review && Object.values(review.checks).some(check => check.status === "failed"));
  const reviewLabel = reviewFailed ? "未通过" : review?.stateEvidence?.missing.length ? "待补状态证据" : manualConfirmation ? "待人工核对" : review?.overall === "attention" || findings.length ? "需关注" : "通过";
  const reviewCounts = [
    repairableFindings.length ? `${repairableFindings.length} 项代码问题` : "",
    findings.some(finding => finding.resolution === "asset") ? `${findings.filter(finding => finding.resolution === "asset").length} 项素材缺口` : "",
    findings.some(finding => finding.resolution === "preference") ? `${findings.filter(finding => finding.resolution === "preference").length} 项待确认取舍` : ""
  ].filter(Boolean);
  const brief = artifact.artifact?.brief;
  const functionalCodeFiles = artifact.artifact?.files.filter(isPrototypeCodeFile) || [];
  const hostChecks = artifact.artifact?.brief?.version === 2 && artifact.artifact.brief.hostChecks;
  const currentInteractionIds = artifact.artifact?.interactions?.map((interaction) => interaction.id) || [];
  const findingScope = (finding: (typeof findings)[number]) => {
    if (brief?.version !== 2) return [];
    const requirements = brief.interactionRequirements.filter((item) => finding.requirementIds?.includes(item.id)).map((item) => item.label);
    const modules = brief.modules.filter((item) => finding.moduleIds?.includes(item.id)).map((item) => item.title);
    return [...requirements.map((label) => `要求：${label}`), ...modules.map((label) => `模块：${label}`)];
  };
  useEffect(() => {
    setSelected([]); setMessage(""); setBusy(false);
    setFunctionalRequest(""); setFunctionalFiles(defaultFunctionalFiles(artifact)); setFunctionalInteractionIds("");
  }, [projectId, artifact.version, review?.checkedAt]);
  useEffect(() => {
    let active = true;
    setBefore(undefined); setHistoryError(""); setLoading(Boolean(repair));
    if (repair) void getDeliverableVersions(projectId, "prototype").then(({ versions }) => {
      if (active) setBefore(versions.find(item => item.version === repair.baseVersion));
    }).catch(() => { if (active) setHistoryError("历史版本读取失败"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, artifact.version, repair?.baseVersion, retry]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    setRunning(false); setCheckingJobs(true); setJobMessage(""); setActivity(undefined); setImprovementRun(undefined);
    async function poll() {
      let delay = 15_000;
      try {
        const { jobs } = await getPrototypeRepairJobs(projectId);
        if (!active) return;
        const job = jobs[0];
        // Optional detail must not mask the authoritative job state.
        try {
          const { runs } = await getImprovementRuns(projectId);
          if (!active) return;
          const currentVersion = artifact.version || 1;
          setImprovementRun(
            runs.find(run => run.jobId === job?.id && (job?.status === "running" || job?.resultVersion === currentVersion || job?.baseVersion === currentVersion))
            || runs.find(run => run.candidateVersion === currentVersion)
            || runs.find(run => run.baseVersion === currentVersion)
          );
        } catch { if (active) setImprovementRun(undefined); }
        if (!active) return;
        setCheckingJobs(false);
        setRunning(job?.status === "running");
        setActivity(job && (job.status === "running" || job.baseVersion === (artifact.version || 1) || job.resultVersion === (artifact.version || 1)) ? job.activity : undefined);
        if (job?.status === "running") {
          delay = 2000;
          const labels = { preparing: "准备上下文", editing: "修改文件", validating: "校验交互契约", reviewing: "截图与视觉评审", saving: "保存版本" };
          const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(job.startedAt)) / 1000));
          setJobMessage("任务 " + job.id.slice(0, 8) + " · " + labels[job.phase] + " · 已运行 " + seconds + " 秒");
        } else if (job?.status === "failed" || job?.status === "interrupted") {
          setJobMessage((job.status === "interrupted" ? "任务已中断" : job.kind === "visual-review" ? "视觉复评失败" : "修复失败") + " · " + job.error?.code + "：" + job.error?.message);
        } else if (job?.status === "completed") {
          setJobMessage(job.kind === "visual-review" ? "v" + job.resultVersion + " 视觉评审已结束" : "已保存 v" + job.resultVersion + "；待视觉复评与交互验收");
          if (((job.resultVersion || 0) > (artifact.version || 1) || (job.kind === "visual-review" && job.resultVersion === (artifact.version || 1))) && notifiedJob.current !== job.id) {
            const { deliverables } = await getProjectDeliverables(projectId);
            if (!active) return;
            const refreshed = deliverables.find(item => item.id === "prototype");
            if (refreshed) { notifiedJob.current = job.id; updatedRef.current(refreshed); }
          }
        }
      } catch {
        delay = 5000;
        if (active) {
          setCheckingJobs(true);
          setJobMessage("任务状态读取失败，正在重试；这不代表后台任务已停止。");
        }
      }
      if (active) timer = setTimeout(() => void poll(), delay);
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [projectId, artifact.version, artifact.status, artifact.prototypeValidation?.checkedAt, review?.checkedAt, jobRefresh]);

  async function submit() {
    if (!review || !selected.length || busy || running || checkingJobs) return;
    setBusy(true); setMessage("");
    try {
      const { job } = await startPrototypeRepair(projectId, { version: artifact.version || 1, reviewCheckedAt: review.checkedAt, findingIds: selected });
      if (projectRef.current !== projectId) return;
      setRunning(job.status === "running");
      setJobRefresh(value => value + 1);
    }
    catch (error) { if (projectRef.current === projectId) setMessage(error instanceof Error ? error.message : "局部修复失败"); }
    finally { if (projectRef.current === projectId) setBusy(false); }
  }
  async function reviewOnly() {
    if (busy || running || checkingJobs) return;
    setBusy(true); setMessage("");
    try {
      const { job } = await startPrototypeVisualReview(projectId, artifact.version || 1);
      if (projectRef.current !== projectId) return;
      setRunning(job.status === "running");
      setJobRefresh(value => value + 1);
    } catch (error) { if (projectRef.current === projectId) setMessage(error instanceof Error ? error.message : "评审启动失败"); }
    finally { if (projectRef.current === projectId) setBusy(false); }
  }
  async function submitFunctionalRepair() {
    if (busy || running || checkingJobs) return;
    const request = functionalRequest.trim();
    const interactionIds = functionalInteractionIds.split(/[\n,]+/).map((id) => id.trim()).filter(Boolean);
    const uniqueInteractionIds = [...new Set(interactionIds)];
    if (request.length < 10 || request.length > 4000) return setMessage("功能验收目标需填写 10 到 4000 个字符");
    if (!functionalFiles.length || functionalFiles.length > 8) return setMessage("请选择 1 到 8 个允许修改的代码文件");
    if (!interactionIds.length || interactionIds.length > 24) return setMessage("请填写 1 到 24 个验收场景 ID");
    if (uniqueInteractionIds.length !== interactionIds.length) return setMessage("验收场景 ID 不能重复");
    if (hostChecks && interactionIds.some(id => !currentInteractionIds.includes(id))) return setMessage("请选择当前原型已有的验收场景");
    if (interactionIds.some((id) => id.length > 80)) return setMessage("每个验收场景 ID 最多 80 个字符");
    setBusy(true); setMessage("");
    try {
      const { job } = await startPrototypeRepair(projectId, { version: artifact.version || 1, request, filePaths: functionalFiles, interactionIds });
      if (projectRef.current !== projectId) return;
      setFunctionalRequest(""); setFunctionalInteractionIds(""); setFunctionalFiles(defaultFunctionalFiles(artifact));
      setRunning(job.status === "running");
      setJobRefresh(value => value + 1);
    } catch (error) { if (projectRef.current === projectId) setMessage(error instanceof Error ? error.message : "功能验收补充失败"); }
    finally { if (projectRef.current === projectId) setBusy(false); }
  }
  return <section className="prototype-repair-panel" aria-label="原型局部修复">
    <header><strong>{pendingReview ? "当前版本待视觉复评" : "版本视觉评审"}</strong><WorkbenchButton type="button" className="ghost-button" disabled={busy || running || checkingJobs} onClick={() => void reviewOnly()}><RefreshCw size={14} />复评当前版本</WorkbenchButton></header>
    {pendingReview && <p role="status">{pendingReview.reason}</p>}
    {!pendingReview && review && <p role="status">视觉评审：{reviewLabel}{reviewCounts.length > 0 ? ` · ${reviewCounts.join(" · ")}` : ""}</p>}
    {manualConfirmation && <p role="status">{manualConfirmation.reason} 当前无可执行的代码修复项。</p>}
    {review?.stateEvidence?.missing.length ? <p role="status">必需状态截图已采集 {review.stateEvidence.capturedCount}/{review.stateEvidence.expectedCount}；{review.stateEvidence.missing.length} 项缺失，先核对交互映射或截图采集原因。</p> : null}
    {textOnlyReview && <p role="status">评审有文字问题，但未给出可定位的代码问题；自动修复未启动。请复评补齐受影响位置与证据，再定向修复。</p>}
    {repairableFindings.length > 0 && <><header><strong>局部修复</strong><span>一次处理一个问题（{selected.length}/1）</span></header><p className="prototype-repair-note">每轮只生成一个候选版本；完成后可继续处理下一个问题，避免多个修改相互影响。</p><fieldset disabled={busy || running || checkingJobs}>{repairableFindings.slice(0, 8).map(finding => <WorkbenchCheckbox key={finding.id} checked={selected.includes(finding.id)} onChange={event => setSelected(event.target.checked ? [finding.id] : [])} ><span><strong>{finding.issue}</strong><small>{finding.severity} · {finding.viewport || "both"} · {finding.resolutionInferred || !finding.resolution ? "代码分类待确认" : "代码"}</small>{findingScope(finding).length > 0 && <small className="prototype-finding-scope">{findingScope(finding).join(" · ")}</small>}<em>{finding.recommendation || finding.evidence}</em></span></WorkbenchCheckbox>)}</fieldset><WorkbenchButton type="button" className="primary-button" disabled={busy || running || checkingJobs || !selected.length} onClick={() => void submit()}><Wrench size={14} />{busy || running ? "任务进行中…" : "修复当前问题"}</WorkbenchButton></>}
    {contextualFindings.length > 0 && <div className="prototype-repair-context"><strong>需要补充或确认</strong>{contextualFindings.slice(0, 8).map(finding => <p key={finding.id}><span>{finding.resolution === "asset" ? "素材" : "取舍"}</span>{finding.issue} · {finding.recommendation || finding.evidence}</p>)}</div>}
    {functionalCodeFiles.length ? <WorkbenchDisclosure className="prototype-functional-repair" summary={<>高级修复：限定代码文件与验收场景</>}>
      <header><strong>补充功能验收</strong><span>在当前 v{artifact.version || 1} 上定向修复</span></header>
      <p>{hostChecks ? "选择已有场景，修复后将重新验证其业务结果。要改变预期行为，请在项目对话中提出。" : "已有场景 ID 可更新；尚不存在的 ID 会作为新场景创建。任务保存前必须通过真实浏览器交互检查。"}</p>
      <fieldset disabled={busy || running || checkingJobs}>
        <label className="prototype-functional-field"><span>功能与验收目标</span><WorkbenchTextArea aria-label="功能与验收目标" value={functionalRequest} maxLength={4000} placeholder="例如：补齐采购入库后库存增加，并验证刷新后状态仍保留。" onChange={(event) => setFunctionalRequest(event.target.value)} /></label>
        <div className="prototype-functional-files"><strong>允许修改的代码文件（最多 8 个）</strong>{functionalCodeFiles.map((file) => <WorkbenchCheckbox key={file.path} checked={functionalFiles.includes(file.path)} onChange={(event) => setFunctionalFiles((paths) => event.target.checked ? paths.length < 8 ? [...paths, file.path] : paths : paths.filter((path) => path !== file.path))} ><code>{file.path}</code></WorkbenchCheckbox>)}</div>
        <label className="prototype-functional-field"><span>验收场景 ID（逗号或换行分隔）</span><WorkbenchTextArea aria-label="验收场景 ID" value={functionalInteractionIds} placeholder="purchase-receive-desktop&#10;purchase-receive-mobile" onChange={(event) => setFunctionalInteractionIds(event.target.value)} /><small>{hostChecks ? "从下列场景中选择 1–24 个。" : "可填写当前契约中没有的新 ID；每个 ID 最多 80 字符，共 1–24 个。"}</small>{currentInteractionIds.length > 0 && <small className="prototype-current-interactions">当前已有：{(hostChecks ? currentInteractionIds : currentInteractionIds.slice(0, 8)).join("、")}{!hostChecks && currentInteractionIds.length > 8 ? ` 等 ${currentInteractionIds.length} 条` : ""}</small>}</label>
      </fieldset>
      <WorkbenchButton type="button" className="primary-button" disabled={busy || running || checkingJobs} onClick={() => void submitFunctionalRepair()}><Wrench size={14} />{busy || running ? "任务进行中…" : "启动功能验收修复"}</WorkbenchButton>
    </WorkbenchDisclosure> : null}
    {jobMessage && <p role="status">{jobMessage}</p>}
    {activity && <p className="prototype-repair-note" aria-label="最近执行活动">最近活动：{activity.summary} · <time dateTime={activity.at}>{new Date(activity.at).toLocaleTimeString()}</time></p>}
    {improvementRun && <div className="prototype-improvement-run" role="status"><strong>改进轮次 · {improvementRun.status === "promoted" ? "已晋升" : improvementRun.status === "failed" ? "已失败，旧版本保留" : improvementRun.status === "interrupted" ? "已中断" : improvementRun.status === "running" ? "进行中" : improvementRun.status === "validated" ? "验证通过，待批准" : improvementRun.status === "awaiting-validation" ? "候选已保存，待验证" : "排队中"}</strong><span>基线 v{improvementRun.baseVersion}{improvementRun.candidateVersion ? ` → 候选 v${improvementRun.candidateVersion}` : ""} · {improvementRun.acceptanceChecks.length} 项必需检查</span>{improvementRun.evidence.after?.length ? <small>证据：{improvementRun.evidence.after.join(" · ")}</small> : null}{improvementRun.evidence.regressions?.length ? <small className="prototype-improvement-error">检查问题：{improvementRun.evidence.regressions.join("；")}</small> : null}</div>}
    {message && <p role="status">{message}</p>}
    {repair && <div className="prototype-repair-result">
      <header><strong>v{repair.baseVersion} → v{artifact.version} 修改记录</strong><span>{repair.changedFiles.length} 个文件变化</span></header>
      {repair.validationImpact && <p className="prototype-repair-impact">{repair.validationImpact.fullRevalidation ? "共享或未映射变化：需要完整重验" : `影响 ${repair.validationImpact.affectedInteractionIds.length} 条交互，已保留 ${repair.validationImpact.preservedInteractionIds.length} 条交互证据`}</p>}
      <ul>{repair.findings.map(finding => <li key={finding.id}>{finding.issue}</li>)}</ul>
      <div className="prototype-repair-files">{repair.changedFiles.map(path => <code key={path}>{path}</code>)}</div>
      <WorkbenchViewport label="截图对比尺寸" value={viewport} onChange={setViewport} devices={["desktop", "mobile"]} />
      <div className="prototype-repair-comparison">{([['修改前', before], ['修改后', artifact]] as const).map(([label, item]) => {
        const shots = item?.artifact?.visualReview?.screenshots.filter(shot => shot.viewport === viewport) || [];
        return <section key={label} aria-label={`${label}截图`}><strong>{label} · v{label === "修改前" ? repair.baseVersion : artifact.version}</strong>
          {label === "修改前" && loading ? <p role="status">正在读取历史版本…</p> : label === "修改前" && historyError ? <><Alert type="error" title={<>{historyError}</>} /><WorkbenchButton type="button" className="ghost-button" onClick={() => setRetry(value => value + 1)}>重试</WorkbenchButton></> : shots.length ? shots.map((shot, index) => <figure key={`${shot.viewport}-${shot.width}-${index}`}>
            <img src={shot.dataUrl} width={shot.width} height={shot.height} alt={`${label}${viewport === "desktop" ? "桌面" : "手机"}截图`} /><figcaption>{shot.width} × {shot.height}</figcaption>
          </figure>) : <p>{label === "修改前" && !before ? "原始版本已不在历史记录中" : "当前尺寸暂无截图记录"}</p>}
        </section>;
      })}</div>
    </div>}
  </section>;
}
