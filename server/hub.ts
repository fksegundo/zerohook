import crypto from "node:crypto";
import type { WebSocket } from "ws";
import {
  createDefaultConfig,
  formatStreamEvent,
  MAX_LOCKED_SOCKETS_PER_ENDPOINT,
  MAX_SOCKETS_PER_ENDPOINT,
  MAX_WS_BUFFERED_BYTES,
  redactConfigForObserver,
  type StreamFormat,
} from "../shared/core.ts";
import type {
  EndpointConfig,
  ServerToClientMessage,
  WebhookEvent,
} from "../shared/types.ts";

export interface TrackedSocket {
  ws: WebSocket;
  isOwner: boolean;
  locked: boolean;
  isAlive: boolean;
  configUpdatesWindowStart: number;
  configUpdatesCount: number;
  claimOwnerWindowStart: number;
  claimOwnerCount: number;
}

export interface StreamListener {
  format: StreamFormat;
  limit: number | null;
  received: number;
  isOwner: boolean;
  write: (chunk: string) => void;
  close: () => void;
}

export interface Hub {
  ownerSecret: string;
  creatorIp: string;
  config: EndpointConfig;
  sockets: Set<TrackedSocket>;
  streams: Set<StreamListener>;
}

/**
 * Ephemeral in-memory session & fan-out manager.
 * Enforces per-socket bufferedAmount backpressure, per-IP hub limits,
 * separate locked-socket caps, and global endpoint caps.
 */
export class HubManager {
  readonly hubs = new Map<string, Hub>();
  private readonly hubsByIp = new Map<string, number>();
  readonly maxEndpoints: number;
  readonly maxEndpointsPerIp: number;
  readonly maxBufferedBytes: number;

  constructor(
    maxEndpoints = 5000,
    maxBufferedBytes = MAX_WS_BUFFERED_BYTES,
    maxEndpointsPerIp = 20
  ) {
    this.maxEndpoints = maxEndpoints;
    this.maxBufferedBytes = maxBufferedBytes;
    this.maxEndpointsPerIp = maxEndpointsPerIp;
  }

  get(id: string): Hub | undefined {
    return this.hubs.get(id);
  }

  create(
    id: string,
    creatorIp: string
  ): { ok: true; hub: Hub } | { ok: false; reason: "global_cap" | "ip_cap" } {
    if (this.hubs.size >= this.maxEndpoints) {
      return { ok: false, reason: "global_cap" };
    }
    if (this.maxEndpointsPerIp > 0) {
      const currentForIp = this.hubsByIp.get(creatorIp) ?? 0;
      if (currentForIp >= this.maxEndpointsPerIp) {
        return { ok: false, reason: "ip_cap" };
      }
      this.hubsByIp.set(creatorIp, currentForIp + 1);
    }
    const hub: Hub = {
      ownerSecret: crypto.randomUUID(),
      creatorIp,
      config: createDefaultConfig(),
      sockets: new Set(),
      streams: new Set(),
    };
    this.hubs.set(id, hub);
    return { ok: true, hub };
  }

  countLockedSockets(hub: Hub): number {
    let count = 0;
    for (const p of hub.sockets) {
      if (p.locked) count += 1;
    }
    return count;
  }

  hasCapacityForListener(hub: Hub, isLocked = false): boolean {
    if (isLocked) {
      return this.countLockedSockets(hub) < MAX_LOCKED_SOCKETS_PER_ENDPOINT;
    }
    return this.countActiveListeners(hub) < MAX_SOCKETS_PER_ENDPOINT;
  }

  countActiveListeners(hub: Hub): number {
    let count = hub.streams.size;
    for (const p of hub.sockets) {
      if (!p.locked) count += 1;
    }
    return count;
  }

  /**
   * Sends JSON over a WebSocket while enforcing a bufferedAmount cap.
   * Slow consumers exceeding maxBufferedBytes are disconnected to prevent
   * unbounded server memory growth.
   */
  sendJson(
    id: string,
    hub: Hub,
    peer: TrackedSocket,
    message: ServerToClientMessage
  ): boolean {
    const ws = peer.ws;
    if (ws.readyState !== 1) return false;

    if (ws.bufferedAmount > this.maxBufferedBytes) {
      hub.sockets.delete(peer);
      try {
        ws.close(1008, "Slow consumer: output buffer limit exceeded");
      } catch {
        ws.terminate();
      }
      this.cleanupHubIfEmpty(id, hub);
      return false;
    }

    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch {
      hub.sockets.delete(peer);
      this.cleanupHubIfEmpty(id, hub);
      return false;
    }
  }

  broadcastActiveCount(id: string, hub: Hub): void {
    const total = this.countActiveListeners(hub);
    for (const p of Array.from(hub.sockets)) {
      if (!p.locked) {
        this.sendJson(id, hub, p, { type: "listeners", listeners: total });
      }
    }
  }

  cleanupHubIfEmpty(id: string, hub: Hub): void {
    if (hub.sockets.size === 0 && hub.streams.size === 0) {
      // Guard against stale close callbacks deleting a newly recreated hub with the same ID
      if (this.hubs.get(id) !== hub) return;
      if (this.hubs.delete(id) && this.maxEndpointsPerIp > 0) {
        const cur = this.hubsByIp.get(hub.creatorIp) ?? 0;
        if (cur <= 1) {
          this.hubsByIp.delete(hub.creatorIp);
        } else {
          this.hubsByIp.set(hub.creatorIp, cur - 1);
        }
      }
    }
  }

  applyConfig(
    id: string,
    hub: Hub,
    nextConfig: EndpointConfig,
    originPeer?: TrackedSocket
  ): void {
    hub.config = nextConfig;
    const redacted = redactConfigForObserver(nextConfig);
    let countChanged = false;

    if (!nextConfig.allowObservers) {
      for (const sl of Array.from(hub.streams)) {
        if (!sl.isOwner) {
          sl.close();
          countChanged = true;
        }
      }
    }

    let activeCount = this.countActiveListeners(hub);

    for (const other of Array.from(hub.sockets)) {
      const prevLocked = other.locked;
      let nextLocked = !other.isOwner && !nextConfig.allowObservers;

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

      other.locked = nextLocked;
      if (prevLocked !== nextLocked) countChanged = true;

      if (other === originPeer) {
        this.sendJson(id, hub, other, { type: "config_ack" });
      } else if (nextLocked) {
        if (!prevLocked) this.sendJson(id, hub, other, { type: "locked" });
      } else {
        this.sendJson(id, hub, other, {
          type: "config_updated",
          config: other.isOwner ? nextConfig : redacted,
        });
      }
    }

    if (countChanged) this.broadcastActiveCount(id, hub);
  }

  deliverWebhook(id: string, hub: Hub, event: WebhookEvent): void {
    for (const peer of Array.from(hub.sockets)) {
      if (!peer.locked) {
        this.sendJson(id, hub, peer, { type: "webhook", payload: event });
      }
    }
    for (const sl of Array.from(hub.streams)) {
      sl.received += 1;
      sl.write(formatStreamEvent(sl.format, "webhook", { payload: event }));
      if (sl.limit !== null && sl.received >= sl.limit) {
        sl.close();
      }
    }
  }
}
