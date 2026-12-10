import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import {
  buildWebhookOutcome,
  createDefaultConfig,
  ENDPOINT_ID_REGEX,
  extractOwnerToken,
  formatStreamEvent,
  MAX_BODY_BYTES,
  MAX_HARD_BODY_BYTES,
  MAX_SOCKETS_PER_ENDPOINT,
  parseStreamOptions,
  redactConfigForObserver,
  sanitizeConfig,
  timingSafeEqual,
  UI_SECURITY_HEADERS,
  WEBHOOK_CORS_HEADERS,
  WEBHOOK_SANDBOX_HEADERS,
  type StreamFormat,
} from "../shared/core.ts";
import type {
  ClientToServerMessage,
  EndpointConfig,
  ServerToClientMessage,
} from "../shared/types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST_CLIENT_DIR = path.resolve(__dirname, "..", "dist", "client");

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

interface TrackedSocket {
  ws: WebSocket;
  isOwner: boolean;
  locked: boolean;
  isAlive: boolean;
}

interface StreamListener {
  format: StreamFormat;
  limit: number | null;
  received: number;
  isOwner: boolean;
  write: (chunk: string) => void;
  close: () => void;
}

interface Hub {
  ownerSecret: string;
  config: EndpointConfig;
  sockets: Set<TrackedSocket>;
  streams: Set<StreamListener>;
}

const API_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export interface ZeroHookServerOptions {
  distClientDir?: string;
  maxEndpoints?: number;
  rateLimitRpm?: number;
  trustProxy?: boolean;
  heartbeatIntervalMs?: number;
}

class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs = 60_000;

  constructor(limitPerMinute: number) {
    this.limit = limitPerMinute;
  }

  check(key: string): { allowed: boolean; retryAfterSec: number } {
    if (this.limit <= 0) return { allowed: true, retryAfterSec: 0 };

    const now = Date.now();
    const cutoff = now - this.windowMs;
    const timestamps = this.buckets.get(key) ?? [];
    const recent = timestamps.filter((ts) => ts > cutoff);

    if (recent.length >= this.limit) {
      this.buckets.set(key, recent);
      const retryAfterSec = Math.max(
        1,
        Math.ceil((recent[0] + this.windowMs - now) / 1000)
      );
      return { allowed: false, retryAfterSec };
    }

    recent.push(now);
    this.buckets.set(key, recent);

    // Opportunistic cleanup to keep map bounded
    if (this.buckets.size > 10_000) {
      for (const [k, list] of this.buckets) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          this.buckets.delete(k);
        }
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }
}

function sendJson(ws: WebSocket, message: ServerToClientMessage): void {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(message));
  }
}

function readNodeBodyWithLimit(
  req: http.IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
  hardMaxBytes = MAX_HARD_BODY_BYTES
): Promise<{
  body: string;
  bodySize: number;
  isTruncated: boolean;
  tooLarge: boolean;
}> {
  return new Promise((resolve) => {
    const method = (req.method || "GET").toUpperCase();
    if (method === "GET" || method === "HEAD") {
      resolve({ body: "", bodySize: 0, isTruncated: false, tooLarge: false });
      return;
    }

    const declaredLen = Number(req.headers["content-length"]);
    if (Number.isFinite(declaredLen) && declaredLen > hardMaxBytes) {
      resolve({
        body: "",
        bodySize: declaredLen,
        isTruncated: true,
        tooLarge: true,
      });
      return;
    }

    const chunks: Buffer[] = [];
    let collected = 0;
    let totalRead = 0;
    let isTruncated = false;
    let settled = false;

    const finish = (result: {
      body: string;
      bodySize: number;
      isTruncated: boolean;
      tooLarge: boolean;
    }) => {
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
          body: "",
          bodySize: totalRead,
          isTruncated: true,
          tooLarge: true,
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
      finish({
        body:
          collected > 0 ? Buffer.concat(chunks, collected).toString("utf8") : "",
        bodySize: totalRead,
        isTruncated,
        tooLarge: false,
      });
    });

    req.on("error", () => {
      finish({ body: "", bodySize: totalRead, isTruncated, tooLarge: false });
    });
  });
}

