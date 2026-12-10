import {
  DEFAULT_ENDPOINT_CONFIG,
  type ClientToServerMessage,
  type EndpointConfig,
  type WebhookEvent,
} from "./types.ts";

export const MAX_BODY_BYTES = 512 * 1024; // 512 KB preview cap in RAM
export const MAX_HARD_BODY_BYTES = 2 * 1024 * 1024; // 2 MB hard reject (413)
export const MAX_DELAY_MS = 5000;
export const MAX_SOCKETS_PER_ENDPOINT = 50;
export const MAX_LOCKED_SOCKETS_PER_ENDPOINT = 5;
export const MAX_ATTACHMENT_BYTES = 12 * 1024; // 12 KB safe cap below CF 16 KB attachment limit
export const MAX_WS_BUFFERED_BYTES = 2 * 1024 * 1024; // 2 MB slow-consumer cutoff
export const MAX_CONFIG_UPDATES_PER_WINDOW = 20;
export const CONFIG_RATE_WINDOW_MS = 10_000;
export const MAX_CLAIM_OWNER_ATTEMPTS_PER_WINDOW = 10;
export const CLAIM_OWNER_WINDOW_MS = 60_000;
export const SSE_KEEPALIVE_MS = 15_000;
export const ENDPOINT_ID_REGEX = /^[a-zA-Z0-9_-]{6,64}$/;
export const VALID_HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Headers blocked from user-configurable webhook responses to prevent
 * cookie-tossing, CSP override, CORS spoofing, and hop-by-hop smuggling.
 */
export const BLOCKED_RESPONSE_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "set-cookie",
  "location",
  "refresh",
  "content-disposition",
  "content-security-policy",
  "content-security-policy-report-only",
  "x-content-type-options",
  "x-frame-options",
  "access-control-allow-origin",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-allow-credentials",
  "strict-transport-security",
  "clear-site-data",
  "referrer-policy",
  "permissions-policy",
]);

/**
 * Security headers applied to all UI / static asset responses.
 */
export const UI_SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; connect-src 'self' ws: wss: http: https:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/**
 * Sandbox headers forced on every /h/* webhook response to neutralize
 * arbitrary HTML/JS phishing or same-origin script execution.
 */
export const WEBHOOK_SANDBOX_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "sandbox",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

export const WEBHOOK_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

export function createDefaultConfig(): EndpointConfig {
  return {
    auth: { ...DEFAULT_ENDPOINT_CONFIG.auth },
    response: {
      ...DEFAULT_ENDPOINT_CONFIG.response,
      headers: [],
    },
    allowObservers: false,
  };
}

type NativeTimingSafeEqual = (a: Uint8Array, b: Uint8Array) => boolean;

let customTimingSafeEqual: NativeTimingSafeEqual | null = null;

/**
 * Allows runtimes (e.g. Node.js `node:crypto.timingSafeEqual`) to plug in
 * their native constant-time byte comparison primitive.
 */
export function setTimingSafeEqualImpl(fn: NativeTimingSafeEqual): void {
  customTimingSafeEqual = fn;
}

function compareEqualLengthBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (customTimingSafeEqual) {
    return customTimingSafeEqual(a, b);
  }
  const subtle = (
    crypto?.subtle as unknown as {
      timingSafeEqual?: (x: ArrayBufferView, y: ArrayBufferView) => boolean;
    }
  )?.timingSafeEqual;
  if (typeof subtle === "function") {
    return subtle.call(crypto.subtle, a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  if (aBytes.length !== bBytes.length) {
    // Perform dummy comparison of equal length to keep work constant
    compareEqualLengthBytes(aBytes, aBytes);
    return false;
  }
  return compareEqualLengthBytes(aBytes, bBytes);
}

/**
 * Validates WebSocket upgrade Origin header against the request Host to
 * mitigate Cross-Site WebSocket Hijacking (CSWSH). Non-browser clients
 * that omit Origin are permitted.
 */
/**
 * Conservatively estimates V8 structured-clone serialized byte size.
 * V8 stores strings containing any non-Latin-1 char (> 0xFF) as 2 bytes per UTF-16
 * code unit, so measuring UTF-8 length alone underestimates strings with €, →, or emoji.
 */
export function estimateV8SerializedBytes(value: unknown): number {
  if (value === null || value === undefined) return 2;
  if (typeof value === "boolean") return 2;
  if (typeof value === "number") return 9;
  if (typeof value === "string") {
    let isTwoByte = false;
    for (let i = 0; i < value.length; i++) {
      if (value.charCodeAt(i) > 0xff) {
        isTwoByte = true;
        break;
      }
    }
    return 8 + value.length * (isTwoByte ? 2 : 1);
  }
  if (Array.isArray(value)) {
    let total = 8;
    for (const item of value) {
      total += estimateV8SerializedBytes(item);
    }
    return total;
  }
  if (typeof value === "object") {
    let total = 8;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      total += estimateV8SerializedBytes(k) + estimateV8SerializedBytes(v);
    }
    return total;
  }
  return 8;
}

export function isAttachmentWithinLimit(
  attachment: unknown,
  maxBytes = MAX_ATTACHMENT_BYTES
): boolean {
  try {
    return estimateV8SerializedBytes(attachment) <= maxBytes;
  } catch {
    return false;
  }
}

export function isAllowedWebSocketOrigin(
  originHeader: string | null | undefined,
  hostHeader: string | null | undefined
): boolean {
  if (!originHeader) return true;
  if (!hostHeader) return false;
  try {
    const originUrl = new URL(originHeader);
    return originUrl.host.toLowerCase() === hostHeader.toLowerCase();
  } catch {
    return false;
  }
}

export function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function sanitizeConfig(
  raw: Partial<EndpointConfig> | undefined
): EndpointConfig {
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
      token: typeof raw?.auth?.token === "string" ? raw.auth.token.trim() : "",
    },
    response: {
      statusCode: safeStatus,
      contentType:
        typeof raw?.response?.contentType === "string" &&
        raw.response.contentType.trim().length > 0
          ? raw.response.contentType.trim().replace(/[\r\n]+/g, "")
          : "application/json",
      body:
        typeof raw?.response?.body === "string"
          ? raw.response.body.slice(0, 64 * 1024)
          : "",
      headers,
      delayMs: safeDelay,
    },
    allowObservers: Boolean(raw?.allowObservers),
  };
}

/**
 * Redacts auth secrets when broadcasting config to non-owner observer tabs.
 */
export function redactConfigForObserver(config: EndpointConfig): EndpointConfig {
  const hasCredentials =
    (config.auth.type === "bearer" && config.auth.token.length > 0) ||
    (config.auth.type === "basic" &&
      (config.auth.username.length > 0 || config.auth.password.length > 0));

  return {
    auth: {
      type: config.auth.type,
      username: config.auth.type === "basic" ? config.auth.username : "",
      password: "",
      token: "",
      hasCredentials,
    },
    response: {
      ...config.response,
      headers: config.response.headers.map((h) => ({ ...h })),
    },
    allowObservers: config.allowObservers,
  };
}

/**
 * Validates incoming Authorization header against endpoint auth config.
 * Empty Bearer token or empty Basic credentials are treated as unconfigured ("none")
 * to avoid a false sense of protection.
 */
export function checkAuth(
  config: EndpointConfig,
  authHeader: string | null
): "none" | "authorized" | "unauthorized" {
  const { type, username, password, token } = config.auth;
  if (type === "none") return "none";

  if (type === "bearer") {
    if (!token) return "none";
    if (!authHeader || !authHeader.startsWith("Bearer ")) return "unauthorized";
    const provided = authHeader.slice(7).trim();
    return timingSafeEqual(provided, token) ? "authorized" : "unauthorized";
  }

  if (type === "basic") {
    if (!username && !password) return "none";
    if (!authHeader || !authHeader.startsWith("Basic ")) return "unauthorized";
    const provided = authHeader.slice(6).trim();
    const expected = encodeBase64Utf8(`${username}:${password}`);
    return timingSafeEqual(provided, expected) ? "authorized" : "unauthorized";
  }

  return "none";
}

