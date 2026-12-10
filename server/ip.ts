/**
 * Extracts the client IP safely when running behind reverse proxies.
 * Reverse proxies (Nginx, Caddy, Traefik, Cloudflare) APPEND the real client IP
 * to the right side of X-Forwarded-For. Reading index 0 would trust attacker-spoofed
 * headers; instead we pick the N-th entry from the right (`trustedProxyHops`).
 */
export function resolveClientIp(
  remoteAddress: string | undefined,
  xForwardedFor: string | string[] | undefined,
  trustedProxyHops: number
): string {
  const fallback = remoteAddress || "127.0.0.1";
  if (trustedProxyHops <= 0 || !xForwardedFor) {
    return fallback;
  }

  const raw = Array.isArray(xForwardedFor)
    ? xForwardedFor.join(",")
    : xForwardedFor;
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (parts.length === 0) return fallback;
  const idx = Math.max(0, parts.length - trustedProxyHops);
  return parts[idx] || fallback;
}

function expandIpv6(ip: string): string[] | null {
  // Strip optional zone ID (e.g. fe80::1%eth0)
  const clean = ip.split("%")[0].toLowerCase();
  if (!clean.includes(":")) return null;

  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right =
    halves.length === 2 && halves[1]
      ? halves[1].split(":").filter(Boolean)
      : [];

  if (halves.length === 1) {
    if (left.length !== 8) return null;
    return left.map((g) => g.padStart(4, "0"));
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  return [
    ...left.map((g) => g.padStart(4, "0")),
    ...Array.from({ length: missing }, () => "0000"),
    ...right.map((g) => g.padStart(4, "0")),
  ];
}

/**
 * Normalizes an IP address into a rate-limit / quota bucket key:
 * - Unwraps IPv4-mapped IPv6 addresses (`::ffff:1.2.3.4` -> `1.2.3.4`)
 * - Normalizes IPv6 addresses to their `/64` prefix so rotating host bits
 *   within a residential/VPS `/64` allocation cannot bypass IP quotas.
 */
export function normalizeIpKey(ip: string): string {
  const trimmed = ip.trim().toLowerCase();
  if (!trimmed) return "unknown";

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
  if (trimmed.startsWith("::ffff:") && trimmed.includes(".")) {
    return trimmed.slice(7);
  }

  if (trimmed.includes(":")) {
    const groups = expandIpv6(trimmed);
    if (groups) {
      return `${groups.slice(0, 4).join(":")}::/64`;
    }
  }

  return trimmed;
}
