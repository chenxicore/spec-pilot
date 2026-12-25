import type { Project, PrototypeArtifact, PrototypeFile } from "../domain/project/types";

export type PrototypeStarterSanitizeSummary = {
  replacedTermsCount: number;
  sanitizedFiles: string[];
  generatedStarterDoc: boolean;
};

export type SanitizedStarterResult = {
  name: string;
  description: string;
  tags: string[];
  artifact: PrototypeArtifact;
  summary: PrototypeStarterSanitizeSummary;
};

function uniqueStrings(items: string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

const PRESERVED_METADATA_KEYS = new Set([
  "id", "selector", "path", "entryPath", "filePath", "fileDependencies",
  "requirementIds", "moduleIds", "stateId", "snapshotId", "interactionId", "macrostructure"
]);

function sanitizeTextValue(value: string, replacements: Array<{ pattern: RegExp | string; replacement: string }>) {
  let output = value;
  let count = 0;
  for (const { pattern, replacement } of replacements) {
    if (typeof pattern === "string") {
      const occurrences = output.split(pattern).length - 1;
      if (occurrences) {
        count += occurrences;
        output = output.split(pattern).join(replacement);
      }
    } else {
      const matches = output.match(pattern);
      if (matches) {
        count += matches.length;
        output = output.replace(pattern, replacement);
      }
    }
  }
  return { value: output, count };
}

/** Sanitize user-visible artifact metadata without touching executable IDs/selectors. */
function sanitizeMetadata(value: unknown, replacements: Array<{ pattern: RegExp | string; replacement: string }>, key?: string): { value: unknown; count: number } {
  if (typeof value === "string") {
    if (key && PRESERVED_METADATA_KEYS.has(key)) return { value, count: 0 };
    return sanitizeTextValue(value, replacements);
  }
  if (Array.isArray(value)) {
    let count = 0;
    const next = value.map((item) => {
      const result = sanitizeMetadata(item, replacements, key);
      count += result.count;
      return result.value;
    });
    return { value: next, count };
  }
  if (value && typeof value === "object") {
    let count = 0;
    const next: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      const result = sanitizeMetadata(childValue, replacements, childKey);
      count += result.count;
      next[childKey] = result.value;
    }
    return { value: next, count };
  }
  return { value, count: 0 };
}

/**
 * 依据项目类型与名称生成脱敏后的通用样板名称、描述与标签
 */
export function deriveGenericStarterName(project: Project): { name: string; description: string; tags: string[] } {
  const name = project.name.trim();
  const type = (project.type || "").toLowerCase();
  const scope = project.scope || [];

  let genericName = `${name}样板`;
  let genericDescription = "从已批准、通过交互验收与视觉门禁的项目原型提炼脱敏的通用样板，可作为后续同类项目的交互结构与视觉起点。";
  const tags: string[] = ["starter", "template", "responsive"];

  if (type.includes("saas") || type.includes("admin") || type.includes("管理") || type.includes("平台") || type.includes("工作台")) {
    genericName = name
      .replace(/平台$/, "工作台样板")
      .replace(/系统$/, "系统样板")
      .replace(/管理$/, "管理工作台样板");
    if (!genericName.endsWith("样板")) genericName += "样板";
    genericDescription = "企业级多页面管理工作台样板，内建双栏/顶栏响应式导航、数据检索过滤、分页台账与详情/编辑抽屉规范。";
    tags.push("saas", "dashboard", "crud", "enterprise");
  } else if (type.includes("官网") || type.includes("website") || type.includes("展示") || type.includes("摄影") || type.includes("门户")) {
    genericName = name
      .replace(/官网$/, "展示官网样板")
      .replace(/网站$/, "展示网站样板");
    if (!genericName.endsWith("样板")) genericName += "样板";
    genericDescription = "高保真现代展示型官网样板，具备大图全屏视差轮播、作品集网格画廊、明暗自适应主题与移动端折叠导航。";
    tags.push("website", "showcase", "gallery", "portfolio");
  } else if (type.includes("game") || type.includes("游戏") || type.includes("益智") || type.includes("tool") || type.includes("工具")) {
    genericName = name
      .replace(/游戏$/, "轻应用样板")
      .replace(/工具$/, "轻工具样板");
    if (!genericName.endsWith("样板")) genericName += "样板";
    genericDescription = "轻量级互动应用交互样板，包含首屏加载、操作核心交互环、状态记录与响应式布局。";
    tags.push("interactive", "tool-app", "state-machine");
  }

  // 进一步剥离私有特指词
  genericName = genericName
    .replace(/^在线/, "通用")
    .replace(/^某某/, "")
    .replace(/^内部/, "企业级");

  for (const s of scope.slice(0, 3)) {
    if (s.length >= 2 && s.length <= 10) tags.push(s.toLowerCase());
  }

  return {
    name: genericName,
    description: genericDescription,
    tags: uniqueStrings(tags).slice(0, 8),
  };
}

