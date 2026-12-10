import { DurableObject } from "cloudflare:workers";
import {
  buildWebhookOutcome,
  CLAIM_OWNER_WINDOW_MS,
  CONFIG_RATE_WINDOW_MS,
  createDefaultConfig,
  extractOwnerToken,
  formatStreamEvent,
  isAllowedWebSocketOrigin,
  isAttachmentWithinLimit,
  MAX_CLAIM_OWNER_ATTEMPTS_PER_WINDOW,
  MAX_CONFIG_UPDATES_PER_WINDOW,
  MAX_LOCKED_SOCKETS_PER_ENDPOINT,
  MAX_SOCKETS_PER_ENDPOINT,
  MAX_WS_BUFFERED_BYTES,
  OWNER_RECONNECT_GRACE_MS,
  parseClientMessage,
  parseStreamOptions,
  readWebStreamWithLimit,
  redactConfigForObserver,
  sanitizeConfig,
  SSE_KEEPALIVE_MS,
  timingSafeEqual,
  WEBHOOK_CORS_HEADERS,
  WEBHOOK_SANDBOX_HEADERS,
  type StreamFormat,
} from "../shared/core";
import type {
  EndpointConfig,
  ServerToClientMessage,
  WebhookEvent,
} from "../shared/types";

/**
 * Locked sockets intentionally never carry ownerSecret/config: an
 * unauthorized connection must not keep session credentials alive in RAM.
 */
interface SocketAttachment {
  isOwner: boolean;
  locked: boolean;
  ownerSecret?: string;
  config?: EndpointConfig;
}

interface StreamListener {
  format: StreamFormat;
  limit: number | null;
  received: number;
  isOwner: boolean;
  write: (chunk: string) => void;
  close: () => void;
}

const API_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/**
 * Zero-storage Durable Object using the WebSocket Hibernation API.
 * - Never writes payload data to ctx.storage or any database. The single
 *   storage API usage is setAlarm/deleteAlarm (scheduling metadata only),
 *   required to reap sessions abandoned solely by locked sockets.
 * - Idle WebSockets hibernate at zero GB-s duration cost.
 * - Private by default: additional tabs on an active endpoint are locked
 *   until they present ownerSecret or the owner enables allowObservers.
 * - Also supports ephemeral HTTP streaming (/api/stream/:id) and
 *   owner-authenticated config updates (/api/config/:id) for AI agents & CLIs.
 */
