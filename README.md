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
  - One-click **Copy as cURL** and **Export JSON** (from browser memory).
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
| **Node.js / Docker** | `server/index.mjs` + `Dockerfile` | VPS, Kubernetes, Fly.io, Railway, Render, local network, zero lock-in |
| **Serverless / Edge** | `worker/index.ts` + `wrangler.jsonc` | Optional zero-ops edge deployment (e.g. Cloudflare Workers + Durable Objects) |

## Quick Start

### Option 1: Docker (Pre-built Image or Local Build)

Pull the multi-arch (`linux/amd64`, `linux/arm64`) image directly from GitHub Container Registry:

```bash
docker run -p 3000:3000 ghcr.io/fksegundo/zerohook:latest
```

Or build locally:

```bash
docker build -t zerohook .
docker run -p 3000:3000 zerohook
```

Open `http://localhost:3000`. You can customize `PORT` and `HOST` via environment variables.

> **Maintainers / Forks**: GitHub Actions automatically publishes multi-arch images to **GHCR** on every push to `main` and `v*.*.*` tag. To also publish to **Docker Hub**, add `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` in your repository Secrets.

### Option 2: Node.js (Standalone)

Requires Node.js 18+.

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

## Security & Privacy Design

- **Zero persistence**: Payloads, headers, and auth credentials never touch a database, object store, or log file.
- **Streaming body cap**: Incoming request bodies are read via streaming with a hard `512 KB` memory cap to prevent OOM abuse.
- **Connection limits**: Capped at `50` concurrent WebSocket listeners per endpoint ID.
- **Constant-time auth**: Bearer tokens and Basic Auth credentials are verified using timing-safe comparisons.
- **XSS-safe UI**: All JSON, XML, headers, and query values are rendered as escaped React nodes (no `dangerouslySetInnerHTML`).

## License

[MIT](./LICENSE)
