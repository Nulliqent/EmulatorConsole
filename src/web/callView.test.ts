import { describe, expect, it } from "vitest";
import type { CallDetail, CallSummary } from "../shared/calls";
import { actionsOf, buildRows, errorMessage, formatSize, matchesFilter, messageText, NO_FILTER, stripName, whyOf } from "./callView";

const base = (over: Partial<CallSummary> = {}): CallSummary => ({
  id: 1, run: 1, startedAt: "2026-11-26T14:05:31.000Z", durationMs: 12, method: "POST", path: "/", query: "", status: 200, hidden: 0, ...over,
});

describe("a strip's accessible name", () => {
  it("begins with the Verdict, then the operation, status and time", () => {
    const name = stripName(base({ operation: "Invoke", status: 404, errorCode: "ResourceNotFoundException", verdict: { kind: "request-rejected", reason: "declared" } }));
    expect(name.startsWith("Request Rejected, Invoke, 404 ResourceNotFoundException, ")).toBe(true);
    expect(stripName(base({ operation: "SendMessage" })).startsWith("OK, SendMessage, 200, ")).toBe(true);
    expect(stripName(base({ status: 0, error: "emulator-unreachable", verdict: { kind: "unclear", reason: "no-answer" } })).startsWith("Unclear, POST /, No answer, ")).toBe(true);
  });
});

describe("the Verdict's sentence", () => {
  const sqs = { sdkId: "SQS", slug: "sqs" };
  it("says what the Console can't tell", () => {
    expect(whyOf(base({ service: sqs, operation: "GetQueueUrl", verdict: { kind: "request-rejected", reason: "declared" } }))).toBe(
      "SQS defines this error for GetQueueUrl, so it reads as a refused request. The Console can't tell whether AWS would refuse it too.",
    );
    expect(whyOf(base({ verdict: { kind: "emulator-gap", reason: "not-implemented" } }))).toContain("Changing the request won't help.");
    expect(whyOf(base({ service: sqs, operation: "X", errorCode: "InternalFailure", verdict: { kind: "unclear", reason: "undeclared" } }))).toBe(
      "InternalFailure isn't an error SQS defines for X. It could come from the Emulator or from something in the request.",
    );
    expect(whyOf(base())).toBeUndefined();
  });
});

describe("actions", () => {
  it("point an Emulator Gap at the operation and an Unclear Call at its other Calls", () => {
    const sqs = { sdkId: "SQS", slug: "sqs" };
    expect(actionsOf(base({ service: sqs, operation: "PurgeQueue", verdict: { kind: "emulator-gap", reason: "not-implemented" } })).map((a) => a.to)).toEqual(["/services/sqs/ops/PurgeQueue"]);
    expect(actionsOf(base({ service: sqs, operation: "PutRule", verdict: { kind: "unclear", reason: "undeclared" } })).map((a) => a.to)).toEqual(["/services/sqs/ops/PutRule", "/calls?q=PutRule"]);
    expect(actionsOf(base({ verdict: { kind: "unclear", reason: "unidentified" } }))).toEqual([]);
  });
});

describe("filters", () => {
  const calls = [
    base({ id: 1, operation: "PutItem", service: { sdkId: "DynamoDB", slug: "dynamodb" }, region: "us-east-1" }),
    base({ id: 2, operation: "Invoke", service: { sdkId: "Lambda", slug: "lambda" }, region: "eu-west-1", status: 404, errorCode: "ResourceNotFoundException", verdict: { kind: "request-rejected", reason: "declared" } }),
  ];
  it("matches text, Failed, Region and service", () => {
    const hit = (f: Partial<typeof NO_FILTER>) => calls.filter((c) => matchesFilter(c, { ...NO_FILTER, ...f })).map((c) => c.id);
    expect(hit({})).toEqual([1, 2]);
    expect(hit({ text: "putitem" })).toEqual([1]);
    expect(hit({ text: "resourcenotfound" })).toEqual([2]);
    expect(hit({ text: "request rejected" })).toEqual([2]);
    expect(hit({ failedOnly: true })).toEqual([2]);
    expect(hit({ region: "us-east-1" })).toEqual([1]);
    expect(hit({ service: "lambda" })).toEqual([2]);
    expect(hit({ text: "nothing" })).toEqual([]);
  });
});