export class WebhookHub extends DurableObject<Env> {
  private streamListeners = new Set<StreamListener>();
  private configRateBySocket = new WeakMap<
    WebSocket,
    { windowStart: number; count: number }
  >();
  /**
   * Endpoint-level brute-force window for failed claim_owner attempts.
   * In-memory only (reset on isolate restart/hibernation), but survives
   * individual socket reconnects — which is the bypass this prevents.
   */
  private claimWindowStart = 0;
  private claimCount = 0;
  // Used only while stream listeners are active with 0 WebSockets open
  private streamOnlySecret: string | null = null;
  private streamOnlyConfig: EndpointConfig | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}')
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/ws/")) {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      if (
        !isAllowedWebSocketOrigin(
          request.headers.get("origin"),
          request.headers.get("host") || url.host
        )
      ) {
        return new Response("Forbidden Origin", { status: 403 });
      }
      return this.handleWebSocketUpgrade();
    }

    if (url.pathname.startsWith("/api/stream/")) {
      if (request.method !== "GET") {
        return Response.json(
          { error: "Method Not Allowed" },
          { status: 405, headers: API_HEADERS }
        );
      }
      return this.handleApiStream(request, url);
    }

    if (url.pathname.startsWith("/api/config/")) {
      if (request.method !== "PUT") {
        return Response.json(
          { error: "Method Not Allowed" },
          { status: 405, headers: API_HEADERS }
        );
      }
      return this.handleApiConfig(request);
    }

    return this.handleWebhookRequest(request, url);
  }

  private getSessionState(): {
    sockets: WebSocket[];
    activeSockets: WebSocket[];
    ownerSecret: string | null;
    config: EndpointConfig;
  } {
    const sockets = this.ctx.getWebSockets();
    const activeSockets: WebSocket[] = [];
    let ownerSecret: string | null = null;
    let config: EndpointConfig = createDefaultConfig();

    for (const ws of sockets) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att && att.ownerSecret && att.config) {
        if (!ownerSecret) {
          ownerSecret = att.ownerSecret;
          config = att.config;
        }
        if (!att.locked) {
          activeSockets.push(ws);
        }
      }
    }

    if (!ownerSecret && this.streamListeners.size > 0 && this.streamOnlySecret) {
      ownerSecret = this.streamOnlySecret;
      config = this.streamOnlyConfig ?? createDefaultConfig();
    }

    return { sockets, activeSockets, ownerSecret, config };
  }

  /**
   * Attempts to apply a new config across all sockets safely.
   * Pre-validates with V8 conservative size estimator AND tests `serializeAttachment`
   * on the first socket inside try/catch before broadcasting, rolling back on failure.
   */
  private applyConfigUpdate(
    nextConfig: EndpointConfig,
    ownerSecret: string,
    sockets: WebSocket[],
    originWs?: WebSocket
  ): boolean {
    const probeAttachment: SocketAttachment = {
      isOwner: true,
      locked: false,
      ownerSecret,
      config: nextConfig,
    };
    if (!isAttachmentWithinLimit(probeAttachment)) {
      return false;
    }

    // Dry-run serializeAttachment on a real WebSocket before mutating any state
    const testSocket = originWs ?? sockets[0];
    if (testSocket) {
      const prevAtt = testSocket.deserializeAttachment() as SocketAttachment | null;
      try {
        testSocket.serializeAttachment({
          isOwner: Boolean(prevAtt?.isOwner || testSocket === originWs),
          locked: false,
          ownerSecret,
          config: nextConfig,
        } satisfies SocketAttachment);
      } catch {
        if (prevAtt) {
          try {
            testSocket.serializeAttachment(prevAtt);
          } catch {
            // Ignore rollback error
          }
        }
        return false;
      }
    }

    const redacted = redactConfigForObserver(nextConfig);
    let listenerCountChanged = false;

    if (this.streamListeners.size > 0) {
      this.streamOnlySecret = ownerSecret;
      this.streamOnlyConfig = nextConfig;
      if (!nextConfig.allowObservers) {
        for (const sl of Array.from(this.streamListeners)) {
          if (!sl.isOwner) {
            sl.close();
            listenerCountChanged = true;
          }
        }
      }
    }

    let activeCount =
      this.streamListeners.size +
      sockets.filter((s) => {
        const a = s.deserializeAttachment() as SocketAttachment | null;
        return Boolean(a && !a.locked);
      }).length;

    for (const peer of sockets) {
      const peerAtt = peer.deserializeAttachment() as SocketAttachment | null;
      const peerIsOwner = Boolean(peerAtt?.isOwner || peer === originWs);
      const prevLocked = Boolean(peerAtt?.locked);
      let nextLocked = !peerIsOwner && !nextConfig.allowObservers;

      // Enforce active listener invariant when unlocking observers
      if (prevLocked && !nextLocked) {
        if (activeCount >= MAX_SOCKETS_PER_ENDPOINT) {
          nextLocked = true;
        } else {
          activeCount += 1;
        }
      } else if (!prevLocked && nextLocked) {
        activeCount = Math.max(0, activeCount - 1);
      }

      if (prevLocked !== nextLocked) listenerCountChanged = true;

      // Locked sockets never hold ownerSecret/config in their attachment
      if (nextLocked) {
        peer.serializeAttachment({
          isOwner: false,
          locked: true,
        } satisfies SocketAttachment);
      } else {
        peer.serializeAttachment({
          isOwner: peerIsOwner,
          locked: false,
          ownerSecret,
          config: nextConfig,
        } satisfies SocketAttachment);
      }

      if (peer === originWs) {
        this.send(peer, { type: "config_ack" });
      } else if (nextLocked) {
        if (!prevLocked) {
          this.send(peer, { type: "locked" });
        }
      } else {
        this.send(peer, {
          type: "config_updated",
          config: peerIsOwner ? nextConfig : redacted,
        });
      }
    }

    if (listenerCountChanged) {
      this.broadcastActiveListenerCount();
    }

    return true;
  }

  private handleWebSocketUpgrade(): Response {
    const {
      sockets,
      activeSockets,
      ownerSecret: existingSecret,
      config: existingConfig,
    } = this.getSessionState();

    const isFirstListener = existingSecret === null;
    const ownerSecret = isFirstListener ? crypto.randomUUID() : existingSecret;
    const config = isFirstListener ? createDefaultConfig() : existingConfig;
    const locked = !isFirstListener && !config.allowObservers;

    const lockedCount = sockets.length - activeSockets.length;
    if (locked && lockedCount >= MAX_LOCKED_SOCKETS_PER_ENDPOINT) {
      return new Response("Too many locked connections on this endpoint", {
        status: 429,
      });
    }
    if (
      !locked &&
      activeSockets.length + this.streamListeners.size >=
        MAX_SOCKETS_PER_ENDPOINT
    ) {
      return new Response("Too many listeners on this endpoint", {
        status: 429,
      });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    // Locked sockets intentionally never carry ownerSecret/config
    if (locked) {
      server.serializeAttachment({
        isOwner: false,
        locked: true,
      } satisfies SocketAttachment);
    } else {
      server.serializeAttachment({
        isOwner: isFirstListener,
        locked: false,
        ownerSecret,
        config,
      } satisfies SocketAttachment);
    }

    const totalActive =
      activeSockets.length + this.streamListeners.size + (locked ? 0 : 1);

    if (locked) {
      this.send(server, {
        type: "connected",
        listeners: totalActive,
        isOwner: false,
        locked: true,
      });
    } else {
      this.send(server, {
        type: "connected",
        listeners: totalActive,
        isOwner: isFirstListener,
        locked: false,
        ...(isFirstListener ? { ownerSecret } : {}),
        config: isFirstListener ? config : redactConfigForObserver(config),
      });

      for (const other of activeSockets) {
        this.send(other, { type: "listeners", listeners: totalActive });
      }
    }

    if (!locked) {
      // A new active listener cancels any pending locked-only destruction
      this.reconcileLockedOnlyState();
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  private handleApiStream(request: Request, url: URL): Response {
    const {
      activeSockets,
      ownerSecret: existingSecret,
      config: existingConfig,
    } = this.getSessionState();

    if (
      activeSockets.length + this.streamListeners.size >=
      MAX_SOCKETS_PER_ENDPOINT
    ) {
      return Response.json(
        { error: "Too many listeners on this endpoint" },
        { status: 429, headers: API_HEADERS }
      );
    }

    const providedToken = extractOwnerToken(
      request.headers.get("x-zerohook-owner")
    );

    let isOwner = false;
    let ownerSecret: string;

    if (existingSecret === null) {
      // Ephemeral agent-initiated session
      isOwner = true;
      ownerSecret = crypto.randomUUID();
      this.streamOnlySecret = ownerSecret;
      this.streamOnlyConfig = createDefaultConfig();
    } else {
      const tokenValid =
        providedToken !== null && timingSafeEqual(providedToken, existingSecret);
      if (tokenValid) {
        isOwner = true;
      } else if (!existingConfig.allowObservers) {
        return Response.json(
          {
            error:
              "Unauthorized. Provide the endpoint Owner Token via 'X-ZeroHook-Owner: <token>'.",
          },
          { status: 401, headers: API_HEADERS }
        );
      }
      ownerSecret = existingSecret;
      // Preserve session ownership/config in RAM even if all WebSockets close
      // while this stream is still active (prevents cross-session leakage)
      this.streamOnlySecret = existingSecret;
      this.streamOnlyConfig = existingConfig;
    }

    const opts = parseStreamOptions(url, request.headers.get("accept"));
    const id = url.pathname.slice(12).split("/")[0];
    const encoder = new TextEncoder();
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();

    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let keepAliveTimer: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      if (keepAliveTimer) clearInterval(keepAliveTimer);
      this.streamListeners.delete(listener);
      // Active sockets keep session state in their own attachments, so the
      // stream-only residue can always be dropped once the last stream ends
      if (this.streamListeners.size === 0) {
        this.streamOnlySecret = null;
        this.streamOnlyConfig = null;
      }
      this.reconcileLockedOnlyState();
      this.broadcastActiveListenerCount();
      writer.close().catch(() => {});
    };

    let pendingBytes = 0;

    const listener: StreamListener = {
      format: opts.format,
      limit: opts.limit,
      received: 0,
      isOwner,
      write: (chunk: string) => {
        if (closed) return;
        const encoded = encoder.encode(chunk);
        if (pendingBytes + encoded.byteLength > MAX_WS_BUFFERED_BYTES) {
          cleanup();
          return;
        }
        pendingBytes += encoded.byteLength;
        writer
          .write(encoded)
          .then(() => {
            pendingBytes = Math.max(0, pendingBytes - encoded.byteLength);
          })
          .catch(() => cleanup());
      },
      close: cleanup,
    };

    this.streamListeners.add(listener);
    const totalActive = activeSockets.length + this.streamListeners.size;

    // Emit initial ready event
    listener.write(
      formatStreamEvent(opts.format, "ready", {
        endpointId: id,
        webhookUrl: `${url.origin}/h/${id}`,
        isOwner,
        ...(existingSecret === null ? { ownerSecret } : {}),
        listeners: totalActive,
        limit: opts.limit,
        timeoutSec: opts.timeoutSec,
      })
    );

    if (opts.format === "sse") {
      keepAliveTimer = setInterval(() => {
        listener.write(": ping\n\n");
      }, SSE_KEEPALIVE_MS);
    }

    for (const ws of activeSockets) {
      this.send(ws, { type: "listeners", listeners: totalActive });
    }

    timer = setTimeout(() => {
      listener.write(
        formatStreamEvent(opts.format, "timeout", {
          received: listener.received,
        })
      );
      cleanup();
    }, opts.timeoutSec * 1000);

    request.signal.addEventListener("abort", cleanup);

    return new Response(readable, {
      status: 200,
      headers: {
        ...API_HEADERS,
        "Content-Type":
          opts.format === "jsonl"
            ? "application/x-ndjson; charset=utf-8"
            : "text/event-stream; charset=utf-8",
      },
    });
  }

  private async handleApiConfig(request: Request): Promise<Response> {
    const { sockets, ownerSecret } = this.getSessionState();
    if (!ownerSecret) {
      return Response.json(
        { error: "No active session on this endpoint" },
        { status: 404, headers: API_HEADERS }
      );
    }

    const providedToken = extractOwnerToken(
      request.headers.get("x-zerohook-owner")
    );
    if (!providedToken || !timingSafeEqual(providedToken, ownerSecret)) {
      return Response.json(
        { error: "Unauthorized" },
        { status: 401, headers: API_HEADERS }
      );
    }

    // Never use request.json() here: it buffers the entire body without a
    // byte cap, allowing multi-MB payloads to OOM the Durable Object isolate
    const readResult = await readWebStreamWithLimit(request, 64 * 1024, 128 * 1024);
    if (readResult.status === "tooLarge") {
      return Response.json(
        { error: "Config payload too large" },
        { status: 413, headers: API_HEADERS }
      );
    }
    if (readResult.status !== "completed") {
      return Response.json(
        { error: "Failed to read request body" },
        { status: 400, headers: API_HEADERS }
      );
    }

    let rawBody: Partial<EndpointConfig>;
    try {
      rawBody = JSON.parse(readResult.body) as Partial<EndpointConfig>;
    } catch {
      return Response.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: API_HEADERS }
      );
    }

    const nextConfig = sanitizeConfig(rawBody);
    const applied = this.applyConfigUpdate(nextConfig, ownerSecret, sockets);
    if (!applied) {
      return Response.json(
        {
          error:
            "Config exceeds the 12 KB Workers session attachment limit. Reduce response body or headers size.",
        },
        { status: 400, headers: API_HEADERS }
      );
    }

    return Response.json(
      { ok: true, config: nextConfig },
      { status: 200, headers: API_HEADERS }
    );
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string") return;

    const msg = parseClientMessage(message);
    if (!msg) return;

    if (msg.type === "ping") {
      this.send(ws, { type: "pong" });
      return;
    }

    const { sockets, activeSockets, ownerSecret, config } =
      this.getSessionState();
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || !ownerSecret) return;

    if (msg.type === "claim_owner") {
      // Brute-force window is tracked per endpoint (not per socket) so
      // reconnecting the WebSocket does NOT reset failed-attempt counts
      const now = Date.now();
      if (now - this.claimWindowStart > CLAIM_OWNER_WINDOW_MS) {
        this.claimWindowStart = now;
        this.claimCount = 0;
      }
      this.claimCount += 1;
      if (this.claimCount > MAX_CLAIM_OWNER_ATTEMPTS_PER_WINDOW) {
        this.send(ws, {
          type: "error",
          code: "RATE_LIMITED",
          message: "Too many unlock attempts; try again later",
        });
        return;
      }

      if (
        msg.ownerSecret.length > 0 &&
        timingSafeEqual(msg.ownerSecret, ownerSecret)
      ) {
        const wasLocked = att.locked;
        if (
          wasLocked &&
          activeSockets.length + this.streamListeners.size >=
            MAX_SOCKETS_PER_ENDPOINT
        ) {
          this.send(ws, {
            type: "error",
            code: "CAPACITY_EXCEEDED",
            message: "Maximum active listeners reached on this endpoint",
          });
          return;
        }
        ws.serializeAttachment({
          isOwner: true,
          locked: false,
          ownerSecret,
          config,
        } satisfies SocketAttachment);
        this.reconcileLockedOnlyState();
        this.send(ws, { type: "owner_granted", config });
        if (wasLocked) {
          this.broadcastActiveListenerCount();
        }
      } else {
        this.send(ws, { type: "owner_denied" });
      }
      return;
    }

    if (msg.type === "config") {
      const authorized =
        att.isOwner ||
        (typeof msg.ownerSecret === "string" &&
          msg.ownerSecret.length > 0 &&
          timingSafeEqual(msg.ownerSecret, ownerSecret));

      if (!authorized) {
        this.send(ws, {
          type: "error",
          code: "FORBIDDEN",
          message: "Only the endpoint owner can modify settings",
        });
        return;
      }

      const now = Date.now();
      let rate = this.configRateBySocket.get(ws);
      if (!rate || now - rate.windowStart > CONFIG_RATE_WINDOW_MS) {
        rate = { windowStart: now, count: 0 };
        this.configRateBySocket.set(ws, rate);
      }
      rate.count += 1;
      if (rate.count > MAX_CONFIG_UPDATES_PER_WINDOW) {
        this.send(ws, {
          type: "error",
          code: "RATE_LIMITED",
          message: "Too many config updates; slow down",
        });
        return;
      }

      const nextConfig = sanitizeConfig(msg.config);
      const applied = this.applyConfigUpdate(
        nextConfig,
        ownerSecret,
        sockets,
        ws
      );
      if (!applied) {
        this.send(ws, {
          type: "error",
          code: "CONFIG_TOO_LARGE",
          message:
            "Config exceeds the 12 KB Workers session attachment limit. Reduce response body or headers size.",
        });
      }
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
    this.reconcileLockedOnlyState(ws);
    this.broadcastActiveListenerCount(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.reconcileLockedOnlyState(ws);
    this.broadcastActiveListenerCount(ws);
  }

  /**
   * Session lifecycle guard against "session squatting": if no active
   * (unlocked) listeners remain while locked sockets stay connected, the
   * session is destroyed after a short grace period (owner tab reloads).
   * Storage usage is scheduling metadata only — never payload data.
   */
  private reconcileLockedOnlyState(excludeWs?: WebSocket): void {
    const sockets = this.ctx.getWebSockets();
    let hasActive = this.streamListeners.size > 0;
    if (!hasActive) {
      for (const s of sockets) {
        if (s === excludeWs) continue;
        const att = s.deserializeAttachment() as SocketAttachment | null;
        if (att && !att.locked) {
          hasActive = true;
          break;
        }
      }
    }

    if (hasActive) {
      void this.cancelAlarm();
      return;
    }

    if (sockets.length === 0) {
      this.streamOnlySecret = null;
      this.streamOnlyConfig = null;
      return;
    }

    void this.scheduleAlarm(Date.now() + OWNER_RECONNECT_GRACE_MS);
  }

  private async cancelAlarm(): Promise<void> {
    try {
      await this.ctx.storage.deleteAlarm();
    } catch {
      // Ignore
    }
  }

  private async scheduleAlarm(atMs: number): Promise<void> {
    try {
      await this.ctx.storage.setAlarm(atMs);
    } catch {
      // Ignore
    }
  }

  async alarm(): Promise<void> {
    const sockets = this.ctx.getWebSockets();
    let hasActive = this.streamListeners.size > 0;
    if (!hasActive) {
      for (const ws of sockets) {
        const att = ws.deserializeAttachment() as SocketAttachment | null;
        if (att && !att.locked) {
          hasActive = true;
          break;
        }
      }
    }
    if (hasActive) return;

    // Grace period elapsed with no owner/active listener: tear down the
    // session so credentials and config are purged from RAM
    for (const ws of sockets) {
      try {
        ws.close(1008, "Session expired: owner disconnected");
      } catch {
        // Ignore
      }
    }
    this.streamOnlySecret = null;
    this.streamOnlyConfig = null;
  }

  private broadcastActiveListenerCount(excludeWs?: WebSocket): void {
    const remainingWs = this.ctx.getWebSockets().filter((s) => {
      if (s === excludeWs) return false;
      const att = s.deserializeAttachment() as SocketAttachment | null;
      return Boolean(att && !att.locked);
    });
    const total = remainingWs.length + this.streamListeners.size;
    for (const s of remainingWs) {
      this.send(s, { type: "listeners", listeners: total });
    }
  }

  private deliverToStreamListeners(event: WebhookEvent): void {
    for (const sl of Array.from(this.streamListeners)) {
      sl.received += 1;
      sl.write(formatStreamEvent(sl.format, "webhook", { payload: event }));
      if (sl.limit !== null && sl.received >= sl.limit) {
        sl.close();
      }
    }
  }

  private async handleWebhookRequest(
    request: Request,
    url: URL
  ): Promise<Response> {
    const readResult = await readWebStreamWithLimit(request);

    if (readResult.status === "tooLarge") {
      return new Response(
        JSON.stringify({ error: "Payload Too Large (max 2 MB)" }),
        {
          status: 413,
          headers: {
            ...WEBHOOK_CORS_HEADERS,
            ...WEBHOOK_SANDBOX_HEADERS,
            "Content-Type": "application/json",
          },
        }
      );
    }

    if (readResult.status === "aborted" || readResult.status === "readError") {
      return new Response(
        JSON.stringify({
          error:
            readResult.status === "aborted"
              ? "Request body aborted"
              : "Failed to read request body",
        }),
        {
          status: 400,
          headers: {
            ...WEBHOOK_CORS_HEADERS,
            ...WEBHOOK_SANDBOX_HEADERS,
            "Content-Type": "application/json",
          },
        }
      );
    }

    const { body, bodySize, isTruncated } = readResult;

    const match = url.pathname.match(/^\/h\/[^/]+(.*)$/);
    const subPath = match && match[1] ? match[1] : "/";

    // Prototype-less dictionaries: keys like `__proto__` must never
    // interact with Object.prototype when populated from client input
    const query = Object.create(null) as Record<string, string>;
    url.searchParams.forEach((value, key) => {
      query[key] = value;
    });

    const headers = Object.create(null) as Record<string, string>;
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });

    const cf = (request as Request & { cf?: { country?: string } }).cf;
    const clientIp =
      request.headers.get("cf-connecting-ip") ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "127.0.0.1";

    const { activeSockets, config } = this.getSessionState();
    const totalActive = activeSockets.length + this.streamListeners.size;

    const outcome = buildWebhookOutcome({
      method: request.method,
      url: request.url,
      path: subPath,
      query,
      headers,
      body,
      bodySize,
      isTruncated,
      clientIp,
      country: cf?.country ?? null,
      config,
      activeListeners: totalActive,
    });

    // Relay ONLY to unlocked WebSockets and authorized stream listeners
    for (const ws of activeSockets) {
      this.send(ws, { type: "webhook", payload: outcome.event });
    }
    this.deliverToStreamListeners(outcome.event);

    if (outcome.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, outcome.delayMs));
    }

    const noBody =
      outcome.statusCode === 204 ||
      outcome.statusCode === 205 ||
      outcome.statusCode === 304 ||
      request.method.toUpperCase() === "HEAD";

    return new Response(noBody ? null : outcome.responseBody, {
      status: outcome.statusCode,
      headers: outcome.responseHeaders,
    });
  }

  private send(ws: WebSocket, message: ServerToClientMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      try {
        ws.close(1011, "Send failed");
      } catch {
        // Ignore
      }
    }
  }
}

export interface Env {
  WEBHOOK_HUB: DurableObjectNamespace;
}