/**
 * 提取项目中的私有信息、品牌词、联系方式与敏感固化词
 */
export function extractProjectPrivateTokens(project: Project): Array<{ pattern: RegExp | string; replacement: string }> {
  const rules: Array<{ pattern: RegExp | string; replacement: string }> = [];

  // 1. 项目特定名称
  if (project.name && project.name.length >= 2) {
    rules.push({ pattern: project.name, replacement: "示例平台" });
  }

  // 2. 常见品牌/硬编码特指词
  const brandKeywords = [
    { from: "见山摄影", to: "光影印象摄影" },
    { from: "Jianshan Photography", to: "Horizon Studio" },
    { from: "Jianshan", to: "Horizon" },
    { from: "RayScan", to: "AuditScanner" },
    { from: "RayBox", to: "GatewayDevice" },
    { from: "RayWafHW", to: "SecurityHardware" },
    { from: "网上问题", to: "工单事项" },
    { from: "禅道", to: "任务协作台" },
    { from: "BUG-4688", to: "TASK-1001" },
  ];

  for (const { from, to } of brandKeywords) {
    rules.push({ pattern: new RegExp(from, "g"), replacement: to });
  }

  // 3. 用户私人邮箱 -> 通用内部服务邮箱
  rules.push({
    pattern: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    replacement: "service@platform.internal",
  });

  // 4. 手机号与固话 -> 通用 400 占位
  rules.push({
    pattern: /(?:\+86[- ]?)?1[3-9]\d{9}\b/g,
    replacement: "13800000000",
  });
  rules.push({
    pattern: /\b400[- ]?\d{3}[- ]?\d{4}\b/g,
    replacement: "400-800-0000",
  });

  // 5. ICP 备案号 -> 通用占位
  rules.push({
    pattern: /(?:[\u4e00-\u9fa5]{1,2}ICP备\s*\d+号(?:-\d+)?)/gi,
    replacement: "京ICP备00000000号-1",
  });

  // 6. 版权声明 -> 通用版权
  rules.push({
    pattern: /(?:©|&copy;|\(c\))\s*(?:20\d\d[-–])?20\d\d\s+[^<>\n]+/gi,
    replacement: "© 2026 Platform Workspace. All rights reserved.",
  });

  return rules;
}

/**
 * 脱敏单文件文本内容，保护 CSS 选择器与交互契约 ID 不被破坏
 */
export function sanitizeFileContent(
  path: string,
  content: string,
  mimeType: string,
  replacements: Array<{ pattern: RegExp | string; replacement: string }>,
  encoding?: "utf-8" | "base64"
): { content: string; replacementsApplied: number } {
  // 忽略二进制 base64 编码文件与非文本文件
  if (encoding === "base64") {
    return { content, replacementsApplied: 0 };
  }

  const isText =
    mimeType.startsWith("text/") ||
    mimeType.includes("javascript") ||
    mimeType.includes("json") ||
    path.endsWith(".html") ||
    path.endsWith(".css") ||
    path.endsWith(".js") ||
    path.endsWith(".json") ||
    path.endsWith(".md");

  if (!isText) {
    return { content, replacementsApplied: 0 };
  }

  let sanitized = content;
  let count = 0;

  for (const { pattern, replacement } of replacements) {
    if (typeof pattern === "string") {
      if (sanitized.includes(pattern)) {
        const occurrences = sanitized.split(pattern).length - 1;
        count += occurrences;
        sanitized = sanitized.split(pattern).join(replacement);
      }
    } else {
      const matches = sanitized.match(pattern);
      if (matches) {
        count += matches.length;
        sanitized = sanitized.replace(pattern, replacement);
      }
    }
  }

  return { content: sanitized, replacementsApplied: count };
}

/**
 * 依据原型制品结构自动合成 STARTER.md 文档
 */
