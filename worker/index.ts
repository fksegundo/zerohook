import {
  ENDPOINT_ID_REGEX,
  WEBHOOK_CORS_HEADERS,
  WEBHOOK_SANDBOX_HEADERS,
} from "../shared/core";
import { WebhookHub, type Env } from "./WebhookHub";

export { WebhookHub };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // WebSocket listener endpoint: /ws/:id
    if (url.pathname.startsWith("/ws/")) {
      const id = url.pathname.slice(4).split("/")[0];
      if (!id || !ENDPOINT_ID_REGEX.test(id)) {
        return new Response("Invalid endpoint ID", { status: 400 });
      }
      const stub = env.WEBHOOK_HUB.get(env.WEBHOOK_HUB.idFromName(id));
      return stub.fetch(request);
    }

    // AI Agent / CLI streaming & config API: /api/stream/:id and /api/config/:id
    if (
      url.pathname.startsWith("/api/stream/") ||
      url.pathname.startsWith("/api/config/")
    ) {
      const id = url.pathname.slice(12).split("/")[0];
      if (!id || !ENDPOINT_ID_REGEX.test(id)) {
        return Response.json(
          { error: "Invalid endpoint ID" },
          { status: 400 }
        );
      }
      const stub = env.WEBHOOK_HUB.get(env.WEBHOOK_HUB.idFromName(id));
      return stub.fetch(request);
    }

    // Webhook ingestion endpoint: /h/:id or /h/:id/*
    if (url.pathname.startsWith("/h/")) {
      const id = url.pathname.slice(3).split("/")[0];
      if (!id || !ENDPOINT_ID_REGEX.test(id)) {
        // Parity with the Node.js server: sandbox/CORS headers even on 400
        return Response.json(
          { error: "Invalid webhook endpoint ID" },
          {
            status: 400,
            headers: { ...WEBHOOK_CORS_HEADERS, ...WEBHOOK_SANDBOX_HEADERS },
          }
        );
      }
      const stub = env.WEBHOOK_HUB.get(env.WEBHOOK_HUB.idFromName(id));
      return stub.fetch(request);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