describe("rows", () => {
  const runs = [{ id: 1, startedAt: "2026-11-26T13:48:00.000Z" }, { id: 2, startedAt: "2026-11-26T14:20:00.000Z" }];
  it("are newest first, with run headings once a restart is seen and Markers between Calls", () => {
    const calls = [base({ id: 1, run: 1, startedAt: "2026-11-26T14:00:00.000Z" }), base({ id: 2, run: 2, startedAt: "2026-11-26T14:21:00.000Z" }), base({ id: 3, run: 2, startedAt: "2026-11-26T14:22:00.000Z" })];
    const rows = buildRows(calls, runs, [{ id: "m", at: "2026-11-26T14:21:30.000Z" }]);
    expect(rows.map((r) => r.key)).toEqual(["run-2", "call-3", "marker-m", "call-2", "run-1", "call-1"]);
    expect(buildRows(calls.slice(0, 1), [runs[0]!]).map((r) => r.key)).toEqual(["call-1"]);
  });
});

describe("Markers across two runs", () => {
  const runs = [{ id: 1, startedAt: "2026-11-26T13:48:00.000Z" }, { id: 2, startedAt: "2026-11-26T14:20:00.000Z" }];
  const calls = [base({ id: 1, run: 1, startedAt: "2026-11-26T14:00:00.000Z" }), base({ id: 2, run: 2, startedAt: "2026-11-26T14:30:00.000Z" })];
  it("keeps a Marker under the run it was set in, even when no Call of that run came after it", () => {
    // Set at 14:25 in run 2, before run 2's only Call (14:30): above that Call, above run 1's heading.
    const rows = buildRows(calls, runs, [{ id: "late", at: "2026-11-26T14:25:00.000Z" }, { id: "early", at: "2026-11-26T13:55:00.000Z" }]);
    expect(rows.map((r) => r.key)).toEqual(["run-2", "call-2", "marker-late", "run-1", "call-1", "marker-early"]);
  });
  it("puts a Marker newer than every Call at the top of its run", () => {
    expect(buildRows(calls, runs, [{ id: "m", at: "2026-11-26T14:40:00.000Z" }]).map((r) => r.key)).toEqual(["run-2", "marker-m", "call-2", "run-1", "call-1"]);
  });
});

describe("the Verdict for a declared server error", () => {
  it("says it is not a refusal", () => {
    expect(whyOf(base({ service: { sdkId: "DynamoDB", slug: "dynamodb" }, operation: "PutItem", errorCode: "InternalServerError", verdict: { kind: "unclear", reason: "declared-server" } }))).toBe(
      "DynamoDB defines InternalServerError for PutItem, but as a failure on the service's side. The Console can't tell whether the request was at fault.",
    );
  });
});

describe("evidence text", () => {
  const detail = (text: string, contentType = "application/json"): CallDetail => ({
    ...base({ status: 400 }),
    request: { headers: [["host", "x"]], body: { kind: "none", size: 0 } },
    response: { headers: [], body: { kind: "text", size: text.length, text, contentType } },
  });
  it("reads an error's message from JSON or XML", () => {
    expect(errorMessage(detail('{"__type":"X","message":"Queue gone"}'))).toBe("Queue gone");
    expect(errorMessage(detail("<Error><Code>X</Code><Message>No &amp; yes</Message></Error>", "text/xml"))).toBe("No & yes");
    expect(errorMessage(detail("{}"))).toBeUndefined();
  });
  it("joins the first line, headers and body, and pretty-prints JSON", () => {
    expect(messageText("POST /", { headers: [["host", "x"]], body: { kind: "text", size: 7, text: '{"a":1}', contentType: "application/json" } })).toBe('POST /\nhost: x\n\n{\n  "a": 1\n}');
    expect(messageText("200", { headers: [], body: { kind: "none", size: 0 } })).toBe("200");
  });
  it("sizes", () => {
    expect([formatSize(12), formatSize(48 * 1024), formatSize(1.8 * 1024 * 1024)]).toEqual(["12 B", "48 KB", "1.8 MB"]);
  });
});
