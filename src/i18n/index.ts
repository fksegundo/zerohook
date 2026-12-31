import { createContext, useContext } from "react";

export type Locale = "en" | "pt-BR";

const translations = {
  en: {
    zeroStorageBadge: "0% Storage",
    live: "Live",
    tabSingular: "tab",
    tabPlural: "tabs",
    connecting: "Connecting...",
    reconnecting: "Reconnecting...",
    copy: "Copy",
    copied: "Copied",
    newUrlTitle: "Generate new endpoint URL",
    test: "Test",
    sending: "Sending...",
    sent: "Sent!",
    testTitle: "Send a test webhook to this URL",
    notify: "Notify",
    notifyOn: "Alerts ON",
    blocked: "Blocked",
    notifyUnsupported: "Browser notifications are not supported",
    notifyDenied: "Notifications are blocked in browser settings",
    notifyDisableTitle: "Notifications enabled (click to disable)",
    notifyEnableTitle: "Enable browser notifications (opt-in)",
    soundOnTitle: "Alert sound enabled",
    soundOffTitle: "Enable subtle alert sound on incoming webhooks",
    configure: "Configure",
    searchPlaceholder: "Filter path, headers, body...",
    waitingRequests: "Waiting for requests...",
    noMatchingRequests: "No requests match your filter.",
    nothingStoredHint: "Nothing is stored on the server.",
    reqInMemorySingular: "req in memory",
    reqInMemoryPlural: "reqs in memory",
    exportJsonTitle: "Export in-memory requests as JSON",
    clearAllTitle: "Clear all requests",
    emptyBadge: "100% Pass-Through • Zero Server Storage",
    emptyTitle: "Your webhook endpoint is ready",
    emptyDescPrefix: "Send any HTTP request to the URL above (including subpaths like",
    emptyDescSuffix:
      "). The server only relays payloads in real time over WebSockets — nothing is written to disk or a database.",
    quickStartCurl: "Quick test with cURL",
    sendTestNow: "Send test request now",
    configureAuthResponse: "Configure Auth / Response",
    now: "now",

    // RequestDetail
    authOk: "Auth OK",
    authUnauthorized: "401 Unauthorized",
    copyCurl: "Copy cURL",
    copyCurlPsTitle: "Copy cURL for Windows PowerShell (safe quoting)",
    curlCopied: "cURL copied!",
    forwardReplay: "Forward (Replay)",
    returnedStatus: "Status returned:",
    forwardLabel: "Forward this webhook to another URL (e.g. your local server):",
    forwardBtn: "Forward",
    forwardFailedPrefix: "Forward failed",
    forwardCorsHint: "Make sure your local server is running and allows CORS",
    forwardCorsOrUse: ", or use",
    tabBody: "Body",
    tabHeaders: "Headers",
    tabQuery: "Query",
    tabResponse: "Response Sent",
    formatted: "Formatted",
    raw: "Raw",
    truncatedNotice:
      "Payload truncated at 512 KB to protect session memory (original size:",
    noBody: "No body sent in this request.",
    colField: "Field",
    colHeader: "Header",
    colParam: "Parameter",
    colValue: "Value",
    copyValueTitle: "Copy value",
    noQueryParams: "No query parameters in this request.",
    statusLabel: "Status:",
    delayLabel: "Delay:",
    responseBodyReturned: "Returned Body",
    responseHeadersReturned: "Returned Headers",

    // ConfigModal
    configTitle: "Endpoint Settings",
    configSubtitle: "Held only in RAM during the active session — never written to disk.",
    close: "Close",
    configTabResponse: "HTTP Response",
    configTabAuth: "Authentication",
    configTabForward: "Forward / Localhost",
    statusCode: "Status Code",
    contentType: "Content-Type",
    artificialDelay: "Artificial delay (latency)",
    customHeaders: "Custom Headers",
    addHeader: "Add header",
    noExtraHeaders: "No extra headers configured.",
    headerValuePlaceholder: "value",
    removeHeader: "Remove header",
    responseBody: "Response Body",
    authNoneLabel: "Public",
    authNoneDesc: "No authentication",
    authBearerLabel: "Bearer Token",
    authBearerDesc: "Static token",
    authBasicLabel: "Basic Auth",
    authBasicDesc: "Username & password",
    staticBearerToken: "Static Bearer Token",
    generateRandomToken: "Generate random token",
    bearerHintBefore: "Requests without",
    bearerHintMiddle: "will receive",
    bearerHintAfter: "and still appear flagged in the inspector for debugging.",
    username: "Username",
    password: "Password",
    basicHintBefore: "Constant-time validation via",
    basicHintAfter: ". Credentials are never stored in any database.",
    authNoneInfo:
      "Anyone with the endpoint URL can send requests without an Authorization header.",
    defaultTargetUrl: "Default target URL (e.g. local backend)",
    autoForwardTitle: "Auto-forward incoming requests",
    autoForwardDesc:
      "When enabled, every authorized request received in this tab is automatically forwarded from your browser to the URL above.",
    autoForwardNoAuthWarning:
      "Warning: endpoint authentication is disabled. Any public traffic sent to this endpoint will be forwarded by your browser to the target URL. Consider enabling Bearer/Basic auth first.",
    corsTipTitle: "CORS tip for localhost:",
    corsTipBefore:
      "since forwarding runs directly from your browser (without going through an external server), your service at",
    corsTipMiddle: "must allow CORS",
    corsTipAfter: ". If CORS is not enabled, use",
    corsTipEnd: "on any request.",
    done: "Done",
    observerBadge: "Observer",
    observerNotice:
      "Read-only observer mode: only the endpoint owner tab can change HTTP response and authentication settings.",
    emptyBearerWarning:
      "Enter or generate a token to activate Bearer authentication (an empty token leaves the endpoint public).",
    emptyBasicWarning:
      "Enter a username or password to activate Basic Auth (empty credentials leave the endpoint public).",
    lockedTitle: "This endpoint is already in use",
    lockedDescription:
      "For privacy, active endpoints are private by default. Enter the Owner Token to unlock this session, or generate a fresh endpoint ID.",
    ownerTokenPlaceholder: "Paste Owner Token...",
    unlockBtn: "Unlock endpoint",
    invalidOwnerToken: "Invalid Owner Token. Please check and try again.",
    generateNewEndpoint: "Generate new endpoint",
    sessionAccessTitle: "Session Access (Private by Default)",
    ownerTokenLabel: "Owner Token",
    ownerTokenHelp:
      "Use this token to open the same active endpoint in another browser or device. Never stored on disk.",
    allowObserversTitle: "Allow read-only observers",
    allowObserversDesc:
      "When enabled, anyone with the URL hash can view incoming webhooks in real time without seeing credentials or changing settings.",
    exportMenuTitle: "Export requests (JSON / JSONL / CSV)",
    configTabAi: "AI Agent / CLI",
    aiTabIntro:
      "Let any AI coding agent (Claude Code, Cursor, Codex, Antigravity) or script listen for live webhooks and validate payloads in real time — still 100% zero-storage.",
    aiWaitTitle: "1. Wait for the next webhook (JSONL stream)",
    aiWaitHint:
      "Blocks until 1 webhook arrives (up to 30s), prints it as JSONL to stdout, and exits cleanly. Use format=sse for Server-Sent Events.",
    aiConfigTitle: "2. Update endpoint response via API (optional)",
    aiPromptTitle: "3. Ready-to-paste AI Agent prompt",
    aiCopyPrompt: "Copy prompt",
    aiOwnerOnlyHint:
      "Connect as the endpoint owner to see the pre-filled Owner Token in these commands.",
    privateBtn: "Private",
    observersBtn: "Observers ON",
    privateBtnTitle: "Session privacy, Owner Token & authentication settings",
    aiAgentBtn: "AI Agent",
    aiAgentBtnTitle: "Connect an AI Agent or CLI via live JSONL/SSE stream",
    connectAiAgent: "Connect AI Agent",
    backToRequests: "Requests",
    moreOptions: "More options",
  },
  "pt-BR": {
    zeroStorageBadge: "0% Storage",
    live: "Live",
    tabSingular: "aba",
    tabPlural: "abas",
    connecting: "Conectando...",
    reconnecting: "Reconectando...",
    copy: "Copiar",
    copied: "Copiado",
    newUrlTitle: "Gerar nova URL",
    test: "Testar",
    sending: "Enviando...",
    sent: "Enviado!",
    testTitle: "Enviar um webhook de teste para esta URL",
    notify: "Notificar",
    notifyOn: "Notif. ON",
    blocked: "Bloqueado",
    notifyUnsupported: "Notificações não suportadas neste navegador",
    notifyDenied: "Notificações bloqueadas nas permissões do navegador",
    notifyDisableTitle: "Notificações ativadas (clique para desativar)",
    notifyEnableTitle: "Ativar notificações no navegador (opt-in)",
    soundOnTitle: "Som de alerta ativado",
    soundOffTitle: "Ativar som discreto ao receber webhook",
    configure: "Configurar",
    searchPlaceholder: "Filtrar path, headers, body...",
    waitingRequests: "Aguardando requisições...",
    noMatchingRequests: "Nenhuma requisição corresponde ao filtro.",
    nothingStoredHint: "Nada é armazenado no servidor.",
    reqInMemorySingular: "req em memória",
    reqInMemoryPlural: "reqs em memória",
    exportJsonTitle: "Exportar requisições da memória como JSON",
    clearAllTitle: "Limpar todas as requisições",
    emptyBadge: "100% Pass-Through • Zero Retenção no Servidor",
    emptyTitle: "Seu endpoint de webhook está pronto",
    emptyDescPrefix: "Envie qualquer requisição HTTP para a URL acima (incluindo subpaths como",
    emptyDescSuffix:
      "). O servidor apenas repassa em tempo real via WebSocket — nenhum dado é salvo em disco ou banco.",
    quickStartCurl: "Teste rápido com cURL",
    sendTestNow: "Disparar requisição de teste agora",
    configureAuthResponse: "Configurar Auth / Resposta",
    now: "agora",

    // RequestDetail
    authOk: "Auth OK",
    authUnauthorized: "401 Unauthorized",
    copyCurl: "Copiar cURL",
    copyCurlPsTitle: "Copiar cURL para Windows PowerShell (quoting seguro)",
    curlCopied: "cURL copiado!",
    forwardReplay: "Encaminhar (Replay)",
    returnedStatus: "Status retornado:",
    forwardLabel: "Encaminhar este webhook para outra URL (ex: seu servidor local):",
    forwardBtn: "Encaminhar",
    forwardFailedPrefix: "Falha ao encaminhar",
    forwardCorsHint: "Verifique se o servidor local está rodando e aceita CORS",
    forwardCorsOrUse: ", ou use",
    tabBody: "Body",
    tabHeaders: "Headers",
    tabQuery: "Query",
    tabResponse: "Resposta Enviada",
    formatted: "Formatado",
    raw: "Raw",
    truncatedNotice:
      "Payload truncado em 512 KB para proteger a memória da sessão (tamanho original:",
    noBody: "Nenhum body enviado nesta requisição.",
    colField: "Campo",
    colHeader: "Header",
    colParam: "Parâmetro",
    colValue: "Valor",
    copyValueTitle: "Copiar valor",
    noQueryParams: "Nenhum query parameter nesta requisição.",
    statusLabel: "Status:",
    delayLabel: "Delay:",
    responseBodyReturned: "Body retornado",
    responseHeadersReturned: "Headers retornados",

    // ConfigModal
    configTitle: "Configurações do Endpoint",
    configSubtitle: "Mantidas apenas em RAM na sessão ativa — nada é gravado em disco.",
    close: "Fechar",
    configTabResponse: "Resposta HTTP",
    configTabAuth: "Autenticação",
    configTabForward: "Forward / Localhost",
    statusCode: "Status Code",
    contentType: "Content-Type",
    artificialDelay: "Delay artificial (latência)",
    customHeaders: "Headers Customizados",
    addHeader: "Adicionar header",
    noExtraHeaders: "Nenhum header extra configurado.",
    headerValuePlaceholder: "valor",
    removeHeader: "Remover header",
    responseBody: "Response Body",
    authNoneLabel: "Público",
    authNoneDesc: "Sem autenticação",
    authBearerLabel: "Bearer Token",
    authBearerDesc: "Token estático",
    authBasicLabel: "Basic Auth",
    authBasicDesc: "Usuário e senha",
    staticBearerToken: "Bearer Token Estático",
    generateRandomToken: "Gerar token aleatório",
    bearerHintBefore: "Requisições sem",
    bearerHintMiddle: "receberão",
    bearerHintAfter: "e aparecerão marcadas no painel para debug.",
    username: "Usuário",
    password: "Senha",
    basicHintBefore: "Validação em tempo constante via",
    basicHintAfter: ". Credenciais nunca são salvas em banco de dados.",
    authNoneInfo:
      "Qualquer cliente com a URL do endpoint pode enviar requisições sem cabeçalho de autenticação.",
    defaultTargetUrl: "URL de destino padrão (ex: servidor local)",
    autoForwardTitle: "Encaminhar automaticamente (Auto-Forward)",
    autoForwardDesc:
      "Quando ativado, toda requisição autorizada recebida nesta aba é reenviada automaticamente pelo seu navegador para a URL acima.",
    autoForwardNoAuthWarning:
      "Atenção: a autenticação do endpoint está desativada. Qualquer tráfego público enviado a este endpoint será encaminhado pelo seu navegador para a URL de destino. Considere ativar Bearer/Basic primeiro.",
    corsTipTitle: "Dica sobre CORS em localhost:",
    corsTipBefore:
      "como o encaminhamento roda direto do seu navegador (sem passar por nenhum servidor externo), o serviço em",
    corsTipMiddle: "precisa permitir CORS",
    corsTipAfter: ". Se não tiver CORS liberado, você pode usar o botão",
    corsTipEnd: "em qualquer requisição.",
    done: "Pronto",
    observerBadge: "Observador",
    observerNotice:
      "Modo observador (somente leitura): apenas a aba dona deste endpoint pode alterar resposta HTTP e autenticação.",
    emptyBearerWarning:
      "Informe ou gere um token para ativar a autenticação Bearer (token vazio mantém o endpoint público).",
    emptyBasicWarning:
      "Informe usuário ou senha para ativar Basic Auth (credenciais vazias mantêm o endpoint público).",
    lockedTitle: "Este endpoint já está em uso",
    lockedDescription:
      "Por privacidade, endpoints ativos são privados por padrão. Informe o Owner Token para desbloquear esta sessão ou gere um novo endpoint.",
    ownerTokenPlaceholder: "Cole o Owner Token...",
    unlockBtn: "Desbloquear",
    invalidOwnerToken: "Owner Token inválido. Verifique e tente novamente.",
    generateNewEndpoint: "Gerar novo endpoint",
    sessionAccessTitle: "Acesso à Sessão (Privado por Padrão)",
    ownerTokenLabel: "Owner Token",
    ownerTokenHelp:
      "Use este token para abrir o mesmo endpoint ativo em outro navegador ou dispositivo. Nunca é gravado em disco.",
    allowObserversTitle: "Permitir observadores (somente leitura)",
    allowObserversDesc:
      "Quando ativado, quem abrir a URL com o ID poderá ver os webhooks recebidos em tempo real, sem ver credenciais nem alterar configurações.",
    exportMenuTitle: "Exportar requisições (JSON / JSONL / CSV)",
    configTabAi: "AI Agent / CLI",
    aiTabIntro:
      "Permita que qualquer agente de IA (Claude Code, Cursor, Codex, Antigravity) ou script escute e valide webhooks em tempo real — mantendo 100% zero-storage.",
    aiWaitTitle: "1. Aguardar próximo webhook (stream JSONL)",
    aiWaitHint:
      "Fica aberto até chegar 1 webhook (máx. 30s), imprime em JSONL no stdout e encerra automaticamente. Use format=sse para Server-Sent Events.",
    aiConfigTitle: "2. Configurar resposta via API (opcional)",
    aiPromptTitle: "3. Prompt pronto para colar no Agente de IA",
    aiCopyPrompt: "Copiar prompt",
    aiOwnerOnlyHint:
      "Conecte-se como dono do endpoint para ver o Owner Token preenchido automaticamente nestes comandos.",
    privateBtn: "Privado",
    observersBtn: "Observadores ON",
    privateBtnTitle: "Privacidade da sessão, Owner Token e autenticação",
    aiAgentBtn: "AI Agent",
    aiAgentBtnTitle: "Conectar Agente de IA ou CLI via stream JSONL/SSE ao vivo",
    connectAiAgent: "Conectar Agente de IA",
    backToRequests: "Requisições",
    moreOptions: "Mais opções",
  },
} as const;

export type Translations = (typeof translations)[Locale];

const STORAGE_KEY = "zerohook_locale";

export function detectInitialLocale(): Locale {
  if (typeof window === "undefined") return "en";
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "pt-BR") return saved;
  } catch {
    // Ignore storage access errors
  }
  const navLang = (
    navigator.language ||
    (navigator.languages && navigator.languages[0]) ||
    "en"
  ).toLowerCase();
  return navLang.startsWith("pt") ? "pt-BR" : "en";
}

export function persistLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // Ignore storage access errors
  }
}

export function getTranslations(locale: Locale): Translations {
  return translations[locale];
}

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: Translations;
}

export const I18nContext = createContext<I18nContextValue>({
  locale: "en",
  setLocale: () => {},
  t: translations.en,
});

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
