import { CALL_LIMIT, type CallSummary, type CallsResponse } from "../shared/calls";

/** What the page knows of the Console's Calls, to tell when it must read everything again. */
export type Known = { instance: string; clears: number } | null;

/**
 * Whether the Console's Calls are no longer the ones this page holds: the Console restarted (a new `instance`, so ids
 * began again) or the Calls were cleared since the page last read (the `clears` count moved), perhaps while the tab was
 * hidden and not polling. The page then drops what it holds and reads from the start.
 */
export function mustRestart(known: Known, page: Pick<CallsResponse, "instance" | "clears">): boolean {
  return known !== null && (known.instance !== page.instance || known.clears !== page.clears);
}

const byIdDesc = (a: CallSummary, b: CallSummary) => b.id - a.id;

/**
 * Merges a page of newer Calls (an `after` read) into the Calls held, newest first.
 * - A Call already held (read twice) is kept once.
 * - Calls below the Console's `oldestId` are dropped: the Console removed them to stay within its limit.
 * - Only the newest `limit` are kept, so a page left open for days does not grow without bound.
 * - When nothing changed, the same array comes back (`changed` is false), so the page need not draw again.
 * `added` is what is new, newest first.
 */
export function mergeNewer(held: CallSummary[], page: Pick<CallsResponse, "calls" | "oldestId">, limit = CALL_LIMIT): { calls: CallSummary[]; added: CallSummary[]; changed: boolean } {
  const known = new Set(held.map((c) => c.id));
  const added = page.calls.filter((c) => !known.has(c.id)).sort(byIdDesc);
  const oldest = held.length ? held[held.length - 1]!.id : Infinity;
  const stale = page.oldestId > 0 && oldest < page.oldestId;
  if (added.length === 0 && !stale && held.length <= limit) return { calls: held, added, changed: false };
  let calls = added.length ? [...added, ...held] : [...held];
  if (page.oldestId > 0) calls = calls.filter((c) => c.id >= page.oldestId);
  if (calls.length > limit) calls = calls.slice(0, limit);
  return { calls, added, changed: true };
}

/** Appends a page of older Calls ("Read more"), keeping each Call once and no more than `limit`. */
export function mergeOlder(held: CallSummary[], older: CallSummary[], limit = CALL_LIMIT): CallSummary[] {
  const known = new Set(held.map((c) => c.id));
  const merged = [...held, ...older.filter((c) => !known.has(c.id))].sort(byIdDesc);
  return merged.length > limit ? merged.slice(0, limit) : merged;
}
