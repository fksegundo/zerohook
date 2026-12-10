import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_ENDPOINT_CONFIG,
  type EndpointConfig,
  type ServerToClientMessage,
  type WebhookEvent,
} from "../../shared/types";

interface UseWebhookConnectionOptions {
  endpointId: string;
  onWebhook: (event: WebhookEvent) => void;
}

export function useWebhookConnection({
  endpointId,
  onWebhook,
}: UseWebhookConnectionOptions) {
  const [config, setConfig] = useState<EndpointConfig>(() =>
    structuredClone(DEFAULT_ENDPOINT_CONFIG)
  );
  const [isOwner, setIsOwner] = useState<boolean>(true);
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [ownerSecret, setOwnerSecret] = useState<string | null>(null);
  const [unlockError, setUnlockError] = useState(false);
  const [connectionState, setConnectionState] = useState<
    "connecting" | "connected" | "reconnecting"
  >("connecting");
  const [listeners, setListeners] = useState(1);

  const wsRef = useRef<WebSocket | null>(null);
  const configRef = useRef(config);
  const ownerSecretRef = useRef<string | null>(null);
  const hasUserEditedConfigRef = useRef(false);
  const onWebhookRef = useRef(onWebhook);

  useEffect(() => {
    configRef.current = config;
    onWebhookRef.current = onWebhook;
  }, [config, onWebhook]);

  const ownerStorageKey = `zerohook_owner_${endpointId}`;

  const sendConfigOverWs = useCallback(
    (ws: WebSocket | null, cfg: EndpointConfig) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "config",
            config: cfg,
            ...(ownerSecretRef.current
              ? { ownerSecret: ownerSecretRef.current }
              : {}),
          })
        );
      }
    },
    []
  );

  const updateConfig = useCallback(
    (next: EndpointConfig) => {
      hasUserEditedConfigRef.current = true;
      setConfig(next);
      sendConfigOverWs(wsRef.current, next);
    },
    [sendConfigOverWs]
  );

  const claimOwner = useCallback((token: string) => {
    const trimmed = token.trim();
    if (
      !trimmed ||
      !wsRef.current ||
      wsRef.current.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    setUnlockError(false);
    ownerSecretRef.current = trimmed;
    wsRef.current.send(
      JSON.stringify({ type: "claim_owner", ownerSecret: trimmed })
    );
  }, []);

  const resetForNewEndpoint = useCallback(() => {
    ownerSecretRef.current = null;
    hasUserEditedConfigRef.current = false;
    setOwnerSecret(null);
    setIsOwner(true);
    setIsLocked(false);
    setUnlockError(false);
    setConfig(structuredClone(DEFAULT_ENDPOINT_CONFIG));
  }, []);

  useEffect(() => {
    let closedByUser = false;
    let reconnectAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const connect = () => {
      if (closedByUser) return;
      setConnectionState(reconnectAttempt === 0 ? "connecting" : "reconnecting");

      const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(
        `${wsProto}//${window.location.host}/ws/${endpointId}`
      );
      wsRef.current = ws;

      ws.addEventListener("open", () => {
        if (closedByUser || wsRef.current !== ws) return;
        reconnectAttempt = 0;
        setConnectionState("connected");

        pingTimer = setInterval(() => {
          if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 25_000);
      });

      ws.addEventListener("message", (ev) => {
        if (closedByUser || wsRef.current !== ws) return;
        if (typeof ev.data !== "string") return;
        try {
          const msg = JSON.parse(ev.data) as ServerToClientMessage;
          if (msg.type === "connected") {
            setListeners(msg.listeners);
            if (msg.isOwner && msg.ownerSecret) {
              ownerSecretRef.current = msg.ownerSecret;
              setOwnerSecret(msg.ownerSecret);
              setIsOwner(true);
              setIsLocked(false);
              setUnlockError(false);
              try {
                sessionStorage.setItem(ownerStorageKey, msg.ownerSecret);
              } catch {
                // Ignore storage errors
              }
              if (hasUserEditedConfigRef.current) {
                sendConfigOverWs(ws, configRef.current);
              } else if (msg.config) {
                setConfig(msg.config);
              }
            } else {
              setIsOwner(false);
              setIsLocked(Boolean(msg.locked));
              if (msg.config) {
                setConfig(msg.config);
              }
              let savedSecret: string | null = ownerSecretRef.current;
              if (!savedSecret) {
                try {
                  savedSecret = sessionStorage.getItem(ownerStorageKey);
                } catch {
                  savedSecret = null;
                }
              }
              if (savedSecret) {
                ownerSecretRef.current = savedSecret;
                ws.send(
                  JSON.stringify({
                    type: "claim_owner",
                    ownerSecret: savedSecret,
                  })
                );
              }
            }
          } else if (msg.type === "owner_granted") {
            setIsOwner(true);
            setIsLocked(false);
            setUnlockError(false);
            if (ownerSecretRef.current) {
              setOwnerSecret(ownerSecretRef.current);
              try {
                sessionStorage.setItem(ownerStorageKey, ownerSecretRef.current);
              } catch {
                // Ignore storage errors
              }
            }
            setConfig(msg.config);
          } else if (msg.type === "owner_denied") {
            setUnlockError(true);
          } else if (msg.type === "locked") {
            setIsOwner(false);
            setIsLocked(true);
          } else if (msg.type === "config_updated") {
            setIsLocked(false);
            setConfig(msg.config);
          } else if (msg.type === "listeners") {
            setListeners(msg.listeners);
          } else if (msg.type === "webhook") {
            onWebhookRef.current(msg.payload);
          }
        } catch {
          // Ignore malformed messages
        }
      });

      ws.addEventListener("close", () => {
        if (pingTimer) clearInterval(pingTimer);
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (closedByUser || wsRef.current !== null) return;

        setConnectionState("reconnecting");
        reconnectAttempt += 1;
        const delay = Math.min(500 * Math.pow(1.6, reconnectAttempt - 1), 5000);
        reconnectTimer = setTimeout(connect, delay);
      });

      ws.addEventListener("error", () => {
        if (wsRef.current === ws) {
          ws.close();
        }
      });
    };

    connect();

    return () => {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      const current = wsRef.current;
      wsRef.current = null;
      current?.close();
    };
  }, [endpointId, ownerStorageKey, sendConfigOverWs]);

  return {
    config,
    updateConfig,
    isOwner,
    isLocked,
    ownerSecret,
    unlockError,
    setUnlockError,
    claimOwner,
    resetForNewEndpoint,
    connectionState,
    listeners,
  };
}
