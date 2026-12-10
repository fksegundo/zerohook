import type { WebhookEvent } from "../../shared/types.ts";

export type ExportFormat = "json" | "jsonl" | "csv";

/**
 * Escapes a single CSV field per RFC 4180 and neutralizes spreadsheet
 * formula injection (=, +, -, @, |, tab, CR, LF) by prefixing a single
 * quote. A leading LF would otherwise let `=cmd|...` slip past the check.
 */
function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@|\t\r\n]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function serializeEventsToJson(events: WebhookEvent[]): string {
  return JSON.stringify(events, null, 2);
}

export function serializeEventsToJsonl(events: WebhookEvent[]): string {
  if (events.length === 0) return "";
  return events.map((ev) => JSON.stringify(ev)).join("\n") + "\n";
}

const CSV_COLUMNS = [
  "id",
  "timestamp",
  "method",
  "path",
  "status_code",
  "auth_status",
  "client_ip",
  "country",
  "content_type",
  "body_size",
  "query",
  "headers",
  "body",
] as const;

export function serializeEventsToCsv(events: WebhookEvent[]): string {
  const headerLine = CSV_COLUMNS.join(",");
  const rows = events.map((ev) =>
    [
      ev.id,
      ev.timestamp,
      ev.method,
      ev.path,
      ev.responseSent.statusCode,
      ev.authStatus,
      ev.clientIp,
      ev.country ?? "",
      ev.contentType,
      ev.bodySize,
      JSON.stringify(ev.query),
      JSON.stringify(ev.headers),
      ev.body,
    ]
      .map(escapeCsvCell)
      .join(",")
  );
  return [headerLine, ...rows].join("\r\n") + "\r\n";
}

export function exportEventsFile(
  events: WebhookEvent[],
  endpointId: string,
  format: ExportFormat
): void {
  let content: string;
  let mimeType: string;

  if (format === "jsonl") {
    content = serializeEventsToJsonl(events);
    mimeType = "application/x-ndjson;charset=utf-8";
  } else if (format === "csv") {
    content = serializeEventsToCsv(events);
    mimeType = "text/csv;charset=utf-8";
  } else {
    content = serializeEventsToJson(events);
    mimeType = "application/json;charset=utf-8";
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `zerohook-${endpointId}.${format}`;
  a.click();
  URL.revokeObjectURL(url);
}
