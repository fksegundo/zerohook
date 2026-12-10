# ZeroHook

[![CI](https://github.com/fksegundo/zerohook/actions/workflows/ci.yml/badge.svg)](https://github.com/fksegundo/zerohook/actions/workflows/ci.yml)
[![Publish Docker Image](https://github.com/fksegundo/zerohook/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/fksegundo/zerohook/actions/workflows/docker-publish.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](../LICENSE)

> [English](../README.md) | **Português (BR)**

O **ZeroHook** é um inspetor de webhooks **open-source**, **em tempo real** e **100% zero-storage**.  
Inspecione requisições HTTP ao vivo no navegador com **notificações nativas opt-in**, **respostas HTTP customizáveis**, **autenticação Basic / Bearer** e **encaminhamento (replay) para `localhost`** — sem nunca armazenar payloads em disco ou banco de dados.

Projetado **sem vendor lock-in**: hospede onde preferir com **Docker** ou **Node.js**, ou publique em um runtime **serverless/edge** usando o adaptador opcional incluído.

![Demonstração ao vivo do ZeroHook](./screenshots/demo.gif)

<details>
<summary>Capturas de tela em resolução completa</summary>

![Inspetor de Webhooks ZeroHook](./screenshots/inspector.png)
![Configurações e Autenticação do ZeroHook](./screenshots/config-auth.png)

</details>

## Por que o ZeroHook?

- **100% Pass-Through (Zero Storage)**: sem banco de dados, sem escrita em disco e sem logs de payloads. As requisições são repassadas estritamente em RAM via WebSocket para as abas abertas. Quando todas as abas fecham, a sessão desaparece por completo.
- **Notificações no navegador (Opt-in) & Som**: ative notificações nativas (`Notification API`) com um clique — clicar na notificação foca a aba e abre o webhook recebido. Som discreto opcional via Web Audio API (sem arquivos externos).
- **Autenticação configurável**: proteja qualquer endpoint com **Bearer Token estático** ou **Basic Auth** (comparação em tempo constante). Requisições rejeitadas retornam `401 Unauthorized` e aparecem marcadas no painel para debug.
- **Resposta HTTP customizável**: configure status code, `Content-Type`, headers customizados, body e delay artificial (`0–5000 ms`).
- **Inspeção rica**:
  - Syntax highlight para JSON, XML/HTML e formulários (`application/x-www-form-urlencoded`).
  - Filtros em tempo real por método HTTP (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) e busca textual em path, headers, query params e body.
  - Botão **Copiar cURL** e **Exportar em JSON, JSONL ou CSV** (direto da memória do navegador, com proteção contra formula injection em CSV).
- **API de Streaming para Agentes de IA & CLI**: permita que agentes de IA (Claude Code, Cursor, Codex, Antigravity) ou testes automatizados aguardem webhooks ao vivo via `GET /api/stream/:id?limit=1&timeout=30&format=jsonl` (ou SSE) e simulem respostas via `PUT /api/config/:id` usando o **Owner Token** — mantendo 100% zero-storage.
- **Encaminhamento (Replay) & Auto-Forward para `localhost`**: reenvie qualquer webhook capturado direto do navegador para `http://localhost:<porta>` (ou qualquer URL de destino), manualmente ou automaticamente.
- **Internacionalização (EN / PT-BR)**: detecta automaticamente o idioma do navegador (inglês por padrão) com seletor `EN / PT` no cabeçalho.

## Arquitetura (Sem Vendor Lock-In)

O ZeroHook separa o frontend SPA de um protocolo simples de relay em memória (`/h/:id/*` para receber webhooks HTTP, `/ws/:id` para listeners WebSocket e `/api/stream/:id` para agentes de IA/CLI):

```text
Cliente externo ──(HTTP /h/:id/*)──▶ Relay ZeroHook (apenas RAM)
                                            │
                       WebSocket (/ws/:id) / SSE (/api/stream/:id)
                                            ▼
                                 Navegador / Agente de IA
```

### Ciclo de Vida das Sessões & Owner Token

```mermaid
sequenceDiagram
    participant T1 as Aba 1 (Criadora)
    participant S as Relay ZeroHook (RAM)
    participant T2 as Aba 2 (Outro Cliente)
    participant W as Remetente do Webhook

    T1->>S: WS connect /ws/:id (primeira conexão)
    S-->>T1: connected { isOwner: true, ownerSecret, config }
    Note over T1: Salva ownerSecret em sessionStorage (nunca na URL)

    T2->>S: WS connect /ws/:id (endpoint já ativo)
    S-->>T2: connected { isOwner: false, locked: true } (sem config, sem webhooks)

    W->>S: POST /h/:id (payload do webhook)
    S-->>T1: evento webhook (entregue em tempo real)
    Note over T2: Bloqueada — não recebe nada enquanto travada

    alt Aba 2 informa o Owner Token
        T2->>S: { type: "claim_owner", ownerSecret }
        S-->>T2: owner_granted { config }
    else Dono ativa Observadores (opt-in)
        T1->>S: { type: "config", allowObservers: true }
        S-->>T2: config_updated (credenciais mascaradas, somente leitura)
    end

    T1-xS: Desconecta
    T2-xS: Último listener desconecta
    Note over S: Sessão, Owner Token e config removidos da RAM
```

Dois adaptadores prontos estão incluídos — escolha o que fizer mais sentido para sua infraestrutura:

| Runtime | Entrada | Ideal para |
| --- | --- | --- |
| **Node.js / Docker** | `server/index.ts` + `Dockerfile` | VPS, Kubernetes, Fly.io, Railway, Render, rede local, zero lock-in |
| **Serverless / Edge** | `worker/index.ts` + `wrangler.jsonc` | Deploy edge opcional sem servidor para gerenciar (ex: Cloudflare Workers + Durable Objects) |

## Como usar

### Opção 1: Docker (Imagem pronta ou build local)

Execute direto da imagem multi-arch (`linux/amd64`, `linux/arm64`) publicada no GitHub Container Registry:

```bash
docker run --read-only -p 3000:3000 ghcr.io/fksegundo/zerohook:latest
```

Ou faça o build localmente:

```bash
docker build -t zerohook .
docker run --read-only -p 3000:3000 zerohook
```

Acesse `http://localhost:3000`. O container roda sem privilégios de root (`USER node`), possui `HEALTHCHECK` em `/healthz` e funciona com `--read-only` (zero escrita em disco).

Variáveis de ambiente (Node.js / Docker):
- `PORT` (padrão `3000`), `HOST` (padrão `0.0.0.0`)
- `TRUST_PROXY=true` / `TRUSTED_PROXY_HOPS` (padrão `1` quando `TRUST_PROXY=true`; lê o N-ésimo IP a partir da direita no `X-Forwarded-For` para impedir spoofing)
- `MAX_ENDPOINTS` (padrão `5000`), `MAX_ENDPOINTS_PER_IP` (padrão `20`, IPv6 normalizado para `/64`)
- Rate limits separados por rota: `RATE_LIMIT_WEBHOOK_RPM` (padrão `300` em `/h/*`), `RATE_LIMIT_SESSION_RPM` (padrão `60` em `/ws/*` e `/api/stream/*`), `RATE_LIMIT_CONTROL_RPM` (padrão `30` em `/api/config/*`), ou `RATE_LIMIT_RPM` para sobrescrever todos (`0` para desativar)

> **Mantenedores / Forks**: o GitHub Actions publica automaticamente imagens multi-arch no **GHCR** a cada push na `main` e tag `v*.*.*`. Para publicar também no **Docker Hub**, basta configurar os secrets `DOCKERHUB_USERNAME` e `DOCKERHUB_TOKEN` no repositório.

### Opção 2: Node.js (Standalone)

Requer Node.js 24+ (execução nativa de TypeScript).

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

### Integração com Agentes de IA & CLI (API de Streaming Zero-Storage)

![Integração AI Agent & CLI do ZeroHook](./screenshots/ai-agent.png)

Qualquer agente de IA ou script de teste pode escutar e validar webhooks em tempo real sem gravar nada no servidor:

```bash
# Aguarda 1 webhook (até 30s) em JSONL e encerra automaticamente
curl -sN "http://localhost:3000/api/stream/<endpoint-id>?limit=1&timeout=30&format=jsonl" \
  -H "X-ZeroHook-Owner: <OWNER_TOKEN>"

# Simula erro 500 ou latência durante o teste
curl -s -X PUT "http://localhost:3000/api/config/<endpoint-id>" \
  -H "X-ZeroHook-Owner: <OWNER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"response":{"statusCode":500,"contentType":"application/json","body":"{\"error\":\"simulated\"}"}}'
```

> Se nenhuma aba estiver aberta em `<endpoint-id>`, chamar `GET /api/stream/<endpoint-id>` inicia uma sessão efêmera para o agente e devolve um `ownerSecret` no evento inicial `ready`. Na UI, abra **Configurar → AI Agent / CLI** para copiar o comando e o prompt prontos.

## Segurança e Privacidade

- **Zero persistência de payloads de webhooks**: payloads, headers e query params recebidos **nunca** são gravados em banco de dados, disco ou logs.
  - Em **Node.js / Docker**, tudo (sessões, config e relay) vive estritamente na RAM do processo e desaparece quando o último listener desconecta.
  - No adaptador opcional da **Cloudflare Workers**, o Durable Object usa a **WebSocket Hibernation API** com `serializeAttachment()` para que metadados/config da sessão sobrevivam à hibernação enquanto houver abas abertas (zero custo de duração GB-s ocioso e zero persistência de payloads; os attachments somem ao fechar a última aba).
- **Privado por padrão (Owner Token + observadores opt-in)**: a primeira aba conectada recebe um **Owner Token** de sessão (guardado apenas em `sessionStorage`, nunca na URL). Se outra pessoa abrir um endpoint já ativo, o acesso fica **bloqueado** (nenhum payload ou config é exposto) e a tela solicita o Owner Token ou oferece 1 clique para gerar um novo endpoint. O dono pode ativar opcionalmente **observadores somente leitura** (com credenciais mascaradas).
  - *Nota de modelo de ameaça*: como sessões são criadas de forma efêmera na primeira conexão (*first-connector-owns-the-session*), não compartilhe uma URL antes de abri-la primeiro — os IDs gerados têm ~82,7 bits de entropia sem viés via CSPRNG (`36^16`), tornando adivinhação inviável.
- **Proteção de `Origin` e Backpressure**: upgrades WebSocket validam `Origin` contra `Host` (mitigação de CSWSH), updates de config têm rate limit por socket, e consumidores lentos de WebSocket/stream HTTP que ultrapassarem `2 MB` de buffer de saída são desconectados.
- **Respostas de webhook isoladas (sandbox)**: toda resposta em `/h/*` força `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff` e `X-Frame-Options: DENY`, além de bloquear `Set-Cookie`, `Location`, `Refresh`, `Content-Disposition`, CSP, CORS e headers hop-by-hop contra phishing na mesma origem, open redirect e downloads forçados.
- **Headers de segurança na UI**: CSP restritivo (`frame-ancestors 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (impede vazamento do ID no hash) e `Permissions-Policy`.
- **Limites contra abuso**: preview truncado em `512 KB`, rejeição rígida `413 Payload Too Large` acima de `2 MB`, tratamento explícito de `aborted` / `readError` (corpos incompletos nunca viram webhooks vazios), máximo de `50` listeners ativos + limite separado de `5` sockets bloqueados por endpoint, timeout máximo de `60s` no stream (com keep-alive SSE a cada `15s`), teto de `12 KB` de config no adaptador Cloudflare Workers, além de rate limit $O(1)$ por IP em `/h/*`, `/ws/*` e `/api/*` e teto de endpoints por IP/global no Node.js.
- **Auth em tempo constante nativo**: usa `node:crypto.timingSafeEqual` (Node.js) e `crypto.subtle.timingSafeEqual` (Cloudflare Workers) para Bearer tokens, Basic Auth e Owner Tokens; credenciais vazias são tratadas como sem autenticação.
- **UI protegida contra XSS**: JSON, XML, headers e query params são renderizados como nós React escapados (sem `dangerouslySetInnerHTML`).

### Limitações Conhecidas de Segurança e Privacidade

Para total transparência sobre os trade-offs de uma arquitetura efêmera e sem contas:

1. **First-connector-owns-the-session**: quem abrir `/ws/:id` primeiro em um ID ainda inexistente se torna dono e recebe o `Owner Token`. Nunca compartilhe a URL de um endpoint antes de abri-lo no seu navegador.
2. **Sem entrega offline / sem buffer**: como payloads de webhooks nunca são persistidos, requisições que chegam com zero listeners conectados são descartadas (o remetente recebe `X-ZeroHook-Listeners: 0` e `X-ZeroHook-Warning`).
3. **Metadados na hibernação da Cloudflare Workers**: no adaptador opcional da Cloudflare Workers, `ws.serializeAttachment()` mantém a config da sessão e o `Owner Token` serializados durante a hibernação enquanto houver pelo menos uma aba aberta. Payloads de webhooks nunca são anexados ou persistidos.
4. **CORS do navegador no Replay para `localhost`**: o encaminhamento a partir do navegador está sujeito a CORS; se o seu serviço local não liberar CORS, use **Copiar cURL**.
5. **Terminação TLS em self-hosting**: o servidor Node.js standalone fala HTTP/WS puro. Em produção pública, coloque-o atrás de um proxy reverso com TLS (Caddy, Nginx, Traefik, Cloudflare) e configure `TRUST_PROXY=true`.
6. **Rate limiting na borda em Cloudflare Workers**: o rate limiter em memória e o teto de endpoints por IP valem para o servidor Node.js. Em deploys públicos na Cloudflare Workers, configure regras de WAF / Rate Limiting na borda para evitar criação abusiva de Durable Objects.

## Testes de Carga & Benchmarks

Reproduzível localmente via `npm run bench` ([scripts/benchmark.ts](../scripts/benchmark.ts)) contra o servidor Node.js standalone (`createZeroHookServer` com clientes WebSocket reais).

Medido em **Node.js v24.22.0** (Intel Xeon E5-2650 v4 @ 2.20 GHz, processo único):

| Cenário | Requisições | Concorrência | Vazão | p50 | p95 | p99 | Entrega WS | Pico Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `1 KB JSON, 1 listener` | 1.000 | 25 | **906 req/s** | 24,86 ms | 46,04 ms | 80,44 ms | 1.000 / 1.000 (100%) | 37,9 MB |
| `1 KB JSON, 5 listeners (fan-out)` | 1.000 | 25 | **803 req/s** | 30,09 ms | 36,54 ms | 49,43 ms | 5.000 / 5.000 (100%) | 46,25 MB |
| `64 KB JSON, 1 listener` | 500 | 20 | **537 req/s** | 34,84 ms | 50,53 ms | 52,10 ms | 500 / 500 (100%) | 71,87 MB |

## Licença

[MIT](../LICENSE)
