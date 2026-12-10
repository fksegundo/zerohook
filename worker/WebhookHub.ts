import {
  buildWebhookOutcome,
  createDefaultConfig,
  MAX_SOCKETS_PER_ENDPOINT,
  readWebStreamWithLimit,
  redactConfigForObserver,
  sanitizeConfig,
  timingSafeEqual,
  WEBHOOK_CORS_HEADERS,
  WEBHOOK_SANDBOX_HEADERS,
} from "../shared/core";
import type {
  ClientToServerMessage,
  EndpointConfig,
  ServerToClientMessage,
} from "../shared/types";

interface SocketAttachment {
  isOwner: boolean;
  locked: boolean;
  ownerSecret: string;
  config: EndpointConfig;
}

/**
 * Zero-storage Durable Object using the WebSocket Hibernation API.
 * - Never writes to ctx.storage or any database.
 * - Idle WebSockets hibernate at zero GB-s duration cost.
 * - Private by default: additional tabs on an active endpoint are locked
 *   until they present ownerSecret or the owner enables allowObservers.
 */
export class WebhookHub implements DurableObject {
  private ctx: DurableObjectState;

  constructor(ctx: DurableObjectState, _env: Env) {
    this.ctx = ctx;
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
      return this.handleWebSocketUpgrade();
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

    return { sockets, activeSockets, ownerSecret, config };
  }

  private handleWebSocketUpgrade(): Response {
    const {
      sockets,
      activeSockets,
      ownerSecret: existingSecret,
      config: existingConfig,
    } = this.getSessionState();

    if (sockets.length >= MAX_SOCKETS_PER_ENDPOINT) {
      return new Response("Too many listeners on this endpoint", {
        status: 429,
      });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const isFirstListener = existingSecret === null;
    const ownerSecret = isFirstListener ? crypto.randomUUID() : existingSecret;
    const config = isFirstListener ? createDefaultConfig() : existingConfig;
    const locked = !isFirstListener && !config.allowObservers;

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      isOwner: isFirstListener,
      locked,
      ownerSecret,
      config,
    } satisfies SocketAttachment);

    const totalActive = activeSockets.length + (locked ? 0 : 1);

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

    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string") return;

    let msg: ClientToServerMessage;
    try {
      msg = JSON.parse(message) as ClientToServerMessage;
    } catch {
      return;
    }

    if (msg.type === "ping") {
      this.send(ws, { type: "pong" });
      return;
    }

    const { sockets, ownerSecret, config } = this.getSessionState();
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || !ownerSecret) return;

    if (msg.type === "claim_owner") {
      if (
        typeof msg.ownerSecret === "string" &&
        msg.ownerSecret.length > 0 &&
        timingSafeEqual(msg.ownerSecret, ownerSecret)
      ) {
        const wasLocked = att.locked;
        ws.serializeAttachment({
          isOwner: true,
          locked: false,
          ownerSecret,
          config,
        } satisfies SocketAttachment);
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

      const nextConfig = sanitizeConfig(msg.config);
      const redacted = redactConfigForObserver(nextConfig);
      let listenerCountChanged = false;

      for (const peer of sockets) {
        const peerAtt = peer.deserializeAttachment() as SocketAttachment | null;
        const peerIsOwner = Boolean(peerAtt?.isOwner || peer === ws);
        const prevLocked = Boolean(peerAtt?.locked);
        const nextLocked = !peerIsOwner && !nextConfig.allowObservers;
        if (prevLocked !== nextLocked) listenerCountChanged = true;

        peer.serializeAttachment({
          isOwner: peerIsOwner,
          locked: nextLocked,
          ownerSecret,
          config: nextConfig,
        } satisfies SocketAttachment);

        if (peer === ws) {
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
    }
  }

  webSocketClose(ws: WebSocket): void {
    this.broadcastActiveListenerCount(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.broadcastActiveListenerCount(ws);
  }

  private broadcastActiveListenerCount(excludeWs?: WebSocket): void {
    const remaining = this.ctx
      .getWebSockets()
      .filter((s) => {
        if (s === excludeWs) return false;
        const att = s.deserializeAttachment() as SocketAttachment | null;
        return Boolean(att && !att.locked);
      });
    for (const s of remaining) {
      this.send(s, { type: "listeners", listeners: remaining.length });
    }
  }

  private async handleWebhookRequest(
    request: Request,
    url: URL
  ): Promise<Response> {
    const { body, bodySize, isTruncated, tooLarge } =
      await readWebStreamWithLimit(request);

    if (tooLarge) {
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

    const match = url.pathname.match(/^\/h\/[^/]+(.*)$/);
    const subPath = match && match[1] ? match[1] : "/";

    const query: Record<string, string> = {};
    url.searchParams.forEach((value, key) => {
      query[key] = value;
    });

    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });

    const cf = (request as Request & { cf?: { country?: string } }).cf;
    const clientIp =
      request.headers.get("cf-connecting-ip") ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "127.0.0.1";

    const { activeSockets, config } = this.getSessionState();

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
      activeListeners: activeSockets.length,
    });

    // Relay ONLY to unlocked (authorized) sockets — never to locked tabs
    for (const ws of activeSockets) {
      this.send(ws, { type: "webhook", payload: outcome.event });
    }

    if (outcome.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, outcome.delayMs));
    }

    const noBody =
      outcome.statusCode === 204 ||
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
