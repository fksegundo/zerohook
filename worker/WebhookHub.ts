import {
  DEFAULT_ENDPOINT_CONFIG,
  type ClientToServerMessage,
  type EndpointConfig,
  type ServerToClientMessage,
  type WebhookEvent,
} from "../shared/types";

const MAX_BODY_BYTES = 512 * 1024; // 512 KB safety cap in memory
const MAX_DELAY_MS = 5000;
const MAX_SOCKETS_PER_ENDPOINT = 50;
const VALID_HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const BLOCKED_RESPONSE_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
]);

async function readBodyWithLimit(
  request: Request,
  maxBytes: number
): Promise<{ body: string; bodySize: number; isTruncated: boolean }> {
  if (request.method === "GET" || request.method === "HEAD" || !request.body) {
    return { body: "", bodySize: 0, isTruncated: false };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let collected = 0;
  let totalRead = 0;
  let isTruncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalRead += value.byteLength;

      if (collected < maxBytes) {
        const remaining = maxBytes - collected;
        if (value.byteLength <= remaining) {
          chunks.push(value);
          collected += value.byteLength;
        } else {
          chunks.push(value.subarray(0, remaining));
          collected += remaining;
          isTruncated = true;
          await reader.cancel();
          break;
        }
      } else {
        isTruncated = true;
        await reader.cancel();
        break;
      }
    }
  } catch {
    // Stream aborted or unreadable
  }

  const combined = new Uint8Array(collected);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const contentLength = Number(request.headers.get("content-length"));
  const reportedSize =
    isTruncated && Number.isFinite(contentLength) && contentLength > totalRead
      ? contentLength
      : totalRead;

  return {
    body: collected > 0 ? new TextDecoder().decode(combined) : "",
    bodySize: reportedSize,
    isTruncated,
  };
}

function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function sanitizeConfig(raw: Partial<EndpointConfig> | undefined): EndpointConfig {
  const authType =
    raw?.auth?.type === "basic" || raw?.auth?.type === "bearer"
      ? raw.auth.type
      : "none";

  const statusCode = Number(raw?.response?.statusCode);
  const safeStatus =
    Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599
      ? statusCode
      : 200;

  const delayMs = Number(raw?.response?.delayMs);
  const safeDelay =
    Number.isFinite(delayMs) && delayMs >= 0
      ? Math.min(Math.round(delayMs), MAX_DELAY_MS)
      : 0;

  const headers = Array.isArray(raw?.response?.headers)
    ? raw.response.headers
        .filter(
          (h): h is { key: string; value: string } =>
            typeof h?.key === "string" &&
            typeof h?.value === "string" &&
            VALID_HEADER_NAME.test(h.key.trim()) &&
            !BLOCKED_RESPONSE_HEADERS.has(h.key.trim().toLowerCase())
        )
        .map((h) => ({
          key: h.key.trim(),
          value: h.value.replace(/[\r\n]+/g, " ").slice(0, 4096),
        }))
        .slice(0, 30)
    : [];

  return {
    auth: {
      type: authType,
      username: typeof raw?.auth?.username === "string" ? raw.auth.username : "",
      password: typeof raw?.auth?.password === "string" ? raw.auth.password : "",
      token: typeof raw?.auth?.token === "string" ? raw.auth.token : "",
    },
    response: {
      statusCode: safeStatus,
      contentType:
        typeof raw?.response?.contentType === "string" &&
        raw.response.contentType.trim().length > 0
          ? raw.response.contentType.trim()
          : "application/json",
      body:
        typeof raw?.response?.body === "string"
          ? raw.response.body.slice(0, 64 * 1024)
          : "",
      headers,
      delayMs: safeDelay,
    },
  };
}

/**
 * Zero-storage Durable Object.
 * Never writes to ctx.storage or any database. All state (active WebSockets
 * and session config) lives strictly in ephemeral RAM and vanishes as soon as
 * listeners disconnect.
 */
export class WebhookHub implements DurableObject {
  private sockets = new Set<WebSocket>();
  private config: EndpointConfig = structuredClone(DEFAULT_ENDPOINT_CONFIG);

  constructor(_state: DurableObjectState, _env: Env) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // WebSocket upgrade for live browser listeners
    if (url.pathname.startsWith("/ws/")) {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      return this.handleWebSocketUpgrade();
    }

