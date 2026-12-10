import type { EndpointConfig, WebhookEvent } from "../../shared/types";

export function generateEndpointId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const maxUnbiased = Math.floor(256 / alphabet.length) * alphabet.length; // 252
  const buf = new Uint8Array(32);
  let out = "";
  while (out.length < 16) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < 16; i++) {
      if (buf[i] < maxUnbiased) {
        out += alphabet[buf[i] % alphabet.length];
      }
    }
  }
  return out;
}

export function generateRandomToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return (
    "zh_" +
    Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  );
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTime(iso: string, locale = "en"): string {
  try {
    return new Date(iso).toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function formatRelativeTime(
  iso: string,
  nowMs = Date.now(),
  nowLabel = "now"
): string {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
  if (diffSec < 5) return nowLabel;
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h`;
}

function escapeShellSingleQuote(value: string): string {
  return value.replace(/'/g, `'\\''`);
}

const SKIP_CURL_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "accept-encoding",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "x-forwarded-proto",
  "x-real-ip",
]);

export function buildCurlCommand(event: WebhookEvent): string {
  const parts: string[] = [`curl -X ${event.method} '${escapeShellSingleQuote(event.url)}'`];

  for (const [key, value] of Object.entries(event.headers)) {
    if (SKIP_CURL_HEADERS.has(key.toLowerCase())) continue;
    parts.push(`  -H '${escapeShellSingleQuote(`${key}: ${value}`)}'`);
  }

  if (event.body && event.method !== "GET" && event.method !== "HEAD") {
    parts.push(`  --data-raw '${escapeShellSingleQuote(event.body)}'`);
  }

  return parts.join(" \\\n");
}

export function buildQuickStartCurl(
  webhookUrl: string,
  config: EndpointConfig
): string {
  const lines = [
    `curl -X POST '${webhookUrl}'`,
    `  -H 'Content-Type: application/json'`,
  ];

  if (config.auth.type === "bearer" && config.auth.token) {
    lines.push(
      `  -H 'Authorization: Bearer ${escapeShellSingleQuote(config.auth.token)}'`
    );
  } else if (config.auth.type === "basic") {
    lines.push(
      `  -u '${escapeShellSingleQuote(config.auth.username)}:${escapeShellSingleQuote(config.auth.password)}'`
    );
  }

  lines.push(
    `  -d '{"event":"payment.succeeded","amount":19900,"currency":"BRL"}'`
  );

  return lines.join(" \\\n");
}

export interface ReplayResult {
  ok: boolean;
  status?: number;
  statusText?: string;
  durationMs: number;
  body?: string;
  error?: string;
  isCorsError?: boolean;
}

const FORBIDDEN_FETCH_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "origin",
  "referer",
  "accept-encoding",
  "user-agent",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-real-ip",
]);

export async function replayWebhook(
  event: WebhookEvent,
  targetUrl: string
): Promise<ReplayResult> {
  const started = performance.now();

  try {
    const forwardHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(event.headers)) {
      const lower = key.toLowerCase();
      if (
        FORBIDDEN_FETCH_HEADERS.has(lower) ||
        lower.startsWith("sec-") ||
        lower.startsWith("proxy-")
      ) {
        continue;
      }
      forwardHeaders[key] = value;
    }

    const init: RequestInit = {
      method: event.method,
      headers: forwardHeaders,
    };

    if (event.method !== "GET" && event.method !== "HEAD" && event.body) {
      init.body = event.body;
    }

    const res = await fetch(targetUrl, init);
    const text = await res.text().catch(() => "");
    const durationMs = Math.round(performance.now() - started);

    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      durationMs,
      body: text.slice(0, 8000),
    };
  } catch (err) {
    const durationMs = Math.round(performance.now() - started);
    const message = err instanceof Error ? err.message : String(err);
    const isCorsError =
      message.toLowerCase().includes("failed to fetch") ||
      message.toLowerCase().includes("networkerror") ||
      message.toLowerCase().includes("load failed");

    return {
      ok: false,
      durationMs,
      error: message,
      isCorsError,
    };
  }
}

export function methodBadgeClasses(method: string): string {
  switch (method.toUpperCase()) {
    case "GET":
      return "bg-sky-500/15 text-sky-300 border-sky-500/30";
    case "POST":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    case "PUT":
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
    case "PATCH":
      return "bg-violet-500/15 text-violet-300 border-violet-500/30";
    case "DELETE":
      return "bg-rose-500/15 text-rose-300 border-rose-500/30";
    default:
      return "bg-zinc-500/15 text-zinc-300 border-zinc-500/30";
  }
}
