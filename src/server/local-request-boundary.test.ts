// @vitest-environment node
import type { AddressInfo } from "node:net";
import { request as httpRequest, type Server, type OutgoingHttpHeaders } from "node:http";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "./index";
import { ProjectService } from "../services/projectService";
import { createLocalRequestBoundary } from "./local-request-boundary";
import { StateStore } from "./stateStore";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
});
async function startBridge() {
  const app = createServer(new ProjectService(new StateStore(null)));
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>(resolve => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("Local Bridge browser boundary integration", () => {
  it("blocks an unrelated web origin at the server, while preserving local CLI access", async () => {
    const base = await startBridge();
    const denied = await fetch(`${base}/api/health`, { headers: { Origin: "https://unrelated.example" } });
    expect(denied.status).toBe(403);
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });
  it("rejects a foreign Host even when forwarded headers claim a local browser", async () => {
    const base = await startBridge();
    const response = await wire(base, "/api/health", { Host: "unrelated.example", "X-Forwarded-Host": new URL(base).host, "X-Forwarded-Proto": "http" });
    expect(response.status).toBe(403);
  });
});

async function wire(base: string, path: string, headers: OutgoingHttpHeaders | string[] = {}, method = "GET", body?: string) {
  return new Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const request = httpRequest(`${base}${path}`, { method, headers }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks).toString() }));
    });
    request.on("error", reject);
    request.end(body);
  });
}

