import type { AddressInfo } from "node:net";
import os from "node:os";
import { createZeroHookServer } from "../server/index.ts";
import type { ServerToClientMessage } from "../shared/types.ts";

interface ScenarioResult {
  name: string;
  totalRequests: number;
  concurrency: number;
  listeners: number;
  durationMs: number;
  reqPerSec: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  wsDelivered: number;
  wsExpected: number;
  heapBeforeMb: number;
  heapPeakMb: number;
  heapAfterCleanupMb: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1
  );
  return Number(sorted[idx].toFixed(2));
}

function connectWs(url: string): Promise<{
  ws: WebSocket;
  ownerSecret?: string;
  countRef: { webhooks: number };
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const countRef = { webhooks: 0 };
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as ServerToClientMessage;
      if (msg.type === "connected") {
        resolve({ ws, ownerSecret: msg.ownerSecret, countRef });
      } else if (msg.type === "webhook") {
        countRef.webhooks += 1;
      }
    });
    ws.addEventListener("error", reject);
  });
}

async function runScenario(
  baseUrl: string,
  wsBaseUrl: string,
  opts: {
    name: string;
    totalRequests: number;
    concurrency: number;
    listeners: number;
    payloadBytes: number;
  }
): Promise<ScenarioResult> {
  const endpoint = `bench_${Math.random().toString(36).slice(2, 10)}`;
  const payload = JSON.stringify({
    event: "invoice.paid",
    pad: "x".repeat(Math.max(0, opts.payloadBytes - 36)),
  });

  const heapBeforeMb = Number(
    (process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2)
  );

  // Connect owner + optional observers
  const owner = await connectWs(`${wsBaseUrl}/ws/${endpoint}`);
  const clients = [owner];

  if (opts.listeners > 1) {
    owner.ws.send(
      JSON.stringify({
        type: "config",
        ownerSecret: owner.ownerSecret,
        config: {
          auth: { type: "none", username: "", password: "", token: "" },
          response: {
            statusCode: 200,
            contentType: "application/json",
            body: '{"ok":true}',
            headers: [],
            delayMs: 0,
          },
          allowObservers: true,
        },
      })
    );
    await new Promise((r) => setTimeout(r, 50));

    for (let i = 1; i < opts.listeners; i++) {
      clients.push(await connectWs(`${wsBaseUrl}/ws/${endpoint}`));
    }
  }

  const latencies: number[] = [];
  let sent = 0;
  let heapPeakMb = heapBeforeMb;
  const started = performance.now();

  const worker = async () => {
    while (true) {
      const idx = sent++;
      if (idx >= opts.totalRequests) break;
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/h/${endpoint}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
      });
      await res.text();
      latencies.push(performance.now() - t0);
      if (idx % 100 === 0) {
        const curMb = process.memoryUsage().heapUsed / (1024 * 1024);
        if (curMb > heapPeakMb) heapPeakMb = curMb;
      }
    }
  };

  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));
  const durationMs = performance.now() - started;

  // Give WebSocket frames a brief moment to flush
  await new Promise((r) => setTimeout(r, 150));

  const wsDelivered = clients.reduce((sum, c) => sum + c.countRef.webhooks, 0);
  const wsExpected = opts.totalRequests * opts.listeners;

  for (const c of clients) c.ws.close();
  await new Promise((r) => setTimeout(r, 100));

  const heapAfterCleanupMb = Number(
    (process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2)
  );

  latencies.sort((a, b) => a - b);

  return {
    name: opts.name,
    totalRequests: opts.totalRequests,
    concurrency: opts.concurrency,
    listeners: opts.listeners,
    durationMs: Number(durationMs.toFixed(1)),
    reqPerSec: Math.round((opts.totalRequests / durationMs) * 1000),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    wsDelivered,
    wsExpected,
    heapBeforeMb,
    heapPeakMb: Number(heapPeakMb.toFixed(2)),
    heapAfterCleanupMb,
  };
}

async function main() {
  const server = createZeroHookServer({
    rateLimitRpm: 0,
    maxEndpoints: 5000,
  });

  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

  console.log(
    `ZeroHook Load Benchmark — Node ${process.version} | ${os.cpus()[0]?.model ?? "CPU"} (${os.cpus().length} cores)\n`
  );

  try {
    const results: ScenarioResult[] = [];

    results.push(
      await runScenario(baseUrl, wsBaseUrl, {
        name: "1 KB JSON, 1 listener",
        totalRequests: 1000,
        concurrency: 25,
        listeners: 1,
        payloadBytes: 1024,
      })
    );

    results.push(
      await runScenario(baseUrl, wsBaseUrl, {
        name: "1 KB JSON, 5 listeners (fan-out)",
        totalRequests: 1000,
        concurrency: 25,
        listeners: 5,
        payloadBytes: 1024,
      })
    );

    results.push(
      await runScenario(baseUrl, wsBaseUrl, {
        name: "64 KB JSON, 1 listener",
        totalRequests: 500,
        concurrency: 20,
        listeners: 1,
        payloadBytes: 64 * 1024,
      })
    );

    console.table(
      results.map((r) => ({
        Scenario: r.name,
        Reqs: r.totalRequests,
        "Req/s": r.reqPerSec,
        "p50 (ms)": r.p50Ms,
        "p95 (ms)": r.p95Ms,
        "p99 (ms)": r.p99Ms,
        "WS Delivered": `${r.wsDelivered}/${r.wsExpected}`,
        "Heap Peak (MB)": r.heapPeakMb,
      }))
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

void main();
