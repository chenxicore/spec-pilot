import { readFile } from "node:fs/promises";
import path from "node:path";

const sourceRoot = process.argv[2];
if (!sourceRoot) {
  console.error("Usage: node scripts/import-open-design-systems.mjs <design-systems-dir>");
  process.exit(1);
}
const api = process.env.SPECPILOT_API || "http://127.0.0.1:4317";
const names = ["paper", "apple", "corporate", "ant", "starbucks"];
const mime = { ".css": "text/css", ".html": "text/html", ".md": "text/markdown" };

const systems = [];
for (const name of names) {
  const directory = path.join(sourceRoot, name);
  const files = [];
  for (const fileName of ["components.html", "tokens.css", "DESIGN.md"]) {
    const filePath = path.join(directory, fileName);
    const content = await readFile(filePath, "utf8");
    files.push({
      path: fileName,
      label: fileName === "DESIGN.md" ? "设计规范" : fileName === "tokens.css" ? "设计变量" : "组件预览",
      mimeType: mime[path.extname(fileName)],
      role: fileName === "DESIGN.md" ? "spec" : fileName === "tokens.css" ? "tokens" : "preview",
      size: Buffer.byteLength(content),
      content
    });
  }
  const spec = files.find(file => file.role === "spec").content;
  systems.push({
    id: `open-design-${name}`,
    name: `Open Design · ${name}`,
    description: `${spec.split("\n").find(line => line.startsWith("> "))?.replace(/^>\s*/, "") || "可复用视觉设计体系"}（导入参考）`,
    tags: ["open-design", "imported", name],
    status: "published",
    sourceProjectId: "open-design",
    sourceProjectName: "Open Design",
    files,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
    source: { providerId: "open-design", providerName: "Open Design (Apache-2.0)" }
  });
}

const payload = { format: "specpilot-workspace-resources", version: 1, exportedAt: new Date().toISOString(), workspaceMaterials: [], workspaceMaterialHistory: {}, designSystems: systems, projectTemplates: [], prototypeStarters: [], files: {} };
const response = await fetch(`${api}/api/workspace/import`, { method: "POST", body: (() => { const form = new FormData(); form.append("backup", new File([JSON.stringify(payload)], "open-design-systems.json", { type: "application/json" })); return form; })() });
if (!response.ok) throw new Error(`导入失败 ${response.status}: ${await response.text()}`);
console.log(JSON.stringify({ imported: names, result: await response.json() }, null, 2));
