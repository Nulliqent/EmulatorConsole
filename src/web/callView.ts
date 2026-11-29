// What the Calls pages show of a Call, as plain functions: names, the Verdict's sentence, the evidence text, filters
// and the rows of the list. No React, so they are tested without a browser.
import type { CallBody, CallDetail, CallMessage, CallRun, CallSummary } from "../shared/calls";
import type { VerdictKind } from "../shared/verdict";
import { formatTime } from "./format";
import { S } from "./strings";

export type Holder = "R" | "G" | "U" | "OK";

export const HOLDER_TEXT: Record<Holder, string> = { R: "R", G: "G", U: "?", OK: "OK" };

export function holderOf(call: Pick<CallSummary, "verdict">): Holder {
  switch (call.verdict?.kind) {
    case "request-rejected":
      return "R";
    case "emulator-gap":
      return "G";
    case "unclear":
      return "U";
    default:
      return "OK";
  }
}

/** The Verdict's name, or "OK" for a Call that succeeded. */
export function verdictName(call: Pick<CallSummary, "verdict">): string {
  return call.verdict ? S.verdictName[call.verdict.kind as VerdictKind] : S.verdictOk;
}

/** The operation, or the request when the Console could not identify one. */
export function operationLabel(call: Pick<CallSummary, "operation" | "method" | "path">): string {
  return call.operation ?? `${call.method} ${call.path}`;
}

/** "404 ResourceNotFoundException", "501 NotImplemented", "200", or "No answer". */
export function responseLabel(call: Pick<CallSummary, "status" | "errorCode" | "error">): string {
  if (call.status === 0 || call.error) return S.noAnswer;
  return call.errorCode ? `${call.status} ${call.errorCode}` : String(call.status);
}

/** The strip's accessible name: the Verdict first, then the operation, status and time (evaluation finding). */
export function stripName(call: CallSummary): string {
  return [verdictName(call), operationLabel(call), responseLabel(call), formatTime(call.startedAt)].join(", ");
}

/** The sentence under the Verdict. Says what the Console can't tell. */
export function whyOf(call: CallSummary): string | undefined {
  const v = call.verdict;
  if (!v) return undefined;
  const service = call.service?.sdkId ?? S.theService;
  const operation = call.operation ?? S.thisOperation;
  const error = call.errorCode ?? S.thisError;
  switch (v.reason) {
    case "declared":
      return S.whyDeclared(service, operation);
    case "declared-server":
      return S.whyDeclaredServer(error, service, operation);
    case "not-implemented":
      return S.whyNotImplemented;
    case "unknown-service":
      return S.whyUnknownService(call.service?.sdkId ?? S.thisService);
    case "invalid-action":
      return S.whyInvalidAction(operation);
    case "undeclared":
      return S.whyUndeclared(error, service, operation);
    case "unreadable":
      return S.whyUnreadable(operation);
    case "signature":
      return S.whySignature;
    case "unidentified":
      return S.whyUnidentified(error);
    case "no-answer":
      return S.whyNoAnswer;
    case "aborted":
      return S.whyAborted;
  }
}

export type CallAction = { label: string; to: string };

/** What the Developer can do next, by Verdict. Links go to pages of the Services place. */
export function actionsOf(call: CallSummary): CallAction[] {
  const slug = call.service?.slug;
  const op = call.operation;
  const out: CallAction[] = [];
  if (call.verdict?.kind === "emulator-gap") {
    if (slug && op) out.push({ label: S.openOperation, to: `/services/${encodeURIComponent(slug)}/ops/${encodeURIComponent(op)}` });
    else out.push({ label: S.openServices, to: "/services" });
    return out;
  }
  if (slug && op) out.push({ label: S.openInForm, to: `/services/${encodeURIComponent(slug)}/ops/${encodeURIComponent(op)}` });
  if (call.verdict?.kind === "request-rejected" && slug && call.service) out.push({ label: S.showService(call.service.sdkId), to: `/services/${encodeURIComponent(slug)}` });
  if (call.verdict?.kind === "unclear" && op) out.push({ label: S.otherCalls(op), to: `/calls?q=${encodeURIComponent(op)}` });
  return out;
}

const STATUS_TEXT: Record<number, string> = {
  200: "OK", 201: "Created", 202: "Accepted", 204: "No Content", 301: "Moved Permanently", 304: "Not Modified",
  400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict",
  412: "Precondition Failed", 413: "Payload Too Large", 429: "Too Many Requests",
  500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
};

/** The response's status line, "404 Not Found". */
export function statusLine(status: number): string {
  return STATUS_TEXT[status] ? `${status} ${STATUS_TEXT[status]}` : String(status);
}

