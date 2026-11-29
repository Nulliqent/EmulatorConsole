import { useCallback, useEffect, useRef, useState } from "react";
import type { CallDetail, CallResponse, CallRun, CallSummary, CallsResponse, ClearResponse, GatewayStatus, RevealResponse } from "../shared/calls";
import { mergeNewer, mergeOlder, mustRestart, type Known } from "./callsMerge";
import { getJson, postJson, usePolling } from "./polling";

/** How many Calls one read brings. The server never sends more than 500. */
export const PAGE = 500;

export type Feed = {
  /** False until the first answer. */
  loaded: boolean;
  /** The Console didn't answer the last read. */
  failedRead: boolean;
  /** Newest first, by the order they were recorded. */
  calls: CallSummary[];
  runs: CallRun[];
  /** Calls held by the Console, and how many of them failed (not only the ones read). */
  total: number;
  failed: number;
  limitReached: boolean;
  /** Older Calls exist beyond the ones read. */
  more: boolean;
  headersOnly: boolean;
  refusedFromBrowser: GatewayStatus["refusedFromBrowser"] | null;
};

const EMPTY: Feed = { loaded: false, failedRead: false, calls: [], runs: [], total: 0, failed: 0, limitReached: false, more: false, headersOnly: false, refusedFromBrowser: null };

/** Everything in a Feed but the Calls and the read state: what a poll that brings nothing new leaves as it was. */
const sameMeta = (a: Feed, b: Feed) =>
  a.loaded === b.loaded &&
  a.failedRead === b.failedRead &&
  a.total === b.total &&
  a.failed === b.failed &&
  a.limitReached === b.limitReached &&
  a.more === b.more &&
  a.headersOnly === b.headersOnly &&
  a.refusedFromBrowser?.count === b.refusedFromBrowser?.count &&
  a.runs.length === b.runs.length &&
  a.runs.every((r, i) => r.id === b.runs[i]!.id && r.startedAt === b.runs[i]!.startedAt);

/**
 * The Calls page's feed. It reads the newest 500 once, then polls with the `after` cursor, so a new Call is one small
 * read. (Server-sent events would save a read every two seconds but need a streaming route outside the API's one
 * reply per request.) The Console's instance id and clear count come with every read: when either changes (a restart
 * or a Clear Calls the page was not watching, say in a hidden tab) the page reads from the start.
 * A poll that brings nothing new leaves the state as it is, so nothing is drawn again. The page keeps at most
 * CALL_LIMIT Calls. `onArrive` hears each batch of Calls that arrived after the first read.
 */
