import { useMemo } from "react";
import { useI18n } from "../i18n";

interface SyntaxHighlightProps {
  content: string;
  contentType: string;
  mode: "formatted" | "raw";
}

/**
 * Above this size, tokenized highlighting would create hundreds of thousands
 * of React <span> nodes and freeze the tab — render fast plain text instead.
 */
const HIGHLIGHT_MAX_CHARS = 64 * 1024;

function tryFormatJson(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return null;
  }
}

function tryFormatXml(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("<") || !trimmed.endsWith(">")) return null;
  try {
    const tokens = trimmed.replace(/(>)(<)(\/*)/g, "$1\n$2$3").split("\n");
    let indent = 0;
    return tokens
      .map((line) => {
        const clean = line.trim();
        if (clean.match(/^<\/\w/)) {
          indent = Math.max(0, indent - 1);
        }
        const pad = "  ".repeat(indent);
        if (
          clean.match(/^<\w[^>]*[^/]>.*$/) &&
          !clean.match(/^<\w[^>]*>.*<\/\w+>$/)
        ) {
          indent += 1;
        }
        return pad + clean;
      })
      .join("\n");
  } catch {
    return trimmed;
  }
}

function tryParseForm(raw: string, contentType: string): [string, string][] | null {
  if (!contentType.toLowerCase().includes("application/x-www-form-urlencoded")) {
    return null;
  }
  try {
    const params = new URLSearchParams(raw);
    const entries = Array.from(params.entries());
    return entries.length > 0 ? entries : null;
  } catch {
    return null;
  }
}

function renderJsonTokens(json: string) {
  const tokenRegex =
    /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(json)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(json.slice(lastIndex, match.index));
    }

    const token = match[0];
    let cls = "text-amber-300"; // number

    if (token.startsWith('"')) {
      if (token.endsWith(":")) {
        cls = "text-sky-300"; // key
      } else {
        cls = "text-emerald-300"; // string
      }
    } else if (token === "true" || token === "false") {
      cls = "text-violet-300";
    } else if (token === "null") {
      cls = "text-zinc-500 italic";
    }

    nodes.push(
      <span key={key++} className={cls}>
        {token}
      </span>
    );
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < json.length) {
    nodes.push(json.slice(lastIndex));
  }

  return nodes;
}

function renderXmlTokens(xml: string) {
  const tagRegex = /(<\/?[\w:-]+|\/?>|[\w:-]+="[^"]*"|<!--[\s\S]*?-->)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tagRegex.exec(xml)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(xml.slice(lastIndex, match.index));
    }
    const token = match[0];
    let cls = "text-zinc-200";
    if (token.startsWith("<!--")) {
      cls = "text-zinc-500 italic";
    } else if (token.startsWith("<") || token === ">" || token === "/>") {
      cls = "text-sky-400";
    } else if (token.includes("=")) {
      cls = "text-amber-300";
    }
    nodes.push(
      <span key={key++} className={cls}>
        {token}
      </span>
    );
    lastIndex = tagRegex.lastIndex;
  }

  if (lastIndex < xml.length) {
    nodes.push(xml.slice(lastIndex));
  }
  return nodes;
}

export function SyntaxHighlight({
  content,
  contentType,
  mode,
}: SyntaxHighlightProps) {
  const { t } = useI18n();
  const parsed = useMemo(() => {
    if (!content) return { kind: "empty" as const };
    if (mode === "raw") return { kind: "raw" as const, text: content };
    // Large payloads skip expensive JSON/XML formatting + tokenization
    if (content.length > HIGHLIGHT_MAX_CHARS) {
      return { kind: "raw" as const, text: content };
    }

    const ct = contentType.toLowerCase();

    const formEntries = tryParseForm(content, ct);
    if (formEntries) {
      return { kind: "form" as const, entries: formEntries };
    }

    const formattedJson = tryFormatJson(content);
    if (formattedJson !== null) {
      return { kind: "json" as const, text: formattedJson };
    }

    if (ct.includes("xml") || ct.includes("html") || content.trim().startsWith("<")) {
      const formattedXml = tryFormatXml(content);
      if (formattedXml !== null) {
        return { kind: "xml" as const, text: formattedXml };
      }
    }

    return { kind: "raw" as const, text: content };
  }, [content, contentType, mode]);

  if (parsed.kind === "empty") {
    return (
      <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-6 text-center text-sm text-zinc-500">
        {t.noBody}
      </div>
    );
  }

  if (parsed.kind === "form") {
    return (
      <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
        <div className="divide-y divide-zinc-800/70 font-mono text-xs sm:hidden">
          {parsed.entries.map(([k, v], i) => (
            <div key={`${k}-${i}`} className="space-y-1 px-3 py-2.5">
              <div className="break-all font-medium text-sky-300">{k}</div>
              <div className="break-all whitespace-pre-wrap text-emerald-300">
                {v}
              </div>
            </div>
          ))}
        </div>

        <table className="hidden w-full text-left text-xs sm:table">
          <thead className="border-b border-zinc-800 bg-zinc-900/70 text-zinc-400">
            <tr>
              <th className="w-1/3 px-3 py-2 font-medium">{t.colField}</th>
              <th className="px-3 py-2 font-medium">{t.colValue}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/70 font-mono">
            {parsed.entries.map(([k, v], i) => (
              <tr key={`${k}-${i}`} className="hover:bg-zinc-900/40">
                <td className="px-3 py-2 align-top text-sky-300 break-all">{k}</td>
                <td className="px-3 py-2 text-emerald-300 break-all whitespace-pre-wrap">
                  {v}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950/80 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 whitespace-pre-wrap break-words sm:p-4 sm:text-xs">
      {parsed.kind === "json"
        ? renderJsonTokens(parsed.text)
        : parsed.kind === "xml"
          ? renderXmlTokens(parsed.text)
          : parsed.text}
    </pre>
  );
}
