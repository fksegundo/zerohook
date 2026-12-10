import type http from "node:http";
import { WebSocketServer } from "ws";
import {
  CLAIM_OWNER_WINDOW_MS,
  CONFIG_RATE_WINDOW_MS,
  ENDPOINT_ID_REGEX,
  isAllowedWebSocketOrigin,
  MAX_CLAIM_OWNER_ATTEMPTS_PER_WINDOW,
  MAX_CONFIG_UPDATES_PER_WINDOW,
  parseClientMessage,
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
  heartbeatIntervalMs = 30_000
): void {
  const wss = new WebSocketServer({ noServer: true });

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
    const hostHeader = req.headers.host || "";
    const originHeader = Array.isArray(req.headers.origin)
      ? req.headers.origin[0]
      : req.headers.origin;

    if (!isAllowedWebSocketOrigin(originHeader, hostHeader)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const url = new URL(req.url || "/", `http://${hostHeader || "localhost"}`);
    if (!url.pathname.startsWith("/ws/")) {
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

    let hub = hubs.get(id);
    const isFirstListener = !hub;

    if (isFirstListener) {
      const created = hubs.create(id, clientIp);
      if (!created.ok) {
        socket.write(
          created.reason === "ip_cap"
            ? "HTTP/1.1 429 Too Many Requests\r\n\r\n"
            : "HTTP/1.1 503 Service Unavailable\r\n\r\n"
        );
        socket.destroy();
        return;
      }
      hub = created.hub;
    }

    const activeHub = hub!;
    const willBeLocked = !isFirstListener && !activeHub.config.allowObservers;
    if (!hubs.hasCapacityForListener(activeHub, willBeLocked)) {
      socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const locked = !isFirstListener && !activeHub.config.allowObservers;
      const peer: TrackedSocket = {
        ws,
        isOwner: isFirstListener,
        locked,
        isAlive: true,
        configUpdatesWindowStart: Date.now(),
        configUpdatesCount: 0,
        claimOwnerWindowStart: Date.now(),
        claimOwnerCount: 0,
      };
      activeHub.sockets.add(peer);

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
          const now = Date.now();
          if (now - peer.claimOwnerWindowStart > CLAIM_OWNER_WINDOW_MS) {
            peer.claimOwnerWindowStart = now;
            peer.claimOwnerCount = 0;
          }
          peer.claimOwnerCount += 1;
          if (peer.claimOwnerCount > MAX_CLAIM_OWNER_ATTEMPTS_PER_WINDOW) {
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
          hubs.broadcastActiveCount(id, activeHub);
        }
      };

      ws.on("close", cleanup);
      ws.on("error", cleanup);
    });
  });
}
