import { Tag, Flex } from "antd";
import { WorkbenchSurface, confirmWorkbenchAction, WorkbenchButton, WorkbenchDisclosure, WorkbenchInput, WorkbenchTextArea, WorkbenchUpload } from "./antd-controls";
import { unzipSync } from "fflate";
import { useEffect, useState } from "react";
import type { CompanyTemplate, CompanyTemplateInput } from "../../../src/domain/project/types";
import { deleteCompanyTemplate, getCompanyTemplates, saveCompanyTemplate } from "./api";

const supported = /\.(?:html?|css|scss|js|jsx|mjs|cjs|ts|tsx|vue|svelte|json|md|ya?ml|xml|txt|svg|png|jpe?g|webp|avif|gif|ico|woff2?|ttf)$/i;
const commonSourceFile = /(?:^|\/)(?:Dockerfile|Makefile|LICENSE|README|\.gitignore|\.prettierrc|\.editorconfig|\.env\.example)$/i;
const binaryAssets = /\.(?:png|jpe?g|webp|avif|gif|ico|woff2?|ttf)$/i;
const ignoredSegment = /^(?:node_modules|\.git|dist|build|\.next|coverage|\.DS_Store)$/i;
const maxBytes = 15 * 1024 * 1024;

async function readInput(files: File[]): Promise<CompanyTemplateInput["files"]> {
  const result: CompanyTemplateInput["files"] = [];
  for (const file of files) {
    if (/\.zip$/i.test(file.name)) {
      if (file.size > maxBytes) throw new Error("压缩包超过 15MB");
      let count = 0; let total = 0;
      const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (entry) => {
        if (entry.name.endsWith("/") || entry.name.split("/").some((segment) => ignoredSegment.test(segment))) return false;
        if (!supported.test(entry.name) && !commonSourceFile.test(entry.name)) throw new Error(`ZIP 包含暂不支持的文件：${entry.name}`);
        count += 1; total += entry.originalSize;
        if (count > 120 || entry.originalSize > 8 * 1024 * 1024 || total > maxBytes) throw new Error("ZIP 内文件超过 120 个或解压后超过 15MB");
        return true;
      } });
      for (const [path, content] of Object.entries(entries)) {
        if (path.endsWith("/")) continue;
        if (binaryAssets.test(path)) result.push({ path, mimeType: mime(path), content: toBase64(content), encoding: "base64" });
        else result.push({ path, mimeType: mime(path), content: new TextDecoder().decode(content) });
      }
    } else {
      const path = file.webkitRelativePath || file.name;
      if (path.split("/").some((segment) => ignoredSegment.test(segment))) continue;
      if (!supported.test(path) && !commonSourceFile.test(path)) throw new Error(`暂不支持文件：${path}`);
      const content = new Uint8Array(await file.arrayBuffer());
      if (binaryAssets.test(path)) result.push({ path, mimeType: mime(path), content: toBase64(content), encoding: "base64" });
      else result.push({ path, mimeType: mime(path), content: new TextDecoder().decode(content) });
    }
  }
  if (!result.length || result.length > 120) throw new Error("请选择 1–120 个支持的源码或图片文件");
  if (result.reduce((sum, file) => sum + (file.encoding ? Math.floor(file.content.length * 3 / 4) : new TextEncoder().encode(file.content).length), 0) > maxBytes) throw new Error("模板内容总计不能超过 15MB");
  return result;
}

