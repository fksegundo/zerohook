import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildWebhookOutcome,
  checkAuth,
  createDefaultConfig,
  encodeBase64Utf8,
  redactConfigForObserver,
  sanitizeConfig,
} from "../shared/core.ts";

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
