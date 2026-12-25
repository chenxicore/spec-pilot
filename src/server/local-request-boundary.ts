import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import cors from "cors";
import type { Request, RequestHandler, Response } from "express";

export type LocalRequestBoundaryOptions = { uiOrigins?: readonly string[] };
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const READ_METHODS = new Set(["GET", "HEAD"]);
const PREVIEW_HOST = /^([a-f0-9]{40})\.preview\.localhost$/;
const DEFAULT_UI_ORIGINS = ["http://127.0.0.1:5192", "http://localhost:5192", "http://[::1]:5192"];
const SANDBOX_PERMISSIONS = "allow-scripts allow-forms allow-modals allow-popups allow-downloads";
export const API_DOCUMENT_SANDBOX = `sandbox ${SANDBOX_PERMISSIONS}`;
export const PREVIEW_DOCUMENT_SANDBOX = `sandbox ${SANDBOX_PERMISSIONS} allow-same-origin`;
/** Frozen workspace pages get only same-run assets, form events and origin-bound storage. */
export function frozenRunPreviewCsp(isolated: boolean) {
  const sandbox = isolated ? "sandbox allow-scripts allow-forms allow-same-origin" : "sandbox allow-scripts";
  const local = isolated ? " 'self'" : "";
  return sandbox + "; default-src 'none'; script-src 'unsafe-inline'" + local
    + "; style-src 'unsafe-inline'" + local + "; img-src data:" + local + "; font-src" + (local || " 'none'")
    + "; worker-src 'none'; frame-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'";
}

export function staticPreviewCsp(isolatedOrigin: boolean, bundleFetch = false) {
  const sandbox = (isolatedOrigin ? PREVIEW_DOCUMENT_SANDBOX : API_DOCUMENT_SANDBOX).replace(" allow-popups", "");
  const local = isolatedOrigin ? " 'self'" : "";
  return sandbox + "; default-src 'none'; script-src 'unsafe-inline'" + local
    + "; style-src 'unsafe-inline'" + local
    + "; img-src data: blob:" + local + "; font-src data:" + local + "; media-src blob:" + local
    + (isolatedOrigin && bundleFetch ? "; connect-src 'self'" : "; connect-src 'none'")
    + "; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
}

function canonicalOrigin(value: string) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname) || url.origin !== value) return undefined;
    return url.origin;
  } catch { return undefined; }
}

function singleHeader(request: Request, name: string) {
  let count = 0;
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index].toLowerCase() === name) count += 1;
  }
  const value = request.headers[name];
  return count <= 1 && !Array.isArray(value) ? value : false;
}

