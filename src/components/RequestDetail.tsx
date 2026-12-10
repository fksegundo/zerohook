import { useEffect, useState } from "react";
import {
  Check,
  Code2,
  Copy,
  Globe,
  Loader2,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { WebhookEvent } from "../../shared/types";
import {
  buildCurlCommand,
  formatBytes,
  formatTime,
  methodBadgeClasses,
  replayWebhook,
  type ReplayResult,
} from "../utils/format";
import { SyntaxHighlight } from "./SyntaxHighlight";

interface RequestDetailProps {
  event: WebhookEvent;
  defaultForwardUrl: string;
}

export function RequestDetail({
  event,
  defaultForwardUrl,
}: RequestDetailProps) {
  const [activeTab, setActiveTab] = useState<
    "body" | "headers" | "query" | "response"
  >("body");
  const [bodyMode, setBodyMode] = useState<"formatted" | "raw">("formatted");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [showReplay, setShowReplay] = useState(false);
  const [replayUrl, setReplayUrl] = useState(defaultForwardUrl);
  const [replaying, setReplaying] = useState(false);
  const [replayResult, setReplayResult] = useState<ReplayResult | null>(null);

  useEffect(() => {
    setReplayResult(null);
  }, [event.id]);

  useEffect(() => {
    setReplayUrl(defaultForwardUrl);
  }, [defaultForwardUrl]);

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // Clipboard blocked
    }
  };

  const handleReplay = async () => {
    if (!replayUrl.trim()) return;
    setReplaying(true);
    setReplayResult(null);
    const res = await replayWebhook(event, replayUrl.trim());
    setReplayResult(res);
    setReplaying(false);
  };

  const headerEntries = Object.entries(event.headers);
  const queryEntries = Object.entries(event.query);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top summary bar */}
      <div className="border-b border-zinc-800/80 bg-zinc-900/40 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={`rounded-md border px-2 py-0.5 font-mono text-xs font-bold ${methodBadgeClasses(
                event.method
              )}`}
            >
              {event.method}
            </span>
            <span className="truncate font-mono text-sm text-zinc-100">
              {event.path}
            </span>
            {event.authStatus === "authorized" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                Auth OK
              </span>
            )}
            {event.authStatus === "unauthorized" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300">
                <ShieldAlert className="h-3 w-3" />
                401 Unauthorized
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => copyText(buildCurlCommand(event), "curl")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
            >
              {copiedKey === "curl" ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Terminal className="h-3.5 w-3.5 text-zinc-400" />
              )}
              {copiedKey === "curl" ? "cURL copiado!" : "Copiar cURL"}
            </button>

            <button
              type="button"
              onClick={() => setShowReplay((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                showReplay
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                  : "border-zinc-700/80 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
              }`}
            >
              <Send className="h-3.5 w-3.5" />
              Encaminhar (Replay)
            </button>
          </div>
        </div>

        {/* Metadata row */}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400">
          <span className="font-mono">{formatTime(event.timestamp)}</span>
          <span className="inline-flex items-center gap-1 font-mono">
            <Globe className="h-3 w-3 text-zinc-500" />
            {event.clientIp}
            {event.country ? ` (${event.country})` : ""}
          </span>
          <span className="font-mono">{formatBytes(event.bodySize)}</span>
          <span className="font-mono text-zinc-500">
            Status retornado:{" "}
            <strong
              className={
                event.responseSent.statusCode >= 400
                  ? "text-rose-400"
                  : "text-emerald-400"
              }
            >
              {event.responseSent.statusCode}
            </strong>
          </span>
          {event.contentType && (
            <span className="truncate font-mono text-zinc-500">
              {event.contentType}
            </span>
          )}
        </div>

        {/* Inline Replay Panel */}
        {showReplay && (
          <div className="mt-3 rounded-lg border border-zinc-800 bg-zinc-950/80 p-3">
            <label className="mb-1.5 block text-[11px] text-zinc-400">
              Encaminhar este webhook para outra URL (ex: seu servidor local):
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                type="url"
                value={replayUrl}
                onChange={(e) => setReplayUrl(e.target.value)}
                placeholder="http://localhost:3000/webhook"
                className="flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={replaying || !replayUrl.trim()}
                onClick={handleReplay}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {replaying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Encaminhar
              </button>
            </div>

            {replayResult && (
              <div
                className={`mt-2.5 rounded-md border p-2.5 text-xs ${
                  replayResult.ok
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                    : "border-rose-500/30 bg-rose-500/10 text-rose-200"
                }`}
              >
                {replayResult.status !== undefined ? (
                  <div>
                    <div className="font-mono font-semibold">
                      HTTP {replayResult.status} {replayResult.statusText} •{" "}
                      {replayResult.durationMs} ms
                    </div>
                    {replayResult.body && (
                      <pre className="mt-1.5 max-h-28 overflow-auto rounded bg-black/30 p-2 font-mono text-[11px] text-zinc-200">
                        {replayResult.body}
                      </pre>
                    )}
                  </div>
                ) : (
                  <div>
                    <div className="font-semibold">
                      Falha ao reenviar ({replayResult.durationMs} ms):{" "}
                      {replayResult.error}
                    </div>
                    {replayResult.isCorsError && (
                      <p className="mt-1 text-[11px] text-rose-200/80">
                        Verifique se o servidor local está rodando e aceita CORS
                        (<code>Access-Control-Allow-Origin: *</code>), ou use{" "}
                        <strong>Copiar cURL</strong>.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-950/40 px-5">
        <div className="flex gap-1">
          {(
            [
              { id: "body", label: "Body", count: null },
              { id: "headers", label: "Headers", count: headerEntries.length },
              { id: "query", label: "Query", count: queryEntries.length },
              { id: "response", label: "Resposta Enviada", count: null },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium transition ${
                activeTab === t.id
                  ? "border-emerald-400 text-emerald-300"
                  : "border-transparent text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {t.label}
              {t.count !== null && (
                <span className="rounded-full bg-zinc-800 px-1.5 py-0.2 font-mono text-[10px] text-zinc-400">
                  {t.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {activeTab === "body" && event.body && (
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setBodyMode("formatted")}
                className={`rounded px-2 py-0.5 font-medium transition ${
                  bodyMode === "formatted"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Formatado
              </button>
              <button
                type="button"
                onClick={() => setBodyMode("raw")}
                className={`rounded px-2 py-0.5 font-medium transition ${
                  bodyMode === "raw"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Raw
              </button>
            </div>
            <button
              type="button"
              onClick={() => copyText(event.body, "body")}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
            >
              {copiedKey === "body" ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedKey === "body" ? "Copiado" : "Copiar"}
            </button>
          </div>
        )}
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-5">
        {activeTab === "body" && (
          <div className="space-y-3">
            {event.isTruncated && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                Payload truncado em 512 KB para proteger a memória da sessão (tamanho
                original: {formatBytes(event.bodySize)}).
              </div>
            )}
            <SyntaxHighlight
              content={event.body}
              contentType={event.contentType}
              mode={bodyMode}
            />
          </div>
        )}

        {activeTab === "headers" && (
          <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 bg-zinc-900/70 text-zinc-400">
                <tr>
                  <th className="w-1/3 px-3 py-2 font-medium">Header</th>
                  <th className="px-3 py-2 font-medium">Valor</th>
                  <th className="w-10 px-2 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70 font-mono">
                {headerEntries.map(([k, v]) => (
                  <tr key={k} className="group hover:bg-zinc-900/40">
                    <td className="px-3 py-2 align-top text-sky-300 break-all">
                      {k}
                    </td>
                    <td className="px-3 py-2 text-zinc-200 break-all">{v}</td>
                    <td className="px-2 py-2 align-top text-right">
                      <button
                        type="button"
                        onClick={() => copyText(v, `hdr-${k}`)}
                        className="rounded p-1 text-zinc-500 opacity-0 transition hover:bg-zinc-800 hover:text-zinc-200 group-hover:opacity-100"
                        title="Copiar valor"
                      >
                        {copiedKey === `hdr-${k}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === "query" &&
          (queryEntries.length === 0 ? (
            <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-6 text-center text-sm text-zinc-500">
              Nenhum query parameter nesta requisição.
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800 bg-zinc-900/70 text-zinc-400">
                  <tr>
                    <th className="w-1/3 px-3 py-2 font-medium">Parâmetro</th>
                    <th className="px-3 py-2 font-medium">Valor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70 font-mono">
                  {queryEntries.map(([k, v]) => (
                    <tr key={k} className="hover:bg-zinc-900/40">
                      <td className="px-3 py-2 text-sky-300 break-all">{k}</td>
                      <td className="px-3 py-2 text-emerald-300 break-all">
                        {v}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}

        {activeTab === "response" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900/50 px-4 py-3 text-xs">
              <span className="flex items-center gap-1.5 font-mono">
                <Code2 className="h-3.5 w-3.5 text-zinc-400" />
                Status:{" "}
                <strong
                  className={
                    event.responseSent.statusCode >= 400
                      ? "text-rose-400"
                      : "text-emerald-400"
                  }
                >
                  {event.responseSent.statusCode}
                </strong>
              </span>
              <span className="font-mono text-zinc-400">
                Content-Type: {event.responseSent.contentType}
              </span>
              {event.responseSent.delayMs > 0 && (
                <span className="font-mono text-amber-300">
                  Delay: {event.responseSent.delayMs} ms
                </span>
              )}
            </div>

            <div>
              <h4 className="mb-2 text-xs font-medium text-zinc-400">
                Body retornado
              </h4>
              <SyntaxHighlight
                content={event.responseSent.body}
                contentType={event.responseSent.contentType}
                mode="formatted"
              />
            </div>

            <div>
              <h4 className="mb-2 text-xs font-medium text-zinc-400">
                Headers retornados
              </h4>
              <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
                <table className="w-full text-left text-xs font-mono">
                  <tbody className="divide-y divide-zinc-800/70">
                    {Object.entries(event.responseSent.headers).map(
                      ([k, v]) => (
                        <tr key={k}>
                          <td className="w-1/3 px-3 py-2 text-sky-300">{k}</td>
                          <td className="px-3 py-2 text-zinc-300 break-all">
                            {v}
                          </td>
                        </tr>
                      )
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
