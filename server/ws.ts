import type http from "node:http";
import { WebSocketServer } from "ws";
import {
  CLAIM_OWNER_WINDOW_MS,
  CONFIG_RATE_WINDOW_MS,
  ENDPOINT_ID_REGEX,
  isAllowedWebSocketOrigin,
  MAX_CLAIM_OWNER_ATTEMPTS_PER_WINDOW,
  MAX_CONFIG_UPDATES_PER_WINDOW,
  MAX_WS_MESSAGE_BYTES,
  OWNER_RECONNECT_GRACE_MS,
  parseClientMessage,
  parseIncomingUrl,
  redactConfigForObserver,
  sanitizeConfig,
  timingSafeEqual,
} from "../shared/core.ts";
import type { HubManager, TrackedSocket } from "./hub.ts";
import type { SlidingWindowRateLimiter } from "./rateLimit.ts";

export function attachWebSocketServer(
  server: http.Server,
  hubs: HubManager,
  rateLimiter: SlidingWindowRateLimiter,
  getClientIp: (req: http.IncomingMessage) => string,
  heartbeatIntervalMs = 30_000,
  ownerReconnectGraceMs = OWNER_RECONNECT_GRACE_MS
): void {
  // Cap frames/messages at 128 KB: the ws library default (100 MB) allows
  // unauthenticated clients to force multi-MB synchronous JSON.parse calls,
  // freezing the event loop and exhausting the heap.
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_MESSAGE_BYTES,
  });

  // Server-side heartbeat to reap dead connections
  const heartbeat = setInterval(() => {
    for (const [id, hub] of hubs.hubs) {
      let removed = false;
      for (const peer of Array.from(hub.sockets)) {
        if (!peer.isAlive) {
          hub.sockets.delete(peer);
          peer.ws.terminate();
          removed = true;
          continue;
        }
        peer.isAlive = false;
        peer.ws.ping();
      }
      hubs.cleanupHubIfEmpty(id, hub);
      if (removed && hubs.get(id)) {
        hubs.broadcastActiveCount(id, hub);
      }
    }
  }, heartbeatIntervalMs);
  heartbeat.unref();

  server.on("close", () => {
    clearInterval(heartbeat);
    wss.close();
  });

  server.on("upgrade", (req, socket, head) => {
    try {
      const hostHeader = req.headers.host || "";
      const originHeader = Array.isArray(req.headers.origin)
        ? req.headers.origin[0]
        : req.headers.origin;

      if (!isAllowedWebSocketOrigin(originHeader, hostHeader)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }

      // Never throw on malformed request targets (e.g. `//[::1`) and never
      // treat `//host/...` as a scheme-relative authority (origin spoofing)
      const url = parseIncomingUrl(req.url, "http", hostHeader || undefined);
      if (!url || !url.pathname.startsWith("/ws/")) {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }

      const clientIp = getClientIp(req);
      const rl = rateLimiter.check(clientIp);
      if (!rl.allowed) {
        socket.write(
          `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${rl.retryAfterSec}\r\n\r\n`
        );
        socket.destroy();
        return;
      }

      const id = url.pathname.slice(4).split("/")[0];
      if (!id || !ENDPOINT_ID_REGEX.test(id)) {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }

      // Pre-upgrade capacity checks WITHOUT creating the hub yet: a malformed
      // handshake must never leave an ownerless zombie hub behind (lockout).
      const existingHub = hubs.get(id);
      if (!existingHub) {
        const capacity = hubs.canCreate(clientIp);
        if (!capacity.ok) {
          socket.write(
            capacity.reason === "ip_cap"
              ? "HTTP/1.1 429 Too Many Requests\r\n\r\n"
              : "HTTP/1.1 503 Service Unavailable\r\n\r\n"
          );
          socket.destroy();
          return;
        }
      } else {
        const willBeLocked = !existingHub.config.allowObservers;
        if (!hubs.hasCapacityForListener(existingHub, willBeLocked)) {
          socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
          socket.destroy();
          return;
        }
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        // Handshake validated — create the hub only now, revalidating state
        let hub = hubs.get(id);
        let isFirstListener = false;
        if (!hub) {
          const created = hubs.create(id, clientIp);
          if (!created.ok) {
            try {
              ws.close(1013, "Server capacity reached");
            } catch {
              // Ignore
            }
            return;
          }
          hub = created.hub;
          isFirstListener = true;
        }

        const activeHub = hub;
        const locked = !isFirstListener && !activeHub.config.allowObservers;

        // State may have changed between the pre-check and the handshake
        if (!hubs.hasCapacityForListener(activeHub, locked)) {
          try {
            ws.close(1008, "Too many listeners on this endpoint");
          } catch {
            // Ignore
          }
          return;
        }

        const peer: TrackedSocket = {
          ws,
          isOwner: isFirstListener,
          locked,
          isAlive: true,
          configUpdatesWindowStart: Date.now(),
          configUpdatesCount: 0,
        };
        activeHub.sockets.add(peer);
        hubs.reconcileSessionLifecycle(id, activeHub, ownerReconnectGraceMs);

        ws.on("pong", () => {
          peer.isAlive = true;
        });

        const totalActive = hubs.countActiveListeners(activeHub);

        if (locked) {
          hubs.sendJson(id, activeHub, peer, {
            type: "connected",
            listeners: totalActive,
            isOwner: false,
            locked: true,
          });
        } else {
          hubs.sendJson(id, activeHub, peer, {
            type: "connected",
            listeners: totalActive,
            isOwner: isFirstListener,
            locked: false,
            ...(isFirstListener ? { ownerSecret: activeHub.ownerSecret } : {}),
            config: isFirstListener
              ? activeHub.config
              : redactConfigForObserver(activeHub.config),
          });

          for (const other of Array.from(activeHub.sockets)) {
            if (other !== peer && !other.locked) {
              hubs.sendJson(id, activeHub, other, {
                type: "listeners",
                listeners: totalActive,
              });
            }
          }
        }

        ws.on("message", (raw) => {
          peer.isAlive = true;
          const msg = parseClientMessage(raw.toString("utf8"));
          if (!msg) return;

          if (msg.type === "ping") {
            hubs.sendJson(id, activeHub, peer, { type: "pong" });
            return;
          }

          if (msg.type === "claim_owner") {
            // Brute-force window is tracked per endpoint (not per socket) so
            // reconnecting the WebSocket does NOT reset failed-attempt counts
            const now = Date.now();
            if (now - activeHub.claimWindowStart > CLAIM_OWNER_WINDOW_MS) {
              activeHub.claimWindowStart = now;
              activeHub.claimCount = 0;
            }
            activeHub.claimCount += 1;
            if (activeHub.claimCount > MAX_CLAIM_OWNER_ATTEMPTS_PER_WINDOW) {
              hubs.sendJson(id, activeHub, peer, {
                type: "error",
                code: "RATE_LIMITED",
                message: "Too many unlock attempts; try again later",
              });
              return;
            }

            if (
              msg.ownerSecret.length > 0 &&
              timingSafeEqual(msg.ownerSecret, activeHub.ownerSecret)
            ) {
              const wasLocked = peer.locked;
              if (wasLocked && !hubs.hasCapacityForListener(activeHub, false)) {
                hubs.sendJson(id, activeHub, peer, {
                  type: "error",
                  code: "CAPACITY_EXCEEDED",
                  message: "Maximum active listeners reached on this endpoint",
                });
                return;
              }
              peer.isOwner = true;
              peer.locked = false;
              hubs.reconcileSessionLifecycle(id, activeHub, ownerReconnectGraceMs);
              hubs.sendJson(id, activeHub, peer, {
                type: "owner_granted",
                config: activeHub.config,
              });
              if (wasLocked) hubs.broadcastActiveCount(id, activeHub);
            } else {
              hubs.sendJson(id, activeHub, peer, { type: "owner_denied" });
            }
            return;
          }

          if (msg.type === "config") {
            const authorized =
              peer.isOwner ||
              (typeof msg.ownerSecret === "string" &&
                msg.ownerSecret.length > 0 &&
                timingSafeEqual(msg.ownerSecret, activeHub.ownerSecret));

            if (!authorized) {
              hubs.sendJson(id, activeHub, peer, {
                type: "error",
                code: "FORBIDDEN",
                message: "Only the endpoint owner can modify settings",
              });
              return;
            }

            const now = Date.now();
            if (now - peer.configUpdatesWindowStart > CONFIG_RATE_WINDOW_MS) {
              peer.configUpdatesWindowStart = now;
              peer.configUpdatesCount = 0;
            }
            peer.configUpdatesCount += 1;
            if (peer.configUpdatesCount > MAX_CONFIG_UPDATES_PER_WINDOW) {
              hubs.sendJson(id, activeHub, peer, {
                type: "error",
                code: "RATE_LIMITED",
                message: "Too many config updates; slow down",
              });
              return;
            }

            hubs.applyConfig(id, activeHub, sanitizeConfig(msg.config), peer);
          }
        });

        const cleanup = () => {
          activeHub.sockets.delete(peer);
          hubs.cleanupHubIfEmpty(id, activeHub);
          if (hubs.get(id)) {
            hubs.reconcileSessionLifecycle(id, activeHub, ownerReconnectGraceMs);
            hubs.broadcastActiveCount(id, activeHub);
          }
        };

        ws.on("close", cleanup);
        ws.on("error", cleanup);
      });
    } catch {
      // Never let a malformed upgrade crash the process
      try {
        socket.destroy();
      } catch {
        // Ignore
      }
    }
  });
}
