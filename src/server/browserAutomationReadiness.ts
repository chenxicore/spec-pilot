import { existsSync } from "node:fs";
import { createRequire } from "node:module";

export type BrowserAutomationReadiness = {
  status: "ready" | "module-missing" | "browser-missing";
  detail: string;
  installCommand?: string;
};

export function browserAutomationReadiness(): BrowserAutomationReadiness {
  const require = createRequire(import.meta.url);
  try {
    const automation = require("playwright") as { chromium?: { executablePath?: () => string } };
    const executablePath = automation.chromium?.executablePath?.();
    if (!executablePath || !existsSync(executablePath)) return { status: "browser-missing", detail: "Playwright 已安装，但 Chromium 浏览器文件尚未准备。", installCommand: "pnpm exec playwright install chromium" };
    return { status: "ready", detail: "Playwright 与 Chromium 浏览器运行时已就绪。" };
  } catch {
    return { status: "module-missing", detail: "项目依赖中缺少 Playwright 浏览器运行时。", installCommand: "pnpm install" };
  }
}
