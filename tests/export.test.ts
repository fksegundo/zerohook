import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WebhookEvent } from "../shared/types.ts";
import {
  serializeEventsToCsv,
  serializeEventsToJsonl,
} from "../src/utils/export.ts";

const sampleEvent: WebhookEvent = {
  id: "evt_1",
  timestamp: "2026-12-10T18:00:00.000Z",
  method: "POST",
  url: "http://localhost:3000/h/abc12345/pay",
  path: "/pay",
  query: { source: "stripe" },
  headers: { "content-type": "application/json" },
  body: '=SUM(A1:A2)\n"quoted"',
  bodySize: 21,
  isTruncated: false,
  contentType: "application/json",
  clientIp: "127.0.0.1",
  country: null,
  authStatus: "none",
  responseSent: {
    statusCode: 200,
    contentType: "application/json",
    headers: { "Content-Type": "application/json" },
    body: '{"ok":true}',
    delayMs: 0,
  },
};

describe("export utilities", () => {
  it("serializes events to valid JSONL (1 JSON object per line)", () => {
    const out = serializeEventsToJsonl([sampleEvent, { ...sampleEvent, id: "evt_2" }]);
    const lines = out.trim().split("\n");
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[0]).id, "evt_1");
    assert.equal(JSON.parse(lines[1]).id, "evt_2");
  });

  it("serializes events to RFC 4180 CSV and neutralizes formula injection", () => {
    const csv = serializeEventsToCsv([sampleEvent]);
    assert.ok(csv.startsWith("id,timestamp,method,path,status_code,"));
    // Body starts with '=' so it must be prefixed with a single quote and properly quoted
    assert.ok(csv.includes(`"'=SUM(A1:A2)\n""quoted"""`));
  });

  it("neutralizes formula injection hidden behind a leading LF or pipe", () => {
    const lfPayload = { ...sampleEvent, body: "\n=cmd|'/c calc'!A0" };
    const pipePayload = { ...sampleEvent, body: "|=1+1" };
    for (const ev of [lfPayload, pipePayload]) {
      const csv = serializeEventsToCsv([ev]);
      const bodyCell = csv.trim().split("\r\n")[1].split(",").pop() ?? "";
      assert.ok(
        bodyCell.startsWith(`"'`) || bodyCell.startsWith("'"),
        `cell must be quote-prefixed, got: ${bodyCell.slice(0, 20)}`
      );
    }
  });
});