export interface BuildWebhookOutcomeInput {
  method: string;
  url: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
  bodySize: number;
  isTruncated: boolean;
  clientIp: string;
  country: string | null;
  config: EndpointConfig;
  activeListeners: number;
}

export interface BuildWebhookOutcomeResult {
  event: WebhookEvent;
  statusCode: number;
  responseHeaders: Record<string, string>;
  responseBody: string;
  delayMs: number;
}

export function buildWebhookOutcome(
  input: BuildWebhookOutcomeInput
): BuildWebhookOutcomeResult {
  const method = input.method.toUpperCase();
  const authStatus =
    method === "OPTIONS"
      ? "none"
      : checkAuth(input.config, input.headers["authorization"] || null);

  const listenerHeaders: Record<string, string> = {
    "X-ZeroHook-Listeners": String(input.activeListeners),
    ...(input.activeListeners === 0
      ? {
          "X-ZeroHook-Warning":
            "No active listeners connected; payload was not delivered",
        }
      : {}),
  };

  let statusCode: number;
  let responseHeaders: Record<string, string>;
  let responseBody: string;
  let responseContentType: string;
  let appliedDelay = 0;

  if (authStatus === "unauthorized") {
    statusCode = 401;
    responseContentType = "application/json";
    responseBody = JSON.stringify({ error: "Unauthorized" });
    responseHeaders = {
      ...WEBHOOK_CORS_HEADERS,
      ...WEBHOOK_SANDBOX_HEADERS,
      ...listenerHeaders,
      "Content-Type": responseContentType,
      ...(input.config.auth.type === "basic"
        ? { "WWW-Authenticate": 'Basic realm="ZeroHook"' }
        : {}),
    };
  } else {
    statusCode = input.config.response.statusCode;
    responseContentType = input.config.response.contentType;
    responseBody =
      statusCode === 204 || statusCode === 304 || method === "HEAD"
        ? ""
        : input.config.response.body;
    appliedDelay = input.config.response.delayMs;

    responseHeaders = {
      ...WEBHOOK_CORS_HEADERS,
      "Content-Type": responseContentType,
    };

    for (const h of input.config.response.headers) {
      const key = h.key.trim();
      if (
        key &&
        VALID_HEADER_NAME.test(key) &&
        !BLOCKED_RESPONSE_HEADERS.has(key.toLowerCase())
      ) {
        responseHeaders[key] = h.value;
      }
    }

    // Force security sandbox & listener headers last so user headers cannot override them
    Object.assign(responseHeaders, WEBHOOK_SANDBOX_HEADERS, listenerHeaders);
  }

  const event: WebhookEvent = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    method,
    url: input.url,
    path: input.path,
    query: input.query,
    headers: input.headers,
    body: input.body,
    bodySize: input.bodySize,
    isTruncated: input.isTruncated,
    contentType: input.headers["content-type"] || "",
    clientIp: input.clientIp,
    country: input.country,
    authStatus,
    responseSent: {
      statusCode,
      contentType: responseContentType,
      headers: responseHeaders,
      body: responseBody,
      delayMs: appliedDelay,
    },
  };

  return {
    event,
    statusCode,
    responseHeaders,
    responseBody,
    delayMs: appliedDelay,
  };
}

export type BodyReadStatus = "completed" | "tooLarge" | "aborted" | "readError";

export interface BodyReadResult {
  status: BodyReadStatus;
  body: string;
  bodySize: number;
  isTruncated: boolean;
}

