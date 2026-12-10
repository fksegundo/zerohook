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
  ownerSecret: string;
  config: EndpointConfig;
}

/**
 * Zero-storage Durable Object using the WebSocket Hibernation API.
 * - Never writes to ctx.storage or any database.
 * - Idle WebSockets hibernate at zero GB-s duration cost.
 * - Ephemeral session state (ownerSecret + config) is attached to live
 *   WebSockets via serializeAttachment() and vanishes when the last tab closes.
 */
export class WebhookHub implements DurableObject {
  private ctx: DurableObjectState;

  constructor(ctx: DurableObjectState, _env: Env) {
    this.ctx = ctx;
    // Respond to heartbeat pings without waking the Durable Object from hibernation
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
    ownerSecret: string | null;
    config: EndpointConfig;
  } {
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att && att.ownerSecret && att.config) {
        return {
          sockets,
          ownerSecret: att.ownerSecret,
          config: att.config,
        };
      }
    }
    return {
      sockets,
      ownerSecret: null,
      config: createDefaultConfig(),
    };
  }

  private handleWebSocketUpgrade(): Response {
    const { sockets, ownerSecret: existingSecret, config: existingConfig } =
      this.getSessionState();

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

    this.ctx.acceptWebSocket(server);
    const attachment: SocketAttachment = {
      isOwner: isFirstListener,
      ownerSecret,
      config,
    };
    server.serializeAttachment(attachment);

    const totalListeners = sockets.length + 1;

    this.send(server, {
      type: "connected",
      listeners: totalListeners,
      isOwner: isFirstListener,
      ...(isFirstListener ? { ownerSecret } : {}),
      config: isFirstListener ? config : redactConfigForObserver(config),
    });

    for (const other of sockets) {
      this.send(other, { type: "listeners", listeners: totalListeners });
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
        timingSafeEqual(msg.ownerSecret, ownerSecret)
      ) {
        ws.serializeAttachment({
          ...att,
          isOwner: true,
          ownerSecret,
          config,
        } satisfies SocketAttachment);
        this.send(ws, { type: "owner_granted", config });
      }
      return;
    }

    if (msg.type === "config") {
      const authorized =
        att.isOwner ||
        (typeof msg.ownerSecret === "string" &&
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

      for (const peer of sockets) {
        const peerAtt = peer.deserializeAttachment() as SocketAttachment | null;
        const peerIsOwner = Boolean(peerAtt?.isOwner || peer === ws);
        peer.serializeAttachment({
          isOwner: peerIsOwner,
          ownerSecret,
          config: nextConfig,
        } satisfies SocketAttachment);

        if (peer === ws) {
          this.send(peer, { type: "config_ack" });
        } else {
          this.send(peer, {
            type: "config_updated",
            config: peerIsOwner ? nextConfig : redacted,
          });
        }
      }
    }
  }

  webSocketClose(ws: WebSocket): void {
    this.notifyRemainingListeners(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.notifyRemainingListeners(ws);
  }

  private notifyRemainingListeners(closingWs: WebSocket): void {
    const remaining = this.ctx
      .getWebSockets()
      .filter((s) => s !== closingWs);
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

    const { sockets, config } = this.getSessionState();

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
      activeListeners: sockets.length,
    });

    // Pass-through relay immediately to connected browser tabs — nothing persisted
    for (const ws of sockets) {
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
