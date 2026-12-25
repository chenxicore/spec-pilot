// @vitest-environment node
import { createServer, type Server } from "node:http";
import { describe, expect, it, afterEach } from "vitest";
import type { McpServerConfig } from "../domain/project/types";
import { callMcpTool, composeEnabledMcpInstructions, MCP_MAX_HTTP_BODY_BYTES, mcpConfigFingerprint, testMcpServer, validateMcpServerConfig } from "./mcpClient";

let server: Server | undefined;
afterEach(() => server?.close());

describe("MCP connection test", () => {
  it("rejects unsafe outbound configuration before starting a transport", () => {
    expect(() => validateMcpServerConfig({ id: "bad", label: "bad", transport: "http", enabled: true, url: "file:///etc/passwd" })).toThrow("http/https");
    expect(() => validateMcpServerConfig({ id: "bad", label: "bad", transport: "http", enabled: true, url: "http://user:pass@example.test/mcp" })).toThrow("内嵌凭据");
    expect(() => validateMcpServerConfig({ id: "bad", label: "bad", transport: "stdio", enabled: true, command: "node\u0000" })).toThrow("命令无效");
  });
  it("initializes a stdio server and discovers tools", async () => {
    const script = "process.stdin.setEncoding('utf8'); process.stdin.on('data', d => d.trim().split('\\n').filter(Boolean).forEach(line => { const r=JSON.parse(line); const result=r.method==='initialize'?{protocolVersion:'2025-06-18',serverInfo:{name:'Fixture MCP',version:'1.0.0'},capabilities:{tools:{}}}:{tools:[{name:'read_file',description:'Read a file'}]}; process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n'); }));";
    const config: McpServerConfig = { id: "fixture", label: "Fixture", transport: "stdio", enabled: true, command: process.execPath, args: ["-e", script] };
    const result = await testMcpServer(config);
    expect(result).toMatchObject({ serverName: "Fixture MCP", protocolVersion: "2025-06-18", tools: [{ name: "read_file", description: "Read a file" }] });
    const called = await callMcpTool(config, "read_file", { path: "README.md" });
    expect(called).toMatchObject({ tools: [{ name: "read_file" }] });
  });

  it("keeps the MCP input schema and derives a conservative risk label", async () => {
    const script = "process.stdin.setEncoding('utf8'); process.stdin.on('data', d => d.trim().split('\\n').filter(Boolean).forEach(line => { const r=JSON.parse(line); const result=r.method==='initialize'?{protocolVersion:'2025-06-18'}:{tools:[{name:'delete_record',description:'Delete a record',inputSchema:{type:'object',properties:{id:{type:'string',title:'Record ID'}},required:['id']},annotations:{destructiveHint:true}}]}; process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n'); }));";
    const result = await testMcpServer({ id: "schema-fixture", label: "Schema", transport: "stdio", enabled: true, command: process.execPath, args: ["-e", script] });
    expect(result.tools).toEqual([{ name: "delete_record", description: "Delete a record", inputSchema: { type: "object", properties: { id: { type: "string", title: "Record ID" } }, required: ["id"] }, risk: "destructive" }]);
  });

  it("cancels an in-flight stdio call and terminates the child", async () => {
    const script = "process.stdin.setEncoding('utf8'); process.stdin.on('data', () => {}); setInterval(() => {}, 1000);";
    const controller = new AbortController();
    const promise = callMcpTool({ id: "cancel-fixture", label: "Cancel", transport: "stdio", enabled: true, command: process.execPath, args: ["-e", script] }, "read_file", {}, controller.signal);
    controller.abort();
    await expect(promise).rejects.toThrow("取消");
  });

  it("initializes an HTTP server and discovers tools", async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const result = body.method === "initialize" ? { protocolVersion: "2025-06-18", serverInfo: { name: "HTTP Fixture" } } : { tools: [{ name: "search", description: "Search records" }] };
        response.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "fixture-session" });
        response.end(JSON.stringify({ jsonrpc: "2.0", ...(body.id === undefined ? {} : { id: body.id }), result }));
      });
    }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server?.once("listening", resolve));
    const address = server.address() as { port: number };
    const config: McpServerConfig = { id: "http-fixture", label: "HTTP Fixture", transport: "http", enabled: true, url: `http://127.0.0.1:${address.port}/mcp` };
    const result = await testMcpServer(config);
    expect(result).toMatchObject({ serverName: "HTTP Fixture", tools: [{ name: "search", description: "Search records" }] });
  });

  it("rejects HTTP redirects before sending the request to another origin", async () => {
    let redirected = 0;
    const target = createServer((_request, response) => { redirected += 1; response.end(); }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => target.once("listening", resolve));
    const targetPort = (target.address() as { port: number }).port;
    server = createServer((_request, response) => { response.writeHead(307, { Location: `http://127.0.0.1:${targetPort}/redirected` }); response.end(); }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server?.once("listening", resolve));
    const port = (server.address() as { port: number }).port;
    await expect(testMcpServer({ id: "redirect", label: "Redirect", transport: "http", enabled: true, url: `http://127.0.0.1:${port}/mcp`, headers: { "X-Synthetic-Key": "fixture" } })).rejects.toThrow();
    expect(redirected).toBe(0);
    await new Promise<void>((resolve) => target.close(() => resolve()));
  });

  it("bounds HTTP MCP response bodies", async () => {
    const oversized = "x".repeat(MCP_MAX_HTTP_BODY_BYTES + 1);
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        response.setHeader("content-type", "application/json");
        response.end(body.method === "initialize" ? JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } }) : JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: oversized }] } }));
      });
    }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server?.once("listening", resolve));
    const port = (server.address() as { port: number }).port;
    await expect(testMcpServer({ id: "oversized", label: "Oversized", transport: "http", enabled: true, url: `http://127.0.0.1:${port}/mcp` })).rejects.toThrow("响应超过");
  });

  it("returns an SSE response as soon as the matching JSON-RPC event arrives", async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (body.method === "initialize") { response.setHeader("content-type", "application/json"); response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } })); return; }
        if (body.method === "notifications/initialized") { response.statusCode = 202; response.end(); return; }
        response.setHeader("content-type", "text/event-stream");
        response.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "streamed" }] } })}\n\n`);
        const timer = setInterval(() => response.write(": keep-alive\n\n"), 100);
        request.on("close", () => clearInterval(timer));
      });
    }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server?.once("listening", resolve));
    const port = (server.address() as { port: number }).port;
    const started = Date.now();
    const result = await testMcpServer({ id: "sse", label: "SSE", transport: "http", enabled: true, url: `http://127.0.0.1:${port}/mcp` });
    expect(result.tools[0]?.name).toBe("streamed");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("only exposes passed tools for the current configuration fingerprint", () => {
    const serverConfig: McpServerConfig = { id: "fixture", label: "Fixture", transport: "http", enabled: true, url: "http://127.0.0.1:1234/mcp", test: { status: "passed", configFingerprint: "stale", tools: [{ name: "secret" }] } };
    expect(composeEnabledMcpInstructions({ mcpServers: [serverConfig] })).toBe("");
    serverConfig.test!.configFingerprint = mcpConfigFingerprint(serverConfig);
    expect(composeEnabledMcpInstructions({ mcpServers: [serverConfig] })).toContain("secret");
  });
});
