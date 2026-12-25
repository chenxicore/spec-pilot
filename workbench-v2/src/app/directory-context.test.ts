import { describe, expect, it } from "vitest";
import { prepareDirectoryContext } from "./directory-context";

function file(path: string, text: string) {
  const input = new File([text], path.split("/").at(-1)!, { type: "text/plain" });
  Object.defineProperty(input, "webkitRelativePath", { value: path });
  return input;
}
describe("explicit directory context snapshots", () => {
  it("includes real sources and excludes dependencies, secrets, traversal and binaries", async () => {
    const result = await prepareDirectoryContext([
      file("repo/src/main.ts", "export const answer = 42"), file("repo/README.md", "# Actual project"),
      file("repo/.env", "TOKEN=private"), file("repo/node_modules/pkg/readme.md", "dependency"),
      file("repo/.data/config.json", "private state"), file("repo/key.pem", "private"),
      file("repo/credentials.json", "private"), file("repo/../outside.md", "outside"),
      file("repo/image.md", "a\0b"), file("repo/config.ts", 'const api_key = "sk-123456789012345678901234"')
    ]);
    expect(result.paths).toEqual(["repo/README.md", "repo/src/main.ts"]);
    expect(result.skipped).toBe(8);
    expect(result.content).toContain("export const answer = 42");
    expect(result.content).not.toContain("private");
    expect(result.content).toContain("不是实时目录挂载");
  });
  it("bounds selected text and reports partial sources instead of claiming complete directory access", async () => {
    const result = await prepareDirectoryContext(Array.from({ length: 30 }, (_, i) => file(`repo/${i}.md`, "内容".repeat(10000))));
    expect(result.paths).toHaveLength(4);
    expect(result.truncated).toHaveLength(4);
    expect(result.skipped).toBe(26);
    expect(result.content.length).toBeLessThan(42000);
  });
});
