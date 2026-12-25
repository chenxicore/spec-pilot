import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { AppSettings, McpServerConfig, McpToolInputSchema, McpToolRisk, McpToolSummary } from "../domain/project/types";
import { isolatedProviderEnvironment } from "../server/process/execution-environment";

const MCP_PROTOCOL_VERSION = "2025-06-18";
const MCP_TIMEOUT_MS = 15_000;
const MCP_MAX_HEADERS = 64;
const MCP_MAX_HEADER_VALUE = 4096;
export const MCP_MAX_HTTP_BODY_BYTES = 2 * 1024 * 1024;

type JsonRpcResponse = { id?: number; result?: Record<string, unknown>; error?: { message?: string } };

function configForFingerprint(server: McpServerConfig) {
  const { test: _test, ...config } = server;
  return config;
}

export function mcpConfigFingerprint(server: McpServerConfig) {
  return createHash("sha256").update(JSON.stringify(configForFingerprint(server))).digest("hex").slice(0, 16);
}

/** Validate outbound MCP configuration before any network or child-process side effect. */
export function validateMcpServerConfig(server: McpServerConfig) {
  if (server.transport === "stdio") {
    if (!server.command?.trim() || server.command.includes("\u0000")) throw new Error("MCP stdio 命令无效");
  } else {
    if (!server.url) throw new Error("MCP HTTP 服务缺少 URL");
    let parsed: URL;
    try { parsed = new URL(server.url); } catch { throw new Error("MCP URL 无效"); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("MCP URL 仅支持 http/https 且不能包含内嵌凭据");
  }
  const headers = server.headers || {};
  if (Object.keys(headers).length > MCP_MAX_HEADERS) throw new Error("MCP 请求头数量超过上限");
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n\u0000]/.test(value) || value.length > MCP_MAX_HEADER_VALUE) throw new Error(`MCP 请求头无效：${name}`);
  }
  for (const [name, value] of Object.entries(server.env || {})) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || /[\u0000\r\n]/.test(value) || value.length > MCP_MAX_HEADER_VALUE) throw new Error(`MCP 环境变量无效：${name}`);
}

function inferToolRisk(name: string, description?: string, annotations?: Record<string, unknown>): McpToolRisk {
  if (annotations?.readOnlyHint === true) return "read";
  if (annotations?.destructiveHint === true) return "destructive";
  const text = `${name} ${description || ""}`.toLowerCase();
  if (/(delete|remove|drop|destroy|purge|publish|deploy|reset|revoke|删除|移除|清空|发布|部署|重置|撤销)/.test(text)) return "destructive";
  if (/(get|list|search|find|fetch|read|query|describe|lookup|status|read|查询|搜索|读取|获取|查看|状态)/.test(text)) return "read";
  if (/(create|update|set|write|send|create|put|post|patch|add|生成|创建|更新|写入|发送)/.test(text)) return "write";
  return "unknown";
}

function normalizeInputSchema(value: unknown): McpToolInputSchema | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const schema = value as Record<string, unknown>;
  const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
    ? Object.fromEntries(Object.entries(schema.properties as Record<string, unknown>).flatMap(([key, item]) => item && typeof item === "object" && !Array.isArray(item) ? [[key, item]] : []))
    : undefined;
  const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string").slice(0, 100) : undefined;
  return { ...schema, type: schema.type === "object" ? "object" : undefined, ...(properties ? { properties: properties as McpToolInputSchema["properties"] } : {}), ...(required ? { required } : {}) };
}

function normalizeTools(value: unknown): McpToolSummary[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const tool = item as Record<string, unknown>;
    if (typeof tool.name !== "string" || !tool.name.trim()) return [];
    const description = typeof tool.description === "string" && tool.description.trim() ? tool.description.slice(0, 300) : undefined;
    const annotations = tool.annotations && typeof tool.annotations === "object" && !Array.isArray(tool.annotations) ? tool.annotations as Record<string, unknown> : undefined;
    return [{ name: tool.name, ...(description ? { description } : {}), ...(normalizeInputSchema(tool.inputSchema) ? { inputSchema: normalizeInputSchema(tool.inputSchema) } : {}), risk: inferToolRisk(tool.name, description, annotations) }];
  }).slice(0, 200);
}

