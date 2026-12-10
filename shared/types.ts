export type AuthType = "none" | "basic" | "bearer";

export interface AuthConfig {
  type: AuthType;
  username: string;
  password: string;
  token: string;
  /** True for observer tabs when credentials are configured but redacted */
  hasCredentials?: boolean;
}

export interface CustomHeader {
  key: string;
  value: string;
}

export interface ResponseConfig {
  statusCode: number;
  contentType: string;
  body: string;
  headers: CustomHeader[];
  delayMs: number;
}

export interface EndpointConfig {
  auth: AuthConfig;
  response: ResponseConfig;
  /** Opt-in: allow additional tabs without ownerSecret to view incoming webhooks read-only */
  allowObservers: boolean;
}

export interface ResponseSentSummary {
  statusCode: number;
  contentType: string;
  headers: Record<string, string>;
  body: string;
  delayMs: number;
}

export interface WebhookEvent {
  id: string;
  timestamp: string;
  method: string;
  url: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
  bodySize: number;
  isTruncated: boolean;
  contentType: string;
  clientIp: string;
  country: string | null;
  authStatus: "none" | "authorized" | "unauthorized";
  responseSent: ResponseSentSummary;
}

export type ClientToServerMessage =
  | { type: "config"; config: EndpointConfig; ownerSecret?: string }
  | { type: "claim_owner"; ownerSecret: string }
  | { type: "ping" };

export type ServerToClientMessage =
  | {
      type: "connected";
      listeners: number;
      isOwner: boolean;
      locked: boolean;
      ownerSecret?: string;
      config?: EndpointConfig;
    }
  | { type: "owner_granted"; config: EndpointConfig }
  | { type: "owner_denied" }
  | { type: "locked" }
  | { type: "listeners"; listeners: number }
  | { type: "config_updated"; config: EndpointConfig }
  | { type: "config_ack" }
  | { type: "error"; code: string; message: string }
  | { type: "webhook"; payload: WebhookEvent }
  | { type: "pong" };

export const DEFAULT_ENDPOINT_CONFIG: EndpointConfig = {
  auth: {
    type: "none",
    username: "",
    password: "",
    token: "",
  },
  response: {
    statusCode: 200,
    contentType: "application/json",
    body: JSON.stringify({ ok: true, received: true }, null, 2),
    headers: [],
    delayMs: 0,
  },
  allowObservers: false,
};