export function createZeroHookServer(options: ZeroHookServerOptions = {}) {
  const distClientDir = options.distClientDir ?? DEFAULT_DIST_CLIENT_DIR;
  const maxEndpoints =
    options.maxEndpoints ?? Number(process.env.MAX_ENDPOINTS || 5000);
  const rateLimitRpm =
    options.rateLimitRpm ?? Number(process.env.RATE_LIMIT_RPM || 120);
  const trustProxy =
    options.trustProxy ?? process.env.TRUST_PROXY === "true";
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;

  // Ephemeral in-memory hubs — never persisted to disk or database
  const hubs = new Map<string, Hub>();
  const rateLimiter = new SlidingWindowRateLimiter(rateLimitRpm);

  function countActiveListeners(hub: Hub): number {
    let count = hub.streams.size;
    for (const p of hub.sockets) {
      if (!p.locked) count += 1;
    }
    return count;
  }

  function broadcastActiveCount(hub: Hub): void {
    const total = countActiveListeners(hub);
    for (const p of hub.sockets) {
      if (!p.locked) {
        sendJson(p.ws, { type: "listeners", listeners: total });
      }
    }
  }

  function cleanupHubIfEmpty(id: string, hub: Hub): void {
    if (hub.sockets.size === 0 && hub.streams.size === 0) {
      hubs.delete(id);
    }
  }

  function applyHubConfig(
    hub: Hub,
    nextConfig: EndpointConfig,
    originPeer?: TrackedSocket
  ): void {
    hub.config = nextConfig;
    const redacted = redactConfigForObserver(nextConfig);
    let countChanged = false;

    if (!nextConfig.allowObservers) {
      for (const sl of Array.from(hub.streams)) {
        if (!sl.isOwner) {
          sl.close();
          countChanged = true;
        }
      }
    }

    for (const other of hub.sockets) {
      const prevLocked = other.locked;
      const nextLocked = !other.isOwner && !nextConfig.allowObservers;
      other.locked = nextLocked;
      if (prevLocked !== nextLocked) countChanged = true;

      if (other === originPeer) {
        sendJson(other.ws, { type: "config_ack" });
      } else if (nextLocked) {
        if (!prevLocked) sendJson(other.ws, { type: "locked" });
      } else {
        sendJson(other.ws, {
          type: "config_updated",
          config: other.isOwner ? nextConfig : redacted,
        });
      }
    }

    if (countChanged) broadcastActiveCount(hub);
  }

  function getClientIp(req: http.IncomingMessage): string {
    if (trustProxy) {
      const fwd = req.headers["x-forwarded-for"];
      const raw = Array.isArray(fwd) ? fwd[0] : fwd;
      const first = raw?.split(",")[0]?.trim();
      if (first) return first;
    }
    return req.socket.remoteAddress || "127.0.0.1";
  }

  function getProto(req: http.IncomingMessage): string {
    if (trustProxy) {
      const fwd = req.headers["x-forwarded-proto"];
      const raw = Array.isArray(fwd) ? fwd[0] : fwd;
      const first = raw?.split(",")[0]?.trim().toLowerCase();
      if (first === "https" || first === "http") return first;
    }
    return "http";
  }

  function serveStatic(res: http.ServerResponse, pathname: string) {
    const requested = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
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

  const server = http.createServer(async (req, res) => {
    const hostHeader = req.headers.host || "localhost";
    const url = new URL(req.url || "/", `${getProto(req)}://${hostHeader}`);

    if (url.pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // AI Agent / CLI Streaming API: GET /api/stream/:id
    if (url.pathname.startsWith("/api/stream/")) {
      if ((req.method || "GET").toUpperCase() !== "GET") {
        res.writeHead(405, { ...API_HEADERS, "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Method Not Allowed" }));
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
        if (hubs.size >= maxEndpoints) {
          res.writeHead(503, { ...API_HEADERS, "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Too many active endpoints" }));
          return;
        }
        hub = {
          ownerSecret: crypto.randomUUID(),
          config: createDefaultConfig(),
          sockets: new Set(),
          streams: new Set(),
        };
        hubs.set(id, hub);
      }

      const activeHub = hub!;
      if (
        activeHub.sockets.size + activeHub.streams.size >=
        MAX_SOCKETS_PER_ENDPOINT
      ) {
        res.writeHead(429, { ...API_HEADERS, "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Too many listeners on this endpoint" }));
        return;
      }

      const authHeader = Array.isArray(req.headers.authorization)
        ? req.headers.authorization[0]
        : req.headers.authorization;
      const ownerHeader = Array.isArray(req.headers["x-zerohook-owner"])
        ? req.headers["x-zerohook-owner"][0]
        : req.headers["x-zerohook-owner"];
      const providedToken = extractOwnerToken(authHeader, ownerHeader);

      let isOwner = isNewSession;
      if (!isNewSession) {
        const tokenValid =
          providedToken !== null &&
          timingSafeEqual(providedToken, activeHub.ownerSecret);
        if (tokenValid) {
          isOwner = true;
        } else if (!activeHub.config.allowObservers) {
          res.writeHead(401, {
            ...API_HEADERS,
            "Content-Type": "application/json",
          });
          res.end(
            JSON.stringify({
              error:
                "Unauthorized. Provide the endpoint Owner Token via 'Authorization: Bearer <token>' or 'X-ZeroHook-Owner: <token>'.",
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

      const cleanupStream = () => {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        activeHub.streams.delete(listener);
        cleanupHubIfEmpty(id, activeHub);
        broadcastActiveCount(activeHub);
        if (!res.writableEnded) res.end();
      };

      const listener: StreamListener = {
        format: opts.format,
        limit: opts.limit,
        received: 0,
        isOwner,
        write: (chunk: string) => {
          if (closed || res.writableEnded) return;
          res.write(chunk);
        },
        close: cleanupStream,
      };

      activeHub.streams.add(listener);
      const totalActive = countActiveListeners(activeHub);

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

      broadcastActiveCount(activeHub);

      timer = setTimeout(() => {
        listener.write(
          formatStreamEvent(opts.format, "timeout", {
            received: listener.received,
          })
        );
        cleanupStream();
      }, opts.timeoutSec * 1000);

      req.on("close", cleanupStream);
      return;
    }

    // AI Agent / CLI Config API: PUT /api/config/:id
    if (url.pathname.startsWith("/api/config/")) {
      if ((req.method || "GET").toUpperCase() !== "PUT") {
        res.writeHead(405, { ...API_HEADERS, "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Method Not Allowed" }));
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

      const authHeader = Array.isArray(req.headers.authorization)
        ? req.headers.authorization[0]
        : req.headers.authorization;
      const ownerHeader = Array.isArray(req.headers["x-zerohook-owner"])
        ? req.headers["x-zerohook-owner"][0]
        : req.headers["x-zerohook-owner"];
      const providedToken = extractOwnerToken(authHeader, ownerHeader);

      if (!providedToken || !timingSafeEqual(providedToken, hub.ownerSecret)) {
        res.writeHead(401, { ...API_HEADERS, "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }

      const { body, tooLarge } = await readNodeBodyWithLimit(req, 64 * 1024, 128 * 1024);
      if (tooLarge) {
        res.writeHead(413, { ...API_HEADERS, "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Config payload too large" }));
        return;
      }

      let rawBody: Partial<EndpointConfig>;
      try {
        rawBody = JSON.parse(body) as Partial<EndpointConfig>;
      } catch {
        res.writeHead(400, { ...API_HEADERS, "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid JSON body" }));
        return;
      }

      const nextConfig = sanitizeConfig(rawBody);
      applyHubConfig(hub, nextConfig);

      res.writeHead(200, { ...API_HEADERS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, config: nextConfig }));
      return;
    }

    if (url.pathname.startsWith("/h/")) {
      const clientIp = getClientIp(req);
      const rl = rateLimiter.check(clientIp);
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

      const { body, bodySize, isTruncated, tooLarge } =
        await readNodeBodyWithLimit(req);

      if (tooLarge) {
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

      const hub = hubs.get(id);
      const config = hub ? hub.config : createDefaultConfig();

      const match = url.pathname.match(/^\/h\/[^/]+(.*)$/);
      const subPath = match && match[1] ? match[1] : "/";

      const query: Record<string, string> = {};
      url.searchParams.forEach((v, k) => {
        query[k] = v;
      });

      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined) {
          headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
        }
      }

      const activePeers = hub
        ? Array.from(hub.sockets).filter((p) => !p.locked)
        : [];
      const totalActive = hub ? countActiveListeners(hub) : 0;

      const outcome = buildWebhookOutcome({
        method: req.method || "GET",
        url: url.toString(),
        path: subPath,
        query,
        headers,
        body,
        bodySize,
        isTruncated,
        clientIp,
        country: null,
        config,
        activeListeners: totalActive,
      });

      for (const peer of activePeers) {
        sendJson(peer.ws, { type: "webhook", payload: outcome.event });
      }
      if (hub) {
        for (const sl of Array.from(hub.streams)) {
          sl.received += 1;
          sl.write(
            formatStreamEvent(sl.format, "webhook", { payload: outcome.event })
          );
          if (sl.limit !== null && sl.received >= sl.limit) {
            sl.close();
          }
        }
      }

      if (outcome.delayMs > 0) {
        await new Promise((r) => setTimeout(r, outcome.delayMs));
      }

      const noBody =
        outcome.statusCode === 204 ||
        outcome.statusCode === 304 ||
        (req.method || "GET").toUpperCase() === "HEAD";

      res.writeHead(outcome.statusCode, outcome.responseHeaders);
      res.end(noBody ? undefined : outcome.responseBody);
      return;
    }

    serveStatic(res, url.pathname);
  });

  const wss = new WebSocketServer({ noServer: true });

  // Server-side WebSocket heartbeat to reap dead connections
  const heartbeat = setInterval(() => {
    for (const [id, hub] of hubs) {
      for (const peer of hub.sockets) {
        if (!peer.isAlive) {
          hub.sockets.delete(peer);
          peer.ws.terminate();
          continue;
        }
        peer.isAlive = false;
        peer.ws.ping();
      }
      if (hub.sockets.size === 0 && hub.streams.size === 0) {
        hubs.delete(id);
      }
    }
  }, heartbeatIntervalMs);
  heartbeat.unref();

  server.on("close", () => {
    clearInterval(heartbeat);
    wss.close();
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(
      req.url || "/",
      `http://${req.headers.host || "localhost"}`
    );
    if (!url.pathname.startsWith("/ws/")) {
      socket.destroy();
      return;
    }

    const id = url.pathname.slice(4).split("/")[0];
    if (!id || !ENDPOINT_ID_REGEX.test(id)) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    let hub = hubs.get(id);
    const isFirstListener = !hub;

    if (isFirstListener) {
      if (hubs.size >= maxEndpoints) {
        socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
        socket.destroy();
        return;
      }
      hub = {
        ownerSecret: crypto.randomUUID(),
        config: createDefaultConfig(),
        sockets: new Set(),
        streams: new Set(),
      };
      hubs.set(id, hub);
    }

    if (
      hub!.sockets.size + hub!.streams.size >=
      MAX_SOCKETS_PER_ENDPOINT
    ) {
      socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
      socket.destroy();
      return;
    }

    const activeHub = hub!;

    wss.handleUpgrade(req, socket, head, (ws) => {
      const locked = !isFirstListener && !activeHub.config.allowObservers;
      const peer: TrackedSocket = {
        ws,
        isOwner: isFirstListener,
        locked,
        isAlive: true,
      };
      activeHub.sockets.add(peer);

      ws.on("pong", () => {
        peer.isAlive = true;
      });

      const totalActive = countActiveListeners(activeHub);

      if (locked) {
        sendJson(ws, {
          type: "connected",
          listeners: totalActive,
          isOwner: false,
          locked: true,
        });
      } else {
        sendJson(ws, {
          type: "connected",
          listeners: totalActive,
          isOwner: isFirstListener,
          locked: false,
          ...(isFirstListener ? { ownerSecret: activeHub.ownerSecret } : {}),
          config: isFirstListener
            ? activeHub.config
            : redactConfigForObserver(activeHub.config),
        });

        for (const other of activeHub.sockets) {
          if (other !== peer && !other.locked) {
            sendJson(other.ws, {
              type: "listeners",
              listeners: totalActive,
            });
          }
        }
      }

      ws.on("message", (raw) => {
        peer.isAlive = true;
        let msg: ClientToServerMessage;
        try {
          msg = JSON.parse(raw.toString("utf8")) as ClientToServerMessage;
        } catch {
          return;
        }

        if (msg.type === "ping") {
          sendJson(ws, { type: "pong" });
          return;
        }

        if (msg.type === "claim_owner") {
          if (
            typeof msg.ownerSecret === "string" &&
            msg.ownerSecret.length > 0 &&
            timingSafeEqual(msg.ownerSecret, activeHub.ownerSecret)
          ) {
            const wasLocked = peer.locked;
            peer.isOwner = true;
            peer.locked = false;
            sendJson(ws, { type: "owner_granted", config: activeHub.config });
            if (wasLocked) broadcastActiveCount(activeHub);
          } else {
            sendJson(ws, { type: "owner_denied" });
          }
          return;
        }

        if (msg.type === "config") {
          const authorized =
            peer.isOwner ||
            (typeof msg.ownerSecret === "string" &&
              msg.ownerSecret.length > 0 &&
              timingSafeEqual(msg.ownerSecret, activeHub.ownerSecret));

          if (!authorized) {
            sendJson(ws, {
              type: "error",
              code: "FORBIDDEN",
              message: "Only the endpoint owner can modify settings",
            });
            return;
          }

          applyHubConfig(activeHub, sanitizeConfig(msg.config), peer);
        }
      });

      const cleanup = () => {
        activeHub.sockets.delete(peer);
        cleanupHubIfEmpty(id, activeHub);
        if (hubs.has(id)) {
          broadcastActiveCount(activeHub);
        }
      };

      ws.on("close", cleanup);
      ws.on("error", cleanup);
    });
  });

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
}
