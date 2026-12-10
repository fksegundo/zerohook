# ZeroHook

[![CI](https://github.com/fksegundo/zerohook/actions/workflows/ci.yml/badge.svg)](https://github.com/fksegundo/zerohook/actions/workflows/ci.yml)
[![Publish Docker Image](https://github.com/fksegundo/zerohook/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/fksegundo/zerohook/actions/workflows/docker-publish.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE)

> **English** | [Português (BR)](./docs/README.pt-BR.md)

**ZeroHook** is an open-source, **zero-storage**, real-time webhook inspector.  
Inspect incoming HTTP requests live in your browser with **opt-in native notifications**, **custom HTTP responses**, **Basic / Bearer authentication**, and **one-click localhost replay** — without ever storing webhook payloads on disk or in a database.

Built to be **vendor-agnostic**: self-host it anywhere with **Docker** or **Node.js**, or deploy it to an **edge/serverless runtime** using the included adapter.

![ZeroHook Live Demo](./docs/screenshots/demo.gif)

<details>
<summary>Static full-resolution screenshots</summary>

![ZeroHook Webhook Inspector](./docs/screenshots/inspector.png)
![ZeroHook Endpoint Configuration & Authentication](./docs/screenshots/config-auth.png)

</details>

## Why ZeroHook?

- **100% Pass-Through (Zero Storage)**: No database, no disk persistence, no payload logging. Requests are relayed strictly through RAM over WebSockets directly to open browser tabs. When all tabs close, the session vanishes completely.
- **Opt-In Browser Notifications & Sound**: Enable native desktop notifications (`Notification API`) with one click — clicking a notification focuses the tab and opens that request. Optional subtle alert chime via Web Audio API (no external audio files).
- **Configurable Authentication**: Protect any endpoint with **Static Bearer Token** or **Basic Auth** (constant-time comparison). Rejected requests return `401 Unauthorized` and still appear flagged in the UI for debugging.
- **Customizable HTTP Responses**: Configure status code, `Content-Type`, custom headers, response body, and artificial latency (`0–5000 ms`).
- **Rich Inspection & DX**:
  - Syntax highlighting for JSON, XML/HTML, and `application/x-www-form-urlencoded` forms.
  - Real-time filtering by HTTP method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) and full-text search across path, headers, query params, and body.
  - One-click **Copy as cURL** and **Export as JSON, JSONL, or CSV** (from browser memory, with CSV formula-injection protection).
- **AI Agent & CLI Streaming API**: Let AI coding agents (Claude Code, Cursor, Codex, Antigravity) or automated tests wait for live webhooks via `GET /api/stream/:id?limit=1&timeout=30&format=jsonl` (or SSE) and configure simulated responses via `PUT /api/config/:id` using the session **Owner Token** — still 100% zero-storage.
- **Localhost Replay & Auto-Forward**: Forward any captured webhook directly from your browser to `http://localhost:<port>` (or any target URL), manually or automatically.
- **Built-in i18n (EN / PT-BR)**: Automatically detects your browser language (defaults to English) with a one-click language switcher in the header.

## Architecture (Zero Vendor Lock-In)

ZeroHook separates the frontend SPA from a tiny, stateless-on-disk WebSocket relay protocol (`/h/:id/*` for HTTP ingestion, `/ws/:id` for live browser listeners, `/api/stream/:id` for AI agents/CLIs):

```text
External Client ──(HTTP /h/:id/*)──▶ ZeroHook Relay (RAM only)
                                            │
                          WebSocket (/ws/:id) / SSE (/api/stream/:id)
                                            ▼
                                 Browser Tab / AI Agent
```

### Session Lifecycle & Owner Token

```mermaid
sequenceDiagram
    participant T1 as Tab 1 (Creator)
    participant S as ZeroHook Relay (RAM)
    participant T2 as Tab 2 (Another Client)
    participant W as Webhook Sender

    T1->>S: WS connect /ws/:id (first connector)
    S-->>T1: connected { isOwner: true, ownerSecret, config }
    Note over T1: Stores ownerSecret in sessionStorage (never in URL)

    T2->>S: WS connect /ws/:id (endpoint already active)
    S-->>T2: connected { isOwner: false, locked: true } (no config, no webhooks)

    W->>S: POST /h/:id (webhook payload)
    S-->>T1: webhook event (delivered in real time)
    Note over T2: Blocked — receives nothing while locked

    alt Tab 2 provides Owner Token
        T2->>S: { type: "claim_owner", ownerSecret }
        S-->>T2: owner_granted { config }
    else Owner enables opt-in Observers
        T1->>S: { type: "config", allowObservers: true }
        S-->>T2: config_updated (credentials redacted, read-only)
    end

    T1-xS: Disconnect
    T2-xS: Last listener disconnects
    Note over S: Session, Owner Token & config wiped from RAM
```

Two runtime adapters are included out of the box — pick whichever fits your infrastructure:

| Runtime | Entrypoint | Best for |
| --- | --- | --- |
| **Node.js / Docker** | `server/index.ts` + `Dockerfile` | VPS, Kubernetes, Fly.io, Railway, Render, local network, zero lock-in |
| **Serverless / Edge** | `worker/index.ts` + `wrangler.jsonc` | Optional zero-ops edge deployment (e.g. Cloudflare Workers + Durable Objects) |

## Quick Start

### Option 1: Docker (Pre-built Image or Local Build)

Pull the multi-arch (`linux/amd64`, `linux/arm64`) image directly from GitHub Container Registry:

```bash
docker run --read-only --cap-drop=ALL --security-opt=no-new-privileges -p 3000:3000 ghcr.io/fksegundo/zerohook:latest
```

Or build locally:

```bash
docker build -t zerohook .
docker run --read-only --cap-drop=ALL --security-opt=no-new-privileges -p 3000:3000 zerohook
```

Open `http://localhost:3000`. The container runs as non-root (`USER node`) with a built-in `/healthz` healthcheck and supports `--read-only` (zero disk writes). For maximum isolation, combine it with `--cap-drop=ALL --security-opt=no-new-privileges` as shown above. Published images ship with SBOM and SLSA provenance attestations (`mode=max`).

Environment variables (Node.js / Docker):
- `PORT` (default `3000`), `HOST` (default `0.0.0.0`)
- `TRUST_PROXY=true` / `TRUSTED_PROXY_HOPS` (default `1` when `TRUST_PROXY=true`; reads the N-th entry from the right of `X-Forwarded-For` to prevent client IP spoofing)
- `MAX_ENDPOINTS` (default `5000`), `MAX_ENDPOINTS_PER_IP` (default `20`, IPv6 normalized to `/64`)
- Split per-IP rate limits: `RATE_LIMIT_WEBHOOK_RPM` (default `300` for `/h/*`), `RATE_LIMIT_SESSION_RPM` (default `60` for `/ws/*` & `/api/stream/*`), `RATE_LIMIT_CONTROL_RPM` (default `30` for `/api/config/*`), or `RATE_LIMIT_RPM` to override all three (`0` to disable)

> **Maintainers / Forks**: GitHub Actions automatically publishes multi-arch images to **GHCR** on every push to `main` and `v*.*.*` tag. To also publish to **Docker Hub**, add `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` in your repository Secrets.

### Option 2: Node.js (Standalone)

Requires Node.js 24+ (native TypeScript execution).

```bash
npm install
npm run build
npm start
```

Open `http://localhost:3000`.

### Option 3: Local Development (Hot Reload)

```bash
npm install
npm run dev
```

### Option 4: Serverless / Edge Deployment (Optional)

An optional Cloudflare Workers + Durable Objects adapter is included in `worker/` (compatible with the free tier, with zero disk storage used):

```bash
npx wrangler login
npm run deploy:cloudflare
```

### AI Agent & CLI Integration (Zero-Storage Streaming API)

![ZeroHook AI Agent & CLI Integration](./docs/screenshots/ai-agent.png)

Any AI agent or CI script can listen for webhooks and validate payloads in real time without storing anything on the server:

```bash
# Wait for 1 webhook (up to 30s) as JSONL and exit cleanly
curl -sN "http://localhost:3000/api/stream/<endpoint-id>?limit=1&timeout=30&format=jsonl" \
  -H "X-ZeroHook-Owner: <OWNER_TOKEN>"

# Simulate a 500 error or latency during tests
curl -s -X PUT "http://localhost:3000/api/config/<endpoint-id>" \
  -H "X-ZeroHook-Owner: <OWNER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"response":{"statusCode":500,"contentType":"application/json","body":"{\"error\":\"simulated\"}"}}'
```

> If no browser tab is open on `<endpoint-id>`, calling `GET /api/stream/<endpoint-id>` starts an ephemeral agent-only session and returns a fresh `ownerSecret` in the initial `ready` event. You can also copy a ready-to-paste prompt from **Configure → AI Agent / CLI** in the UI.

## Security & Privacy Design

- **Zero webhook payload persistence**: Incoming webhook payloads, headers, and query parameters are **never** written to a database, object store, disk, or log file.
  - On **Node.js / Docker**, everything (sessions, config, and relay fan-out) lives strictly in process RAM and vanishes when the last listener disconnects.
  - On the optional **Cloudflare Workers** adapter, the Durable Object uses the **WebSocket Hibernation API** with `serializeAttachment()` so session metadata/config survives hibernation while tabs remain open (zero idle GB-s duration cost, zero webhook payload persistence; attachments are discarded when the last tab closes).
- **Private by default (Owner Token + opt-in observers)**: The first connected tab receives a session-scoped **Owner Token** (stored only in `sessionStorage`, never in the URL). If someone opens an already active endpoint ID, access is **locked** (no payloads or config are exposed) and prompts for the Owner Token or offers one click to generate a fresh endpoint. Owners can optionally enable **read-only observers** (with redacted credentials).
  - *Threat model note*: Because sessions are created ephemerally on first connect (*first-connector-owns-the-session*), never share an endpoint URL before opening it first — generated IDs carry ~82.7 bits of unbiased CSPRNG entropy (`36^16`), making guessing infeasible.
- **WebSocket Origin & Backpressure Protection**: Upgrade requests validate the `Origin` header against `Host` (mitigating CSWSH), config updates are rate-limited per socket, and slow WebSocket/HTTP stream consumers exceeding the `2 MB` output buffer are disconnected to prevent memory exhaustion.
- **Sandboxed webhook responses**: Every `/h/*` response enforces `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, and `X-Frame-Options: DENY`, and blocks `Set-Cookie`, `Location`, `Refresh`, `Content-Disposition`, CSP, CORS, and hop-by-hop headers to prevent same-origin phishing, open redirects, forced downloads, or cookie tossing.
- **UI security headers**: Strict CSP (`frame-ancestors 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (prevents endpoint hash leakage), and `Permissions-Policy`.
- **Streaming body & abuse limits**: Preview truncated at `512 KB`, hard `413 Payload Too Large` reject above `2 MB`, explicit `aborted` / `readError` handling (incomplete bodies are never relayed as empty webhooks), max `50` active listeners + separate cap of `5` locked sockets per endpoint, `60s` max stream timeout (with `15s` SSE keep-alive), `12 KB` config attachment cap on Cloudflare Workers, plus bounded $O(1)$ per-IP rate limiting across `/h/*`, `/ws/*`, and `/api/*` and per-IP/global endpoint caps on Node.js.
- **Constant-time auth**: Uses native `node:crypto.timingSafeEqual` (Node.js) and `crypto.subtle.timingSafeEqual` (Cloudflare Workers) for Bearer tokens, Basic Auth, and Owner Tokens; empty credentials are treated as unconfigured (never silently authorized).
- **XSS-safe UI**: All JSON, XML, headers, and query values are rendered as escaped React nodes (no `dangerouslySetInnerHTML`).

### Known Security & Privacy Limitations

To be transparent about trade-offs inherent to an ephemeral, account-free architecture:

1. **First-connector-owns-the-session**: Anyone who opens `/ws/:id` on an unused endpoint ID first becomes its owner and receives the `Owner Token`. Never share an endpoint URL before opening it in your browser first.
2. **No offline delivery / no replay buffer**: Because webhook payloads are never persisted, requests arriving while zero listeners are connected are discarded (callers receive `X-ZeroHook-Listeners: 0` and `X-ZeroHook-Warning`).
3. **Cloudflare Workers hibernation metadata**: On the optional Cloudflare Workers adapter, `ws.serializeAttachment()` keeps session config and the `Owner Token` serialized across WebSocket hibernation while at least one tab stays open. Webhook payloads are never attached or stored.
4. **Browser CORS on Localhost Replay**: Forwarding webhooks from the browser to `http://localhost:<port>` is subject to browser CORS rules; if your local service does not allow CORS, use **Copy cURL** instead.
5. **TLS termination for self-hosting**: The standalone Node.js server speaks plain HTTP/WS. In public self-hosted deployments, place it behind a TLS reverse proxy (Caddy, Nginx, Traefik, Cloudflare) and set `TRUST_PROXY=true`.
6. **Edge rate limiting on Cloudflare Workers**: The in-memory rate limiter and per-IP endpoint cap apply to the Node.js runtime. For public Cloudflare Workers deployments, configure Cloudflare WAF / Rate Limiting rules at the edge to protect against abusive traffic creating arbitrary Durable Objects.

## Load Testing & Benchmarks

Reproducible locally via `npm run bench` ([scripts/benchmark.ts](./scripts/benchmark.ts)) against the standalone Node.js server (`createZeroHookServer` with live WebSocket consumers).

Measured on **Node.js v24.22.0** (Intel Xeon E5-2650 v4 @ 2.20 GHz, single process):

| Scenario | Requests | Concurrency | Throughput | p50 | p95 | p99 | WS Delivery | Peak Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `1 KB JSON, 1 listener` | 1,000 | 25 | **906 req/s** | 24.86 ms | 46.04 ms | 80.44 ms | 1,000 / 1,000 (100%) | 37.9 MB |
| `1 KB JSON, 5 listeners (fan-out)` | 1,000 | 25 | **803 req/s** | 30.09 ms | 36.54 ms | 49.43 ms | 5,000 / 5,000 (100%) | 46.25 MB |
| `64 KB JSON, 1 listener` | 500 | 20 | **537 req/s** | 34.84 ms | 50.53 ms | 52.10 ms | 500 / 500 (100%) | 71.87 MB |

## License

[MIT](./LICENSE)
