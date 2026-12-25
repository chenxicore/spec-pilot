import { describe, expect, it } from "vitest";
import { StateStore } from "../server/stateStore";
import { ProjectService } from "./projectService";

describe("MCP secret presentation", () => {
  it("masks secrets on reads and preserves them through settings round trips", () => {
    const service = new ProjectService(new StateStore(null));
    service.updateMcpServers([{ id: "local", label: "Local", transport: "http", enabled: true, url: "http://127.0.0.1:1234", env: { TOKEN: "secret-token" }, headers: { "X-Key": "secret-header" } }]);
    expect(service.mcpServers()[0].env).toEqual({ TOKEN: "••••••••" });
    expect(service.mcpServers()[0].headers).toEqual({ "X-Key": "••••••••" });
    service.updateSettings({ mcpServers: [{ id: "local", label: "Renamed", transport: "http", enabled: true, url: "http://127.0.0.1:1234", env: { TOKEN: "••••••••" }, headers: { "X-Key": "••••••••" } }] });
    expect(service.rawSettings().mcpServers?.[0]).toEqual(expect.objectContaining({ label: "Renamed", env: { TOKEN: "secret-token" }, headers: { "X-Key": "secret-header" } }));
  });
});
