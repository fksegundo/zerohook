import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildWebhookOutcome,
  createDefaultConfig,
  ENDPOINT_ID_REGEX,
  extractOwnerToken,
  formatStreamEvent,
  MAX_BODY_BYTES,
  MAX_HARD_BODY_BYTES,
  MAX_WS_BUFFERED_BYTES,
  OWNER_RECONNECT_GRACE_MS,
  parseIncomingUrl,
  parseStreamOptions,
  sanitizeConfig,
  setTimingSafeEqualImpl,
  SSE_KEEPALIVE_MS,
  timingSafeEqual,
  UI_SECURITY_HEADERS,
  WEBHOOK_CORS_HEADERS,
  WEBHOOK_SANDBOX_HEADERS,
  type BodyReadResult,
} from "../shared/core.ts";
import type { EndpointConfig } from "../shared/types.ts";
import { HubManager, type StreamListener } from "./hub.ts";
import { normalizeIpKey, resolveClientIp } from "./ip.ts";
import { SlidingWindowRateLimiter } from "./rateLimit.ts";
import { attachWebSocketServer } from "./ws.ts";

// Plug in Node.js native constant-time byte comparison
setTimingSafeEqualImpl((a, b) => crypto.timingSafeEqual(a, b));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CF_ASSETS_DIR = path.resolve(
  __dirname,
  "..",
  ".cloudflare",
  "output",
  "v1",
  "workers",
  "default",
  "assets"
);
const LEGACY_DIST_CLIENT_DIR = path.resolve(__dirname, "..", "dist", "client");
const DEFAULT_DIST_CLIENT_DIR = fs.existsSync(CF_ASSETS_DIR)
  ? CF_ASSETS_DIR
  : LEGACY_DIST_CLIENT_DIR;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const API_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export interface ZeroHookServerOptions {
  distClientDir?: string;
  maxEndpoints?: number;
  maxEndpointsPerIp?: number;
  /** Override all 3 route limiters at once (e.g. 0 to disable in tests) */
  rateLimitRpm?: number;
  webhookRateLimitRpm?: number;
  sessionRateLimitRpm?: number;
  controlRateLimitRpm?: number;
  trustProxy?: boolean;
  /** Number of trusted reverse-proxy hops appending to X-Forwarded-For (default 1 when trustProxy=true) */
  trustedProxyHops?: number;
  heartbeatIntervalMs?: number;
  maxWsBufferedBytes?: number;
  /** Grace period before destroying sessions kept alive only by locked sockets */
  ownerReconnectGraceMs?: number;
}

function readNodeBodyWithLimit(
  req: http.IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
  hardMaxBytes = MAX_HARD_BODY_BYTES
): Promise<BodyReadResult> {
  return new Promise((resolve) => {
    const method = (req.method || "GET").toUpperCase();
    if (method === "GET" || method === "HEAD") {
      resolve({ status: "completed", body: "", bodySize: 0, isTruncated: false });
      return;
    }

    const declaredLen = Number(req.headers["content-length"]);
    if (Number.isFinite(declaredLen) && declaredLen > hardMaxBytes) {
      resolve({
        status: "tooLarge",
        body: "",
        bodySize: declaredLen,
        isTruncated: true,
      });
      return;
    }

    const chunks: Buffer[] = [];
    let collected = 0;
    let totalRead = 0;
    let isTruncated = false;
    let settled = false;

    const finish = (result: BodyReadResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      totalRead += chunk.length;

      if (totalRead > hardMaxBytes) {
        req.pause();
        finish({
          status: "tooLarge",
          body: "",
          bodySize: totalRead,
          isTruncated: true,
        });
        return;
      }

      if (collected < maxBytes) {
        const remaining = maxBytes - collected;
        if (chunk.length <= remaining) {
          chunks.push(chunk);
          collected += chunk.length;
        } else {
          chunks.push(chunk.subarray(0, remaining));
          collected += remaining;
          isTruncated = true;
        }
      } else {
        isTruncated = true;
      }
    });

    req.on("end", () => {
      if (!req.complete) {
        finish({
          status: "aborted",
          body: "",
          bodySize: totalRead,
          isTruncated: false,
        });
        return;
      }
      finish({
        status: "completed",
        body:
          collected > 0 ? Buffer.concat(chunks, collected).toString("utf8") : "",
        bodySize: totalRead,
        isTruncated,
      });
    });

    req.on("aborted", () => {
      finish({
        status: "aborted",
        body: "",
        bodySize: totalRead,
        isTruncated: false,
      });
    });

    req.on("error", () => {
      finish({
        status: "readError",
        body: "",
        bodySize: totalRead,
        isTruncated: false,
      });
    });
  });
}

