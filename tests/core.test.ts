import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildWebhookOutcome,
  checkAuth,
  createDefaultConfig,
  encodeBase64Utf8,
  isAllowedWebSocketOrigin,
  isAttachmentWithinLimit,
  parseClientMessage,
  redactConfigForObserver,
  sanitizeConfig,
} from "../shared/core.ts";
import { HubManager } from "../server/hub.ts";
import { normalizeIpKey, resolveClientIp } from "../server/ip.ts";
import { SlidingWindowRateLimiter } from "../server/rateLimit.ts";

describe("sanitizeConfig", () => {
  it("blocks dangerous response headers (Set-Cookie, CSP, CORS, hop-by-hop)", () => {
    const cfg = sanitizeConfig({
      response: {
        statusCode: 200,
        contentType: "text/html",
        body: "<h1>hi</h1>",
        delayMs: 100,
        headers: [
          { key: "Set-Cookie", value: "sid=evil" },
          { key: "Location", value: "https://phishing.example" },
          { key: "Refresh", value: "0; url=https://phishing.example" },
          { key: "Content-Disposition", value: "attachment; filename=malware.exe" },
          { key: "Content-Security-Policy", value: "default-src *" },
          { key: "Access-Control-Allow-Origin", value: "https://evil.test" },
          { key: "X-Frame-Options", value: "ALLOWALL" },
          { key: "Host", value: "spoofed" },
          { key: " X-Safe-Header ", value: "ok\r\ninjected" },
        ],
      },
    });

    assert.equal(cfg.response.headers.length, 1);
    assert.deepEqual(cfg.response.headers[0], {
      key: "X-Safe-Header",
      value: "ok injected",
    });
  });

  it("clamps invalid status codes and delays", () => {
    const cfg = sanitizeConfig({
      response: {
        statusCode: 999,
        contentType: "",
        body: "x",
        headers: [],
        delayMs: 999999,
      },
    });
    assert.equal(cfg.response.statusCode, 200);
    assert.equal(cfg.response.delayMs, 5000);
    assert.equal(cfg.response.contentType, "application/json");
  });
});

describe("checkAuth", () => {
  it("treats empty Bearer token as unconfigured (none), never authorized", () => {
    const cfg = createDefaultConfig();
    cfg.auth.type = "bearer";
    cfg.auth.token = "";
    assert.equal(checkAuth(cfg, null), "none");
    assert.equal(checkAuth(cfg, "Bearer anything"), "none");
  });

  it("validates Bearer token accurately", () => {
    const cfg = createDefaultConfig();
    cfg.auth.type = "bearer";
    cfg.auth.token = "zh_secret_123";
    assert.equal(checkAuth(cfg, null), "unauthorized");
    assert.equal(checkAuth(cfg, "Bearer wrong"), "unauthorized");
    assert.equal(checkAuth(cfg, "Bearer zh_secret_123"), "authorized");
  });

  it("validates UTF-8 Basic Auth credentials accurately", () => {
    const cfg = createDefaultConfig();
    cfg.auth.type = "basic";
    cfg.auth.username = "admin";
    cfg.auth.password = "café-senha";
    const valid = `Basic ${encodeBase64Utf8("admin:café-senha")}`;
    const invalid = `Basic ${encodeBase64Utf8("admin:wrong")}`;
    assert.equal(checkAuth(cfg, null), "unauthorized");
    assert.equal(checkAuth(cfg, invalid), "unauthorized");
    assert.equal(checkAuth(cfg, valid), "authorized");
  });
});

describe("redactConfigForObserver", () => {
  it("strips token and password for observers while preserving hasCredentials", () => {
    const cfg = createDefaultConfig();
    cfg.auth.type = "bearer";
    cfg.auth.token = "super_secret";
    const redacted = redactConfigForObserver(cfg);
    assert.equal(redacted.auth.type, "bearer");
    assert.equal(redacted.auth.token, "");
    assert.equal(redacted.auth.hasCredentials, true);
  });
});

describe("buildWebhookOutcome", () => {
  it("forces CSP sandbox, nosniff, and warns when zero listeners are connected", () => {
    const cfg = createDefaultConfig();
    cfg.response.contentType = "text/html";
    cfg.response.body = "<script>alert(1)</script>";

    const out = buildWebhookOutcome({
      method: "POST",
      url: "http://localhost/h/abc12345",
      path: "/",
      query: {},
      headers: { "content-type": "application/json" },
      body: "{}",
      bodySize: 2,
      isTruncated: false,
      clientIp: "127.0.0.1",
      country: null,
      config: cfg,
      activeListeners: 0,
    });

    assert.equal(out.responseHeaders["Content-Security-Policy"], "sandbox");
    assert.equal(out.responseHeaders["X-Content-Type-Options"], "nosniff");
    assert.equal(out.responseHeaders["X-ZeroHook-Listeners"], "0");
    assert.ok(out.responseHeaders["X-ZeroHook-Warning"]);
  });
});

