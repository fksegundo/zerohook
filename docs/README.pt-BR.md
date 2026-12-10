# ZeroHook

[![CI](https://github.com/fksegundo/zerohook/actions/workflows/ci.yml/badge.svg)](https://github.com/fksegundo/zerohook/actions/workflows/ci.yml)
[![Publish Docker Image](https://github.com/fksegundo/zerohook/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/fksegundo/zerohook/actions/workflows/docker-publish.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](../LICENSE)

> [English](../README.md) | **Português (BR)**

O **ZeroHook** é um inspetor de webhooks **open-source**, **em tempo real** e **100% zero-storage**.  
Inspecione requisições HTTP ao vivo no navegador com **notificações nativas opt-in**, **respostas HTTP customizáveis**, **autenticação Basic / Bearer** e **encaminhamento (replay) para `localhost`** — sem nunca armazenar payloads em disco ou banco de dados.

Projetado **sem vendor lock-in**: hospede onde preferir com **Docker** ou **Node.js**, ou publique em um runtime **serverless/edge** usando o adaptador opcional incluído.

![Inspetor de Webhooks ZeroHook](./screenshots/inspector.png)

## Por que o ZeroHook?

- **100% Pass-Through (Zero Storage)**: sem banco de dados, sem escrita em disco e sem logs de payloads. As requisições são repassadas estritamente em RAM via WebSocket para as abas abertas. Quando todas as abas fecham, a sessão desaparece por completo.
- **Notificações no navegador (Opt-in) & Som**: ative notificações nativas (`Notification API`) com um clique — clicar na notificação foca a aba e abre o webhook recebido. Som discreto opcional via Web Audio API (sem arquivos externos).
- **Autenticação configurável**: proteja qualquer endpoint com **Bearer Token estático** ou **Basic Auth** (comparação em tempo constante). Requisições rejeitadas retornam `401 Unauthorized` e aparecem marcadas no painel para debug.
- **Resposta HTTP customizável**: configure status code, `Content-Type`, headers customizados, body e delay artificial (`0–5000 ms`).
- **Inspeção rica**:
  - Syntax highlight para JSON, XML/HTML e formulários (`application/x-www-form-urlencoded`).
  - Filtros em tempo real por método HTTP (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) e busca textual em path, headers, query params e body.
  - Botão **Copiar cURL** e **Exportar JSON** (direto da memória do navegador).
- **Encaminhamento (Replay) & Auto-Forward para `localhost`**: reenvie qualquer webhook capturado direto do navegador para `http://localhost:<porta>` (ou qualquer URL de destino), manualmente ou automaticamente.
- **Internacionalização (EN / PT-BR)**: detecta automaticamente o idioma do navegador (inglês por padrão) com seletor `EN / PT` no cabeçalho.

![Configurações e Autenticação do ZeroHook](./screenshots/config-auth.png)

## Arquitetura (Sem Vendor Lock-In)

O ZeroHook separa o frontend SPA de um protocolo simples de relay em memória (`/h/:id/*` para receber webhooks HTTP e `/ws/:id` para listeners WebSocket):

```text
Cliente externo ──(HTTP /h/:id/*)──▶ Relay ZeroHook (apenas RAM)
                                            │
                                    WebSocket (/ws/:id)
                                            ▼
                                     Navegador (React)
```

Dois adaptadores prontos estão incluídos — escolha o que fizer mais sentido para sua infraestrutura:

| Runtime | Entrada | Ideal para |
| --- | --- | --- |
| **Node.js / Docker** | `server/index.mjs` + `Dockerfile` | VPS, Kubernetes, Fly.io, Railway, Render, rede local, zero lock-in |
| **Serverless / Edge** | `worker/index.ts` + `wrangler.jsonc` | Deploy edge opcional sem servidor para gerenciar (ex: Cloudflare Workers + Durable Objects) |

## Como usar

### Opção 1: Docker (Imagem pronta ou build local)

Execute direto da imagem multi-arch (`linux/amd64`, `linux/arm64`) publicada no GitHub Container Registry:

```bash
docker run -p 3000:3000 ghcr.io/fksegundo/zerohook:latest
```

Ou faça o build localmente:

```bash
docker build -t zerohook .
docker run -p 3000:3000 zerohook
```

Acesse `http://localhost:3000`. As variáveis `PORT` e `HOST` são configuráveis.

> **Mantenedores / Forks**: o GitHub Actions publica automaticamente imagens multi-arch no **GHCR** a cada push na `main` e tag `v*.*.*`. Para publicar também no **Docker Hub**, basta configurar os secrets `DOCKERHUB_USERNAME` e `DOCKERHUB_TOKEN` no repositório.

### Opção 2: Node.js (Standalone)

Requer Node.js 18+.

```bash
npm install
npm run build
npm start
```

Acesse `http://localhost:3000`.

### Opção 3: Desenvolvimento local (Hot Reload)

```bash
npm install
npm run dev
```

### Opção 4: Deploy Serverless / Edge (Opcional)

Um adaptador opcional para Cloudflare Workers + Durable Objects está disponível em `worker/` (compatível com o plano gratuito, sem gravar nada em disco):

```bash
npx wrangler login
npm run deploy:cloudflare
```

## Segurança e Privacidade

- **Zero persistência**: payloads, headers e credenciais nunca tocam banco de dados, disco ou logs.
- **Limite em streaming**: o body das requisições é lido em streaming com teto rígido de `512 KB` para evitar abuso de memória (OOM).
- **Limite de conexões**: máximo de `50` listeners WebSocket simultâneos por endpoint ID.
- **Auth em tempo constante**: Bearer tokens e Basic Auth validados com comparação `timing-safe`.
- **UI protegida contra XSS**: JSON, XML, headers e query params são renderizados como nós React escapados (sem `dangerouslySetInnerHTML`).

## Licença

[MIT](../LICENSE)
