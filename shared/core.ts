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
export const MAX_WS_MESSAGE_BYTES = 128 * 1024; // 128 KB max WebSocket frame/message
export const MAX_AUTH_FIELD_CHARS = 1024; // cap stored auth credential sizes
export const OWNER_RECONNECT_GRACE_MS = 10_000; // grace period before destroying locked-only sessions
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
  "www-authenticate",
  "proxy-authenticate",
  "alt-svc",
  "service-worker-allowed",
  "link",
  "set-cookie2",
  "cache-control",
  "expires",
  "pragma",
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
  "Cache-Control": "no-store",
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

/**
 * Minimal synchronous SHA-256 (dependency-free, runtime-agnostic).
 * Used so secret comparison always runs over fixed-length 32-byte digests,
 * eliminating the input-length timing oracle without requiring async crypto.
 */
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Digest(data: Uint8Array): Uint8Array {
  const totalLen = Math.ceil((data.length + 9) / 64) * 64;
  const msg = new Uint8Array(totalLen);
  msg.set(data);
  msg[data.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(totalLen - 8, Math.floor(data.length / 0x20000000));
  dv.setUint32(totalLen - 4, (data.length * 8) >>> 0);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Int32Array(64);

  for (let block = 0; block < totalLen; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getInt32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = rotr32(x, 7) ^ rotr32(x, 18) ^ (x >>> 3);
      const s1 = rotr32(y, 17) ^ rotr32(y, 19) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) | 0;
      const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0 >>> 0);
  odv.setUint32(4, h1 >>> 0);
  odv.setUint32(8, h2 >>> 0);
  odv.setUint32(12, h3 >>> 0);
  odv.setUint32(16, h4 >>> 0);
  odv.setUint32(20, h5 >>> 0);
  odv.setUint32(24, h6 >>> 0);
  odv.setUint32(28, h7 >>> 0);
  return out;
}

/**
 * Constant-time secret comparison over fixed-length SHA-256 digests.
 * Hashing both inputs first guarantees identical comparison cost regardless
 * of input length, so attackers cannot probe the secret's length byte-by-byte.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  return compareEqualLengthBytes(
    sha256Digest(encoder.encode(a)),
    sha256Digest(encoder.encode(b))
  );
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

/**
 * Safely parses the raw request target of an HTTP request line.
 * Collapses leading slashes so scheme-relative paths like `//evil.example/x`
 * are treated as local paths instead of poisoning `url.origin` with an
 * attacker-controlled authority, and never throws on malformed input
 * (e.g. `//[::1`), returning null so the server can answer 400 Bad Request.
 */
export function parseIncomingUrl(
  rawUrl: string | undefined,
  proto: string,
  hostHeader: string | undefined
): URL | null {
  try {
    const safeHost = (hostHeader || "localhost").trim();
    if (!safeHost || /[\r\n]/.test(safeHost)) return null;
    const base = `${proto}://${safeHost}`;
    const relative = (rawUrl || "/").replace(/^\/+/, "/");
    const parsed = new URL(relative, base);
    if (parsed.host.toLowerCase() !== new URL(base).host.toLowerCase()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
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

  // Restrict to 200..599: 1xx statuses break HTTP framing / crash Workers'
  // Response constructor, and 205 must never carry a body.
  const statusCode = Number(raw?.response?.statusCode);
  const safeStatus =
    Number.isInteger(statusCode) && statusCode >= 200 && statusCode <= 599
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
      username:
        typeof raw?.auth?.username === "string"
          ? raw.auth.username.slice(0, MAX_AUTH_FIELD_CHARS)
          : "",
      password:
        typeof raw?.auth?.password === "string"
          ? raw.auth.password.slice(0, MAX_AUTH_FIELD_CHARS)
          : "",
      token:
        typeof raw?.auth?.token === "string"
          ? raw.auth.token.trim().slice(0, MAX_AUTH_FIELD_CHARS)
          : "",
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

  // RFC 9110 §11.1: authentication schemes are case-insensitive
  if (type === "bearer") {
    if (!token) return "none";
    if (!authHeader || authHeader.slice(0, 7).toLowerCase() !== "bearer ") {
      return "unauthorized";
    }
    const provided = authHeader.slice(7).trim();
    return timingSafeEqual(provided, token) ? "authorized" : "unauthorized";
  }

  if (type === "basic") {
    if (!username && !password) return "none";
    if (!authHeader || authHeader.slice(0, 6).toLowerCase() !== "basic ") {
      return "unauthorized";
    }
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
      statusCode === 204 ||
      statusCode === 205 ||
      statusCode === 304 ||
      method === "HEAD"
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
  // Reject oversized frames before JSON.parse so neither the Node.js event
  // loop nor a Workers isolate burns CPU/memory parsing multi-MB messages.
  if (raw.length > MAX_WS_MESSAGE_BYTES) return null;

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
