# ZeroHook

[![CI](https://github.com/fksegundo/zerohook/actions/workflows/ci.yml/badge.svg)](https://github.com/fksegundo/zerohook/actions/workflows/ci.yml)
[![Publish Docker Image](https://github.com/fksegundo/zerohook/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/fksegundo/zerohook/actions/workflows/docker-publish.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE)

> **English** | [Português (BR)](./docs/README.pt-BR.md)

**ZeroHook** is an open-source, **zero-storage**, real-time webhook inspector.  
Inspect incoming HTTP requests live in your browser with **opt-in native notifications**, **custom HTTP responses**, **Basic / Bearer authentication**, and **one-click localhost replay** — without ever storing webhook payloads on disk or in a database.

Built to be **vendor-agnostic**: self-host it anywhere with **Docker** or **Node.js**, or deploy it to an **edge/serverless runtime** using the included adapter.

![ZeroHook Webhook Inspector](./docs/screenshots/inspector.png)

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

![ZeroHook Endpoint Configuration & Authentication](./docs/screenshots/config-auth.png)

## Architecture (Zero Vendor Lock-In)

ZeroHook separates the frontend SPA from a tiny, stateless-on-disk WebSocket relay protocol (`/h/:id/*` for HTTP ingestion, `/ws/:id` for live browser listeners):

```text
External Client ──(HTTP /h/:id/*)──▶ ZeroHook Relay (RAM only)
                                            │
                                    WebSocket (/ws/:id)
                                            ▼
                                    Browser Tab (React)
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
docker run --read-only -p 3000:3000 ghcr.io/fksegundo/zerohook:latest
```

Or build locally:

```bash
docker build -t zerohook .
docker run --read-only -p 3000:3000 zerohook
```

Open `http://localhost:3000`. The container runs as non-root (`USER node`) with a built-in `/healthz` healthcheck and supports `--read-only` (zero disk writes).

Environment variables (Node.js / Docker):
- `PORT` (default `3000`), `HOST` (default `0.0.0.0`)
- `TRUST_PROXY=true` (opt-in to trust `X-Forwarded-For` / `X-Forwarded-Proto` behind a reverse proxy)
- `MAX_ENDPOINTS` (default `5000`), `RATE_LIMIT_RPM` (default `120` requests/min per IP, `0` to disable)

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
  -H "Authorization: Bearer <OWNER_TOKEN>"

# Simulate a 500 error or latency during tests
curl -s -X PUT "http://localhost:3000/api/config/<endpoint-id>" \
  -H "Authorization: Bearer <OWNER_TOKEN>" \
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
- **Sandboxed webhook responses**: Every `/h/*` response enforces `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, and `X-Frame-Options: DENY`, and blocks `Set-Cookie`, CSP, CORS, and hop-by-hop headers to prevent same-origin phishing or cookie tossing.
- **UI security headers**: Strict CSP (`frame-ancestors 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (prevents endpoint hash leakage), and `Permissions-Policy`.
- **Streaming body & abuse limits**: Preview truncated at `512 KB`, hard `413 Payload Too Large` reject above `2 MB`, explicit `aborted` / `readError` handling (incomplete bodies are never relayed as empty webhooks), max `50` concurrent listeners per endpoint, plus bounded $O(1)$ per-IP rate limiting and global endpoint cap on Node.js.
- **Constant-time auth**: Uses native `node:crypto.timingSafeEqual` (Node.js) and `crypto.subtle.timingSafeEqual` (Cloudflare Workers) for Bearer tokens, Basic Auth, and Owner Tokens; empty credentials are treated as unconfigured (never silently authorized).
- **XSS-safe UI**: All JSON, XML, headers, and query values are rendered as escaped React nodes (no `dangerouslySetInnerHTML`).

## License

[MIT](./LICENSE)