async function boundaryHarness(uiOrigins?: string[]) {
  const hits = { parsed: 0, routed: 0 };
  const app = express();
  app.use(createLocalRequestBoundary({ uiOrigins }));
  app.use((_request, _response, next) => { hits.parsed++; next(); });
  app.use(express.json());
  app.all("*", (_request, response) => { hits.routed++; response.json({ canary: true }); });
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, hits };
}
const BUNDLE = "/api/projects/project_one/deliverables/prototype/artifact/files/";
const BUNDLES = [
  "/api/official-materials/material_one/files/",
  "/api/design-systems/design_one/files/",
  "/api/prototype-starters/starter_one/files/",
  "/api/projects/project_one/company-template/files/",
  "/api/projects/project_one/materials/material_one/files/",
  BUNDLE,
  "/api/projects/project_one/agent/tasks/task_one/prototype/files/",
  "/api/projects/project_one/workspace-preview/files/",
  "/api/projects/project_one/agent/tasks/task_one/materials/material_one/files/"
];
async function issuePreview(base: string, prefix = BUNDLE) {
  const response = await wire(base, `${prefix}index.html?inline=1`, { Referer: `${base}/`, "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "iframe" });
  expect(response.status).toBe(307);
  const url = new URL(response.headers.location!);
  expect(url.hostname).toMatch(/^[a-f0-9]{40}\.preview\.localhost$/);
  return url;
}

describe("Local request boundary", () => {
  it.each(["https://unrelated.example", "http://127.0.0.1:12345", "null", "http://localhost.evil.example:5192", "http://127.0.0.1:5192/", "http://user@127.0.0.1:5192", "http://127.0.0.1:5192 https://unrelated.example", "http://127.0.0.1:5192,path", "file://", "http://2130706433:5192"])("rejects non-application Origin %s before parsing or routing", async Origin => {
    const { base, hits } = await boundaryHarness();
    const result = await wire(base, "/api/control", { Origin, "Content-Type": "application/json" }, "POST", "{bad-json");
    expect(result.status).toBe(403);
    expect(result.headers["access-control-allow-origin"]).toBeUndefined();
    expect(hits).toEqual({ parsed: 0, routed: 0 });
  });
  it.each(["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"])("rejects external %s including preflight before any action", async method => {
    const { base, hits } = await boundaryHarness();
    const result = await wire(base, "/API/settings", { Origin: "https://unrelated.example", "Access-Control-Request-Method": "PUT" }, method);
    expect(result.status).toBe(403);
    expect(hits.routed).toBe(0);
  });
  it.each(["application/x-www-form-urlencoded", "multipart/form-data; boundary=canary", "text/plain"])("blocks simple form %s before an upload/body parser", async contentType => {
    const { base, hits } = await boundaryHarness();
    const result = await wire(base, "/api/materials/upload", { Origin: "null", "Content-Type": contentType }, "POST", "canary=1");
    expect(result.status).toBe(403);
    expect(hits.parsed).toBe(0);
  });
  it.each(["unrelated.example", "127.0.0.1.evil.example:PORT", "127.0.0.1:1", "127.0.0.1.:PORT", "127.1:PORT", "2130706433:PORT", "127.0.0.1:PORT@unrelated.example", "localhost:PORT,unrelated.example", "%6cocalhost:PORT"])("rejects noncanonical/rebound Host %s", async host => {
    const { base, hits } = await boundaryHarness();
    const result = await wire(base, "/api/health", { Host: host.replaceAll("PORT", new URL(base).port) });
    expect(result.status).toBe(403);
    expect(hits.routed).toBe(0);
  });
  it.each(["127.0.0.1", "localhost", "[::1]"])("accepts loopback Host %s at the actual bound port", async host => {
    const { base } = await boundaryHarness();
    expect((await wire(base, "/api/health", { Host: `${host}:${new URL(base).port}` })).status).toBe(200);
  });
  it("rejects absolute-form and ambiguous URL paths before Express can reinterpret them", async () => {
    const { base, hits } = await boundaryHarness();
    for (const path of [`http://unrelated.example/api/control`, "//api/control", "/api\\control"]) {
      const result = await new Promise<number>((resolve, reject) => {
        const request = httpRequest(base, { path, headers: { Origin: "null" } }, response => { response.resume(); response.on("end", () => resolve(response.statusCode!)); });
        request.on("error", reject); request.end();
      });
      expect(result).toBe(400);
    }
    expect(hits.routed).toBe(0);
  });
  it("preserves own origin, explicit Vite origins, SSE headers and local CLI writes", async () => {
    const { base } = await boundaryHarness();
    for (const Origin of [base, "http://127.0.0.1:5192", "http://localhost:5192", "http://[::1]:5192"]) {
      const result = await wire(base, "/api/control", { Origin, "Content-Type": "application/json" }, "PUT", "{}");
      expect(result.status).toBe(200);
      expect(result.headers["access-control-allow-origin"]).toBe(Origin);
      expect(result.headers.vary).toContain("Origin");
    }
    expect((await wire(base, "/api/control", {}, "PUT", "{}")).status).toBe(200);
    const preflight = await wire(base, "/api/events", { Origin: base, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "Last-Event-ID" }, "OPTIONS");
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-headers"]).toContain("Last-Event-ID");
  });
  it("accepts exact configured loopback origins, rejects implicit wildcard or remote configuration", async () => {
    const { base } = await boundaryHarness(["http://127.0.0.1:61234"]);
    expect((await wire(base, "/api/control", { Origin: "http://127.0.0.1:61234" })).status).toBe(200);
    expect((await wire(base, "/api/control", { Origin: "http://127.0.0.1:5192" })).status).toBe(403);
    for (const origin of ["*", "null", "https://unrelated.example", "http://localhost:5192/", "http://user@localhost:5192"]) {
      expect(() => createLocalRequestBoundary({ uiOrigins: [origin] })).toThrow(/explicit loopback/);
    }
  });
  it.each([
    { "Sec-Fetch-Site": "cross-site" },
    { "Sec-Fetch-Site": "same-site" },
    { Referer: "https://unrelated.example/", "Sec-Fetch-Site": "same-origin" },
    { Referer: "http://127.0.0.1:5192/api/materials/one/download", "Sec-Fetch-Site": "same-origin" },
    { "Sec-Fetch-Dest": "script" },
    { "Sec-Fetch-Site": "none", "Sec-Fetch-Dest": "script" }
  ])("blocks missing-Origin browser requests with untrusted metadata %j", async headers => {
    const { base, hits } = await boundaryHarness();
    expect((await wire(base, "/api/control", headers)).status).toBe(403);
    expect(hits.routed).toBe(0);
  });
  it("keeps normal same-origin reads, no-referrer UI fetch and explicit top-level navigation", async () => {
    const { base } = await boundaryHarness();
    expect((await wire(base, "/api/control", { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "empty" })).status).toBe(200);
    expect((await wire(base, "/api/control", { "Sec-Fetch-Site": "same-site", Referer: "http://127.0.0.1:5192/" })).status).toBe(200);
    expect((await wire(base, "/api/control", { "Sec-Fetch-Site": "none", "Sec-Fetch-Dest": "document" })).status).toBe(200);
  });
  it("rejects duplicated Origin, malformed Referer and Fetch Metadata", async () => {
    const { base } = await boundaryHarness();
    const duplicate = await wire(base, "/api/control", ["Host", new URL(base).host, "Origin", base, "Origin", base]);
    expect(duplicate.status).toBe(400);
    expect((await wire(base, "/api/control", { Referer: "not a url" })).status).toBe(400);
    expect((await wire(base, "/api/control", { "Sec-Fetch-Site": "same-origin, cross-site" })).status).toBe(400);
  });
  it("does not invoke real settings update for an external request", async () => {
    const service = new ProjectService(new StateStore(null));
    const update = vi.spyOn(service, "updateSettings");
    const server = createServer(service).listen(0, "127.0.0.1"); servers.push(server);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await wire(base, "/api/settings", { Origin: "https://unrelated.example", "Content-Type": "application/json" }, "PUT", '{"modelName":"canary"}')).status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });
  it.each(BUNDLES)("issues a read-only isolated hostname for %s", async prefix => {
    const { base } = await boundaryHarness();
    const url = await issuePreview(base, prefix);
    expect(url.pathname).toBe(`${prefix}index.html`);
    expect(url.search).toBe("?inline=1");
    for (const Origin of ["null", url.origin, "http://127.0.0.1:5192"]) {
      const result = await wire(base, url.pathname.replace("index.html", "nested/app.js"), { Host: url.host, Origin, "Sec-Fetch-Site": "cross-site" });
      expect(result.status).toBe(200);
      expect(result.headers["access-control-allow-origin"]).toBe(Origin);
      expect(result.headers["content-security-policy"]).toContain("allow-same-origin");
      expect(result.headers["referrer-policy"]).toBe("no-referrer");
    }
  });
  it("never grants preview host access to control APIs, other bundles, SPA or writes", async () => {
    const { base, hits } = await boundaryHarness();
    const url = await issuePreview(base);
    for (const path of ["/", "/api/settings", "/api/projects/project_two/deliverables/prototype/artifact/files/index.html", "/api/projects/project_one/workspace-files/app.js", "/api/official-materials/material_one/files/app.js", `${BUNDLE}../index.html`, `${BUNDLE}%2e%2e/index.html`, `${BUNDLE}%252e%252e/index.html`, `${BUNDLE}a%2f../app.js`, `${BUNDLE}a%5c../app.js`, `${BUNDLE}a//app.js`, BUNDLE.replace("/api/", "/%61pi/") + "index.html", BUNDLE.replace("/projects/", "/%70rojects/") + "index.html"]) {
      expect((await wire(base, path, { Host: url.host, Origin: "null" })).status).toBe(403);
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect((await wire(base, url.pathname, { Host: url.host, Origin: "null" }, method)).status).toBe(403);
    expect((await wire(base, url.pathname, { Host: url.host, Origin: "null", "Access-Control-Request-Method": "PUT" }, "OPTIONS")).status).toBe(403);
    const preflight = await wire(base, url.pathname, { Host: url.host, Origin: "null", "Access-Control-Request-Method": "GET" }, "OPTIONS");
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-methods"]).toBe("GET,HEAD,OPTIONS");
    expect(hits.routed).toBe(0);
  });
  it("requires a current unmodified capability; original files still reject opaque origins", async () => {
    const first = await boundaryHarness(); const url = await issuePreview(first.base);
    const second = await boundaryHarness();
    expect((await wire(second.base, url.pathname, { Host: `${url.hostname}:${new URL(second.base).port}`, Origin: "null" })).status).toBe(403);
    const modified = `${url.hostname[0] === "0" ? "1" : "0"}${url.hostname.slice(1)}:${url.port}`;
    expect((await wire(first.base, url.pathname, { Host: modified, Origin: "null" })).status).toBe(403);
    expect((await wire(first.base, url.pathname, { Origin: "null" })).status).toBe(403);
    expect((await wire(first.base, url.pathname, { Host: url.host, Origin: "https://unrelated.example" })).status).toBe(403);
  });
});
