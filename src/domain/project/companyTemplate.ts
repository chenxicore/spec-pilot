import { basename, posix } from "node:path";
import type { CompanyTemplate, CompanyTemplateInput, OfficialMaterialFile } from "./types";

const CODE_FILE = /\.(?:html?|css|scss|js|jsx|mjs|cjs|ts|tsx|vue|svelte|json|md|ya?ml|xml|txt|svg|py|pyi|go|rs|java|kt|kts|scala|sc|cpp|cc|cxx|c|h|hpp|hxx|cs|fs|fsx|rb|php|swift|m|mm|sh|bash|sql|proto)$/i;
const APP_SOURCE_FILE = /\.(?:html?|css|scss|js|jsx|mjs|cjs|ts|tsx|vue|svelte)$/i;
const COMMON_SOURCE_FILE = /(?:^|\/)(?:Dockerfile|Makefile|CMakeLists\.txt|Cargo\.toml|go\.mod|go\.sum|pyproject\.toml|requirements\.txt|Pipfile|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|package\.json|tsconfig(?:\.[^/]*)?\.json|LICENSE|README|\.gitignore|\.prettierrc|\.editorconfig|\.env\.example)$/i;
const IMAGE_FILE = /\.(?:png|jpe?g|webp|avif|gif|ico|woff2?|ttf|svg)$/i;
const IGNORED_SEGMENT = /^(?:node_modules|\.git|dist|build|\.next|coverage)$/i;
const MAX_FILES = 120;
const MAX_BYTES = 15 * 1024 * 1024;

export function normalizeCompanyTemplateFiles(input: CompanyTemplateInput["files"]): OfficialMaterialFile[] {
  if (!Array.isArray(input) || !input.length || input.length > MAX_FILES) throw new Error(`模板文件数需在 1–${MAX_FILES} 个之间`);
  const rawPaths = input.map((file) => file.path.replaceAll("\\", "/").replace(/^\.\//, ""));
  if (rawPaths.some((path) => !path || path.startsWith("/") || path.split("/").some((segment) => !segment || segment === "." || segment === ".."))) throw new Error("模板文件路径不正确");
  const commonRoot = rawPaths.length > 1 && rawPaths.every((path) => path.includes("/") && path.split("/")[0] === rawPaths[0].split("/")[0])
    && rawPaths.some((path) => /^(?:package\.json|index\.html|Cargo\.toml|go\.mod|pyproject\.toml|requirements\.txt|pom\.xml|CMakeLists\.txt|src\/(?:lib|main)\.(?:rs|go|py)|(?:src\/)?main\.(?:py|go|rs|java|cpp))$/i.test(path.slice(path.indexOf("/") + 1)))
    ? `${rawPaths[0].split("/")[0]}/` : "";
  let total = 0;
  const paths = new Set<string>();
  const files = input.map((file) => {
    const path = file.path.replaceAll("\\", "/").replace(/^\.\//, "").slice(commonRoot.length);
    const segments = path.split("/");
    if (!path || path.length > 300 || path.startsWith("/") || segments.some((segment) => !segment || segment === ".." || segment === "." || IGNORED_SEGMENT.test(segment)) || paths.has(path)) throw new Error(`模板文件路径不正确：${file.path}`);
    if (!CODE_FILE.test(path) && !IMAGE_FILE.test(path) && !COMMON_SOURCE_FILE.test(path)) throw new Error(`当前模板文件类型未支持：${path}`);
    if (file.encoding === "base64" && (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.content) || file.content.length % 4 !== 0)) throw new Error(`模板文件编码不正确：${path}`);
    paths.add(path);
    const bytes = Buffer.from(file.content, file.encoding || "utf8");
    total += bytes.length;
    if (bytes.length > 8 * 1024 * 1024 || total > MAX_BYTES) throw new Error("模板内容超过大小限制（单文件 8MB、总计 15MB）");
    const image = IMAGE_FILE.test(path) && !/\.svg$/i.test(path);
    return { path, label: basename(path), mimeType: image ? file.mimeType || "image/png" : file.mimeType || "text/plain", role: image ? "asset" : /\.(?:html?|vue|svelte)$/i.test(path) ? "template" : "component", size: bytes.length, content: file.content, ...(file.encoding ? { encoding: file.encoding } : {}) } satisfies OfficialMaterialFile;
  });
  return files;
}

export function companyTemplateManifest(files: OfficialMaterialFile[], input: Pick<CompanyTemplateInput, "preserve" | "replace">): CompanyTemplate["manifest"] {
  const packageFile = files.find((file) => posix.basename(file.path) === "package.json");
  let dependencies: Record<string, unknown> = {};
  try { const pkg = JSON.parse(packageFile?.content || "{}"); dependencies = { ...pkg.dependencies, ...pkg.devDependencies }; } catch { /* The original file remains available for review. */ }
  const framework = "next" in dependencies ? "Next.js" : "react" in dependencies ? "React" : "vue" in dependencies ? "Vue" : "svelte" in dependencies ? "Svelte" : files.some((file) => /(^|\/)Cargo\.toml$/i.test(file.path)) ? "Rust" : files.some((file) => /(^|\/)go\.mod$/i.test(file.path)) ? "Go" : files.some((file) => /\.py$/i.test(file.path) || /(^|\/)pyproject\.toml$/i.test(file.path)) ? "Python" : files.some((file) => /\.(?:java|kt|kts)$/i.test(file.path) || /(^|\/)pom\.xml$/i.test(file.path) || /\.gradle(?:\.kts)?$/i.test(file.path)) ? "Java/Kotlin" : files.some((file) => /\.(?:cpp|cc|cxx|c|h|hpp|hxx)$/i.test(file.path) || /(^|\/)CMakeLists\.txt$/i.test(file.path)) ? "C/C++" : files.some((file) => /\.html?$/i.test(file.path)) ? "HTML/CSS/JS" : "按源码识别";
  const entryPath = files.find((file) => /(^|\/)index\.html$/i.test(file.path))?.path || files.find((file) => /(^|\/)app\.(?:tsx|jsx|vue|svelte)$/i.test(file.path))?.path || files.find((file) => /(^|\/)src\/(?:lib|main)\.(?:rs|go|py)$/i.test(file.path))?.path || files.find((file) => /(^|\/)main\.(?:py|go|rs|java|cpp)$/i.test(file.path))?.path || files.find((file) => /\.(?:html?|vue|svelte)$/i.test(file.path))?.path;
  const normalizeRules = (rules: string[] | undefined, fallback: string[]) => [...new Set((rules?.length ? rules : fallback).map((value) => value.trim()).filter(Boolean))].slice(0, 12);
  return {
    ...(entryPath ? { entryPath } : {}), framework,
    preserve: normalizeRules(input.preserve, ["技术栈与工程目录", "公司组件、导航布局和设计变量", "基础交互与响应式规则"]),
    replace: normalizeRules(input.replace, ["演示业务页面与示例数据", "示例品牌文案与占位内容"])
  };
}

export function companyTemplateCapability(files: OfficialMaterialFile[]): CompanyTemplate["capability"] {
  return files.some((file) => APP_SOURCE_FILE.test(file.path) || /\.(?:py|pyi|go|rs|java|kt|kts|scala|cpp|cc|cxx|c|h|hpp|hxx|cs|fs|fsx|rb|php|swift|m|mm|sh|bash)$/i.test(file.path)) ? "code" : "visual";
}