function toBase64(bytes: Uint8Array) { let output = ""; for (let i = 0; i < bytes.length; i += 8192) output += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(output); }
function mime(path: string) { const ext = path.split(".").pop()?.toLowerCase(); return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif", gif: "image/gif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", svg: "image/svg+xml", html: "text/html", css: "text/css", js: "text/javascript", json: "application/json" } as Record<string, string>)[ext || ""] || "text/plain"; }

export function CompanyTemplateLibrary({ onUse }: { onUse: (template: CompanyTemplate) => void }) {
  const [templates, setTemplates] = useState<CompanyTemplate[]>([]);
  const [name, setName] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [preserve, setPreserve] = useState("技术栈与工程目录\n公司组件、导航布局和设计变量\n基础交互与响应式规则");
  const [replace, setReplace] = useState("演示业务页面与示例数据\n示例品牌文案与占位内容");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const matchingTemplate = templates.find((template) => template.name === name.trim());
  useEffect(() => { let active = true; void getCompanyTemplates().then(({ templates: items }) => { if (active) setTemplates(Array.isArray(items) ? items : []); }).catch((error) => { if (active) setStatus(error instanceof Error ? error.message : "读取失败"); }); return () => { active = false; }; }, []);
  async function save() {
    setBusy(true); setStatus("");
    try {
      const saved = await saveCompanyTemplate({ name: name.trim(), files: await readInput(files), preserve: preserve.split("\n").map((line) => line.trim()).filter(Boolean), replace: replace.split("\n").map((line) => line.trim()).filter(Boolean) });
      setTemplates((current) => [saved, ...current.filter((item) => item.id !== saved.id)]); setFiles([]); setName(""); setStatus(`${saved.name} v${saved.version} 已保存；已有项目继续使用原版本。`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "保存失败"); }
    finally { setBusy(false); }
  }
  async function remove(template: CompanyTemplate) {
    if (!await confirmWorkbenchAction(`删除 ${template.name}？已有项目的模板快照会保留。`)) return;
    setBusy(true);
    try { await deleteCompanyTemplate(template.id); setTemplates((current) => current.filter((item) => item.id !== template.id)); setStatus("模板已从库中删除，历史项目不受影响。"); }
    catch (error) { setStatus(error instanceof Error ? error.message : "删除失败"); }
    finally { setBusy(false); }
  }
  return <section className="company-template-library" aria-label="我的公司模板">
    <Flex className="official-resource-group-heading"><h2>公司前端基座</h2><span>{templates.length} 套</span></Flex>
    <p>上传源码目录、ZIP 或原型图。源码保留工程内目录并供新项目沿用；视觉参考支持 PNG、JPEG、WebP，连同项目单独上传的原型图最多 4 张。保存同名模板会形成新版本，已建项目固定原版本。</p>
    <div className="company-template-form">
      <label>模板名称<WorkbenchInput aria-label="公司模板名称" value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：公司后台前端基座" maxLength={60} /></label>
      {matchingTemplate && <small role="status">将用本次文件更新「{matchingTemplate.name}」至 v{matchingTemplate.version + 1}；已有项目仍使用原版本。</small>}
      <label>源码 ZIP、单个或多个文件<WorkbenchUpload aria-label="上传公司模板文件"  multiple accept=".zip,.html,.htm,.css,.scss,.js,.jsx,.ts,.tsx,.vue,.svelte,.json,.md,.yaml,.yml,.xml,.txt,.svg,.png,.jpg,.jpeg,.webp,.avif,.gif,.ico,.woff,.woff2,.ttf" onChange={(event) => setFiles(Array.from(event.target.files || []))} /></label>
      <label>源码目录<WorkbenchUpload aria-label="上传公司模板目录"  multiple directory onChange={(event) => setFiles(Array.from(event.target.files || []))} /></label>
      <small>{files.length ? `已选择 ${files.length} 个文件：${files.map((file) => file.webkitRelativePath || file.name).slice(0, 3).join("、")}` : "单次最多 120 个文件、15MB；依赖与构建目录会自动跳过。"}</small>
      <label>沿用规则<WorkbenchTextArea aria-label="模板沿用规则" value={preserve} onChange={(event) => setPreserve(event.target.value)} rows={3} /></label>
      <label>可替换内容<WorkbenchTextArea aria-label="模板替换规则" value={replace} onChange={(event) => setReplace(event.target.value)} rows={2} /></label>
      <WorkbenchButton type="button" className="primary-button" disabled={busy || !name.trim() || !files.length} onClick={() => void save()}>{busy ? "保存中…" : matchingTemplate ? "保存为新版本" : "保存到我的模板"}</WorkbenchButton>
    </div>
    {status && <p role="status">{status}</p>}
    <div className="official-material-grid">{templates.map((template) => <article key={template.id} className="workbench-card-item"><WorkbenchSurface className="official-material-card company-template-card">
      <Tag variant="filled" className="official-card-category">{template.capability === "code" ? "源码基座" : "视觉参考"} · v{template.version}</Tag><strong>{template.name}</strong>
      <p>{template.manifest.framework} · {template.files.length} 个原文件</p><small>沿用：{template.manifest.preserve.join("、")}</small><small>替换：{template.manifest.replace.join("、")}</small>
      <WorkbenchDisclosure summary={<>查看文件清单</>}><ul>{template.files.map((file) => <li key={file.path}>{file.path}</li>)}</ul></WorkbenchDisclosure>
      <Flex className="official-material-card-actions"><WorkbenchButton type="button" onClick={() => onUse(template)}>用于新项目</WorkbenchButton><WorkbenchButton type="button" disabled={busy} onClick={() => void remove(template)}>删除</WorkbenchButton></Flex>
    </WorkbenchSurface></article>)}</div>
  </section>;
}