/** "48 KB", "1.8 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The error's own message from a JSON or XML body, if it has one. */
export function errorMessage(call: CallDetail): string | undefined {
  const body = call.response.body;
  if (body.kind !== "text" || !body.text) return undefined;
  try {
    const json: unknown = JSON.parse(body.text);
    if (json && typeof json === "object") {
      for (const key of ["message", "Message", "errorMessage", "error_description"]) {
        const v = (json as Record<string, unknown>)[key];
        if (typeof v === "string" && v) return v;
      }
    }
    return undefined;
  } catch {
    const xml = /<Message>([^<]{1,2000})<\/Message>/.exec(body.text);
    return xml ? xml[1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&") : undefined;
  }
}

function bodyText(body: CallBody): string | undefined {
  if (body.kind !== "text" || body.text === undefined) return undefined;
  if (body.contentType?.includes("json") && !body.truncated) {
    try {
      return JSON.stringify(JSON.parse(body.text), null, 2);
    } catch {
      /* shown as it came */
    }
  }
  return body.text;
}

/** The request or response as text: its first line, the headers, a blank line and the body when it is text. */
export function messageText(first: string, message: CallMessage): string {
  const head = [first, ...message.headers.map(([k, v]) => `${k}: ${v}`)].join("\n");
  const body = bodyText(message.body);
  return body === undefined ? head : `${head}\n\n${body}`;
}

export function requestFirstLine(call: CallDetail): string {
  return `${call.method} ${call.path}${call.query ? `?${call.query}` : ""}`;
}

/** The first lines of the response body, for the pane beside the Verdict. */
export function responseExcerpt(call: CallDetail, limit = 600): string | undefined {
  const text = bodyText(call.response.body);
  if (text === undefined) return undefined;
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** The sentence that stands where a body is not shown (C4, C5, B3, C2), or undefined when the body is text with no note. */
export function bodyNote(body: CallBody): string | undefined {
  switch (body.kind) {
    case "binary":
      return S.bodyBinary(formatSize(body.size));
    case "not-recorded":
      return S.bodyNotRecorded;
    case "withheld":
      return S.bodyWithheld;
    case "removed":
      return S.bodyRemoved;
    case "none":
      return S.noBody;
    case "text":
      return body.truncated ? S.bodyCut("256 KB", formatSize(body.size)) : undefined;
  }
}

// ---- filters -------------------------------------------------------------------------------------------------

export type CallFilter = { text: string; failedOnly: boolean; region: string; service: string; run: string };
export const NO_FILTER: CallFilter = { text: "", failedOnly: false, region: "", service: "", run: "" };

export function isFiltering(f: CallFilter): boolean {
  return f.text.trim() !== "" || f.failedOnly || f.region !== "" || f.service !== "" || f.run !== "";
}

export function matchesFilter(call: CallSummary, f: CallFilter): boolean {
  if (f.failedOnly && !call.verdict) return false;
  if (f.region && call.region !== f.region) return false;
  if (f.service && call.service?.slug !== f.service) return false;
  if (f.run && String(call.run) !== f.run) return false;
  const q = f.text.trim().toLowerCase();
  if (!q) return true;
  const hay = [call.operation, call.service?.sdkId, call.service?.slug, call.errorCode, String(call.status), call.method, call.path, call.region, call.verdict ? verdictName(call) : undefined];
  return hay.some((h) => h !== undefined && h.toLowerCase().includes(q));
}

// ---- rows ----------------------------------------------------------------------------------------------------

/** A Marker as the list needs it. Markers arrive with ticket #13; until then there are none. */
export type MarkerPoint = { id: string; at: string; label?: string };

export type Row =
  | { type: "run"; key: string; run: CallRun; current: boolean; lastAt?: string }
  | { type: "call"; key: string; call: CallSummary }
  | { type: "marker"; key: string; marker: MarkerPoint };

/**
 * The list's rows, newest first: Calls by the order they were recorded, a Marker strip after the Calls that came
 * after it, and a heading where an earlier Emulator Run begins (only when more than one run is held).
 */
export function buildRows(calls: CallSummary[], runs: CallRun[], markers: MarkerPoint[] = []): Row[] {
  const sorted = [...calls].sort((a, b) => b.id - a.id);
  const pending = [...markers].sort((a, b) => (a.at < b.at ? 1 : -1));
  const lastRun = Math.max(...runs.map((r) => r.id), 0);
  const multi = new Set(sorted.map((c) => c.run)).size > 1 || runs.length > 1;
  const rows: Row[] = [];
  let run: number | undefined;
  const lastAt = new Map<number, string>();
  for (const c of sorted) if (!lastAt.has(c.run)) lastAt.set(c.run, c.startedAt);
  const headRun = (id: number) => {
    const r = runs.find((x) => x.id === id);
    if (multi && r) rows.push({ type: "run", key: `run-${id}`, run: r, current: id === lastRun, ...(lastAt.get(id) ? { lastAt: lastAt.get(id)! } : {}) });
  };
  for (const c of sorted) {
    if (c.run !== run) {
      // A Marker set in the run just listed (at or after its start) belongs above this heading, not under it.
      const left = run === undefined ? undefined : runs.find((x) => x.id === run);
      while (left && pending.length && pending[0]!.at >= left.startedAt) {
        const m = pending.shift()!;
        rows.push({ type: "marker", key: `marker-${m.id}`, marker: m });
      }
      run = c.run;
      headRun(c.run);
    }
    while (pending.length && pending[0]!.at > c.startedAt) {
      const m = pending.shift()!;
      rows.push({ type: "marker", key: `marker-${m.id}`, marker: m });
    }
    rows.push({ type: "call", key: `call-${c.id}`, call: c });
  }
  for (const m of pending) rows.push({ type: "marker", key: `marker-${m.id}`, marker: m });
  return rows;
}

/**
 * Splits a name where a capital follows a lower-case letter, so a long operation or error name can break there and
 * nowhere else (copy deck: names break at capitals; prototype: wrapOp).
 */
export function nameParts(name: string): string[] {
  return name.split(/(?<=[a-z0-9])(?=[A-Z])/);
}
