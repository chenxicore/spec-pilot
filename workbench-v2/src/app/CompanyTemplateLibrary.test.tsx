import { changeControl } from "../test/controls";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { CompanyTemplateLibrary } from "./CompanyTemplateLibrary";

const { getCompanyTemplates, saveCompanyTemplate, deleteCompanyTemplate } = vi.hoisted(() => ({ getCompanyTemplates: vi.fn(), saveCompanyTemplate: vi.fn(), deleteCompanyTemplate: vi.fn() }));
vi.mock("./api", () => ({ getCompanyTemplates, saveCompanyTemplate, deleteCompanyTemplate }));
beforeEach(() => { vi.clearAllMocks(); getCompanyTemplates.mockResolvedValue({ templates: [] }); });

it("uploads original source and offers the saved version for a new project", async () => {
  const saved = { id: "company_1", name: "公司后台", version: 1, capability: "code", files: [{ path: "src/App.tsx", label: "App.tsx", mimeType: "text/plain", role: "component", size: 9, content: "export {}" }], manifest: { framework: "React", preserve: ["技术栈"], replace: ["示例业务"] }, createdAt: "now", updatedAt: "now" };
  saveCompanyTemplate.mockResolvedValue(saved);
  const onUse = vi.fn(); render(<CompanyTemplateLibrary onUse={onUse} />);
  changeControl(screen.getByLabelText("公司模板名称"), { target: { value: "公司后台" } });
  const file = new File(["export {}"], "App.tsx", { type: "text/plain" });
  Object.defineProperty(file, "webkitRelativePath", { value: "src/App.tsx" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode("export {}").buffer });
  const dependency = new File(["dependency"], "index.js", { type: "text/javascript" });
  Object.defineProperty(dependency, "webkitRelativePath", { value: "node_modules/pkg/index.js" });
  Object.defineProperty(dependency, "arrayBuffer", { value: async () => new TextEncoder().encode("dependency").buffer });
  fireEvent.change(screen.getByLabelText("上传公司模板目录"), { target: { files: [file, dependency] } });
  fireEvent.click(screen.getByRole("button", { name: "保存到我的模板" }));
  await waitFor(() => expect(saveCompanyTemplate).toHaveBeenCalledWith(expect.objectContaining({ name: "公司后台", files: [expect.objectContaining({ path: "src/App.tsx", content: "export {}" })] })));
  fireEvent.click(await screen.findByRole("button", { name: "用于新项目" }));
  expect(onUse).toHaveBeenCalledWith(saved);
});