    // Incoming webhook HTTP request (/h/:id or /h/:id/*)
    return this.handleWebhookRequest(request, url);
  }

  private handleWebSocketUpgrade(): Response {
    if (this.sockets.size >= MAX_SOCKETS_PER_ENDPOINT) {
      return new Response("Too many listeners on this endpoint", {
        status: 429,
      });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    server.accept();
    this.sockets.add(server);

    this.send(server, { type: "connected", listeners: this.sockets.size });
    this.broadcast({ type: "listeners", listeners: this.sockets.size }, server);

    server.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      try {
        const msg = JSON.parse(event.data) as ClientToServerMessage;
        if (msg.type === "ping") {
          this.send(server, { type: "pong" });
        } else if (msg.type === "config") {
          this.config = sanitizeConfig(msg.config);
          this.send(server, { type: "config_ack" });
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    const cleanup = () => {
      this.sockets.delete(server);
      if (this.sockets.size === 0) {
        // Reset ephemeral session config once nobody is listening
        this.config = structuredClone(DEFAULT_ENDPOINT_CONFIG);
      } else {
        this.broadcast({ type: "listeners", listeners: this.sockets.size });
      }
    };

    server.addEventListener("close", cleanup);
    server.addEventListener("error", cleanup);

    return new Response(null, { status: 101, webSocket: client });
  }

  private async handleWebhookRequest(
    request: Request,
    url: URL
  ): Promise<Response> {
    // Handle CORS preflight cleanly if called from a browser
    const corsHeaders: Record<string, string> = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    };

    // Extract subpath after /h/:id
    const match = url.pathname.match(/^\/h\/[^/]+(.*)$/);
    const subPath = match && match[1] ? match[1] : "/";

    // Read query params
    const query: Record<string, string> = {};
    url.searchParams.forEach((value, key) => {
      query[key] = value;
    });

    // Read headers
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });

    // Read body safely with streaming hard cap (prevents OOM on huge payloads)
    const { body, bodySize, isTruncated } = await readBodyWithLimit(
      request,
      MAX_BODY_BYTES
    );

    // Validate auth if configured (skip auth check on CORS OPTIONS preflight)
    const authResult =
      request.method === "OPTIONS"
        ? "none"
        : this.checkAuth(request.headers.get("authorization"));

    const cf = (request as Request & { cf?: { country?: string } }).cf;
    const clientIp =
      request.headers.get("cf-connecting-ip") ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "127.0.0.1";

    let statusCode: number;
    let responseHeadersObj: Record<string, string>;
    let responseBody: string;
    let responseContentType: string;
    let appliedDelay = 0;

    if (authResult === "unauthorized") {
      statusCode = 401;
      responseContentType = "application/json";
      responseBody = JSON.stringify({ error: "Unauthorized" });
      responseHeadersObj = {
        ...corsHeaders,
        "Content-Type": responseContentType,
        ...(this.config.auth.type === "basic"
          ? { "WWW-Authenticate": 'Basic realm="ZeroHook"' }
          : {}),
      };
    } else {
      statusCode = this.config.response.statusCode;
      responseContentType = this.config.response.contentType;
      responseBody =
        statusCode === 204 || statusCode === 304 || request.method === "HEAD"
          ? ""
          : this.config.response.body;
      appliedDelay = this.config.response.delayMs;

      responseHeadersObj = {
        ...corsHeaders,
        "Content-Type": responseContentType,
      };
      for (const h of this.config.response.headers) {
        const key = h.key.trim();
        if (key) {
          responseHeadersObj[key] = h.value;
        }
      }
    }

    const webhookEvent: WebhookEvent = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      method: request.method.toUpperCase(),
      url: request.url,
      path: subPath,
      query,
      headers,
      body,
      bodySize,
      isTruncated,
      contentType: request.headers.get("content-type") || "",
      clientIp,
      country: cf?.country ?? null,
      authStatus: authResult,
      responseSent: {
        statusCode,
        contentType: responseContentType,
        headers: responseHeadersObj,
        body: responseBody,
        delayMs: appliedDelay,
      },
    };

    // Pass-through relay immediately to connected browser tabs — nothing persisted!
    this.broadcast({ type: "webhook", payload: webhookEvent });

    if (appliedDelay > 0) {
      await new Promise((resolve) => setTimeout(resolve, appliedDelay));
    }

    return new Response(
      statusCode === 204 || statusCode === 304 || request.method === "HEAD"
        ? null
        : responseBody,
      {
        status: statusCode,
        headers: responseHeadersObj,
      }
    );
  }

  private checkAuth(
    authHeader: string | null
  ): "none" | "authorized" | "unauthorized" {
    const { type, username, password, token } = this.config.auth;
    if (type === "none") return "none";

    if (!authHeader) return "unauthorized";

    if (type === "bearer") {
      if (!token) return "authorized";
      const prefix = "Bearer ";
      if (!authHeader.startsWith(prefix)) return "unauthorized";
      const provided = authHeader.slice(prefix.length).trim();
      return timingSafeEqual(provided, token) ? "authorized" : "unauthorized";
    }

    if (type === "basic") {
      const prefix = "Basic ";
      if (!authHeader.startsWith(prefix)) return "unauthorized";
      const provided = authHeader.slice(prefix.length).trim();
      const expected = encodeBase64Utf8(`${username}:${password}`);
      return timingSafeEqual(provided, expected) ? "authorized" : "unauthorized";
    }

    return "none";
  }

  private send(ws: WebSocket, message: ServerToClientMessage) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      this.sockets.delete(ws);
    }
  }

  private broadcast(message: ServerToClientMessage, exclude?: WebSocket) {
    const encoded = JSON.stringify(message);
    for (const ws of this.sockets) {
      if (ws === exclude) continue;
      try {
        ws.send(encoded);
      } catch {
        this.sockets.delete(ws);
      }
    }
  }
}

export interface Env {
  WEBHOOK_HUB: DurableObjectNamespace;
}