export function useCallsFeed(onArrive: (calls: CallSummary[]) => void) {
  const [feed, setFeed] = useState<Feed>(EMPTY);
  const lastId = useRef(0);
  const first = useRef(true);
  const seen = useRef<Known>(null);
  const arrive = useRef(onArrive);
  arrive.current = onArrive;
  const latest = useRef<Feed>(EMPTY);
  const generation = useRef(0); // a read that began before a clear must not bring the cleared Calls back

  const publish = (next: Feed) => {
    latest.current = next;
    setFeed(next);
  };

  const read = useCallback(async (): Promise<void> => {
    const started = generation.current;
    try {
      const [page, gateway] = await Promise.all([
        getJson<CallsResponse>(first.current ? `/api/calls?limit=${PAGE}` : `/api/calls?limit=${PAGE}&after=${lastId.current}`),
        getJson<GatewayStatus>("/api/gateway").catch(() => null),
      ]);
      if (generation.current !== started) return;
      // The Console restarted or the Calls were cleared since the last read: start again from what it holds now.
      if (!first.current && (mustRestart(seen.current, page) || page.lastId < lastId.current)) {
        first.current = true;
        lastId.current = 0;
        latest.current = { ...EMPTY, loaded: true };
        return read();
      }
      const fresh = first.current;
      first.current = false;
      seen.current = { instance: page.instance, clears: page.clears };
      const f = latest.current;
      // An `after` read brings the oldest of what is new; the next one carries on from the newest it brought.
      lastId.current = fresh || page.calls.length === 0 ? Math.max(page.lastId, fresh ? 0 : lastId.current) : Math.max(...page.calls.map((c) => c.id));
      const merged = fresh ? { calls: [...page.calls], added: [] as CallSummary[], changed: true } : mergeNewer(f.calls, page);
      const next: Feed = {
        loaded: true,
        failedRead: false,
        calls: merged.calls,
        runs: page.runs,
        total: page.total,
        failed: page.failed,
        limitReached: page.limitReached,
        more: fresh ? page.more : f.more,
        headersOnly: gateway?.headersOnly ?? f.headersOnly,
        refusedFromBrowser: gateway?.refusedFromBrowser ?? f.refusedFromBrowser,
      };
      if (!merged.changed && sameMeta(f, next)) return; // nothing to draw
      publish(merged.changed ? next : { ...next, calls: f.calls });
      if (merged.added.length) arrive.current(merged.added);
    } catch {
      if (!latest.current.failedRead) publish({ ...latest.current, failedRead: true });
    }
  }, []);

  usePolling(read);

  /** Reads the next page of older Calls ("Read more"). */
  const readMore = useCallback(async () => {
    const held = latest.current.calls;
    const oldest = held.length ? held[held.length - 1]!.id : 0;
    if (!oldest) return;
    try {
      const page = await getJson<CallsResponse>(`/api/calls?limit=${PAGE}&before=${oldest}`);
      publish({ ...latest.current, calls: mergeOlder(latest.current.calls, page.calls), more: page.more });
    } catch {
      publish({ ...latest.current, failedRead: true });
    }
  }, []);

  /** Clear Calls: removes every Call in the Console and in the page. Returns how many there were, or null when it failed. */
  const clear = useCallback(async (): Promise<number | null> => {
    generation.current++;
    try {
      const { cleared } = await postJson<ClearResponse>("/api/calls/clear");
      if (seen.current) seen.current = { ...seen.current, clears: seen.current.clears + 1 };
      publish({ ...latest.current, calls: [], total: 0, failed: 0, more: false, limitReached: false });
      return cleared;
    } catch {
      return null;
    }
  }, []);

  return { feed, readMore, clear };
}

/** `id` is the Call the state describes, which lags the address by a render when another Call has just opened. */
export type DetailState =
  | { id: number | null; status: "loading" }
  | { id: number | null; status: "gone" }
  | { id: number | null; status: "error" }
  | { id: number | null; status: "ready"; call: CallDetail };

/**
 * One Call with its headers and bodies. Hidden values stay hidden until `reveal` (the Show action, state C6); they are
 * hidden again when another Call opens, since the state belongs to the Call that is open.
 */
export function useCallDetail(id: number | null) {
  const [state, setState] = useState<DetailState>({ id: null, status: "loading" });
  const [revealed, setRevealed] = useState<CallDetail | null>(null);
  const [revealFailed, setRevealFailed] = useState(false);
  const [showing, setShowing] = useState(false);
  // Counts the Calls opened and the times Hide was pressed. A Show that was asked for before either must not land.
  const generation = useRef(0);

  useEffect(() => {
    generation.current++;
    setRevealed(null);
    setShowing(false);
    setRevealFailed(false);
    if (id === null) return;
    let live = true;
    setState({ id, status: "loading" });
    fetch(`/api/calls/get?id=${id}`, { cache: "no-store" }).then(
      async (res) => {
        if (!live) return;
        if (res.status === 404) return setState({ id, status: "gone" });
        if (!res.ok) return setState({ id, status: "error" });
        setState({ id, status: "ready", call: ((await res.json()) as CallResponse).call });
      },
      () => live && setState({ id, status: "error" }),
    );
    return () => {
      live = false;
    };
  }, [id]);

  /** Show: asks the Console for the hidden values of this one Call. A reply that arrives after another Call opened is dropped. */
  const show = useCallback(async () => {
    if (id === null) return;
    const asked = generation.current;
    setRevealFailed(false);
    try {
      const { call } = await postJson<RevealResponse>("/api/calls/reveal", { id });
      if (generation.current !== asked || call.id !== id) return;
      setRevealed(call);
      setShowing(true);
    } catch {
      if (generation.current === asked) setRevealFailed(true);
    }
  }, [id]);

  /** Hide: drops the revealed copy from the page. */
  const hide = useCallback(() => {
    generation.current++;
    setShowing(false);
    setRevealed(null);
  }, []);

  // Shown only for the Call that is open: the revealed copy must be that Call's.
  const shown: DetailState =
    showing && revealed && state.status === "ready" && revealed.id === state.call.id ? { id, status: "ready", call: revealed } : state;
  return { state: shown, showing, show, hide, revealFailed };
}
