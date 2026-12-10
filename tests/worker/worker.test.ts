import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface ConnectedMessage {
  type: string;
  isOwner?: boolean;
  locked?: boolean;
  ownerSecret?: string;
  config?: unknown;
}

function nextMessage(ws: WebSocket, timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("timeout waiting for ws message")),
      timeoutMs
    );
    ws.addEventListener("message", (ev) => {
      clearTimeout(timer);
      resolve(typeof ev.data === "string" ? ev.data : "");
    });
  });
}

async function connectWs(
  path: string
): Promise<{ ws: WebSocket; connected: ConnectedMessage }> {
  const res = await SELF.fetch(`https://test.local${path}`, {
    headers: { Upgrade: "websocket" },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  expect(ws).toBeDefined();
  ws!.accept();
  const connected = JSON.parse(await nextMessage(ws!)) as ConnectedMessage;
  return { ws: ws!, connected };
}

async function putConfig(
  id: string,
  ownerSecret: string,
  body: unknown
): Promise<Response> {
  return SELF.fetch(`https://test.local/api/config/${id}`, {
    method: "PUT",
    headers: {
      "X-ZeroHook-Owner": ownerSecret,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("ZeroHook Worker entrypoint", () => {
  it("answers /h/* 400 with the same sandbox/CORS headers as Node.js", async () => {
    const res = await SELF.fetch("https://test.local/h/x");
    expect(res.status).toBe(400);
    expect(res.headers.get("content-security-policy")).toBe("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("rejects cross-site WebSocket origins with 403 (CSWSH)", async () => {
    const res = await SELF.fetch("https://test.local/ws/cswshcheck1", {
      headers: {
        Upgrade: "websocket",
        Origin: "https://evil-phishing.example",
      },
    });
    expect(res.status).toBe(403);
  });

  it("warns via header when no listeners are connected", async () => {
    const res = await SELF.fetch("https://test.local/h/nolistenerz1", {
      method: "POST",
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-zerohook-listeners")).toBe("0");
    expect(res.headers.get("x-zerohook-warning")).toBeTruthy();
    expect(res.headers.get("content-security-policy")).toBe("sandbox");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("ZeroHook Durable Object session flow", () => {
  it("grants ownership to the first listener, locks others, relays webhooks only to unlocked sockets", async () => {
    const id = "doflowtest123";
    const owner = await connectWs(`/ws/${id}`);
    expect(connectedIsOwner(owner.connected)).toBe(true);
    expect(owner.connected.ownerSecret).toBeTruthy();

    const locked = await connectWs(`/ws/${id}`);
    expect(locked.connected.isOwner).toBe(false);
    expect(locked.connected.locked).toBe(true);
    // Locked sockets must never receive config/secrets
    expect(locked.connected.config).toBeUndefined();

    // Attach the listener BEFORE firing the webhook (delivery is real-time)
    const msgPromise = nextMessage(owner.ws);
    const hook = await SELF.fetch(`https://test.local/h/${id}/sub`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"hello":"world"}',
    });
    expect(hook.status).toBe(200);

    const ownerMsg = JSON.parse(await msgPromise);
    expect(ownerMsg.type).toBe("webhook");
    expect(ownerMsg.payload.path).toBe("/sub");
    expect(ownerMsg.payload.body).toBe('{"hello":"world"}');

    owner.ws.close();
    locked.ws.close();
  });

  it("rejects config updates without the Owner Token and applies them with it", async () => {
    const id = "doconfigtest1";
    const owner = await connectWs(`/ws/${id}`);
    const secret = owner.connected.ownerSecret!;

    const unauth = await putConfig(id, "wrong-secret", {
      response: { statusCode: 202 },
    });
    expect(unauth.status).toBe(401);

    const okRes = await putConfig(id, secret, {
      response: {
        statusCode: 202,
        contentType: "application/json",
        body: '{"configured":true}',
        headers: [],
        delayMs: 0,
      },
    });
    expect(okRes.status).toBe(200);

    const hook = await SELF.fetch(`https://test.local/h/${id}`, {
      method: "POST",
      body: "{}",
    });
    expect(hook.status).toBe(202);
    expect(await hook.text()).toBe('{"configured":true}');

    owner.ws.close();
  });

  it("returns 413 for oversized PUT /api/config bodies instead of OOM-ing the isolate (HIGH-03)", async () => {
    const id = "dobigconfig12";
    const owner = await connectWs(`/ws/${id}`);
    const secret = owner.connected.ownerSecret!;

    const bigBody = `{"response":{"body":"${"x".repeat(256 * 1024)}"}}`;
    const res = await putConfig(id, secret, bigBody);
    expect(res.status).toBe(413);

    // Isolate must still be healthy afterwards
    const small = await putConfig(id, secret, { response: { statusCode: 200 } });
    expect(small.status).toBe(200);

    owner.ws.close();
  });

  it("clamps 1xx statusCodes to 200 and strips the body on 205 (MED-03)", async () => {
    const id = "dostatustest1";
    const owner = await connectWs(`/ws/${id}`);
    const secret = owner.connected.ownerSecret!;

    // statusCode 100 is invalid for Response constructors -> clamped to 200
    const res100 = await putConfig(id, secret, {
      response: {
        statusCode: 100,
        contentType: "application/json",
        body: '{"x":1}',
        headers: [],
        delayMs: 0,
      },
    });
    expect(res100.status).toBe(200);
    const hook100 = await SELF.fetch(`https://test.local/h/${id}`, {
      method: "POST",
      body: "{}",
    });
    expect(hook100.status).toBe(200);
    expect(await hook100.text()).toBe('{"x":1}');

    // 205 Reset Content must never carry a body
    const res205 = await putConfig(id, secret, {
      response: {
        statusCode: 205,
        contentType: "application/json",
        body: '{"x":1}',
        headers: [],
        delayMs: 0,
      },
    });
    expect(res205.status).toBe(200);
    const hook205 = await SELF.fetch(`https://test.local/h/${id}`, {
      method: "POST",
      body: "{}",
    });
    expect(hook205.status).toBe(205);
    expect(await hook205.text()).toBe("");

    owner.ws.close();
  });

  it("accepts Bearer auth scheme case-insensitively (RFC 9110)", async () => {
    const id = "doauthtest123";
    const owner = await connectWs(`/ws/${id}`);
    const secret = owner.connected.ownerSecret!;

    const cfg = await putConfig(id, secret, {
      auth: { type: "bearer", token: "tok123" },
      response: { statusCode: 200 },
    });
    expect(cfg.status).toBe(200);

    const noAuth = await SELF.fetch(`https://test.local/h/${id}`, {
      method: "POST",
      body: "{}",
    });
    expect(noAuth.status).toBe(401);

    const wrongCase = await SELF.fetch(`https://test.local/h/${id}`, {
      method: "POST",
      headers: { Authorization: "bearer tok123" },
      body: "{}",
    });
    expect(wrongCase.status).toBe(200);

    owner.ws.close();
  });

  it("serves /api/stream with limit=1 and delivers the next webhook as JSONL", async () => {
    const id = "dostreamtest1";
    const owner = await connectWs(`/ws/${id}`);
    const secret = owner.connected.ownerSecret!;

    const streamPromise = SELF.fetch(
      `https://test.local/api/stream/${id}?limit=1&timeout=10&format=jsonl`,
      { headers: { "X-ZeroHook-Owner": secret } }
    ).then((r) => r.text());

    // Give the stream listener a moment to register
    await new Promise((r) => setTimeout(r, 300));

    const hook = await SELF.fetch(`https://test.local/h/${id}/streamed`, {
      method: "POST",
      body: '{"stream":true}',
    });
    expect(hook.status).toBe(200);

    const text = await streamPromise;
    const lines = text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.length).toBe(2);
    expect(lines[0].event).toBe("ready");
    expect(lines[1].event).toBe("webhook");
    expect(lines[1].payload.path).toBe("/streamed");

    owner.ws.close();
  });

  it("unlocks a locked socket with the correct Owner Token (claim_owner)", async () => {
    const id = "doclaimtest12";
    const owner = await connectWs(`/ws/${id}`);
    const secret = owner.connected.ownerSecret!;

    const locked = await connectWs(`/ws/${id}`);
    expect(locked.connected.locked).toBe(true);

    locked.ws.send(
      JSON.stringify({ type: "claim_owner", ownerSecret: "nope" })
    );
    const denied = JSON.parse(await nextMessage(locked.ws));
    expect(denied.type).toBe("owner_denied");

    locked.ws.send(JSON.stringify({ type: "claim_owner", ownerSecret: secret }));
    const granted = JSON.parse(await nextMessage(locked.ws));
    expect(granted.type).toBe("owner_granted");
    expect(granted.config).toBeDefined();

    owner.ws.close();
    locked.ws.close();
  });
});

function connectedIsOwner(msg: ConnectedMessage): boolean {
  return msg.type === "connected" && msg.isOwner === true;
}