export function createZeroHookServer(options: ZeroHookServerOptions = {}) {
  const distClientDir = options.distClientDir ?? DEFAULT_DIST_CLIENT_DIR;
  const maxEndpoints =
    options.maxEndpoints ?? Number(process.env.MAX_ENDPOINTS || 5000);
  const maxEndpointsPerIp =
    options.maxEndpointsPerIp ?? Number(process.env.MAX_ENDPOINTS_PER_IP || 20);

  const globalOverride =
    options.rateLimitRpm !== undefined
      ? options.rateLimitRpm
      : process.env.RATE_LIMIT_RPM !== undefined
        ? Number(process.env.RATE_LIMIT_RPM)
        : undefined;

  const webhookRpm =
    options.webhookRateLimitRpm ??
    globalOverride ??
    Number(process.env.RATE_LIMIT_WEBHOOK_RPM || 300);
  const sessionRpm =
    options.sessionRateLimitRpm ??
    globalOverride ??
    Number(process.env.RATE_LIMIT_SESSION_RPM || 60);
  const controlRpm =
    options.controlRateLimitRpm ??
    globalOverride ??
    Number(process.env.RATE_LIMIT_CONTROL_RPM || 30);

  const trustProxy =
    options.trustProxy ?? process.env.TRUST_PROXY === "true";
  const trustedProxyHops =
    options.trustedProxyHops ??
    (process.env.TRUSTED_PROXY_HOPS !== undefined
      ? Number(process.env.TRUSTED_PROXY_HOPS)
      : trustProxy
        ? 1
        : 0);

  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;
  const maxWsBufferedBytes =
    options.maxWsBufferedBytes ?? MAX_WS_BUFFERED_BYTES;
  const ownerReconnectGraceMs =
    options.ownerReconnectGraceMs ?? OWNER_RECONNECT_GRACE_MS;

  const hubs = new HubManager(
    maxEndpoints,
    maxWsBufferedBytes,
    maxEndpointsPerIp
  );
  const webhookLimiter = new SlidingWindowRateLimiter(webhookRpm);
  const sessionLimiter = new SlidingWindowRateLimiter(sessionRpm);
  const controlLimiter = new SlidingWindowRateLimiter(controlRpm);

  function getClientIp(req: http.IncomingMessage): string {
    return resolveClientIp(
      req.socket.remoteAddress,
      req.headers["x-forwarded-for"],
      trustedProxyHops
    );
  }

  function getRateLimitKey(req: http.IncomingMessage): string {
    return normalizeIpKey(getClientIp(req));
  }

  function getProto(req: http.IncomingMessage): string {
    if (trustedProxyHops > 0) {
      const fwd = req.headers["x-forwarded-proto"];
      const raw = Array.isArray(fwd) ? fwd[0] : fwd;
      const parts = raw
        ?.split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (parts && parts.length > 0) {
        const chosen = parts[Math.max(0, parts.length - trustedProxyHops)];
        if (chosen === "https" || chosen === "http") return chosen;
      }
    }
    return "http";
  }

  function serveStatic(res: http.ServerResponse, pathname: string) {
    const requested =
      pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    let filePath = path.resolve(distClientDir, requested);
    const rel = path.relative(distClientDir, filePath);

    if (
      rel.startsWith("..") ||
      path.isAbsolute(rel) ||
      !fs.existsSync(filePath) ||
      fs.statSync(filePath).isDirectory()
    ) {
      filePath = path.join(distClientDir, "index.html");
    }

    if (!fs.existsSync(filePath)) {
      res.writeHead(404, {
        ...UI_SECURITY_HEADERS,
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end("Frontend not built. Run `npm run build` first.");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      ...UI_SECURITY_HEADERS,
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control":
        ext === ".html" ? "no-cache" : "public, max-age=31536000, immutable",
    });
    fs.createReadStream(filePath).pipe(res);
  }

  function handleApiStream(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL
  ) {
    if ((req.method || "GET").toUpperCase() !== "GET") {
      res.writeHead(405, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }

    const ipKey = getRateLimitKey(req);
    const rl = sessionLimiter.check(ipKey);
    if (!rl.allowed) {
      res.writeHead(429, {
        ...API_HEADERS,
        "Content-Type": "application/json",
        "Retry-After": String(rl.retryAfterSec),
      });
      res.end(JSON.stringify({ error: "Too Many Requests" }));
      return;
    }

    const id = url.pathname.slice(12).split("/")[0];
    if (!id || !ENDPOINT_ID_REGEX.test(id)) {
      res.writeHead(400, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid endpoint ID" }));
      return;
    }

    let hub = hubs.get(id);
    const isNewSession = !hub;

    if (isNewSession) {
      const created = hubs.create(id, ipKey);
      if (!created.ok) {
        const status = created.reason === "ip_cap" ? 429 : 503;
        res.writeHead(status, {
          ...API_HEADERS,
          "Content-Type": "application/json",
        });
        res.end(
          JSON.stringify({
            error:
              created.reason === "ip_cap"
                ? "Too many active endpoints for this IP"
                : "Too many active endpoints",
          })
        );
        return;
      }
      hub = created.hub;
    }

    const activeHub = hub!;
    if (!hubs.hasCapacityForListener(activeHub, false)) {
      res.writeHead(429, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Too many listeners on this endpoint" }));
      return;
    }

    const ownerHeader = Array.isArray(req.headers["x-zerohook-owner"])
      ? req.headers["x-zerohook-owner"][0]
      : req.headers["x-zerohook-owner"];
    const providedToken = extractOwnerToken(ownerHeader);

    let isOwner = isNewSession;
    if (!isNewSession) {
      const tokenValid =
        providedToken !== null &&
        timingSafeEqual(providedToken, activeHub.ownerSecret);
      if (tokenValid) {
        isOwner = true;
      } else if (!activeHub.config.allowObservers) {
        res.writeHead(401, { ...API_HEADERS, "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error:
              "Unauthorized. Provide the endpoint Owner Token via 'X-ZeroHook-Owner: <token>'.",
          })
        );
        return;
      }
    }

    const acceptHeader = Array.isArray(req.headers.accept)
      ? req.headers.accept[0]
      : req.headers.accept;
    const opts = parseStreamOptions(url, acceptHeader);

    res.writeHead(200, {
      ...API_HEADERS,
      "Content-Type":
        opts.format === "jsonl"
          ? "application/x-ndjson; charset=utf-8"
          : "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
    });

    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let keepAliveTimer: ReturnType<typeof setInterval> | null = null;

    const cleanupStream = () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      if (keepAliveTimer) clearInterval(keepAliveTimer);
      activeHub.streams.delete(listener);
      hubs.cleanupHubIfEmpty(id, activeHub);
      if (hubs.get(id)) {
        hubs.reconcileSessionLifecycle(id, activeHub, ownerReconnectGraceMs);
        hubs.broadcastActiveCount(id, activeHub);
      }
      if (!res.writableEnded) res.end();
    };

    const listener: StreamListener = {
      format: opts.format,
      limit: opts.limit,
      received: 0,
      isOwner,
      write: (chunk: string) => {
        if (closed || res.writableEnded) return;
        // Enforce HTTP streaming backpressure
        if (res.writableLength > maxWsBufferedBytes) {
          cleanupStream();
          return;
        }
        res.write(chunk);
      },
      close: cleanupStream,
    };

    activeHub.streams.add(listener);
    hubs.reconcileSessionLifecycle(id, activeHub, ownerReconnectGraceMs);
    const totalActive = hubs.countActiveListeners(activeHub);

    listener.write(
      formatStreamEvent(opts.format, "ready", {
        endpointId: id,
        webhookUrl: `${url.origin}/h/${id}`,
        isOwner,
        ...(isNewSession ? { ownerSecret: activeHub.ownerSecret } : {}),
        listeners: totalActive,
        limit: opts.limit,
        timeoutSec: opts.timeoutSec,
      })
    );

    hubs.broadcastActiveCount(id, activeHub);

    if (opts.format === "sse") {
      keepAliveTimer = setInterval(() => {
        listener.write(": ping\n\n");
      }, SSE_KEEPALIVE_MS);
      keepAliveTimer.unref();
    }

    timer = setTimeout(() => {
      listener.write(
        formatStreamEvent(opts.format, "timeout", {
          received: listener.received,
        })
      );
      cleanupStream();
    }, opts.timeoutSec * 1000);

    req.on("close", cleanupStream);
  }

  async function handleApiConfig(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL
  ) {
    if ((req.method || "GET").toUpperCase() !== "PUT") {
      res.writeHead(405, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }

    const rl = controlLimiter.check(getRateLimitKey(req));
    if (!rl.allowed) {
      res.writeHead(429, {
        ...API_HEADERS,
        "Content-Type": "application/json",
        "Retry-After": String(rl.retryAfterSec),
      });
      res.end(JSON.stringify({ error: "Too Many Requests" }));
      return;
    }

    const id = url.pathname.slice(12).split("/")[0];
    if (!id || !ENDPOINT_ID_REGEX.test(id)) {
      res.writeHead(400, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid endpoint ID" }));
      return;
    }

    const hub = hubs.get(id);
    if (!hub) {
      res.writeHead(404, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "No active session on this endpoint" }));
      return;
    }

    const ownerHeader = Array.isArray(req.headers["x-zerohook-owner"])
      ? req.headers["x-zerohook-owner"][0]
      : req.headers["x-zerohook-owner"];
    const providedToken = extractOwnerToken(ownerHeader);

    if (!providedToken || !timingSafeEqual(providedToken, hub.ownerSecret)) {
      res.writeHead(401, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    const readResult = await readNodeBodyWithLimit(req, 64 * 1024, 128 * 1024);
    if (readResult.status === "tooLarge") {
      // Close the connection: leftover unread body bytes would otherwise be
      // parsed as the start of the next request on keep-alive connections
      res.writeHead(413, {
        ...API_HEADERS,
        "Content-Type": "application/json",
        Connection: "close",
      });
      res.end(JSON.stringify({ error: "Config payload too large" }), () => {
        req.socket.end();
      });
      return;
    }
    if (readResult.status !== "completed") {
      res.writeHead(400, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Failed to read request body" }));
      return;
    }

    let rawBody: Partial<EndpointConfig>;
    try {
      rawBody = JSON.parse(readResult.body) as Partial<EndpointConfig>;
    } catch {
      res.writeHead(400, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON body" }));
      return;
    }

    const nextConfig = sanitizeConfig(rawBody);
    hubs.applyConfig(id, hub, nextConfig);

    res.writeHead(200, { ...API_HEADERS, "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, config: nextConfig }));
  }

  async function handleWebhook(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL
  ) {
    const clientIp = getClientIp(req);
    const rl = webhookLimiter.check(normalizeIpKey(clientIp));
    if (!rl.allowed) {
      res.writeHead(429, {
        ...WEBHOOK_CORS_HEADERS,
        ...WEBHOOK_SANDBOX_HEADERS,
        "Content-Type": "application/json",
        "Retry-After": String(rl.retryAfterSec),
      });
      res.end(JSON.stringify({ error: "Too Many Requests" }));
      return;
    }

    const id = url.pathname.slice(3).split("/")[0];
    if (!id || !ENDPOINT_ID_REGEX.test(id)) {
      res.writeHead(400, {
        ...WEBHOOK_CORS_HEADERS,
        ...WEBHOOK_SANDBOX_HEADERS,
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify({ error: "Invalid webhook endpoint ID" }));
      return;
    }

    const readResult = await readNodeBodyWithLimit(req);

    if (readResult.status === "tooLarge") {
      res.writeHead(413, {
        ...WEBHOOK_CORS_HEADERS,
        ...WEBHOOK_SANDBOX_HEADERS,
        "Content-Type": "application/json",
        Connection: "close",
      });
      res.end(JSON.stringify({ error: "Payload Too Large (max 2 MB)" }), () => {
        req.socket.end();
      });
      return;
    }

    if (readResult.status === "aborted" || readResult.status === "readError") {
      if (!res.writableEnded) {
        res.writeHead(400, {
          ...WEBHOOK_CORS_HEADERS,
          ...WEBHOOK_SANDBOX_HEADERS,
          "Content-Type": "application/json",
        });
        res.end(
          JSON.stringify({
            error:
              readResult.status === "aborted"
                ? "Request body aborted"
                : "Failed to read request body",
          })
        );
      }
      return;
    }

    const hub = hubs.get(id);
    const config = hub ? hub.config : createDefaultConfig();

    const match = url.pathname.match(/^\/h\/[^/]+(.*)$/);
    const subPath = match && match[1] ? match[1] : "/";

    // Prototype-less dictionaries: keys like `__proto__` must never
    // interact with Object.prototype when populated from client input
    const query = Object.create(null) as Record<string, string>;
    url.searchParams.forEach((v, k) => {
      query[k] = v;
    });

    const headers = Object.create(null) as Record<string, string>;
    for (const [k, v] of Object.entries(req.headers)) {
      if (v !== undefined) {
        headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
      }
    }

    const totalActive = hub ? hubs.countActiveListeners(hub) : 0;

    const outcome = buildWebhookOutcome({
      method: req.method || "GET",
      url: url.toString(),
      path: subPath,
      query,
      headers,
      body: readResult.body,
      bodySize: readResult.bodySize,
      isTruncated: readResult.isTruncated,
      clientIp,
      country: null,
      config,
      activeListeners: totalActive,
    });

    if (hub) {
      hubs.deliverWebhook(id, hub, outcome.event);
    }

    if (outcome.delayMs > 0) {
      await new Promise((r) => setTimeout(r, outcome.delayMs));
    }

    const noBody =
      outcome.statusCode === 204 ||
      outcome.statusCode === 205 ||
      outcome.statusCode === 304 ||
      (req.method || "GET").toUpperCase() === "HEAD";

    res.writeHead(outcome.statusCode, outcome.responseHeaders);
    res.end(noBody ? undefined : outcome.responseBody);
  }

  const server = http.createServer(
    {
      // Explicit timeouts: slowloris-style dribbled headers/bodies must not
      // keep connections (and memory) occupied forever
      headersTimeout: 15_000,
      requestTimeout: 30_000,
      keepAliveTimeout: 5_000,
    },
    (req, res) => {
      // Wrap the whole handler: a rejected promise inside an http.Server
      // callback becomes an unhandledRejection and kills the Node.js process
      void (async () => {
        const url = parseIncomingUrl(req.url, getProto(req), req.headers.host);
        if (!url) {
          res.writeHead(400, {
            ...API_HEADERS,
            "Content-Type": "application/json",
            Connection: "close",
          });
          res.end(JSON.stringify({ error: "Bad Request" }), () => {
            req.socket.end();
          });
          return;
        }

        if (url.pathname === "/healthz") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        if (url.pathname.startsWith("/api/stream/")) {
          handleApiStream(req, res, url);
          return;
        }

        if (url.pathname.startsWith("/api/config/")) {
          await handleApiConfig(req, res, url);
          return;
        }

        if (url.pathname.startsWith("/h/")) {
          await handleWebhook(req, res, url);
          return;
        }

        serveStatic(res, url.pathname);
      })().catch(() => {
        if (!res.writableEnded) {
          try {
            res.writeHead(500, {
              ...API_HEADERS,
              "Content-Type": "application/json",
              Connection: "close",
            });
            res.end(JSON.stringify({ error: "Internal Server Error" }));
          } catch {
            // Socket already gone
          }
        }
      });
    }
  );

  server.on("close", () => {
    webhookLimiter.close();
    sessionLimiter.close();
    controlLimiter.close();
  });

  attachWebSocketServer(
    server,
    hubs,
    sessionLimiter,
    getRateLimitKey,
    heartbeatIntervalMs,
    ownerReconnectGraceMs
  );

  return server;
}

// Run directly when invoked as main entrypoint
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const PORT = Number(process.env.PORT || 3000);
  const HOST = process.env.HOST || "0.0.0.0";
  const server = createZeroHookServer();
  server.listen(PORT, HOST, () => {
    console.log(`ZeroHook (zero-storage) listening on http://${HOST}:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
