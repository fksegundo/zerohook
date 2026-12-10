import assert from "node:assert/strict";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { WebSocket as WsClient } from "ws";
import { createZeroHookServer } from "../server/index.ts";
import type { ServerToClientMessage } from "../shared/types.ts";

function connectWs(
  url: string
): Promise<{ ws: WebSocket; messages: ServerToClientMessage[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: ServerToClientMessage[] = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as ServerToClientMessage;
      messages.push(msg);
      if (msg.type === "connected") {
        resolve({ ws, messages });
      }
    });
    ws.addEventListener("error", reject);
  });
}

describe("Node standalone server integration", () => {
  const server = createZeroHookServer({
    rateLimitRpm: 0, // disable rate limit for fast test suite
    trustProxy: false,
  });
  let baseUrl = "";
  let wsBaseUrl = "";

  before(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("exposes /healthz and UI security headers", async () => {
    const health = await fetch(`${baseUrl}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    const root = await fetch(`${baseUrl}/`);
    assert.equal(root.headers.get("x-frame-options"), "DENY");
    assert.equal(root.headers.get("referrer-policy"), "no-referrer");
    assert.equal(root.headers.get("x-content-type-options"), "nosniff");
    assert.ok(root.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"));
  });

  it("warns via header when no listeners are connected", async () => {
    const res = await fetch(`${baseUrl}/h/nolisteners123`, {
      method: "POST",
      body: "{}",
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-zerohook-listeners"), "0");
    assert.ok(res.headers.get("x-zerohook-warning"));
    assert.equal(res.headers.get("content-security-policy"), "sandbox");
  });

  it("locks additional tabs by default, unlocks via Owner Token, and supports opt-in observers", async () => {
    const endpoint = "ownercheck1234";

    // Tab 1 (Owner) connects
    const tab1 = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
    const firstMsg = tab1.messages[0];
    assert.equal(firstMsg.type, "connected");
    assert.equal(firstMsg.isOwner, true);
    assert.equal(firstMsg.locked, false);
    assert.ok(firstMsg.ownerSecret);

    // Owner configures Bearer auth (allowObservers stays false)
    tab1.ws.send(
      JSON.stringify({
        type: "config",
        ownerSecret: firstMsg.ownerSecret,
        config: {
          auth: { type: "bearer", username: "", password: "", token: "topsecret" },
          response: {
            statusCode: 201,
            contentType: "application/json",
            body: '{"ok":true}',
            headers: [{ key: "Set-Cookie", value: "evil=1" }],
            delayMs: 0,
          },
          allowObservers: false,
        },
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    // Tab 2 connects without token -> MUST be locked (no config, no webhooks!)
    const tab2 = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
    const tab2Init = tab2.messages[0];
    assert.equal(tab2Init.type, "connected");
    assert.equal(tab2Init.isOwner, false);
    assert.equal(tab2Init.locked, true);
    assert.equal(tab2Init.config, undefined);

    // Locked tab tries wrong token -> owner_denied
    tab2.ws.send(JSON.stringify({ type: "claim_owner", ownerSecret: "wrong" }));
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(tab2.messages.some((m) => m.type === "owner_denied"));

    // Send a webhook -> Tab 1 receives it, locked Tab 2 MUST NOT receive it!
    const res201 = await fetch(`${baseUrl}/h/${endpoint}`, {
      method: "POST",
      headers: { Authorization: "Bearer topsecret" },
      body: '{"secret":"payload"}',
    });
    assert.equal(res201.status, 201);
    assert.equal(res201.headers.get("set-cookie"), null);
    assert.equal(res201.headers.get("content-security-policy"), "sandbox");
    assert.equal(res201.headers.get("x-zerohook-listeners"), "1");
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(tab1.messages.filter((m) => m.type === "webhook").length, 1);
    assert.equal(tab2.messages.filter((m) => m.type === "webhook").length, 0);

    // Owner enables allowObservers -> Tab 2 unlocks as read-only observer with redacted config
    tab1.ws.send(
      JSON.stringify({
        type: "config",
        ownerSecret: firstMsg.ownerSecret,
        config: {
          auth: { type: "bearer", username: "", password: "", token: "topsecret" },
          response: {
            statusCode: 201,
            contentType: "application/json",
            body: '{"ok":true}',
            headers: [],
            delayMs: 0,
          },
          allowObservers: true,
        },
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    const updated = tab2.messages.find((m) => m.type === "config_updated");
    assert.ok(updated && updated.type === "config_updated");
    assert.equal(updated.config.auth.type, "bearer");
    assert.equal(updated.config.auth.token, "");
    assert.equal(updated.config.auth.hasCredentials, true);

    // Observer still cannot modify settings -> FORBIDDEN
    tab2.ws.send(
      JSON.stringify({
        type: "config",
        config: {
          auth: { type: "none", username: "", password: "", token: "" },
          response: {
            statusCode: 200,
            contentType: "application/json",
            body: "{}",
            headers: [],
            delayMs: 0,
          },
          allowObservers: true,
        },
      })
    );
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(
      tab2.messages.some((m) => m.type === "error" && m.code === "FORBIDDEN")
    );

    // Verify Bearer auth is STILL active
    const res401 = await fetch(`${baseUrl}/h/${endpoint}`, { method: "POST" });
    assert.equal(res401.status, 401);

    // Tab 2 unlocks as owner using valid ownerSecret
    tab2.ws.send(
      JSON.stringify({ type: "claim_owner", ownerSecret: firstMsg.ownerSecret })
    );
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(tab2.messages.some((m) => m.type === "owner_granted"));

    tab1.ws.close();
    tab2.ws.close();
  });

  it("rejects payloads over 2 MB with 413 Payload Too Large", async () => {
    const bigPayload = "a".repeat(2 * 1024 * 1024 + 1024);
    const res = await fetch(`${baseUrl}/h/bigpayload1234`, {
      method: "POST",
      body: bigPayload,
    });
    assert.equal(res.status, 413);
  });

  it("supports AI Agent /api/stream (JSONL + limit=1) and PUT /api/config with Owner Token", async () => {
    const endpoint = "agentstream123";

    // Tab 1 (Owner) opens the endpoint
    const tab1 = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
    const connected = tab1.messages[0];
    assert.equal(connected.type, "connected");
    assert.ok(connected.ownerSecret);

    // Without X-ZeroHook-Owner (or with Authorization: Bearer only), /api/stream must return 401
    const unauthStream = await fetch(
      `${baseUrl}/api/stream/${endpoint}?limit=1&timeout=5&format=jsonl`,
      { headers: { Authorization: `Bearer ${connected.ownerSecret}` } }
    );
    assert.equal(unauthStream.status, 401);

    // Agent updates config via PUT /api/config/:id using X-ZeroHook-Owner
    const cfgRes = await fetch(`${baseUrl}/api/config/${endpoint}`, {
      method: "PUT",
      headers: {
        "X-ZeroHook-Owner": connected.ownerSecret,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        response: {
          statusCode: 202,
          contentType: "application/json",
          body: '{"agent":true}',
          headers: [],
          delayMs: 0,
        },
      }),
    });
    assert.equal(cfgRes.status, 200);

    // Agent opens /api/stream/:id?limit=1&timeout=5&format=jsonl with X-ZeroHook-Owner
    const streamPromise = fetch(
      `${baseUrl}/api/stream/${endpoint}?limit=1&timeout=5&format=jsonl`,
      {
        headers: { "X-ZeroHook-Owner": connected.ownerSecret },
      }
    ).then((r) => r.text());

    await new Promise((r) => setTimeout(r, 80));

    // Trigger a webhook
    const hookRes = await fetch(`${baseUrl}/h/${endpoint}/ai-test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ check: "passed" }),
    });
    assert.equal(hookRes.status, 202);
    assert.equal(await hookRes.text(), '{"agent":true}');

    // Stream should have received "ready" + "webhook" and closed automatically!
    const streamText = await streamPromise;
    const lines = streamText.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].event, "ready");
    assert.equal(lines[1].event, "webhook");
    assert.equal(lines[1].payload.path, "/ai-test");
    assert.equal(lines[1].payload.body, '{"check":"passed"}');

    tab1.ws.close();
  });

  it("handles two tabs racing to open the same endpoint simultaneously (exactly 1 owner)", async () => {
    const endpoint = "racecheck12345";
    const [tabA, tabB] = await Promise.all([
      connectWs(`${wsBaseUrl}/ws/${endpoint}`),
      connectWs(`${wsBaseUrl}/ws/${endpoint}`),
    ]);

    const msgA = tabA.messages[0];
    const msgB = tabB.messages[0];
    assert.equal(msgA.type, "connected");
    assert.equal(msgB.type, "connected");

    const owners = [msgA.isOwner, msgB.isOwner].filter(Boolean);
    const locked = [msgA.locked, msgB.locked].filter(Boolean);
    assert.equal(owners.length, 1);
    assert.equal(locked.length, 1);

    tabA.ws.close();
    tabB.ws.close();
  });

  it("recovers ownership on reconnect via claim_owner and ignores malformed WS frames", async () => {
    const endpoint = "reconnect12345";
    const tab1 = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
    const init1 = tab1.messages[0];
    assert.equal(init1.type, "connected");
    assert.ok(init1.ownerSecret);

    // Send malformed JSON AND valid JSON `null` -> server must ignore without crashing
    tab1.ws.send("{not valid json!!!");
    tab1.ws.send("null");
    tab1.ws.send("[]");
    tab1.ws.send('{"type":"config","config":null}');

    // Keep session alive with a second tab, then reconnect tab1 using saved ownerSecret
    const tab2 = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
    tab1.ws.close();
    await new Promise((r) => setTimeout(r, 50));

    const tab1Reconnected = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
    tab1Reconnected.ws.send(
      JSON.stringify({ type: "claim_owner", ownerSecret: init1.ownerSecret })
    );
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(
      tab1Reconnected.messages.some((m) => m.type === "owner_granted")
    );

    tab1Reconnected.ws.close();
    tab2.ws.close();
  });

  it("rejects cross-site WebSocket Origin with 403 Forbidden", async () => {
    const statusCode = await new Promise<number>((resolve, reject) => {
      const ws = new WsClient(`${wsBaseUrl}/ws/origincheck123`, {
        headers: { Origin: "https://evil-phishing.example" },
      });
      ws.on("unexpected-response", (_req, res) => {
        resolve(res.statusCode ?? 0);
      });
      ws.on("open", () => {
        ws.close();
        resolve(101);
      });
      ws.on("error", (err) => {
        // unexpected-response fires before error on 403
        if (!String(err).includes("403")) reject(err);
      });
    });
    assert.equal(statusCode, 403);
  });

  it("does not relay aborted/incomplete request bodies as valid empty webhooks", async () => {
    const endpoint = "abortedbody123";
    const tab = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
    const addr = server.address() as AddressInfo;

    // Send partial HTTP body with Content-Length: 1000 and abruptly close TCP socket
    await new Promise<void>((resolve) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: addr.port }, () => {
        sock.write(
          `POST /h/${endpoint} HTTP/1.1\r\nHost: 127.0.0.1:${addr.port}\r\nContent-Length: 1000\r\n\r\npartial`
        );
        setTimeout(() => {
          sock.destroy();
          resolve();
        }, 40);
      });
    });

    await new Promise((r) => setTimeout(r, 100));
    assert.equal(tab.messages.filter((m) => m.type === "webhook").length, 0);
    tab.ws.close();
  });

  it("enforces global maxEndpoints cap with 503 Service Unavailable", async () => {
    const cappedServer = createZeroHookServer({
      maxEndpoints: 1,
      rateLimitRpm: 0,
    });
    await new Promise<void>((resolve) =>
      cappedServer.listen(0, "127.0.0.1", () => resolve())
    );
    const addr = cappedServer.address() as AddressInfo;
    const cappedWsBase = `ws://127.0.0.1:${addr.port}`;

    try {
      const first = await connectWs(`${cappedWsBase}/ws/cappedfirst123`);
      const secondStatus = await new Promise<number>((resolve) => {
        const ws = new WsClient(`${cappedWsBase}/ws/cappedsecond12`);
        ws.on("unexpected-response", (_req, res) =>
          resolve(res.statusCode ?? 0)
        );
        ws.on("open", () => {
          ws.close();
          resolve(101);
        });
      });
      assert.equal(secondStatus, 503);
      first.ws.close();
    } finally {
      await new Promise<void>((resolve) => cappedServer.close(() => resolve()));
    }
  });

  it("caps locked sockets separately (max 5) and enforces per-IP endpoint cap & WS/API rate limit", async () => {
    const limitedServer = createZeroHookServer({
      maxEndpoints: 100,
      maxEndpointsPerIp: 2,
      rateLimitRpm: 0,
    });
    await new Promise<void>((resolve) =>
      limitedServer.listen(0, "127.0.0.1", () => resolve())
    );
    const addr = limitedServer.address() as AddressInfo;
    const limBase = `http://127.0.0.1:${addr.port}`;
    const limWs = `ws://127.0.0.1:${addr.port}`;

    try {
      // 1) Per-IP cap of 2 endpoints -> 3rd distinct endpoint from same IP gets 429
      const ep1 = await connectWs(`${limWs}/ws/ipcapone123456`);
      const ep2 = await connectWs(`${limWs}/ws/ipcaptwo123456`);
      const ep3Status = await new Promise<number>((resolve) => {
        const ws = new WsClient(`${limWs}/ws/ipcapthree1234`);
        ws.on("unexpected-response", (_req, res) =>
          resolve(res.statusCode ?? 0)
        );
        ws.on("open", () => {
          ws.close();
          resolve(101);
        });
      });
      assert.equal(ep3Status, 429);

      // 2) Locked sockets cap: 5 locked sockets allowed, 6th gets 429
      const lockedTabs = [];
      for (let i = 0; i < 5; i++) {
        lockedTabs.push(await connectWs(`${limWs}/ws/ipcapone123456`));
      }
      const sixthLockedStatus = await new Promise<number>((resolve) => {
        const ws = new WsClient(`${limWs}/ws/ipcapone123456`);
        ws.on("unexpected-response", (_req, res) =>
          resolve(res.statusCode ?? 0)
        );
        ws.on("open", () => {
          ws.close();
          resolve(101);
        });
      });
      assert.equal(sixthLockedStatus, 429);

      for (const t of lockedTabs) t.ws.close();
      ep1.ws.close();
      ep2.ws.close();

      // 3) Separate rate limit buckets: control bucket exhausted does not block webhook bucket
      const rlServer = createZeroHookServer({
        webhookRateLimitRpm: 5,
        sessionRateLimitRpm: 1,
        controlRateLimitRpm: 1,
      });
      await new Promise<void>((resolve) =>
        rlServer.listen(0, "127.0.0.1", () => resolve())
      );
      const rlAddr = rlServer.address() as AddressInfo;
      try {
        const firstCtrl = await fetch(
          `http://127.0.0.1:${rlAddr.port}/api/config/nonexistent123`,
          { method: "PUT" }
        );
        assert.equal(firstCtrl.status, 404);
        const secondCtrl = await fetch(
          `http://127.0.0.1:${rlAddr.port}/api/config/nonexistent123`,
          { method: "PUT" }
        );
        assert.equal(secondCtrl.status, 429);

        // Webhook bucket is independent and still allows traffic
        const hookReq = await fetch(
          `http://127.0.0.1:${rlAddr.port}/h/independent123`,
          { method: "POST", body: "{}" }
        );
        assert.equal(hookReq.status, 200);
      } finally {
        await new Promise<void>((resolve) => rlServer.close(() => resolve()));
      }
    } finally {
      await new Promise<void>((resolve) => limitedServer.close(() => resolve()));
    }
    void limBase;
  });

  it("survives malformed request targets like `GET //[::1` without crashing (CRIT-01)", async () => {
    const addr = server.address() as AddressInfo;
    const raw = await new Promise<string>((resolve) => {
      const sock = net.createConnection(
        { host: "127.0.0.1", port: addr.port },
        () => {
          sock.write(
            `GET //[::1 HTTP/1.1\r\nHost: 127.0.0.1:${addr.port}\r\n\r\n`
          );
        }
      );
      let data = "";
      sock.on("data", (chunk) => {
        data += chunk.toString();
      });
      sock.on("close", () => resolve(data));
      sock.on("error", () => resolve(data));
      setTimeout(() => {
        sock.destroy();
        resolve(data);
      }, 500);
    });

    // Must receive SOME HTTP response (never a process crash / hung socket)
    assert.ok(raw.startsWith("HTTP/1.1"), `expected HTTP response, got: ${raw.slice(0, 80)}`);

    // Server must still be alive and healthy afterwards
    const health = await fetch(`${baseUrl}/healthz`);
    assert.equal(health.status, 200);
  });

  it("never routes scheme-relative //host/... targets to /h/* (no origin spoofing)", async () => {
    const addr = server.address() as AddressInfo;
    const raw = await new Promise<string>((resolve) => {
      const sock = net.createConnection(
        { host: "127.0.0.1", port: addr.port },
        () => {
          sock.write(
            `GET //evil.example/h/spoofcheck1 HTTP/1.1\r\nHost: 127.0.0.1:${addr.port}\r\n\r\n`
          );
        }
      );
      let data = "";
      sock.on("data", (chunk) => {
        data += chunk.toString();
      });
      sock.on("close", () => resolve(data));
      setTimeout(() => {
        sock.destroy();
        resolve(data);
      }, 500);
    });

    assert.ok(raw.startsWith("HTTP/1.1"));
    // If routed to /h/*, the webhook sandbox headers would be present
    assert.equal(raw.toLowerCase().includes("content-security-policy: sandbox"), false);
    assert.equal(raw.includes("evil.example"), false);
  });

  it("does not create zombie hubs when the WS handshake is malformed (MED-01)", async () => {
    const addr = server.address() as AddressInfo;

    // Upgrade request missing Sec-WebSocket-Key -> ws library rejects with 400
    const raw = await new Promise<string>((resolve) => {
      const sock = net.createConnection(
        { host: "127.0.0.1", port: addr.port },
        () => {
          sock.write(
            `GET /ws/zombiecheck12 HTTP/1.1\r\nHost: 127.0.0.1:${addr.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`
          );
        }
      );
      let data = "";
      sock.on("data", (chunk) => {
        data += chunk.toString();
      });
      sock.on("close", () => resolve(data));
      setTimeout(() => {
        sock.destroy();
        resolve(data);
      }, 500);
    });
    assert.ok(raw.startsWith("HTTP/1.1 400"));

    // The endpoint must NOT be locked by an ownerless hub: a legitimate
    // connection right after must become the owner of a fresh session
    const legit = await connectWs(`${wsBaseUrl}/ws/zombiecheck12`);
    assert.equal(legit.messages[0].type, "connected");
    assert.equal(legit.messages[0].isOwner, true);
    assert.equal(legit.messages[0].locked, false);
    assert.ok(legit.messages[0].ownerSecret);
    legit.ws.close();
  });

  it("terminates WebSocket connections sending frames over 128 KB with 1009 (HIGH-02)", async () => {
    const tab = await connectWs(`${wsBaseUrl}/ws/bigframe12345`);
    assert.equal(tab.messages[0].type, "connected");

    const closeCode = await new Promise<number>((resolve) => {
      tab.ws.addEventListener("close", (ev) => {
        resolve((ev as { code?: number }).code ?? 0);
      });
      // 256 KB frame exceeds the 128 KB maxPayload limit
      tab.ws.send("x".repeat(256 * 1024));
    });
    // 1009 = Message Too Big (ws maxPayload enforcement)
    assert.equal(closeCode, 1009);
  });

  it("destroys sessions kept alive only by locked sockets after a grace period (MED-02)", async () => {
    const graceServer = createZeroHookServer({
      rateLimitRpm: 0,
      ownerReconnectGraceMs: 300,
    });
    await new Promise<void>((resolve) =>
      graceServer.listen(0, "127.0.0.1", () => resolve())
    );
    const gAddr = graceServer.address() as AddressInfo;
    const gWs = `ws://127.0.0.1:${gAddr.port}`;

    try {
      const owner = await connectWs(`${gWs}/ws/gracetimeout1`);
      assert.equal(owner.messages[0].isOwner, true);
      const firstSecret = owner.messages[0].ownerSecret;

      // Unauthorized third party parks a locked socket on the endpoint
      const squatter = await connectWs(`${gWs}/ws/gracetimeout1`);
      assert.equal(squatter.messages[0].locked, true);

      // Owner closes all tabs
      owner.ws.close();
      await new Promise((r) => setTimeout(r, 700));

      // The squatting socket must have been closed by the server...
      const squatterClosed = await new Promise<boolean>((resolve) => {
        if (squatter.ws.readyState === 3) {
          resolve(true);
          return;
        }
        squatter.ws.addEventListener("close", () => resolve(true));
        setTimeout(() => resolve(squatter.ws.readyState === 3), 400);
      });
      assert.equal(squatterClosed, true);

      // ...and the next connection must start a FRESH session as owner
      const fresh = await connectWs(`${gWs}/ws/gracetimeout1`);
      assert.equal(fresh.messages[0].isOwner, true);
      assert.ok(fresh.messages[0].ownerSecret);
      assert.notEqual(fresh.messages[0].ownerSecret, firstSecret);
      fresh.ws.close();
    } finally {
      await new Promise<void>((resolve) => graceServer.close(() => resolve()));
    }
  });

  it("tracks claim_owner brute-force attempts per endpoint across reconnects (MED-05)", async () => {
    const endpoint = "claimratelimit1";
    const owner = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
    assert.equal(owner.messages[0].isOwner, true);

    const countClaims = async () => {
      const attacker = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
      assert.equal(attacker.messages[0].locked, true);
      attacker.ws.send(
        JSON.stringify({ type: "claim_owner", ownerSecret: "wrong-guess" })
      );
      await new Promise((r) => setTimeout(r, 50));
      const limited = attacker.messages.some(
        (m) => m.type === "error" && m.code === "RATE_LIMITED"
      );
      attacker.ws.close();
      return limited;
    };

    // Burn through the per-endpoint attempt window (10 attempts / 60s)
    let sawRateLimit = false;
    for (let i = 0; i < 12 && !sawRateLimit; i++) {
      sawRateLimit = await countClaims();
    }
    assert.equal(sawRateLimit, true);

    // A brand-new socket (reconnect) must still be rate limited — the window
    // lives on the endpoint, not the socket
    assert.equal(await countClaims(), true);

    owner.ws.close();
  });
});
