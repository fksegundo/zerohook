import { useEffect, useState } from "react";
import {
  Bot,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  RefreshCw,
  Send,
  Shield,
  Sliders,
  Trash2,
  X,
} from "lucide-react";
import type { AuthType, EndpointConfig } from "../../shared/types";
import { useI18n } from "../i18n";
import { generateRandomToken } from "../utils/format";

export type ConfigTab = "response" | "auth" | "forward" | "ai";

interface ConfigModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: ConfigTab;
  endpointId: string;
  webhookUrl: string;
  isOwner: boolean;
  ownerSecret: string | null;
  config: EndpointConfig;
  onChangeConfig: (next: EndpointConfig) => void;
  forwardUrl: string;
  onChangeForwardUrl: (url: string) => void;
  autoForward: boolean;
  onChangeAutoForward: (enabled: boolean) => void;
}

const STATUS_PRESETS = [200, 201, 202, 204, 400, 401, 403, 404, 500];
const CONTENT_TYPE_PRESETS = [
  "application/json",
  "text/plain",
  "text/html",
  "application/xml",
];

export function ConfigModal({
  open,
  onClose,
  initialTab = "response",
  endpointId,
  webhookUrl,
  isOwner,
  ownerSecret,
  config,
  onChangeConfig,
  forwardUrl,
  onChangeForwardUrl,
  autoForward,
  onChangeAutoForward,
}: ConfigModalProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<ConfigTab>(initialTab);
  const [showSecret, setShowSecret] = useState(false);
  const [showOwnerToken, setShowOwnerToken] = useState(false);
  const [copiedOwner, setCopiedOwner] = useState(false);
  const [copiedAiKey, setCopiedAiKey] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
  const tokenDisplay = ownerSecret || "<OWNER_TOKEN>";
  const streamCurl = `curl -sN "${origin}/api/stream/${endpointId}?limit=1&timeout=30&format=jsonl" \\\n  -H "X-ZeroHook-Owner: ${tokenDisplay}"`;
  const configCurl = `curl -s -X PUT "${origin}/api/config/${endpointId}" \\\n  -H "X-ZeroHook-Owner: ${tokenDisplay}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"response":{"statusCode":500,"contentType":"application/json","body":"{\\"error\\":\\"simulated\\"}"}}'`;
  const aiAgentPrompt = `Use this ZeroHook endpoint to test and validate webhooks in real time (zero server storage):
- Webhook URL to send requests to: ${webhookUrl}
- Start listening for the next webhook before triggering the action:
  ${streamCurl.replace(/\n/g, " ")}
- Validate the received JSON payload, headers, and status from stdout.`;

  const copyAiText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAiKey(key);
      setTimeout(() => setCopiedAiKey(null), 1600);
    } catch {
      // Ignore
    }
  };

  const updateResponse = (
    partial: Partial<EndpointConfig["response"]>
  ) => {
    onChangeConfig({
      ...config,
      response: { ...config.response, ...partial },
    });
  };

  const updateAuth = (partial: Partial<EndpointConfig["auth"]>) => {
    onChangeConfig({
      ...config,
      auth: { ...config.auth, ...partial },
    });
  };

  const addHeader = () => {
    updateResponse({
      headers: [...config.response.headers, { key: "", value: "" }],
    });
  };

  const updateHeader = (idx: number, field: "key" | "value", value: string) => {
    const next = config.response.headers.map((h, i) =>
      i === idx ? { ...h, [field]: value } : h
    );
    updateResponse({ headers: next });
  };

  const removeHeader = (idx: number) => {
    updateResponse({
      headers: config.response.headers.filter((_, i) => i !== idx),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border-t border-zinc-800 bg-zinc-900 shadow-2xl sm:max-h-[90dvh] sm:rounded-xl sm:border"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-zinc-100">
              {t.configTitle}
            </h2>
            <p className="text-xs text-zinc-400">{t.configSubtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 sm:p-1.5"
            aria-label={t.close}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex shrink-0 overflow-x-auto no-scrollbar border-b border-zinc-800 bg-zinc-950/40 px-3 sm:px-5">
          <button
            type="button"
            onClick={() => setTab("response")}
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-medium transition sm:gap-2 ${
              tab === "response"
                ? "border-emerald-400 text-emerald-300"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            {t.configTabResponse}
          </button>
          <button
            type="button"
            onClick={() => setTab("auth")}
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-medium transition sm:gap-2 ${
              tab === "auth"
                ? "border-emerald-400 text-emerald-300"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Shield className="h-3.5 w-3.5" />
            {t.configTabAuth}
            {config.auth.type !== "none" && (
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] uppercase text-emerald-300">
                {config.auth.type}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab("forward")}
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-medium transition sm:gap-2 ${
              tab === "forward"
                ? "border-emerald-400 text-emerald-300"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Send className="h-3.5 w-3.5" />
            {t.configTabForward}
            {autoForward && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab("ai")}
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-medium transition sm:gap-2 ${
              tab === "ai"
                ? "border-emerald-400 text-emerald-300"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Bot className="h-3.5 w-3.5" />
            {t.configTabAi}
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-5 sm:p-5">
          {!isOwner && (tab === "response" || tab === "auth") && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200">
              {t.observerNotice}
            </div>
          )}

          {tab === "response" && (
            <fieldset disabled={!isOwner} className="space-y-5 disabled:opacity-60">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    {t.statusCode}
                  </label>
                  <input
                    type="number"
                    min={200}
                    max={599}
                    value={config.response.statusCode}
                    onChange={(e) =>
                      updateResponse({
                        statusCode: Number(e.target.value) || 200,
                      })
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {STATUS_PRESETS.map((code) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => updateResponse({ statusCode: code })}
                        className={`rounded px-2 py-0.5 font-mono text-[11px] transition ${
                          config.response.statusCode === code
                            ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/50"
                            : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200"
                        }`}
                      >
                        {code}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    {t.contentType}
                  </label>
                  <input
                    type="text"
                    value={config.response.contentType}
                    onChange={(e) =>
                      updateResponse({ contentType: e.target.value })
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {CONTENT_TYPE_PRESETS.map((ct) => (
                      <button
                        key={ct}
                        type="button"
                        onClick={() => updateResponse({ contentType: ct })}
                        className={`rounded px-2 py-0.5 font-mono text-[11px] transition ${
                          config.response.contentType === ct
                            ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/50"
                            : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200"
                        }`}
                      >
                        {ct}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-xs font-medium text-zinc-300">
                    {t.artificialDelay}
                  </label>
                  <span className="font-mono text-xs text-zinc-400">
                    {config.response.delayMs} ms
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={5000}
                  step={100}
                  value={config.response.delayMs}
                  onChange={(e) =>
                    updateResponse({ delayMs: Number(e.target.value) })
                  }
                  className="w-full accent-emerald-500"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-xs font-medium text-zinc-300">
                    {t.customHeaders}
                  </label>
                  <button
                    type="button"
                    onClick={addHeader}
                    className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                  >
                    <Plus className="h-3 w-3" />
                    {t.addHeader}
                  </button>
                </div>
                {config.response.headers.length === 0 ? (
                  <p className="text-xs text-zinc-500">{t.noExtraHeaders}</p>
                ) : (
                  <div className="space-y-2">
                    {config.response.headers.map((h, idx) => (
                      <div
                        key={idx}
                        className="flex flex-col gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-2 sm:flex-row sm:border-0 sm:bg-transparent sm:p-0"
                      >
                        <input
                          type="text"
                          placeholder="X-Custom-Header"
                          value={h.key}
                          onChange={(e) =>
                            updateHeader(idx, "key", e.target.value)
                          }
                          className="min-w-0 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none sm:w-2/5"
                        />
                        <div className="flex min-w-0 flex-1 gap-2">
                          <input
                            type="text"
                            placeholder={t.headerValuePlaceholder}
                            value={h.value}
                            onChange={(e) =>
                              updateHeader(idx, "value", e.target.value)
                            }
                            className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => removeHeader(idx)}
                            className="shrink-0 rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                            aria-label={t.removeHeader}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  {t.responseBody}
                </label>
                <textarea
                  rows={5}
                  value={config.response.body}
                  onChange={(e) => updateResponse({ body: e.target.value })}
                  disabled={
                    !isOwner ||
                    config.response.statusCode === 204 ||
                    config.response.statusCode === 304
                  }
                  placeholder='{"ok": true}'
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none disabled:opacity-40"
                />
              </div>
            </fieldset>
          )}

          {tab === "auth" && (
            <fieldset disabled={!isOwner} className="space-y-5 disabled:opacity-60">
              {/* Session Access: Owner Token + Opt-in Observers (top priority) */}
              {isOwner && (
                <div className="space-y-3 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.03] p-4">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                    <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                    {t.sessionAccessTitle}
                  </div>

                  {ownerSecret && (
                    <div className="space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
                      <label className="block text-xs font-medium text-zinc-300">
                        {t.ownerTokenLabel}
                      </label>
                      <div className="flex gap-2">
                        <input
                          type={showOwnerToken ? "text" : "password"}
                          readOnly
                          value={ownerSecret}
                          className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 font-mono text-xs text-zinc-100 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowOwnerToken((s) => !s)}
                          className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-zinc-400 hover:text-zinc-200"
                        >
                          {showOwnerToken ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(ownerSecret);
                              setCopiedOwner(true);
                              setTimeout(() => setCopiedOwner(false), 1600);
                            } catch {
                              // Ignore
                            }
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-xs text-zinc-200 hover:bg-zinc-800"
                        >
                          {copiedOwner ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          {copiedOwner ? t.copied : t.copy}
                        </button>
                      </div>
                      <p className="text-[11px] text-zinc-500">
                        {t.ownerTokenHelp}
                      </p>
                    </div>
                  )}

                  <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
                    <input
                      type="checkbox"
                      checked={config.allowObservers}
                      onChange={(e) =>
                        onChangeConfig({
                          ...config,
                          allowObservers: e.target.checked,
                        })
                      }
                      className="mt-0.5 h-4 w-4 rounded border-zinc-600 accent-emerald-500"
                    />
                    <div>
                      <div className="text-xs font-medium text-zinc-200">
                        {t.allowObserversTitle}
                      </div>
                      <p className="mt-0.5 text-[11px] text-zinc-400">
                        {t.allowObserversDesc}
                      </p>
                    </div>
                  </label>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    {
                      id: "none",
                      label: t.authNoneLabel,
                      desc: t.authNoneDesc,
                    },
                    {
                      id: "bearer",
                      label: t.authBearerLabel,
                      desc: t.authBearerDesc,
                    },
                    {
                      id: "basic",
                      label: t.authBasicLabel,
                      desc: t.authBasicDesc,
                    },
                  ] as { id: AuthType; label: string; desc: string }[]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateAuth({ type: opt.id })}
                    className={`rounded-lg border p-3 text-left transition ${
                      config.auth.type === opt.id
                        ? "border-emerald-500/60 bg-emerald-500/10 text-zinc-100"
                        : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700"
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      {opt.desc}
                    </div>
                  </button>
                ))}
              </div>

              {config.auth.type === "bearer" && (
                <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3.5 sm:p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-medium text-zinc-300">
                      {t.staticBearerToken}
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        updateAuth({ token: generateRandomToken() })
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                    >
                      <RefreshCw className="h-3 w-3" />
                      {t.generateRandomToken}
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type={showSecret ? "text" : "password"}
                      value={config.auth.token}
                      onChange={(e) => updateAuth({ token: e.target.value })}
                      placeholder="zh_..."
                      className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSecret((s) => !s)}
                      className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-zinc-400 hover:text-zinc-200"
                    >
                      {showSecret ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                  {isOwner && !config.auth.token.trim() && (
                    <p className="text-[11px] text-amber-300">
                      {t.emptyBearerWarning}
                    </p>
                  )}
                  <p className="text-[11px] text-zinc-500">
                    {t.bearerHintBefore}{" "}
                    <code className="text-zinc-300">
                      Authorization: Bearer &lt;token&gt;
                    </code>{" "}
                    {t.bearerHintMiddle}{" "}
                    <code className="text-rose-400">401 Unauthorized</code>{" "}
                    {t.bearerHintAfter}
                  </p>
                </div>
              )}

              {config.auth.type === "basic" && (
                <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-300">
                        {t.username}
                      </label>
                      <input
                        type="text"
                        value={config.auth.username}
                        onChange={(e) =>
                          updateAuth({ username: e.target.value })
                        }
                        placeholder="webhook_user"
                        className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-300">
                        {t.password}
                      </label>
                      <div className="flex gap-2">
                        <input
                          type={showSecret ? "text" : "password"}
                          value={config.auth.password}
                          onChange={(e) =>
                            updateAuth({ password: e.target.value })
                          }
                          placeholder="••••••••"
                          className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowSecret((s) => !s)}
                          className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-zinc-400 hover:text-zinc-200"
                        >
                          {showSecret ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                  {isOwner &&
                    !config.auth.username &&
                    !config.auth.password && (
                      <p className="text-[11px] text-amber-300">
                        {t.emptyBasicWarning}
                      </p>
                    )}
                  <p className="text-[11px] text-zinc-500">
                    {t.basicHintBefore}{" "}
                    <code className="text-zinc-300">
                      Authorization: Basic ...
                    </code>
                    {t.basicHintAfter}
                  </p>
                </div>
              )}

              {config.auth.type === "none" && (
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-4 text-xs text-zinc-400">
                  {t.authNoneInfo}
                </div>
              )}
            </fieldset>
          )}

          {tab === "forward" && (
            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  {t.defaultTargetUrl}
                </label>
                <input
                  type="url"
                  value={forwardUrl}
                  onChange={(e) => onChangeForwardUrl(e.target.value)}
                  placeholder="http://localhost:3000/webhook"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-4">
                <input
                  type="checkbox"
                  checked={autoForward}
                  onChange={(e) => onChangeAutoForward(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-zinc-600 accent-emerald-500"
                />
                <div>
                  <div className="text-xs font-medium text-zinc-200">
                    {t.autoForwardTitle}
                  </div>
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    {t.autoForwardDesc}
                  </p>
                </div>
              </label>

              {autoForward && config.auth.type === "none" && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-[11px] leading-relaxed text-rose-200">
                  {t.autoForwardNoAuthWarning}
                </div>
              )}

              <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3.5 text-[11px] leading-relaxed text-amber-200/80">
                <strong className="font-semibold text-amber-200">
                  {t.corsTipTitle}
                </strong>{" "}
                {t.corsTipBefore}{" "}
                <code className="text-amber-100">localhost</code>{" "}
                {t.corsTipMiddle} (<code>Access-Control-Allow-Origin: *</code>)
                {t.corsTipAfter} <strong>{t.copyCurl}</strong> {t.corsTipEnd}
              </div>
            </div>
          )}

          {tab === "ai" && (
            <div className="space-y-4">
              <p className="text-xs leading-relaxed text-zinc-400">
                {t.aiTabIntro}
              </p>

              {!isOwner && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200">
                  {t.aiOwnerOnlyHint}
                </div>
              )}

              {/* 1. Wait for webhook */}
              <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/70">
                <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
                  <span className="min-w-0 text-xs font-medium text-zinc-300">
                    {t.aiWaitTitle}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyAiText(streamCurl, "stream")}
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700 sm:py-0.5"
                  >
                    {copiedAiKey === "stream" ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedAiKey === "stream" ? t.copied : t.copy}
                  </button>
                </div>
                <pre className="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-emerald-300">
                  {streamCurl}
                </pre>
                <p className="border-t border-zinc-800/70 px-3 py-2 text-[11px] text-zinc-500">
                  {t.aiWaitHint}
                </p>
              </div>

              {/* 2. Update response config via API */}
              <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/70">
                <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
                  <span className="min-w-0 text-xs font-medium text-zinc-300">
                    {t.aiConfigTitle}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyAiText(configCurl, "config")}
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700 sm:py-0.5"
                  >
                    {copiedAiKey === "config" ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedAiKey === "config" ? t.copied : t.copy}
                  </button>
                </div>
                <pre className="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-sky-300">
                  {configCurl}
                </pre>
              </div>

              {/* 3. Copyable AI Agent prompt */}
              <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/70">
                <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
                  <span className="min-w-0 text-xs font-medium text-zinc-300">
                    {t.aiPromptTitle}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyAiText(aiAgentPrompt, "prompt")}
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-500 px-2 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400 sm:py-0.5"
                  >
                    {copiedAiKey === "prompt" ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedAiKey === "prompt" ? t.copied : t.aiCopyPrompt}
                  </button>
                </div>
                <pre className="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap break-words">
                  {aiAgentPrompt}
                </pre>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end border-t border-zinc-800 bg-zinc-950/40 px-4 py-3 sm:px-5">
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 sm:w-auto sm:py-1.5"
          >
            {t.done}
          </button>
        </div>
      </div>
    </div>
  );
}