function localAuthority(request: Request) {
  const host = singleHeader(request, "host");
  if (!host || /[\s/@?#,\\%]/.test(host)) return undefined;
  try {
    const url = new URL(`http://${host}`);
    const port = Number(url.port || 80);
    if (url.host !== host.toLowerCase() || port !== request.socket.localPort) return undefined;
    return url;
  } catch { return undefined; }
}

/** Only known resource bundles are eligible. Decode once, before binding their identity. */
function previewScope(path: string) {
  if (!path.startsWith("/") || path.includes("\\")) return undefined;
  try {
    const segments = path.slice(1).split("/").map(segment => decodeURIComponent(segment));
    if (segments.some(segment => !segment || segment === "." || segment === ".." || /[%/\\\u0000-\u001f\u007f]/.test(segment))) return undefined;
    const canonical = `/${segments.map(encodeURIComponent).join("/")}`;
    if (canonical !== path) return undefined;
    const match = /^(\/api\/(?:official-materials\/[^/]+|design-systems\/[^/]+|prototype-starters\/[^/]+|projects\/[^/]+\/(?:company-template|materials\/[^/]+|deliverables\/prototype(?:\/versions\/[1-9][0-9]*)?\/artifact|workspace-preview|conversation\/runs\/[^/]+|agent\/tasks\/[^/]+\/(?:prototype|materials\/[^/]+)))\/files\/).+$/.exec(canonical);
    return match ? { prefix: match[1], path: canonical } : undefined;
  } catch { return undefined; }
}

function deny(response: Response, code: string, status = 403) {
  response.status(status).json({ code, message: "请求来源或本地地址不匹配，请从 SpecPilot 页面重试。" });
}

/** A process-local capability: one hostname grants GET/HEAD access to one files bundle only. */
export function createLocalRequestBoundary(options: LocalRequestBoundaryOptions = {}): RequestHandler {
  const configuredOrigins = options.uiOrigins ?? (process.env.SPECPILOT_UI_ORIGINS === undefined
    ? DEFAULT_UI_ORIGINS : process.env.SPECPILOT_UI_ORIGINS.split(",").map(value => value.trim()));
  const uiOrigins = new Set(configuredOrigins.map(origin => {
    const validated = canonicalOrigin(origin);
    if (!validated) throw new Error("SPECPILOT_UI_ORIGINS must contain explicit loopback HTTP(S) origins only");
    return validated;
  }));
  const key = randomBytes(32);
  const signature = (scope: string) => createHmac("sha256", key).update(scope).digest("hex").slice(0, 40);
  const handleCors = cors({ origin: true, methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], maxAge: 0 });
  const handlePreviewCors = cors({ origin: true, methods: ["GET", "HEAD", "OPTIONS"], maxAge: 0 });

  return (request, response, next) => {
    const authority = localAuthority(request);
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (!authority) { deny(response, "LOCAL_HOST_REJECTED"); return; }
    const path = request.url.split("?", 1)[0];
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) { deny(response, "LOCAL_PATH_INVALID", 400); return; }
    const isApi = /^\/api(?:\/|$)/i.test(path);
    const previewHost = PREVIEW_HOST.exec(authority.hostname);
    if (!LOOPBACK_HOSTS.has(authority.hostname) && !previewHost) { deny(response, "LOCAL_HOST_REJECTED"); return; }
    // Even static files / SPA fallback must never be served on a preview capability host.
    if (!isApi && !previewHost) { next(); return; }
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy", API_DOCUMENT_SANDBOX);
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.vary("Origin");
    response.vary("Sec-Fetch-Site");
    response.vary("Sec-Fetch-Dest");
    const origin = singleHeader(request, "origin");
    const referer = singleHeader(request, "referer");
    const site = singleHeader(request, "sec-fetch-site");
    const destination = singleHeader(request, "sec-fetch-dest");
    if (origin === false || referer === false || site === false || destination === false) { deny(response, "LOCAL_HEADERS_INVALID", 400); return; }
    if (site && !["none", "same-origin", "same-site", "cross-site"].includes(site)) { deny(response, "LOCAL_HEADERS_INVALID", 400); return; }
    const ownOrigins = [...LOOPBACK_HOSTS].map(host => new URL(`http://${host}:${request.socket.localPort}`).origin);
    const trustedOrigin = (value: string) => uiOrigins.has(value) || ownOrigins.includes(value);
    let referrerUrl: URL | undefined;
    if (referer) {
      try { referrerUrl = new URL(referer); } catch { deny(response, "LOCAL_HEADERS_INVALID", 400); return; }
      if (referrerUrl.username || referrerUrl.password || referrerUrl.hash) { deny(response, "LOCAL_HEADERS_INVALID", 400); return; }
    }

    const scope = previewScope(path);
    if (previewHost) {
      const expected = scope && signature(scope.prefix);
      if (!expected || !timingSafeEqual(Buffer.from(previewHost[1]), Buffer.from(expected))) { deny(response, "PREVIEW_SCOPE_REJECTED"); return; }
      const requestedMethod = singleHeader(request, "access-control-request-method");
      if (!READ_METHODS.has(request.method) && !(request.method === "OPTIONS" && requestedMethod && READ_METHODS.has(requestedMethod))) { deny(response, "PREVIEW_READ_ONLY"); return; }
      // The capability is required even for opaque frames; no broad null-origin exemption exists.
      if (origin && origin !== "null" && origin !== authority.origin && !trustedOrigin(origin)) { deny(response, "LOCAL_ORIGIN_REJECTED"); return; }
      response.setHeader("Content-Security-Policy", staticPreviewCsp(true, true));
      response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      response.locals.previewIsolatedOrigin = true;
      handlePreviewCors(request, response, next);
      return;
    }

    if (origin && (!canonicalOrigin(origin) || !trustedOrigin(origin))) { deny(response, "LOCAL_ORIGIN_REJECTED"); return; }
    // An API document is not the application UI, even when its Referer has a loopback origin.
    if (referrerUrl && (!trustedOrigin(referrerUrl.origin) || /^\/api(?:\/|$)/i.test(referrerUrl.pathname))) { deny(response, "LOCAL_REFERER_REJECTED"); return; }
    if (!origin) {
      if (site === "cross-site" || (site === "same-site" && !referrerUrl)) { deny(response, "LOCAL_SITE_REJECTED"); return; }
      if (site === "none" && (!READ_METHODS.has(request.method) || destination !== "document")) { deny(response, "LOCAL_SITE_REJECTED"); return; }
      // CLI clients have neither Origin nor browser metadata. Browser requests with partial
      // metadata must not silently take that CLI path (e.g. opaque, no-referrer subresources).
      if (!site && destination) { deny(response, "LOCAL_SITE_REJECTED"); return; }
    }
    if (scope && READ_METHODS.has(request.method) && (destination === "iframe" || destination === "document")) {
      const query = request.url.includes("?") ? request.url.slice(request.url.indexOf("?")) : "";
      response.redirect(307, `http://${signature(scope.prefix)}.preview.localhost:${request.socket.localPort}${scope.path}${query}`);
      return;
    }
    if (scope) response.setHeader("Content-Security-Policy", staticPreviewCsp(false));
    handleCors(request, response, next);
  };
}
