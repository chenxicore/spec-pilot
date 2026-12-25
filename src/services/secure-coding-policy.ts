import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

export const SECURE_CODING_SKILL_ID = "security-specialty-audit";
// Resolve against the installed Bridge. A project's cwd, imported skill or
// user-configured specialist library must never select the coding policy.
export const installedSkillRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../skills");
const policyFile = join(installedSkillRoot, SECURE_CODING_SKILL_ID, "SKILL.md");

export function secureCodingInstructions(): string {
  try {
    const source = readFileSync(policyFile, "utf8").replace(/\r\n/g, "\n");
    const parts = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(source);
    if (parts && parts[1].split("\n").includes(`name: ${SECURE_CODING_SKILL_ID}`)) {
      const version = /^version: ([1-9]\d*)$/m.exec(parts[1])?.[1];
      const rules = parts[2].trim();
      if (version && rules) return `## SpecPilot mandatory coding skill: ${SECURE_CODING_SKILL_ID} v${version}\n\n${rules}`;
    }
  } catch (error) {
    throw new Error("平台安全编码规则读取失败，已停止代码生成。请修复 SpecPilot 安装后重试。", { cause: error });
  }
  throw new Error("平台安全编码规则格式错误，已停止代码生成。请修复 SpecPilot 安装后重试。");
}