export function validateMcpToolArguments(tool: McpToolSummary, args: Record<string, unknown>) {
  const schema = tool.inputSchema;
  if (!schema) return;
  for (const required of schema.required || []) if (!(required in args) || args[required] === undefined || args[required] === null || args[required] === "") throw new Error(`缺少 MCP 必填参数：${required}`);
  for (const [name, property] of Object.entries(schema.properties || {})) {
    if (!(name in args)) continue;
    const value = args[name];
    if (property.enum?.length && !property.enum.some((option) => JSON.stringify(option) === JSON.stringify(value))) throw new Error(`MCP 参数「${name}」不在允许的枚举值内`);
    if (property.type === "string" && typeof value !== "string") throw new Error(`MCP 参数「${name}」必须是字符串`);
    if (property.type === "boolean" && typeof value !== "boolean") throw new Error(`MCP 参数「${name}」必须是布尔值`);
    if ((property.type === "number" || property.type === "integer") && (typeof value !== "number" || !Number.isFinite(value) || property.type === "integer" && !Number.isInteger(value))) throw new Error(`MCP 参数「${name}」必须是${property.type === "integer" ? "整数" : "数字"}`);
    if (property.type === "object" && (!value || typeof value !== "object" || Array.isArray(value))) throw new Error(`MCP 参数「${name}」必须是对象`);
    if (property.type === "array" && !Array.isArray(value)) throw new Error(`MCP 参数「${name}」必须是数组`);
  }
}

function responseError(response: JsonRpcResponse) {
  if (response.error) throw new Error(response.error.message || "MCP JSON-RPC 调用失败");
  if (!response.result) throw new Error("MCP 返回了空响应");
  return response.result;
}

function parseSse(text: string, id: unknown): JsonRpcResponse | undefined {
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
    try { const parsed = JSON.parse(data) as JsonRpcResponse; if (parsed.id === id) return parsed; } catch { /* Ignore notifications and keep looking for this response. */ }
  }
}

async function readHttpBody(response: Response, expectedId: unknown, contentType: string) {
  if (!response.body) return { text: "" };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > MCP_MAX_HTTP_BODY_BYTES) {
        await reader.cancel();
        throw new Error(`MCP HTTP 响应超过 ${MCP_MAX_HTTP_BODY_BYTES} 字节上限`);
      }
      text += decoder.decode(next.value, { stream: true });
      if (expectedId !== undefined && contentType.includes("text/event-stream")) {
        const parsed = parseSse(text, expectedId);
        if (parsed) {
          await reader.cancel();
          return { text, parsed };
        }
      }
    }
    text += decoder.decode();
    return { text };
  } finally {
    reader.releaseLock();
  }
}

async function httpRequest(server: McpServerConfig, body: Record<string, unknown>, sessionId?: string, externalSignal?: AbortSignal) {
  validateMcpServerConfig(server);
  if (externalSignal?.aborted) throw new Error("MCP 调用已取消");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MCP_TIMEOUT_MS);
  const abort = () => controller.abort();
  externalSignal?.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(server.url!, { method: "POST", redirect: "error", signal: controller.signal, headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json", ...(server.headers || {}), ...(body.method !== "initialize" ? { "MCP-Protocol-Version": MCP_PROTOCOL_VERSION } : {}), ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}) }, body: JSON.stringify(body) });
    const contentType = response.headers.get("content-type") || "";
    const bodyResult = await readHttpBody(response, body.id, contentType);
    const text = bodyResult.text;
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 240)}`);
    // Notifications normally return HTTP 202 without a JSON-RPC body.
    if (body.id === undefined) return { response: {} as JsonRpcResponse, sessionId: response.headers.get("mcp-session-id") || sessionId };
    let parsed: JsonRpcResponse | undefined;
    if (bodyResult.parsed) parsed = bodyResult.parsed;
    else if (contentType.includes("text/event-stream")) parsed = parseSse(text, body.id);
    else { try { parsed = JSON.parse(text) as JsonRpcResponse; } catch { parsed = parseSse(text, body.id); } }
    if (!parsed || parsed.id !== body.id) throw new Error("MCP 没有返回匹配的 JSON-RPC 响应");
    return { response: parsed, sessionId: response.headers.get("mcp-session-id") || sessionId };
  } finally { clearTimeout(timer); externalSignal?.removeEventListener("abort", abort); }
}

type McpSession = {
  request: (id: number, method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;
  initialized: () => Promise<void>;
};

function withStdioSession<T>(server: McpServerConfig, externalSignal: AbortSignal | undefined, use: (session: McpSession) => Promise<T>): Promise<T> {
  validateMcpServerConfig(server);
  if (externalSignal?.aborted) return Promise.reject(new Error("MCP 调用已取消"));
  return new Promise<T>((resolve, reject) => {
    const child = spawn(server.command!, server.args || [], { env: isolatedProviderEnvironment(process.env, server.env || {}), stdio: ["pipe", "pipe", "pipe"] });
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    let settled = false;
    let pending: { id: number; resolve: (response: Record<string, unknown>) => void; reject: (error: Error) => void } | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", abort);
      pending?.reject(error || new Error("MCP 会话已结束"));
      pending = undefined;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 1000);
      killTimer.unref();
      if (error) reject(error); else resolve(value as T);
    };
    const timer = setTimeout(() => finish(new Error("MCP stdio 响应超时")), MCP_TIMEOUT_MS);
    const abort = () => finish(new Error("MCP 调用已取消"));
    externalSignal?.addEventListener("abort", abort, { once: true });
    child.on("error", error => finish(error));
    child.stdin.on("error", error => finish(error));
    child.on("close", code => { clearTimeout(killTimer); if (!settled) finish(new Error(`MCP stdio 进程提前退出（${code ?? "unknown"}）`)); });
    child.stderr.resume();
    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      buffer += decoder.write(chunk);
      if (buffer.length > 2 * 1024 * 1024) return finish(new Error("MCP stdio 响应超过大小上限"));
      let index: number;
      while (!settled && (index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1);
        let parsed: JsonRpcResponse;
        try { parsed = JSON.parse(line) as JsonRpcResponse; } catch { continue; }
        if (!parsed || typeof parsed !== "object" || !pending || parsed.id !== pending.id) continue;
        const current = pending;
        pending = undefined;
        try { current.resolve(responseError(parsed)); } catch (error) { current.reject(error as Error); }
      }
    });
    const session: McpSession = {
      request: (id, method, params) => new Promise((resolveRequest, rejectRequest) => {
        if (settled) return rejectRequest(new Error("MCP 会话已结束"));
        if (pending) return rejectRequest(new Error("MCP 请求尚未完成"));
        pending = { id, resolve: resolveRequest, reject: rejectRequest };
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      }),
      initialized: async () => { child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`); }
    };
    void use(session).then(value => finish(undefined, value), error => finish(error instanceof Error ? error : new Error(String(error))));
  });
}

