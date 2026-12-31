import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Bell,
  BellOff,
  Bot,
  Check,
  Copy,
  Download,
  EllipsisVertical,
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
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileView, setMobileView] = useState<"list" | "detail">("list");
  const [nowTick, setNowTick] = useState(() => Date.now());

  const autoForwardRef = useRef(autoForward);
  const forwardUrlRef = useRef(forwardUrl);
  const forwardInFlightRef = useRef(0);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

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
    if (!mobileMenuOpen && !exportMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        mobileMenuOpen &&
        mobileMenuRef.current &&
        !mobileMenuRef.current.contains(target)
      ) {
        setMobileMenuOpen(false);
      }
      if (
        exportMenuOpen &&
        exportMenuRef.current &&
        !exportMenuRef.current.contains(target)
      ) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [mobileMenuOpen, exportMenuOpen]);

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
    setMobileView("list");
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
        setMobileView("detail");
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

  const showMobileDetail = events.length > 0 && mobileView === "detail" && !!selectedEvent;
  const showMobileList = events.length > 0 && !showMobileDetail;

  return (
    <I18nContext.Provider value={i18nValue}>
      <div className="flex h-dvh flex-col overflow-hidden bg-zinc-950 text-zinc-100">
        {/* Top Navbar */}
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-zinc-800/90 bg-zinc-950 px-3 py-2 sm:px-4 sm:py-2.5">
          {/* Brand */}
          <div className="order-1 flex min-w-0 items-center gap-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 ring-1 ring-emerald-500/30">
                <Activity className="h-4 w-4 text-emerald-400" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 sm:gap-2">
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
                      <Wifi className="h-3 w-3 shrink-0 text-emerald-400" />
                      <span className="text-emerald-400/90">{t.live}</span>
                      <span>•</span>
                      <span className="truncate">
                        {listeners}{" "}
                        {listeners === 1 ? t.tabSingular : t.tabPlural}
                      </span>
                    </>
                  ) : (
                    <>
                      <WifiOff className="h-3 w-3 shrink-0 text-amber-400" />
                      <span className="truncate text-amber-300">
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
          <div className="order-3 flex w-full min-w-0 items-center justify-center lg:order-2 lg:w-auto lg:min-w-[260px] lg:flex-1 lg:max-w-2xl">
            <div className="flex w-full items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/90 p-1 pl-2.5 sm:pl-3">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-200 select-all">
                {webhookUrl}
              </span>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 sm:py-1"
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
                  aria-label={t.newUrlTitle}
                  className="rounded-md p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 sm:p-1.5"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Right Controls */}
          <div className="order-2 flex shrink-0 items-center gap-1.5 lg:order-3">
            <button
              type="button"
              disabled={sendingTest}
              onClick={handleSendTest}
              title={t.testTitle}
              aria-label={t.testTitle}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition disabled:opacity-50 sm:py-1.5 ${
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
              aria-label={t.privateBtnTitle}
              className={`hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition sm:inline-flex ${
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
              aria-label={t.aiAgentBtnTitle}
              className="hidden items-center gap-1.5 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2.5 py-1.5 text-xs font-medium text-violet-300 transition hover:bg-violet-500/20 sm:inline-flex"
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
              className={`hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition sm:inline-flex ${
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
              aria-label={soundEnabled ? t.soundOnTitle : t.soundOffTitle}
              className={`hidden rounded-lg border p-1.5 transition sm:inline-flex ${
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
              title={t.configure}
              aria-label={t.configure}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 sm:py-1.5"
            >
              <Settings className="h-3.5 w-3.5 text-zinc-400" />
              <span className="hidden xl:inline">{t.configure}</span>
              {(config.response.statusCode !== 200 ||
                autoForward ||
                config.auth.type !== "none") && (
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
              className="hidden items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100 sm:inline-flex"
            >
              <Languages className="h-3.5 w-3.5 text-zinc-400" />
              {locale === "en" ? "EN" : "PT"}
            </button>

            {/* Mobile Overflow Menu (< sm) */}
            <div ref={mobileMenuRef} className="relative sm:hidden">
              <button
                type="button"
                onClick={() => setMobileMenuOpen((v) => !v)}
                aria-label={t.moreOptions}
                aria-expanded={mobileMenuOpen}
                className={`inline-flex items-center justify-center rounded-lg border p-2 text-zinc-300 transition ${
                  mobileMenuOpen
                    ? "border-emerald-500/40 bg-zinc-800 text-zinc-100"
                    : "border-zinc-800 bg-zinc-900 hover:bg-zinc-800"
                }`}
              >
                <EllipsisVertical className="h-4 w-4" />
              </button>

              {mobileMenuOpen && (
                <div className="absolute right-0 top-full z-40 mt-1.5 w-56 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 py-1.5 shadow-2xl">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      openConfig("auth");
                    }}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs text-zinc-200 hover:bg-zinc-800"
                  >
                    <span className="flex items-center gap-2.5">
                      {config.allowObservers ? (
                        <Users className="h-4 w-4 text-sky-400" />
                      ) : (
                        <Lock className="h-4 w-4 text-emerald-400" />
                      )}
                      {config.allowObservers ? t.observersBtn : t.privateBtn}
                    </span>
                    {config.auth.type !== "none" && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-amber-300">
                        {config.auth.type}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      openConfig("ai");
                    }}
                    className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-xs text-zinc-200 hover:bg-zinc-800"
                  >
                    <Bot className="h-4 w-4 text-violet-400" />
                    {t.aiAgentBtn}
                  </button>

                  <div className="my-1 border-t border-zinc-800" />

                  <button
                    type="button"
                    disabled={notificationPermission === "unsupported"}
                    onClick={() => {
                      toggleNotifications();
                      setMobileMenuOpen(false);
                    }}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
                  >
                    <span className="flex items-center gap-2.5">
                      {notificationsEnabled ? (
                        <Bell className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <BellOff className="h-4 w-4 text-zinc-400" />
                      )}
                      {notificationsEnabled
                        ? t.notifyOn
                        : notificationPermission === "denied"
                          ? t.blocked
                          : t.notify}
                    </span>
                    {notificationsEnabled && (
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      toggleSound();
                      setMobileMenuOpen(false);
                    }}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs text-zinc-200 hover:bg-zinc-800"
                  >
                    <span className="flex items-center gap-2.5">
                      {soundEnabled ? (
                        <Volume2 className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <VolumeX className="h-4 w-4 text-zinc-400" />
                      )}
                      {soundEnabled ? t.soundOnTitle : t.soundOffTitle}
                    </span>
                    {soundEnabled && (
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    )}
                  </button>

                  <div className="my-1 border-t border-zinc-800" />

                  <button
                    type="button"
                    onClick={() => {
                      setLocale(locale === "en" ? "pt-BR" : "en");
                      setMobileMenuOpen(false);
                    }}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs text-zinc-200 hover:bg-zinc-800"
                  >
                    <span className="flex items-center gap-2.5">
                      <Languages className="h-4 w-4 text-zinc-400" />
                      {locale === "en" ? "Português (BR)" : "English"}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-400">
                      {locale === "en" ? "EN → PT" : "PT → EN"}
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Split Workspace or Locked Screen */}
        {isLocked ? (
          <div className="flex flex-1 overflow-y-auto p-4 sm:p-6">
            <div className="m-auto w-full max-w-md space-y-5 rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 shadow-2xl sm:p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 ring-1 ring-amber-500/30">
                  <Lock className="h-5 w-5 text-amber-400" />
                </div>
                <div className="min-w-0">
                  <h1 className="text-base font-bold text-zinc-100">
                    {t.lockedTitle}
                  </h1>
                  <p className="truncate font-mono text-xs text-zinc-500">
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
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none sm:py-2"
                />
                {unlockError && (
                  <p className="text-xs text-rose-400">{t.invalidOwnerToken}</p>
                )}
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="submit"
                    disabled={!unlockInput.trim()}
                    className="flex-1 rounded-lg bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50 sm:py-2"
                  >
                    {t.unlockBtn}
                  </button>
                  <button
                    type="button"
                    onClick={handleNewEndpoint}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 sm:py-2"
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
            {/* Left Sidebar: Request List (full-screen on mobile when browsing list, hidden when empty or viewing detail) */}
            <aside
              className={`${
                showMobileList ? "flex flex-1" : "hidden"
              } min-h-0 w-full shrink-0 flex-col bg-zinc-950/60 md:flex md:flex-none md:w-72 md:border-r md:border-zinc-800/90 lg:w-80 xl:w-96`}
            >
              {/* Search + Method Filters */}
              <div className="space-y-2 border-b border-zinc-800/80 p-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t.searchPlaceholder}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none sm:py-1.5"
                  />
                </div>

                <div className="flex gap-1 overflow-x-auto no-scrollbar pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
                  {METHOD_FILTERS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMethodFilter(m)}
                      className={`shrink-0 rounded px-2.5 py-1 font-mono text-[10px] font-semibold transition sm:px-2 sm:py-0.5 ${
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
                        onClick={() => {
                          selectEvent(ev.id);
                          setMobileView("detail");
                        }}
                        className={`flex w-full items-start gap-2.5 px-3 py-3 text-left transition sm:py-2.5 ${
                          isSelected
                            ? "bg-zinc-900/95 ring-1 ring-inset ring-emerald-500/30"
                            : "hover:bg-zinc-900/50 active:bg-zinc-900/80"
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
                                className={`shrink-0 rounded border px-1.5 py-0.2 font-mono text-[10px] font-bold ${methodBadgeClasses(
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
                <div ref={exportMenuRef} className="relative flex items-center gap-1">
                  <button
                    type="button"
                    disabled={events.length === 0}
                    onClick={() => setExportMenuOpen((v) => !v)}
                    title={t.exportMenuTitle}
                    aria-label={t.exportMenuTitle}
                    className="inline-flex items-center gap-1 rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30 sm:px-1.5 sm:py-1"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                  {exportMenuOpen && events.length > 0 && (
                    <div className="absolute right-7 bottom-9 z-30 w-28 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 py-1 shadow-xl">
                      {(["json", "jsonl", "csv"] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => handleExport(fmt)}
                          className="flex w-full items-center justify-between px-3 py-2 text-left font-mono text-[11px] uppercase text-zinc-200 hover:bg-zinc-800 hover:text-emerald-300 sm:py-1.5"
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
                      setMobileView("list");
                    }}
                    title={t.clearAllTitle}
                    aria-label={t.clearAllTitle}
                    className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-rose-400 disabled:opacity-30 sm:p-1"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </aside>

            {/* Right Main Pane */}
            <main
              className={`${
                showMobileList ? "hidden" : "flex"
              } min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-zinc-950 md:flex`}
            >
              {selectedEvent ? (
                <>
                  {/* Mobile Back-to-List Navigation Bar */}
                  <div className="flex shrink-0 items-center justify-between border-b border-zinc-800/80 bg-zinc-950 px-3 py-2 md:hidden">
                    <button
                      type="button"
                      onClick={() => setMobileView("list")}
                      className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-zinc-200 transition hover:bg-zinc-900 active:bg-zinc-800"
                    >
                      <ArrowLeft className="h-4 w-4 text-emerald-400" />
                      <span>{t.backToRequests}</span>
                      <span className="rounded-full bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                        {events.length}
                      </span>
                    </button>
                    {unreadIds.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setMobileView("list")}
                        className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-emerald-300"
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        +{unreadIds.size}
                      </button>
                    )}
                  </div>
                  <div className="min-h-0 flex-1 overflow-hidden">
                    <RequestDetail
                      key={selectedEvent.id}
                      event={selectedEvent}
                      defaultForwardUrl={forwardUrl}
                    />
                  </div>
                </>
              ) : (
                <div className="flex h-full overflow-y-auto p-4 sm:p-6">
                  <div className="m-auto w-full max-w-xl space-y-5">
                    <div className="space-y-2">
                      <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
                        <Shield className="h-3.5 w-3.5 shrink-0" />
                        <span>{t.emptyBadge}</span>
                      </div>
                      <h1 className="text-lg font-bold tracking-tight text-zinc-100 sm:text-xl">
                        {t.emptyTitle}
                      </h1>
                      <p className="text-xs leading-relaxed text-zinc-400 sm:text-sm">
                        {t.emptyDescPrefix}{" "}
                        <code className="break-all rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-zinc-300">
                          /h/{endpointId}/stripe
                        </code>
                        {t.emptyDescSuffix}
                      </p>
                    </div>

                    {/* Quickstart cURL */}
                    <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60">
                      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3.5 py-2">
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
                          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                        >
                          {copiedCurl ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          {copiedCurl ? t.copied : t.copy}
                        </button>
                      </div>
                      <pre className="overflow-x-auto p-3.5 font-mono text-[11px] leading-relaxed text-emerald-300 sm:p-4 sm:text-xs">
                        {quickStartCurl}
                      </pre>
                    </div>

                    <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
                      <button
                        type="button"
                        disabled={sendingTest}
                        onClick={handleSendTest}
                        className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50 sm:py-2"
                      >
                        <FlaskConical className="h-4 w-4" />
                        {t.sendTestNow}
                      </button>
                      <button
                        type="button"
                        onClick={() => openConfig("ai")}
                        className="inline-flex items-center justify-center gap-2 rounded-lg border border-violet-500/35 bg-violet-500/10 px-4 py-2.5 text-xs font-medium text-violet-200 transition hover:bg-violet-500/20 sm:py-2"
                      >
                        <Bot className="h-4 w-4 text-violet-400" />
                        {t.connectAiAgent}
                      </button>
                      <button
                        type="button"
                        onClick={() => openConfig("auth")}
                        className="inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 sm:py-2"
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