export function generateStarterDocumentation(
  project: Project,
  artifact: PrototypeArtifact,
  sanitizedName: string,
  sanitizedDescription: string
): string {
  const htmlFiles = artifact.files.filter(
    (f) => f.path.endsWith(".html") || f.mimeType === "text/html"
  );
  const entryPath = artifact.entryPath || "index.html";
  const interactions = artifact.interactions || [];

  const pageEntries = htmlFiles.map((file) => {
    const isEntry = file.path === entryPath;
    const titleMatch = file.content?.match(/<title>([^<]+)<\/title>/i);
    const title = titleMatch ? titleMatch[1].trim() : file.path;
    const entryBadge = isEntry ? " *(入口主页)*" : "";
    return `- **\`${file.path}\`**${entryBadge}: ${title}`;
  });

  const interactionEntries = interactions.slice(0, 10).map((interaction) => {
    const selector = interaction.steps?.[0]?.selector || interaction.expected?.selector || "(通用)";
    return `- **${interaction.label || interaction.id}**: 目标选择器 \`${selector}\` - ${interaction.description || "基础交互"}`;
  });

  return `# ${sanitizedName}

${sanitizedDescription}

## 样板设计规范与架构 (Architecture)
- **入口路径**: \`${entryPath}\`
- **页面总数**: ${htmlFiles.length} 个页面
- **响应式视口**: 桌面端（1440×900）与移动端（390×844 双视口验证通过）
- **隔离性**: 纯静态无外部跨域依赖，支持单页与多页面流转

## 页面清单与路由 (Page Map)
${pageEntries.length > 0 ? pageEntries.join("\n") : "- 基础页面结构"}

## 核心交互契约与选择器 (Interactions Contract)
${interactionEntries.length > 0 ? interactionEntries.join("\n") : "- 内建基础标准交互契约"}

## 复用指南 (Starter Guide)
1. 将本样板作为同类项目的原型起点，保留现有布局网格、双视口自适应样式与组件规范；
2. 在新项目中只需替换业务模块字段，无需重写骨架与导航流转；
3. 本样板已通过自动脱敏处理，去除了原项目的专属品牌与敏感信息。
`;
}

/**
 * RSI L3: 将已批准交付的项目原型自动脱敏并提炼为可复用的通用样板 (Distill & Sanitize)
 */
export function sanitizePrototypeStarter(
  project: Project,
  artifact: PrototypeArtifact
): SanitizedStarterResult {
  const { name, description, tags } = deriveGenericStarterName(project);
  const privateTokens = extractProjectPrivateTokens(project);

  let totalReplacements = 0;
  const sanitizedFilesList: string[] = [];

  const sanitizedFiles: PrototypeFile[] = artifact.files.map((file) => {
    const { content, replacementsApplied } = sanitizeFileContent(
      file.path,
      file.content,
      file.mimeType,
      privateTokens,
      file.encoding
    );

    if (replacementsApplied > 0) {
      totalReplacements += replacementsApplied;
      sanitizedFilesList.push(file.path);
    }

    return {
      ...file,
      content,
    };
  });

  // 文件之外的 brief、交互说明和评审元数据也属于可见制品，统一脱敏；
  // 选择器、路径和契约 ID 保持不变，避免样板无法运行。
  const sanitizedArtifact: PrototypeArtifact = structuredClone(artifact);
  for (const key of ["brief", "interactions", "visualReview", "visualReviewPending", "generationContext", "repair"] as const) {
    const result = sanitizeMetadata(sanitizedArtifact[key], privateTokens);
    totalReplacements += result.count;
    (sanitizedArtifact as unknown as Record<string, unknown>)[key] = result.value;
  }
  sanitizedArtifact.files = sanitizedFiles;

  // Generate documentation from the sanitized artifact, never from the source.
  const starterDocContent = generateStarterDocumentation(project, sanitizedArtifact, name, description);
  const existingStarterIndex = sanitizedFiles.findIndex(
    (f) => f.path.toLowerCase() === "starter.md"
  );

  if (existingStarterIndex >= 0) {
    sanitizedFiles[existingStarterIndex] = {
      ...sanitizedFiles[existingStarterIndex],
      content: starterDocContent,
    };
  } else {
    sanitizedFiles.push({
      path: "STARTER.md",
      mimeType: "text/markdown",
      content: starterDocContent,
    });
  }

  // 深度复制并脱敏 brief 与交互标签
  sanitizedArtifact.files = sanitizedFiles;

  return {
    name,
    description,
    tags,
    artifact: sanitizedArtifact,
    summary: {
      replacedTermsCount: totalReplacements,
      sanitizedFiles: sanitizedFilesList,
      generatedStarterDoc: true,
    },
  };
}
