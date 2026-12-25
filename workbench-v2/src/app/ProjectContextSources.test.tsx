import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../src/domain/project/types";
import { ProjectContextSources } from "./ProjectContextSources";

describe("directory context import", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("previews actual file contents before uploading a snapshot as repository context", async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "test", materials: [{ name: "repo-context.txt" }] }) });
    vi.stubGlobal("fetch", fetch);
    const changed = vi.fn();
    render(<ProjectContextSources project={{ id: "test", materials: [] } as unknown as Project} onProjectChange={changed} />);
    const file = new File(["# Real repository\nModule contracts"], "README.md", { type: "text/plain" });
    Object.defineProperty(file, "webkitRelativePath", { value: "repo/README.md" });
    fireEvent.change(screen.getByLabelText("选择项目资料目录"), { target: { files: [file] } });
    const preview = await screen.findByLabelText("目录资料导入预览");
    expect(preview).toHaveTextContent("repo/README.md");
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认导入资料" }));
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    const body = fetch.mock.calls[0][1].body as FormData;
    expect(body.get("sourceKind")).toBe("repository");
    expect(body.get("purpose")).toBe("constraint");
    expect((body.get("file") as File).name).toBe("repo-context.txt");
  });
});
