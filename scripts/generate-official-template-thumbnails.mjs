import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chromium } from "playwright";

const bridgeUrl = process.env.SPECPILOT_BRIDGE_URL || "http://127.0.0.1:4317";
const root = "public/official-resources";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const response = await fetch(`${bridgeUrl}/api/official-materials`);
if (!response.ok) throw new Error(`官方模板目录读取失败：HTTP ${response.status}`);
const { materials } = await response.json();
const templates = materials.filter((material) => material.category === "page-kit");
const browser = await chromium.launch({ headless: true });
const manifest = { generatedAt: new Date().toISOString(), entries: {} };

try {
  for (const material of templates) {
    if (!material.thumbnailPath) throw new Error(`${material.id} 缺少封面路径`);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    try {
      const page = await context.newPage();
      const url = `${bridgeUrl}/api/official-materials/${encodeURIComponent(material.id)}/files/${material.previewPath.split("/").map(encodeURIComponent).join("/")}?inline=1`;
      const navigation = await page.goto(url, { waitUntil: "networkidle", timeout: 20_000 });
      if (!navigation?.ok()) throw new Error(`${material.id} 入口 HTTP ${navigation?.status()}`);
      await page.evaluate(() => document.fonts.ready);
      const path = join(root, material.thumbnailPath);
      await mkdir(dirname(path), { recursive: true });
      const png = await page.screenshot({ path, animations: "disabled" });
      manifest.entries[material.id] = {
        release: material.release,
        previewPath: material.previewPath,
        thumbnailPath: material.thumbnailPath,
        thumbnailSha256: sha256(png),
        sourceFiles: material.files.map((file) => ({ path: file.path, sha256: sha256(file.content) })).sort((a, b) => a.path.localeCompare(b.path))
      };
      console.log(`${material.id}: ${png.byteLength} bytes`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}

await writeFile(join(root, "template-thumbnails.json"), JSON.stringify(manifest, null, 2) + "\n");