export async function readWebStreamWithLimit(
  request: Request,
  maxBytes = MAX_BODY_BYTES,
  hardMaxBytes = MAX_HARD_BODY_BYTES
): Promise<BodyReadResult> {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || !request.body) {
    return { status: "completed", body: "", bodySize: 0, isTruncated: false };
  }

  const declaredLen = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLen) && declaredLen > hardMaxBytes) {
    try {
      await request.body.cancel();
    } catch {
      // Ignore cancel error
    }
    return {
      status: "tooLarge",
      body: "",
      bodySize: declaredLen,
      isTruncated: true,
    };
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
      if (totalRead > hardMaxBytes) {
        await reader.cancel();
        return {
          status: "tooLarge",
          body: "",
          bodySize: totalRead,
          isTruncated: true,
        };
      }

      if (collected < maxBytes) {
        const remaining = maxBytes - collected;
        if (value.byteLength <= remaining) {
          chunks.push(value);
          collected += value.byteLength;
        } else {
          chunks.push(value.subarray(0, remaining));
          collected += remaining;
          isTruncated = true;
        }
      } else {
        isTruncated = true;
      }
    }
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return {
      status: name === "AbortError" ? "aborted" : "readError",
      body: "",
      bodySize: totalRead,
      isTruncated: false,
    };
  }

  const combined = new Uint8Array(collected);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    status: "completed",
    body: collected > 0 ? new TextDecoder().decode(combined) : "",
    bodySize: totalRead,
    isTruncated,
  };
}

export type StreamFormat = "sse" | "jsonl";

export interface StreamOptions {
  format: StreamFormat;
  limit: number | null;
  timeoutSec: number;
}

/**
 * Reads the session Owner Token exclusively from `X-ZeroHook-Owner`
 * (avoiding `Authorization` which proxies/APMs frequently log and which
 * could be confused with incoming webhook Bearer authentication).
 */
export function extractOwnerToken(
  ownerHeader: string | null | undefined
): string | null {
  if (ownerHeader && ownerHeader.trim().length > 0) {
    return ownerHeader.trim();
  }
  return null;
}

export function parseStreamOptions(
  url: URL,
  acceptHeader?: string | null
): StreamOptions {
  const formatParam = url.searchParams.get("format")?.toLowerCase();
  const format: StreamFormat =
    formatParam === "jsonl" ||
    formatParam === "ndjson" ||
    (!formatParam && acceptHeader?.includes("application/x-ndjson"))
      ? "jsonl"
      : "sse";

  const rawLimit = url.searchParams.get("limit");
  let limit: number | null = null;
  if (rawLimit !== null && rawLimit.trim() !== "") {
    const parsed = Number(rawLimit);
    if (Number.isInteger(parsed) && parsed >= 1) {
      limit = Math.min(parsed, 100);
    }
  }

  const rawTimeout = url.searchParams.get("timeout");
  let timeoutSec = limit !== null ? 30 : 60;
  if (rawTimeout !== null && rawTimeout.trim() !== "") {
    const parsed = Number(rawTimeout);
    if (Number.isFinite(parsed) && parsed >= 1) {
      timeoutSec = Math.min(Math.round(parsed), 60);
    }
  }

  return { format, limit, timeoutSec };
}

export function formatStreamEvent(
  format: StreamFormat,
  eventName: string,
  payload: Record<string, unknown>
): string {
  if (format === "jsonl") {
    return JSON.stringify({ event: eventName, ...payload }) + "\n";
  }
  return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/**
 * Runtime validator for incoming WebSocket client frames.
 * Safely rejects valid JSON primitives like `null`, `123`, `[]`, or malformed
 * objects so neither Node.js nor Cloudflare Workers can throw on property access.
 */
export function parseClientMessage(raw: string): ClientToServerMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.type === "ping") {
    return { type: "ping" };
  }

  if (obj.type === "claim_owner") {
    if (typeof obj.ownerSecret !== "string") return null;
    return { type: "claim_owner", ownerSecret: obj.ownerSecret };
  }

  if (obj.type === "config") {
    if (
      obj.config === null ||
      typeof obj.config !== "object" ||
      Array.isArray(obj.config)
    ) {
      return null;
    }
    return {
      type: "config",
      config: obj.config as EndpointConfig,
      ...(typeof obj.ownerSecret === "string"
        ? { ownerSecret: obj.ownerSecret }
        : {}),
    };
  }

  return null;
}
