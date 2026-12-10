import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_CLIENT_DIR = path.resolve(__dirname, "..", "dist", "client");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";

const MAX_BODY_BYTES = 512 * 1024; // 512 KB cap in RAM
const MAX_DELAY_MS = 5000;
const MAX_SOCKETS_PER_ENDPOINT = 50;
const ENDPOINT_ID_REGEX = /^[a-zA-Z0-9_-]{6,64}$/;
const VALID_HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const BLOCKED_RESPONSE_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function defaultConfig() {
  return {
    auth: { type: "none", username: "", password: "", token: "" },
    response: {
      statusCode: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, received: true }, null, 2),
      headers: [],
      delayMs: 0,
    },
  };
}

function sanitizeConfig(raw) {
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
          (h) =>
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

function timingSafeEqualStr(a, b) {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) {
    // Compare against itself to keep constant work, then return false
    crypto.timingSafeEqual(aBuf, aBuf);
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function checkAuth(config, authHeader) {
  const { type, username, password, token } = config.auth;
  if (type === "none") return "none";
  if (!authHeader) return "unauthorized";

  if (type === "bearer") {
    if (!token) return "authorized";
    if (!authHeader.startsWith("Bearer ")) return "unauthorized";
    const provided = authHeader.slice(7).trim();
    return timingSafeEqualStr(provided, token) ? "authorized" : "unauthorized";
  }

  if (type === "basic") {
    if (!authHeader.startsWith("Basic ")) return "unauthorized";
    const provided = authHeader.slice(6).trim();
    const expected = Buffer.from(`${username}:${password}`, "utf8").toString(
      "base64"
    );
    return timingSafeEqualStr(provided, expected) ? "authorized" : "unauthorized";
  }

  return "none";
}

// Ephemeral in-memory hubs: id -> { sockets: Set<WebSocket>, config }
// Nothing is ever persisted to disk or database.
const hubs = new Map();

function getOrCreateHub(id) {
  let hub = hubs.get(id);
  if (!hub) {
    hub = { sockets: new Set(), config: defaultConfig() };
    hubs.set(id, hub);
  }
  return hub;
}

function broadcast(hub, message, exclude) {
  const encoded = JSON.stringify(message);
  for (const ws of hub.sockets) {
    if (ws === exclude) continue;
    if (ws.readyState === 1) {
      ws.send(encoded);
    }
  }
}

function readBodyWithLimit(req, maxBytes) {
  return new Promise((resolve) => {
    const method = (req.method || "GET").toUpperCase();
    if (method === "GET" || method === "HEAD") {
      resolve({ body: "", bodySize: 0, isTruncated: false });
      return;
    }

    const chunks = [];
    let collected = 0;
    let totalRead = 0;
    let isTruncated = false;

    req.on("data", (chunk) => {
      totalRead += chunk.length;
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
      const contentLength = Number(req.headers["content-length"]);
      const reportedSize =
        isTruncated && Number.isFinite(contentLength) && contentLength > totalRead
          ? contentLength
          : totalRead;
      resolve({
        body: collected > 0 ? Buffer.concat(chunks, collected).toString("utf8") : "",
        bodySize: reportedSize,
        isTruncated,
      });
    });

    req.on("error", () => {
      resolve({ body: "", bodySize: 0, isTruncated: false });
    });
  });
}

function serveStatic(req, res, pathname) {
  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  let filePath = path.join(
    DIST_CLIENT_DIR,
    safePath === "/" ? "index.html" : safePath
  );

  if (!filePath.startsWith(DIST_CLIENT_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_CLIENT_DIR, "index.html");
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Frontend not built. Run `npm run build` first.");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=31536000, immutable",
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const hostHeader = req.headers.host || `localhost:${PORT}`;
  const proto = req.headers["x-forwarded-proto"] || "http";
  const url = new URL(req.url || "/", `${proto}://${hostHeader}`);

  if (url.pathname.startsWith("/h/")) {
    const id = url.pathname.slice(3).split("/")[0];
    if (!id || !ENDPOINT_ID_REGEX.test(id)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid webhook endpoint ID" }));
      return;
    }

    const hub = hubs.get(id);
    const config = hub ? hub.config : defaultConfig();

    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    };

    const match = url.pathname.match(/^\/h\/[^/]+(.*)$/);
    const subPath = match && match[1] ? match[1] : "/";

    const query = {};
    url.searchParams.forEach((v, k) => {
      query[k] = v;
    });

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v !== undefined) {
        headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
      }
    }

    const { body, bodySize, isTruncated } = await readBodyWithLimit(
      req,
      MAX_BODY_BYTES
    );

    const method = (req.method || "GET").toUpperCase();
    const authStatus =
      method === "OPTIONS"
        ? "none"
        : checkAuth(config, headers["authorization"] || null);

    const clientIp =
      headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
      req.socket.remoteAddress ||
      "127.0.0.1";

    let statusCode;
    let responseHeaders;
    let responseBody;
    let responseContentType;
    let appliedDelay = 0;

    if (authStatus === "unauthorized") {
      statusCode = 401;
      responseContentType = "application/json";
      responseBody = JSON.stringify({ error: "Unauthorized" });
      responseHeaders = {
        ...corsHeaders,
        "Content-Type": responseContentType,
        ...(config.auth.type === "basic"
          ? { "WWW-Authenticate": 'Basic realm="ZeroHook"' }
          : {}),
      };
    } else {
      statusCode = config.response.statusCode;
      responseContentType = config.response.contentType;
      responseBody =
        statusCode === 204 || statusCode === 304 || method === "HEAD"
          ? ""
          : config.response.body;
      appliedDelay = config.response.delayMs;

      responseHeaders = {
        ...corsHeaders,
        "Content-Type": responseContentType,
      };
      for (const h of config.response.headers) {
        if (h.key) responseHeaders[h.key] = h.value;
      }
    }

    const webhookEvent = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      method,
      url: url.toString(),
      path: subPath,
      query,
      headers,
      body,
      bodySize,
      isTruncated,
      contentType: headers["content-type"] || "",
      clientIp,
      country: null,
      authStatus,
      responseSent: {
        statusCode,
        contentType: responseContentType,
        headers: responseHeaders,
        body: responseBody,
        delayMs: appliedDelay,
      },
    };

    if (hub) {
      broadcast(hub, { type: "webhook", payload: webhookEvent });
    }

    if (appliedDelay > 0) {
      await new Promise((r) => setTimeout(r, appliedDelay));
    }

    res.writeHead(statusCode, responseHeaders);
    res.end(
      statusCode === 204 || statusCode === 304 || method === "HEAD"
        ? undefined
        : responseBody
    );
    return;
  }

  serveStatic(req, res, url.pathname);
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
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

  const hub = getOrCreateHub(id);
  if (hub.sockets.size >= MAX_SOCKETS_PER_ENDPOINT) {
    socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    hub.sockets.add(ws);
    ws.send(JSON.stringify({ type: "connected", listeners: hub.sockets.size }));
    broadcast(hub, { type: "listeners", listeners: hub.sockets.size }, ws);

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
        } else if (msg.type === "config") {
          hub.config = sanitizeConfig(msg.config);
          ws.send(JSON.stringify({ type: "config_ack" }));
        }
      } catch {
        // Ignore malformed frames
      }
    });

    const cleanup = () => {
      hub.sockets.delete(ws);
      if (hub.sockets.size === 0) {
        hubs.delete(id);
      } else {
        broadcast(hub, { type: "listeners", listeners: hub.sockets.size });
      }
    };

    ws.on("close", cleanup);
    ws.on("error", cleanup);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`ZeroHook (zero-storage) listening on http://${HOST}:${PORT}`);
});
