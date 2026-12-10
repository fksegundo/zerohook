# ZeroHook

Inspetor de webhooks **open-source**, **em tempo real** e **100% zero-storage**, construído com **Cloudflare Workers + Durable Objects + React + Tailwind CSS**.

Diferente de serviços tradicionais, o ZeroHook **nunca armazena dados de webhooks** em banco de dados, KV, R2, disco ou logs. O Durable Object atua apenas como um relay efêmero em memória via WebSocket: assim que todas as abas fecham, tudo desaparece da RAM.

## Funcionalidades

- **100% Pass-Through (Zero Storage)**: nenhum payload, header ou credencial é persistido no servidor. O histórico vive apenas na memória da aba aberta no navegador.
- **Notificações no navegador (Opt-in)**: ative notificações nativas (`Notification API`) com um clique — clicar na notificação foca a aba e abre o webhook correspondente.
- **Som discreto opcional**: alerta suave gerado via Web Audio API (sem arquivos externos).
- **Resposta HTTP customizável**: configure status code, `Content-Type`, headers customizados, body e delay artificial (0–5000 ms).
- **Autenticação configurável**: proteja o endpoint com **Bearer Token estático** ou **Basic Auth** (comparação em tempo constante). Requisições rejeitadas retornam `401 Unauthorized` e aparecem marcadas no painel para debug.
- **Inspeção rica**: syntax highlight para JSON, XML/HTML e formulários (`application/x-www-form-urlencoded`), visualização de headers, query params e resposta enviada.
- **Filtros em tempo real**: filtre por método HTTP (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) e busca textual no path, headers, query e body.
- **Copiar como cURL & Replay para `localhost`**: reenvie qualquer requisição direto do navegador para sua máquina local (ou ative o **Auto-Forward**).

## Arquitetura

```
Cliente externo ──(HTTP /h/:id/*)──▶ Cloudflare Worker ──▶ Durable Object (RAM)
                                                                  │
                                                         WebSocket (/ws/:id)
                                                                  ▼
                                                          Navegador (React)
```

- `worker/index.ts` — Roteamento `/h/:id/*` (webhooks) e `/ws/:id` (WebSocket).
- `worker/WebhookHub.ts` — Durable Object zero-storage que faz relay em tempo real, valida auth e aplica respostas customizadas mantidas apenas em RAM.
- `src/` — SPA em React + TypeScript + Tailwind CSS v4 servida via Cloudflare Workers Static Assets.

## Rodando localmente

Pré-requisitos: Node.js 20+.

```bash
npm install
npm run dev
```

O Vite + `@cloudflare/vite-plugin` sobe o frontend com HMR e o Worker + Durable Objects localmente em uma única porta (geralmente `http://localhost:5173`).

## Deploy na Cloudflare Workers

Compatível com o **plano gratuito** da Cloudflare (usa Durable Objects com `new_sqlite_classes`, sem gravar nada em disco).

```bash
npx wrangler login
npm run deploy
```

## Licença

[MIT](./LICENSE)
