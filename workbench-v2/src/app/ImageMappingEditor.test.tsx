import { controlValue } from "../test/controls";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ImageMappingEditor } from "./ImageMappingEditor";
import { updateProjectImageMapping } from "./api";
import type { Material, Project } from "../../../src/domain/project/types";

vi.mock("./api", () => ({ updateProjectImageMapping: vi.fn() }));
const material: Material = { id: "photo", type: "asset", label: "photo.png", version: 1 };
beforeEach(() => vi.clearAllMocks());
describe("image mapping editor", () => {
  it("saves explicit source, category, gallery and order", async () => {
    const onUpdated = vi.fn();
    vi.mocked(updateProjectImageMapping).mockResolvedValue({ id: "project" } as Project);
    render(<ImageMappingEditor projectId="project" material={material} onUpdated={onUpdated} />);
    for (const [label, value] of [["作品名称", "山间"], ["分类", "人像"], ["组图名称", "春季人像"], ["图片替代文本", "窗边人像"], ["素材来源", "工作室上传"], ["组内顺序", "3"]]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "保存作品映射" }));
    await screen.findByText("作品映射已保存");
    expect(updateProjectImageMapping).toHaveBeenCalledWith("project", "photo", { title: "山间", category: "人像", gallery: "春季人像", alt: "窗边人像", source: "工作室上传", order: 3, kind: "photograph" });
    expect(onUpdated).toHaveBeenCalledOnce();
  });
  it("retains edits after a server failure and supports removing a mapping", async () => {
    const mapping = { title: "山间", category: "人像", gallery: "春季", alt: "人像", source: "上传", order: 0, kind: "photograph" as const };
    vi.mocked(updateProjectImageMapping).mockRejectedValueOnce(new Error("存储失败"));
    render(<ImageMappingEditor projectId="project" material={{ ...material, imageMapping: mapping }} onUpdated={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "保存作品映射" }));
    await screen.findByText("存储失败");
    expect(controlValue(screen.getByLabelText("作品名称"))).toBe("山间");
    vi.mocked(updateProjectImageMapping).mockResolvedValueOnce({ id: "project" } as Project);
    fireEvent.click(screen.getByRole("button", { name: "移除映射" }));
    await waitFor(() => expect(updateProjectImageMapping).toHaveBeenLastCalledWith("project", "photo", null));
    await screen.findByText("作品映射已移除");
  });
});
