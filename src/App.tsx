import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bell,
  BellOff,
  Bot,
  Check,
  Copy,
  Download,
  FlaskConical,
  Languages,
  Lock,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { WebhookEvent } from "../shared/types";
import { ConfigModal, type ConfigTab } from "./components/ConfigModal";
import { RequestDetail } from "./components/RequestDetail";
import { useNotifications } from "./hooks/useNotifications";
import { useWebhookConnection } from "./hooks/useWebhookConnection";
import { useWebhookEvents } from "./hooks/useWebhookEvents";
import {
  I18nContext,
  detectInitialLocale,
  getTranslations,
  persistLocale,
  type Locale,
} from "./i18n";
import { exportEventsFile, type ExportFormat } from "./utils/export";
import {
  buildQuickStartCurl,
  formatBytes,
  formatRelativeTime,
  generateEndpointId,
  methodBadgeClasses,
  replayWebhook,
} from "./utils/format";

const METHOD_FILTERS = ["ALL", "GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const MAX_CONCURRENT_FORWARDS = 4;

function getInitialEndpointId(): string {
  const hash = window.location.hash.replace(/^#\/?/, "").trim();
  if (/^[a-zA-Z0-9_-]{6,64}$/.test(hash)) {
    return hash;
  }
  const id = generateEndpointId();
  window.history.replaceState(null, "", `#/${id}`);
  return id;
}

export default function App() {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);
  const t = useMemo(() => getTranslations(locale), [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    persistLocale(next);
    document.documentElement.lang = next;
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const [endpointId, setEndpointId] = useState<string>(getInitialEndpointId);
  const [forwardUrl, setForwardUrl] = useState("http://localhost:3000/webhook");
  const [autoForward, setAutoForward] = useState(false);

  const [configOpen, setConfigOpen] = useState(false);
  const [configTab, setConfigTab] = useState<ConfigTab>("response");
  const [unlockInput, setUnlockInput] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [testSentFeedback, setTestSentFeedback] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const autoForwardRef = useRef(autoForward);
  const forwardUrlRef = useRef(forwardUrl);
  const forwardInFlightRef = useRef(0);

  useEffect(() => {
    autoForwardRef.current = autoForward;
    forwardUrlRef.current = forwardUrl;
  }, [autoForward, forwardUrl]);

  const {
    events,
    filteredEvents,
    selectedId,
    selectedEvent,
    unreadIds,
    searchQuery,
    setSearchQuery,
    methodFilter,
    setMethodFilter,
    addEvent,
    selectEvent,
    clearEvents,
  } = useWebhookEvents();

  const {
    notificationsEnabled,
    notificationPermission,
    soundEnabled,
    toggleNotifications,
    toggleSound,
    notifyWebhook,
  } = useNotifications(selectEvent);

  const handleIncomingWebhook = useCallback(
    (event: WebhookEvent) => {
      addEvent(event);
      notifyWebhook(event);
      if (
        autoForwardRef.current &&
        forwardUrlRef.current.trim() &&
        event.authStatus !== "unauthorized" &&
        // Bound concurrent replays so a traffic burst cannot fan out into
        // unlimited simultaneous fetches against the local target
        forwardInFlightRef.current < MAX_CONCURRENT_FORWARDS
      ) {
        forwardInFlightRef.current += 1;
        void replayWebhook(event, forwardUrlRef.current.trim()).finally(() => {
          forwardInFlightRef.current = Math.max(0, forwardInFlightRef.current - 1);
        });
      }
    },
    [addEvent, notifyWebhook]
  );

  const {
    config,
    updateConfig,
    isOwner,
    isLocked,
    ownerSecret,
    unlockError,
    setUnlockError,
    claimOwner,
    resetForNewEndpoint,
    connectionState,
    listeners,
  } = useWebhookConnection({
    endpointId,
    onWebhook: handleIncomingWebhook,
  });

  const webhookUrl = `${window.location.origin}/h/${endpointId}`;

  const openConfig = (tab: ConfigTab) => {
    setConfigTab(tab);
    setConfigOpen(true);
  };

  useEffect(() => {
    const interval = setInterval(() => setNowTick(Date.now()), 10_000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const next = window.location.hash.replace(/^#\/?/, "").trim();
      if (/^[a-zA-Z0-9_-]{6,64}$/.test(next) && next !== endpointId) {
        setEndpointId(next);
        clearEvents();
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [endpointId, clearEvents]);

  const handleNewEndpoint = () => {
    const nextId = generateEndpointId();
    window.history.replaceState(null, "", `#/${nextId}`);
    resetForNewEndpoint();
    setUnlockInput("");
    setEndpointId(nextId);
    clearEvents();
  };

  const handleUnlockSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    claimOwner(unlockInput);
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1600);
    } catch {
      // Clipboard blocked
    }
  };

  const handleSendTest = async () => {
    setSendingTest(true);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-ZeroHook-Test": "true",
      };

      if (config.auth.type === "bearer" && config.auth.token) {
        headers["Authorization"] = `Bearer ${config.auth.token}`;
      } else if (config.auth.type === "basic") {
        const bytes = new TextEncoder().encode(
          `${config.auth.username}:${config.auth.password}`
        );
        let binary = "";
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        headers["Authorization"] = `Basic ${btoa(binary)}`;
      }

      const res = await fetch(`${webhookUrl}?source=ui-test`, {
        method: "POST",
        headers,
        body: JSON.stringify(
          {
            event: "order.paid",
            id: `evt_${Math.random().toString(36).slice(2, 10)}`,
            created_at: new Date().toISOString(),
            data: {
              amount: 14990,
              currency: "USD",
              customer: {
                name: "Ada Lovelace",
                email: "ada@example.com",
              },
            },
          },
          null,
          2
        ),
      });
      if (res.ok || res.status === 401) {
        setTestSentFeedback(true);
        setTimeout(() => setTestSentFeedback(false), 1600);
      }
    } finally {
      setSendingTest(false);
    }
  };

  const handleExport = (format: ExportFormat) => {
    exportEventsFile(events, endpointId, format);
    setExportMenuOpen(false);
  };

  const quickStartCurl = useMemo(
    () => buildQuickStartCurl(webhookUrl, config),
    [webhookUrl, config]
  );

  const i18nValue = useMemo(
    () => ({ locale, setLocale, t }),
    [locale, setLocale, t]
  );

  return (
    <I18nContext.Provider value={i18nValue}>
      <div className="flex h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
        {/* Top Navbar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/90 bg-zinc-950 px-4 py-2.5">
          {/* Brand */}
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 ring-1 ring-emerald-500/30">
                <Activity className="h-4 w-4 text-emerald-400" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold tracking-tight text-zinc-100">
                    ZeroHook
                  </span>
                  <span className="hidden rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300 sm:inline-flex">
                    {t.zeroStorageBadge}
                  </span>
                  {!isOwner && !isLocked && (
                    <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                      {t.observerBadge}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                  {connectionState === "connected" ? (
                    <>
                      <Wifi className="h-3 w-3 text-emerald-400" />
                      <span className="text-emerald-400/90">{t.live}</span>
                      <span>•</span>
                      <span>
                        {listeners}{" "}
                        {listeners === 1 ? t.tabSingular : t.tabPlural}
                      </span>
                    </>
                  ) : (
                    <>
                      <WifiOff className="h-3 w-3 text-amber-400" />
                      <span className="text-amber-300">
                        {connectionState === "connecting"
                          ? t.connecting
                          : t.reconnecting}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Endpoint URL Bar */}
          <div className="flex min-w-0 flex-1 items-center justify-center max-w-2xl">
            <div className="flex w-full items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/90 p-1 pl-3">
              <span className="truncate font-mono text-xs text-zinc-200 select-all">
                {webhookUrl}
              </span>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                >
                  {copiedUrl ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedUrl ? t.copied : t.copy}
                </button>
                <button
                  type="button"
                  onClick={handleNewEndpoint}
                  title={t.newUrlTitle}
                  className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={sendingTest}
              onClick={handleSendTest}
              title={t.testTitle}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                testSentFeedback
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
              }`}
            >
              {testSentFeedback ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <FlaskConical className="h-3.5 w-3.5 text-emerald-400" />
              )}
              <span className="hidden sm:inline">
                {sendingTest
                  ? t.sending
                  : testSentFeedback
                    ? t.sent
                    : t.test}
              </span>
            </button>

            {/* Private / Owner Token shortcut */}
            <button
              type="button"
              onClick={() => openConfig("auth")}
              title={t.privateBtnTitle}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                config.allowObservers
                  ? "border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
                  : "border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
              }`}
            >
              {config.allowObservers ? (
                <Users className="h-3.5 w-3.5" />
              ) : (
                <Lock className="h-3.5 w-3.5" />
              )}
              <span className="hidden md:inline">
                {config.allowObservers ? t.observersBtn : t.privateBtn}
              </span>
              {config.auth.type !== "none" && (
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              )}
            </button>

            {/* AI Agent / CLI shortcut */}
            <button
              type="button"
              onClick={() => openConfig("ai")}
              title={t.aiAgentBtnTitle}
              className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2.5 py-1.5 text-xs font-medium text-violet-300 transition hover:bg-violet-500/20"
            >
              <Bot className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">{t.aiAgentBtn}</span>
            </button>

            {/* Opt-in Notifications */}
            <button
              type="button"
              onClick={toggleNotifications}
              disabled={notificationPermission === "unsupported"}
              title={
                notificationPermission === "unsupported"
                  ? t.notifyUnsupported
                  : notificationPermission === "denied"
                    ? t.notifyDenied
                    : notificationsEnabled
                      ? t.notifyDisableTitle
                      : t.notifyEnableTitle
              }
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                notificationsEnabled
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : notificationPermission === "denied"
                    ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                    : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
              }`}
            >
              {notificationsEnabled ? (
                <Bell className="h-3.5 w-3.5" />
              ) : (
                <BellOff className="h-3.5 w-3.5" />
              )}
              <span className="hidden lg:inline">
                {notificationsEnabled
                  ? t.notifyOn
                  : notificationPermission === "denied"
                    ? t.blocked
                    : t.notify}
              </span>
            </button>

            {/* Optional Sound */}
            <button
              type="button"
              onClick={toggleSound}
              title={soundEnabled ? t.soundOnTitle : t.soundOffTitle}
              className={`rounded-lg border p-1.5 transition ${
                soundEnabled
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              {soundEnabled ? (
                <Volume2 className="h-4 w-4" />
              ) : (
                <VolumeX className="h-4 w-4" />
              )}
            </button>

            {/* Config Modal Button */}
            <button
              type="button"
              onClick={() => openConfig("response")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
            >
              <Settings className="h-3.5 w-3.5 text-zinc-400" />
              <span className="hidden xl:inline">{t.configure}</span>
              {(config.response.statusCode !== 200 || autoForward) && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>

            {/* Language Switcher */}
            <button
              type="button"
              onClick={() => setLocale(locale === "en" ? "pt-BR" : "en")}
              title={
                locale === "en"
                  ? "Switch to Português (BR)"
                  : "Switch to English"
              }
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
            >
              <Languages className="h-3.5 w-3.5 text-zinc-400" />
              {locale === "en" ? "EN" : "PT"}
            </button>
          </div>
        </header>

        {/* Main Split Workspace or Locked Screen */}
        {isLocked ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="w-full max-w-md space-y-5 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6 shadow-2xl">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-500/15 ring-1 ring-amber-500/30">
                  <Lock className="h-5 w-5 text-amber-400" />
                </div>
                <div>
                  <h1 className="text-base font-bold text-zinc-100">
                    {t.lockedTitle}
                  </h1>
                  <p className="font-mono text-xs text-zinc-500">
                    /h/{endpointId}
                  </p>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-zinc-400">
                {t.lockedDescription}
              </p>

              <form onSubmit={handleUnlockSubmit} className="space-y-3">
                <input
                  type="password"
                  value={unlockInput}
                  onChange={(e) => {
                    setUnlockInput(e.target.value);
                    setUnlockError(false);
                  }}
                  placeholder={t.ownerTokenPlaceholder}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
                />
                {unlockError && (
                  <p className="text-xs text-rose-400">{t.invalidOwnerToken}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    disabled={!unlockInput.trim()}
                    className="flex-1 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {t.unlockBtn}
                  </button>
                  <button
                    type="button"
                    onClick={handleNewEndpoint}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t.generateNewEndpoint}
                  </button>
                </div>
              </form>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {/* Left Sidebar: Request List */}
            <aside className="flex h-64 w-full shrink-0 flex-col border-b border-zinc-800/90 bg-zinc-950/60 md:h-auto md:w-80 md:border-r md:border-b-0 lg:w-96">
              {/* Search + Method Filters */}
              <div className="space-y-2 border-b border-zinc-800/80 p-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t.searchPlaceholder}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-1.5 pr-3 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap gap-1">
                  {METHOD_FILTERS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMethodFilter(m)}
                      className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold transition ${
                        methodFilter === m
                          ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
                          : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              {/* Request Items */}
              <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/60">
                {filteredEvents.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center p-6 text-center">
                    <div className="mb-2 flex h-9 w-9 items-center justify-center rounded-full bg-zinc-900 text-zinc-500">
                      <Activity className="h-4 w-4 animate-pulse text-emerald-500/70" />
                    </div>
                    <p className="text-xs font-medium text-zinc-400">
                      {events.length === 0
                        ? t.waitingRequests
                        : t.noMatchingRequests}
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-600">
                      {t.nothingStoredHint}
                    </p>
                  </div>
                ) : (
                  filteredEvents.map((ev) => {
                    const isSelected = ev.id === selectedId;
                    const isUnread = unreadIds.has(ev.id);
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => selectEvent(ev.id)}
                        className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition ${
                          isSelected
                            ? "bg-zinc-900/95 ring-1 ring-inset ring-emerald-500/30"
                            : "hover:bg-zinc-900/50"
                        }`}
                      >
                        <div className="mt-1.5 flex w-2 shrink-0 justify-center">
                          {isUnread && (
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`rounded border px-1.5 py-0.2 font-mono text-[10px] font-bold ${methodBadgeClasses(
                                  ev.method
                                )}`}
                              >
                                {ev.method}
                              </span>
                              <span className="truncate font-mono text-xs text-zinc-200">
                                {ev.path}
                              </span>
                            </div>
                            <span
                              className={`shrink-0 font-mono text-[10px] font-semibold ${
                                ev.responseSent.statusCode >= 400
                                  ? "text-rose-400"
                                  : "text-emerald-400/80"
                              }`}
                            >
                              {ev.responseSent.statusCode}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-500">
                            <span className="font-mono">
                              {formatBytes(ev.bodySize)}
                            </span>
                            <span>
                              {formatRelativeTime(ev.timestamp, nowTick, t.now)}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Sidebar Footer */}
              <div className="flex items-center justify-between border-t border-zinc-800/80 bg-zinc-950 px-3 py-2 text-[11px] text-zinc-500">
                <span>
                  {events.length}{" "}
                  {events.length === 1
                    ? t.reqInMemorySingular
                    : t.reqInMemoryPlural}
                </span>
                <div className="relative flex items-center gap-1">
                  <button
                    type="button"
                    disabled={events.length === 0}
                    onClick={() => setExportMenuOpen((v) => !v)}
                    title={t.exportMenuTitle}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                  {exportMenuOpen && events.length > 0 && (
                    <div className="absolute right-7 bottom-8 z-30 w-28 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 py-1 shadow-xl">
                      {(["json", "jsonl", "csv"] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => handleExport(fmt)}
                          className="flex w-full items-center justify-between px-3 py-1.5 text-left font-mono text-[11px] uppercase text-zinc-200 hover:bg-zinc-800 hover:text-emerald-300"
                        >
                          <span>.{fmt}</span>
                          <Download className="h-3 w-3 text-zinc-500" />
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={events.length === 0}
                    onClick={() => {
                      setExportMenuOpen(false);
                      clearEvents();
                    }}
                    title={t.clearAllTitle}
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-rose-400 disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </aside>

            {/* Right Main Pane */}
            <main className="min-w-0 flex-1 overflow-hidden bg-zinc-950">
              {selectedEvent ? (
                <RequestDetail
                  key={selectedEvent.id}
                  event={selectedEvent}
                  defaultForwardUrl={forwardUrl}
                />
              ) : (
                <div className="flex h-full items-center justify-center overflow-y-auto p-6">
                  <div className="w-full max-w-xl space-y-5">
                    <div className="space-y-2">
                      <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
                        <Shield className="h-3.5 w-3.5" />
                        {t.emptyBadge}
                      </div>
                      <h1 className="text-xl font-bold tracking-tight text-zinc-100">
                        {t.emptyTitle}
                      </h1>
                      <p className="text-sm leading-relaxed text-zinc-400">
                        {t.emptyDescPrefix}{" "}
                        <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-zinc-300">
                          /h/{endpointId}/stripe
                        </code>
                        {t.emptyDescSuffix}
                      </p>
                    </div>

                    {/* Quickstart cURL */}
                    <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60">
                      <div className="flex items-center justify-between border-b border-zinc-800 px-3.5 py-2">
                        <span className="text-xs font-medium text-zinc-400">
                          {t.quickStartCurl}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await navigator.clipboard.writeText(quickStartCurl);
                            setCopiedCurl(true);
                            setTimeout(() => setCopiedCurl(false), 1600);
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                        >
                          {copiedCurl ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          {copiedCurl ? t.copied : t.copy}
                        </button>
                      </div>
                      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-emerald-300">
                        {quickStartCurl}
                      </pre>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={sendingTest}
                        onClick={handleSendTest}
                        className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                      >
                        <FlaskConical className="h-4 w-4" />
                        {t.sendTestNow}
                      </button>
                      <button
                        type="button"
                        onClick={() => openConfig("ai")}
                        className="inline-flex items-center gap-2 rounded-lg border border-violet-500/35 bg-violet-500/10 px-4 py-2 text-xs font-medium text-violet-200 transition hover:bg-violet-500/20"
                      >
                        <Bot className="h-4 w-4 text-violet-400" />
                        {t.connectAiAgent}
                      </button>
                      <button
                        type="button"
                        onClick={() => openConfig("auth")}
                        className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
                      >
                        <Settings className="h-4 w-4 text-zinc-400" />
                        {t.configureAuthResponse}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </main>
          </div>
        )}

        {/* Config Modal */}
        <ConfigModal
          key={`${configOpen ? "open" : "closed"}-${configTab}`}
          open={configOpen}
          onClose={() => setConfigOpen(false)}
          initialTab={configTab}
          endpointId={endpointId}
          webhookUrl={webhookUrl}
          isOwner={isOwner}
          ownerSecret={ownerSecret}
          config={config}
          onChangeConfig={updateConfig}
          forwardUrl={forwardUrl}
          onChangeForwardUrl={setForwardUrl}
          autoForward={autoForward}
          onChangeAutoForward={setAutoForward}
        />
      </div>
    </I18nContext.Provider>
  );
}