async function withMcpSession<T>(server: McpServerConfig, signal: AbortSignal | undefined, use: (session: McpSession) => Promise<T>) {
  if (server.transport === "stdio") return withStdioSession(server, signal, use);
  let sessionId: string | undefined;
  return use({
    request: async (id, method, params) => {
      const reply = await httpRequest(server, { jsonrpc: "2.0", id, method, params }, sessionId, signal);
      sessionId = reply.sessionId;
      return responseError(reply.response);
    },
    initialized: async () => { await httpRequest(server, { jsonrpc: "2.0", method: "notifications/initialized" }, sessionId, signal); }
  });
}

async function initialize(session: McpSession) {
  const result = await session.request(1, "initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "SpecPilot", version: "0.1.0" } });
  await session.initialized();
  return result;
}

export async function testMcpServer(server: McpServerConfig) {
  return withMcpSession(server, undefined, async session => {
    const initialized = await initialize(session);
    const listed = await session.request(2, "tools/list", {});
    const serverInfo = initialized.serverInfo && typeof initialized.serverInfo === "object" ? initialized.serverInfo as Record<string, unknown> : {};
    return { serverName: typeof serverInfo.name === "string" ? serverInfo.name : undefined, serverVersion: typeof serverInfo.version === "string" ? serverInfo.version : undefined, protocolVersion: typeof initialized.protocolVersion === "string" ? initialized.protocolVersion : undefined, tools: normalizeTools(listed.tools) };
  });
}

export async function callMcpTool(server: McpServerConfig, toolName: string, args: Record<string, unknown>, signal?: AbortSignal) {
  return withMcpSession(server, signal, async session => {
    await initialize(session);
    const listed = await session.request(2, "tools/list", {});
    const tool = normalizeTools(listed.tools).find(tool => tool.name === toolName);
    if (!tool) throw new Error(`MCP 工具不存在：${toolName}`);
    validateMcpToolArguments(tool, args);
    const result = await session.request(3, "tools/call", { name: toolName, arguments: args });
    if (signal?.aborted) throw new Error('MCP 调用已取消');
    if (result.isError === true) throw new Error(`MCP 工具执行失败：${JSON.stringify(result.content || []).slice(0, 1000)}`);
    return result;
  });
}

export function composeEnabledMcpInstructions(settings: Pick<AppSettings, "mcpServers">) {
  const servers = (settings.mcpServers || []).filter((server) => server.enabled && server.test?.status === "passed" && server.test.configFingerprint === mcpConfigFingerprint(server));
  if (!servers.length) return "";
  return `\n\n## Verified MCP capabilities\n${servers.map((server) => `- ${server.label} (${server.transport}): ${(server.test?.tools || []).map((tool) => tool.description ? `${tool.name} - ${tool.description}` : tool.name).join(", ") || "no tools reported"}`).join("\n")}\nThese are host-tested configurations, not proof that their tools are attached to this request. Use only tools actually exposed by the current runtime; a text inventory does not mount MCP. CLI-native MCP configuration is separate from SpecPilot settings. Do not claim execution evidence without a recorded tool result.`;
}