describe("isAllowedWebSocketOrigin", () => {
  it("allows missing Origin (CLI/non-browser) and same-host Origin, rejects cross-site", () => {
    assert.equal(isAllowedWebSocketOrigin(null, "localhost:3000"), true);
    assert.equal(
      isAllowedWebSocketOrigin("http://localhost:3000", "localhost:3000"),
      true
    );
    assert.equal(
      isAllowedWebSocketOrigin("https://evil.example", "localhost:3000"),
      false
    );
    assert.equal(isAllowedWebSocketOrigin("not-a-url", "localhost:3000"), false);
  });
});

describe("SlidingWindowRateLimiter", () => {
  it("enforces limit with O(1) memory per key and evicts expired entries", () => {
    const rl = new SlidingWindowRateLimiter(2, 1000, 10);
    const t0 = 10_000;
    assert.equal(rl.check("1.1.1.1", t0).allowed, true);
    assert.equal(rl.check("1.1.1.1", t0 + 10).allowed, true);
    assert.equal(rl.check("1.1.1.1", t0 + 20).allowed, false);
    // After 2 full windows, counter resets and stale entries can be evicted
    assert.equal(rl.check("1.1.1.1", t0 + 2500).allowed, true);
    rl.evictExpired(t0 + 6000);
    assert.equal(rl.size(), 0);
    rl.close();
  });
});

describe("isAttachmentWithinLimit", () => {
  it("accepts normal configs and rejects payloads exceeding 12 KB V8 limit (including non-Latin-1 UTF-16)", () => {
    const small = createDefaultConfig();
    assert.equal(isAttachmentWithinLimit(small), true);

    const largeAscii = createDefaultConfig();
    largeAscii.response.body = "x".repeat(15 * 1024);
    assert.equal(isAttachmentWithinLimit(largeAscii), false);

    // 7 KB ASCII + one non-Latin-1 char (€) -> V8 stores whole string as UTF-16 (~14 KB > 12 KB)
    const utf16Expanded = createDefaultConfig();
    utf16Expanded.response.body = "a".repeat(7 * 1024) + "€";
    assert.equal(isAttachmentWithinLimit(utf16Expanded), false);
  });
});

describe("resolveClientIp & normalizeIpKey", () => {
  it("uses the N-th X-Forwarded-For entry from the right (ignores spoofed left entries)", () => {
    assert.equal(
      resolveClientIp("10.0.0.1", "spoofed.1.1.1, 203.0.113.5", 1),
      "203.0.113.5"
    );
    assert.equal(
      resolveClientIp("10.0.0.1", "spoofed, 203.0.113.5, 198.51.100.2", 2),
      "203.0.113.5"
    );
    assert.equal(
      resolveClientIp("10.0.0.1", "spoofed, 203.0.113.5", 0),
      "10.0.0.1"
    );
  });

  it("unwraps IPv4-mapped IPv6 and normalizes IPv6 addresses to /64 prefix", () => {
    assert.equal(normalizeIpKey("::ffff:203.0.113.5"), "203.0.113.5");
    assert.equal(
      normalizeIpKey("2001:db8:abcd:1234::1"),
      "2001:0db8:abcd:1234::/64"
    );
    assert.equal(
      normalizeIpKey("2001:db8:abcd:1234:ffff:ffff:ffff:ffff"),
      "2001:0db8:abcd:1234::/64"
    );
  });
});

describe("parseClientMessage", () => {
  it("safely rejects valid JSON primitives (null, numbers, arrays) and malformed frames", () => {
    assert.equal(parseClientMessage("null"), null);
    assert.equal(parseClientMessage("123"), null);
    assert.equal(parseClientMessage("[]"), null);
    assert.equal(parseClientMessage('{"type":"claim_owner"}'), null);
    assert.equal(parseClientMessage('{"type":"config","config":null}'), null);
    assert.deepEqual(parseClientMessage('{"type":"ping"}'), { type: "ping" });
    assert.deepEqual(
      parseClientMessage('{"type":"claim_owner","ownerSecret":"abc"}'),
      { type: "claim_owner", ownerSecret: "abc" }
    );
  });
});

describe("HubManager lifecycle safety", () => {
  it("does not delete a newly recreated hub when a stale hub runs cleanupHubIfEmpty", () => {
    const manager = new HubManager(100, 1024, 20);
    const first = manager.create("sameid123456", "127.0.0.1");
    assert.equal(first.ok, true);
    const oldHub = first.hub;

    // Remove oldHub and recreate a brand-new hub under the same ID
    manager.cleanupHubIfEmpty("sameid123456", oldHub);
    assert.equal(manager.get("sameid123456"), undefined);

    const second = manager.create("sameid123456", "127.0.0.1");
    assert.equal(second.ok, true);
    const newHub = second.hub;

    // Stale close callback from oldHub fires -> MUST NOT delete newHub
    manager.cleanupHubIfEmpty("sameid123456", oldHub);
    assert.equal(manager.get("sameid123456"), newHub);
  });
});
