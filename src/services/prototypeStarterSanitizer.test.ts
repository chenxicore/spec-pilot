import { describe, it, expect } from "vitest";
import type { Project, PrototypeArtifact } from "../domain/project/types";
import {
  deriveGenericStarterName,
  extractProjectPrivateTokens,
  sanitizeFileContent,
  generateStarterDocumentation,
  sanitizePrototypeStarter,
} from "./prototypeStarterSanitizer";

describe("prototypeStarterSanitizer", () => {
  const mockSaaSProject: Project = {
    id: "project_saas_test",
    name: "在线设备升级管理平台",
    type: "企业级 SaaS 管理工作台",
    summary: "用于企业硬件设备版本分发与审计",
    scope: ["设备台账", "版本管理", "升级分发"],
    missing: [],
    materials: [],
    analysis: {
      projectKind: "saas",
      projectType: "企业级 SaaS 管理工作台",
      summary: "用于企业硬件设备版本分发与审计",
      coreLoop: ["查看设备", "新建升级", "下发升级"],
      users: ["管理员"],
      scope: ["设备台账", "版本管理"],
      missing: [],
      questions: [],
      confidence: 1,
      source: { providerId: "test", providerName: "Test", createdAt: "2026-10-27T00:00:00.000Z" },
    },
    createdAt: "2026-10-27T00:00:00.000Z",
    updatedAt: "2026-10-27T00:00:00.000Z",
  };

  const mockArtifact: PrototypeArtifact = {
    kind: "html",
    contractVersion: 1,
    entryPath: "index.html",
    files: [
      {
        path: "index.html",
        mimeType: "text/html",
        content: `<!DOCTYPE html>
<html>
<head>
  <title>在线设备升级管理平台 - 首页</title>
</head>
<body>
  <div class="logo">在线设备升级管理平台</div>
  <p>欢迎使用 RayScan 与 RayBox 固件管理中心，联系人：admin@corp-device.com，电话：13812345678</p>
  <button id="btnCreateUpgrade">新建升级任务</button>
  <footer>© 2026 某某科技股份有限公司 粤ICP备12345678号</footer>
</body>
</html>`,
      },
      {
        path: "devices.html",
        mimeType: "text/html",
        content: `<!DOCTYPE html>
<html>
<head><title>设备列表</title></head>
<body>
  <table id="deviceTable">
    <tr><td>BUG-4688 网上问题反馈</td></tr>
  </table>
</body>
</html>`,
      },
      {
        path: "app.js",
        mimeType: "application/javascript",
        content: `console.log("在线设备升级管理平台 初始化完成");
const SUPPORT_EMAIL = "support@corp-device.com";
document.querySelector("#btnCreateUpgrade").addEventListener("click", () => {
  alert("RayScan 升级已触发");
});`,
      },
    ],
    interactions: [
      {
        id: "create_upgrade",
        label: "新建升级",
        description: "点击按钮打开升级模态框",
        steps: [{ action: "click", selector: "#btnCreateUpgrade" }],
        expected: { selector: "#btnCreateUpgrade" },
      },
    ],
    brief: {
      version: 1,
      productType: "在线设备升级管理平台",
      audience: ["RayScan 管理员"],
      goal: "让 admin@corp-device.com 管理 RayBox 升级任务",
      pageMap: [{ id: "home", title: "在线设备升级管理平台首页", purpose: "设备台账", route: "/" }],
      states: [{ id: "empty", label: "空状态", description: "暂无 RayScan 设备", required: true }],
      visualDirection: { principles: ["RayScan 蓝色后台"], palette: ["RayScan 蓝"], typography: ["清晰"], layout: ["紧凑"], components: ["表格"] },
      acceptanceCriteria: ["#btnCreateUpgrade 可用"]
    },
    generatedAt: "2026-10-27T00:00:00.000Z",
  };

  it("derives clean generic starter name, description and tags according to project archetype", () => {
    const saasResult = deriveGenericStarterName(mockSaaSProject);
    expect(saasResult.name).toBe("通用设备升级管理工作台样板");
    expect(saasResult.tags).toContain("saas");
    expect(saasResult.tags).toContain("enterprise");

    const websiteProject: Project = {
      ...mockSaaSProject,
      name: "见山摄影官网",
      type: "现代化作品集展示官网",
    };
    const websiteResult = deriveGenericStarterName(websiteProject);
    expect(websiteResult.name).toBe("见山摄影展示官网样板");
    expect(websiteResult.tags).toContain("website");
    expect(websiteResult.tags).toContain("portfolio");
  });

  it("extracts private tokens including brand keywords, emails, phones, and ICP filings", () => {
    const tokens = extractProjectPrivateTokens(mockSaaSProject);
    expect(tokens.length).toBeGreaterThan(5);

    const testText = "联系 admin@corp-device.com 或致电 13812345678，粤ICP备12345678号，RayScan 管理中心";
    const { content, replacementsApplied } = sanitizeFileContent(
      "test.html",
      testText,
      "text/html",
      tokens
    );

    expect(replacementsApplied).toBeGreaterThanOrEqual(4);
    expect(content).not.toContain("admin@corp-device.com");
    expect(content).toContain("service@platform.internal");
    expect(content).not.toContain("13812345678");
    expect(content).toContain("13800000000");
    expect(content).not.toContain("粤ICP备12345678号");
    expect(content).toContain("京ICP备00000000号-1");
    expect(content).not.toContain("RayScan");
    expect(content).toContain("AuditScanner");
  });

  it("generates structured STARTER.md containing routes and interaction contracts", () => {
    const doc = generateStarterDocumentation(
      mockSaaSProject,
      mockArtifact,
      "通用设备升级管理工作台样板",
      "企业级设备升级样板"
    );

    expect(doc).toContain("# 通用设备升级管理工作台样板");
    expect(doc).toContain("## 页面清单与路由 (Page Map)");
    expect(doc).toContain("- **`index.html`** *(入口主页)*: 在线设备升级管理平台 - 首页");
    expect(doc).toContain("- **`devices.html`**: 设备列表");
    expect(doc).toContain("## 核心交互契约与选择器 (Interactions Contract)");
    expect(doc).toContain("目标选择器 `#btnCreateUpgrade`");
  });

  it("performs full prototype starter distillation and sanitization (RSI L3)", () => {
    const result = sanitizePrototypeStarter(mockSaaSProject, mockArtifact);

    expect(result.name).toBe("通用设备升级管理工作台样板");
    expect(result.summary.replacedTermsCount).toBeGreaterThan(0);
    expect(result.summary.generatedStarterDoc).toBe(true);

    // 检查 index.html 已脱敏
    const indexFile = result.artifact.files.find((f) => f.path === "index.html")!;
    expect(indexFile.content).not.toContain("admin@corp-device.com");
    expect(indexFile.content).not.toContain("RayScan");
    expect(indexFile.content).not.toContain("RayBox");
    expect(indexFile.content).toContain("service@platform.internal");
    expect(indexFile.content).toContain("AuditScanner");
    expect(indexFile.content).toContain("GatewayDevice");
    // 选择器契约依然保留
    expect(indexFile.content).toContain('id="btnCreateUpgrade"');
    expect(result.artifact.brief?.goal).not.toContain("RayBox");
    expect(result.artifact.brief?.goal).toContain("service@platform.internal");
    expect(result.artifact.interactions?.[0].steps[0].selector).toBe("#btnCreateUpgrade");

    // 检查 devices.html 已脱敏 BUG-4688 和 网上问题
    const devicesFile = result.artifact.files.find((f) => f.path === "devices.html")!;
    expect(devicesFile.content).not.toContain("BUG-4688");
    expect(devicesFile.content).not.toContain("网上问题");
    expect(devicesFile.content).toContain("TASK-1001 工单事项反馈");

    // 检查自动合成了 STARTER.md
    const starterDoc = result.artifact.files.find((f) => f.path === "STARTER.md");
    expect(starterDoc).toBeDefined();
    expect(starterDoc!.mimeType).toBe("text/markdown");
    expect(starterDoc!.content).toContain("通用设备升级管理工作台样板");
    expect(starterDoc!.content).not.toContain("RayScan");
  });
});
