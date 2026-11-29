import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { CallSummary } from "../../shared/calls";
import { CALL_LIMIT } from "../../shared/calls";
import { useAnnounce } from "../announce";
import { buildRows, isFiltering, matchesFilter, NO_FILTER, operationLabel, type CallFilter } from "../callView";
import { CallDetailPane, EvidencePane } from "../CallPanes";
import { Strip, StripList } from "../CallStrip";
import { useCallDetail, useCallsFeed } from "../callsFeed";
import { formatTime } from "../format";
import { useMarkers } from "../markers";
import { Link, useRouter } from "../router";
import { S } from "../strings";
import { readLocal, writeLocal } from "../storage";
import { NARROW, useMedia, WIDE } from "../useMedia";
import { useWaitingCalls } from "../waiting";

const WIDTH_KEY = "console.callsListWidth";
const DEFAULT_WIDTH = 460;
const MIN_WIDTH = 320;
const MAX_WIDTH = 720;
const clampWidth = (w: number) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(w)));
/** Announcing "N new Calls" at most this often (accessibility doc). */
const ANNOUNCE_EVERY_MS = 5000;

function filterFromSearch(search: string): CallFilter | null {
  const p = new URLSearchParams(search);
  const q = p.get("q");
  const run = p.get("run");
  if (q === null && run === null) return null;
  return { ...NO_FILTER, text: q ?? "", run: run ?? "" };
}

/** The Calls place: strips on the left, the Call on the right (and at 1,700 px the evidence beside it). */
export function CallsPage({ id }: { id: number | null }) {
  const { pathname, search, navigate } = useRouter();
  const say = useAnnounce();
  const markers = useMarkers();
  const wide = useMedia(WIDE);
  const narrow = useMedia(NARROW);
  const [filter, setFilter] = useState<CallFilter>(() => filterFromSearch(search) ?? NO_FILTER);
  const [listWidth, setListWidth] = useState(() => clampWidth(Number(readLocal(WIDTH_KEY)) || DEFAULT_WIDTH));
  const [newAbove, setNewAbove] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);

  const bay = useRef<HTMLDivElement>(null);
  const split = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const clearButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const focusDetail = useRef<number | null>(null); // the Call the Developer opened: focus goes to its heading once it is read
  const searchRef = useRef<HTMLInputElement>(null);
  const emptyHeading = useRef<HTMLHeadingElement>(null);
  const focusEmpty = useRef(false);
  const waiting = useWaitingCalls();
  const returnToStrip = useRef<number | null>(null); // Escape or Back from a Call: focus goes back to its strip
  const anchor = useRef<{ id: number; top: number; added: number } | null>(null);
  const idRef = useRef(id);
  idRef.current = id;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const said = useRef({ last: 0, queued: 0, timer: undefined as number | undefined });

  useEffect(() => {
    document.title = `${S.callsTitle} · ${S.appName}`;
  }, []);

  // A link from elsewhere ("Other PutRule Calls", "Show its Calls") sets the filter through the address.
  useEffect(() => {
    const next = filterFromSearch(search);
    if (next) {
      setFilter(next);
      navigate(pathname, { replace: true });
    }
  }, [search, pathname, navigate]);

  const onArrive = useCallback(
    (added: CallSummary[]) => {
      const mine = added.filter((c) => matchesFilter(c, filterRef.current));
      if (mine.length === 0) return;
      // New Calls join the list without moving the strip the Developer is on (C3): note where it is now, and the
      // layout effect below puts the scroll back after the new strips are in.
      const el = bay.current;
      if (el) {
        const selected = idRef.current !== null ? el.querySelector<HTMLElement>(`[data-call-id="${idRef.current}"]`) : null;
        const reference = selected ?? (el.scrollTop > 2 ? el.querySelector<HTMLElement>("a.strip") : null);
        if (reference) anchor.current = { id: Number(reference.dataset.callId), top: reference.getBoundingClientRect().top, added: (anchor.current?.added ?? 0) + mine.length };
      }
      const failed = mine.find((c) => c.verdict);
      if (failed) {
        say(S.failedCallAnnounce(operationLabel(failed), failed.status));
        return;
      }
      const s = said.current;
      s.queued += mine.length;
      if (s.timer === undefined) {
        const wait = Math.max(0, s.last + ANNOUNCE_EVERY_MS - Date.now());
        s.timer = window.setTimeout(() => {
          s.timer = undefined;
          s.last = Date.now();
          say(S.newCalls(s.queued));
          s.queued = 0;
        }, wait);
      }
    },
    [say],
  );
  useEffect(() => () => window.clearTimeout(said.current.timer), []);

  const { feed, readMore, clear } = useCallsFeed(onArrive);
  const empty = feed.loaded && feed.total === 0 && feed.calls.length === 0;
  const detail = useCallDetail(id);
  const reveal = useMemo(
    () => ({ showing: detail.showing, show: () => void detail.show(), hide: detail.hide, failed: detail.revealFailed }),
    [detail.showing, detail.show, detail.hide, detail.revealFailed],
  );

  const visible = useMemo(() => feed.calls.filter((c) => matchesFilter(c, filter)), [feed.calls, filter]);
  const rows = useMemo(() => buildRows(visible, feed.runs, markers), [visible, feed.runs, markers]);

  // After new strips are in the list, put the strip the Developer was on back where it was.
  useLayoutEffect(() => {
    const a = anchor.current;
    const el = bay.current;
    if (!a || !el) return;
    anchor.current = null;
    const ref = el.querySelector<HTMLElement>(`[data-call-id="${a.id}"]`);
    if (!ref) return;
    el.scrollTop += ref.getBoundingClientRect().top - a.top;
    if (el.scrollTop > 2) setNewAbove((n) => n + a.added);
  }, [feed.calls]);

  const onScroll = () => {
    if ((bay.current?.scrollTop ?? 0) <= 2) setNewAbove(0);
  };

  // Focus rules (keyboard map): opening a Call moves focus to its heading; Escape or Back returns it to the strip.
  useEffect(() => {
    // `detail.state.id` is the Call the state describes: right after the address changes it is still the previous one.
    if (focusDetail.current !== null && focusDetail.current === id && detail.state.id === id && detail.state.status !== "loading") {
      focusDetail.current = null;
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [id, detail.state]);
  const openCall = useCallback((c: CallSummary) => {
    focusDetail.current = c.id;
  }, []);
  useEffect(() => {
    if (id === null && returnToStrip.current !== null) {
      bay.current?.querySelector<HTMLElement>(`[data-call-id="${returnToStrip.current}"]`)?.focus();
      returnToStrip.current = null;
    }
  }, [id, feed.loaded]);

  // Opening the page on a Call (a link, a reload) shows its strip.
  const scrolledToSelected = useRef(false);
  useEffect(() => {
    if (!feed.loaded || scrolledToSelected.current || id === null) return;
    scrolledToSelected.current = true;
    bay.current?.querySelector<HTMLElement>(`[data-call-id="${id}"]`)?.scrollIntoView({ block: "nearest" });
  }, [feed.loaded, id]);

  useEffect(() => {
    if (focusEmpty.current && empty) {
      focusEmpty.current = false;
      emptyHeading.current?.focus();
    }
  }, [empty]);

  const escapeToStrip = () => {
    if (id === null) return;
    if (narrow) {
      returnToStrip.current = id;
      navigate("/calls");
    } else {
      bay.current?.querySelector<HTMLElement>(`[data-call-id="${id}"]`)?.focus();
    }
  };

  // "12 Calls" after typing stops for 500 ms.
  // Only a change of the filter says it: not the first load, new Calls, or a Clear Calls.
  const first = useRef(true);
  const visibleCount = useRef(0);
  visibleCount.current = visible.length;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = window.setTimeout(() => say(S.callsCount(visibleCount.current)), 500);
    return () => window.clearTimeout(t);
  }, [filter, say]);

  // The Call that was open is gone (cleared, or removed to keep the latest 5,000): back to the list.
  useEffect(() => {
    if (detail.state.status === "gone" && feed.loaded && feed.calls.length === 0) navigate("/calls", { replace: true });
  }, [detail.state.status, feed.loaded, feed.calls.length, navigate]);

  // ---- clear ----
  const openConfirm = () => {
    setClearFailed(false);
    setConfirming(true);
  };
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (confirming && !d.open) {
      d.showModal();
      cancelButton.current?.focus(); // C9: Cancel is focused, and nothing is the default
    }
  }, [confirming]);
  const closeConfirm = () => {
    dialog.current?.close();
    setConfirming(false);
    clearButton.current?.focus();
  };
  const doClear = async () => {
    const n = await clear();
    if (n === null) {
      setClearFailed(true);
      say(S.clearFailed, "assertive");
      return;
    }
    dialog.current?.close();
    setConfirming(false);
    focusEmpty.current = true; // the Clear button is disabled now: focus goes to the empty state's heading
    say(S.callsCleared(n));
    if (id !== null) navigate("/calls", { replace: true });
  };

  // ---- divider ----
  const [splitWidth, setSplitWidth] = useState(0);
  useEffect(() => {
    const el = split.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setSplitWidth(el.getBoundingClientRect().width));
    ro.observe(el);
    setSplitWidth(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, [feed.loaded, empty]);
  // The CSS caps the list at 60% of the panes (40% beside the evidence pane): the value the separator reports is the width it has.
  const cap = splitWidth > 0 ? Math.max(MIN_WIDTH, Math.floor(splitWidth * (wide ? 0.4 : 0.6)) - 10) : MAX_WIDTH;
  const effective = Math.min(listWidth, cap);
  const resize = (w: number) => {
    const v = Math.min(clampWidth(w), MAX_WIDTH);
    setListWidth(v);
    writeLocal(WIDTH_KEY, String(v));
  };
  const onDividerKey = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === "ArrowLeft") resize(effective - step);
    else if (e.key === "ArrowRight") resize(effective + step);
    else if (e.key === "Enter") resize(DEFAULT_WIDTH);
    else return;
    e.preventDefault();
  };
  const dragging = useRef(false);
  const onDividerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onDividerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging.current && split.current) resize(e.clientX - split.current.getBoundingClientRect().left);
  };
  const onDividerUp = (e: PointerEvent<HTMLDivElement>) => {
    dragging.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  // ---- filter controls ----
  const regions = useMemo(() => [...new Set(feed.calls.map((c) => c.region).filter((r): r is string => Boolean(r)))].sort(), [feed.calls]);
  const services = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of feed.calls) if (c.service) m.set(c.service.slug, c.service.sdkId);
    return [...m].sort((a, b) => a[1].localeCompare(b[1]));
  }, [feed.calls]);
  const runsWithCalls = useMemo(() => [...new Set(feed.calls.map((c) => c.run))].sort((a, b) => b - a), [feed.calls]);
  const failedCount = filter.run ? feed.calls.filter((c) => c.verdict && String(c.run) === filter.run).length : feed.failed;
  const filtering = isFiltering(filter);
  const currentRun = feed.runs.at(-1);
  const currentEmpty = feed.loaded && currentRun !== undefined && feed.calls.length > 0 && !feed.calls.some((c) => c.run === currentRun.id);

  const jumpToNew = () => {
    bay.current?.scrollTo({ top: 0 });
    setNewAbove(0);
    bay.current?.querySelector<HTMLElement>("a.strip")?.focus();
  };

  return (
    <div className="calls-page">
      <div className="head">
        <div>
          <h1 tabIndex={-1}>{S.callsTitle}</h1>
          {currentRun && <p className="sub">{S.runFirstSeen(formatTime(currentRun.startedAt))}</p>}
        </div>
        <div className="grow" />
        {newAbove > 0 && (
          <button type="button" className="btn primary" onClick={jumpToNew} data-testid="new-calls">
            {S.newCalls(newAbove)}
          </button>
        )}
        {!narrow && feed.loaded && !empty && (
          <button type="button" className="btn" onClick={() => resize(DEFAULT_WIDTH)}>
            {S.resetPanes}
          </button>
        )}
        <button type="button" className="btn" ref={clearButton} onClick={openConfirm} disabled={empty || !feed.loaded}>
          {S.clearCalls}
        </button>
      </div>

      {feed.failedRead && !feed.loaded && <p className="muted" role="alert">{S.callsReadFailed}</p>}
      {!feed.loaded && !feed.failedRead && <p className="muted" role="status">{S.callsReading}</p>}

      {empty ? (
        <div className="panel pad" data-testid="calls-empty">
          <h2 tabIndex={-1} ref={emptyHeading}>{S.noCallsRecorded}</h2>
          <p className="muted" style={{ marginTop: 4 }}>{S.noCallsText}</p>
          <div className="acts" style={{ marginTop: 12 }}>
            <Link to="/setup/gateway" className="btn primary">{S.setUpGateway}</Link>
          </div>
        </div>
      ) : (
        feed.loaded && (
          <div className="split" data-open={id !== null ? "detail" : "list"} ref={split} style={{ "--list-w": `${listWidth}px` } as CSSProperties}>
            <section className="bay" aria-label={S.callsTitle}>
              <div className="filterbar glass" role="group" aria-label={S.filterCalls}>
                <input
                  ref={searchRef}
                  type="search"
                  placeholder={S.filterCalls}
                  aria-label={S.filterCalls}
                  autoComplete="off"
                  value={filter.text}
                  onChange={(e) => setFilter({ ...filter, text: e.target.value })}
                />
                <button type="button" className="chip" aria-pressed={filter.failedOnly} onClick={() => setFilter({ ...filter, failedOnly: !filter.failedOnly })}>
                  {S.failedChip}
                  <span className="n" data-testid="failed-count">{failedCount}</span>
                </button>
                <select className="chip" aria-label={S.regionFilterLabel} value={filter.region} onChange={(e) => setFilter({ ...filter, region: e.target.value })}>
                  <option value="">{S.allRegions}</option>
                  {regions.map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
                <select className="chip" aria-label={S.serviceFilterLabel} value={filter.service} onChange={(e) => setFilter({ ...filter, service: e.target.value })}>
                  <option value="">{S.allServices}</option>
                  {services.map(([slug, name]) => (
                    <option key={slug} value={slug}>{name}</option>
                  ))}
                </select>
                {(runsWithCalls.length > 1 || filter.run !== "") && (
                  <select className="chip" aria-label={S.runFilterLabel} value={filter.run} onChange={(e) => setFilter({ ...filter, run: e.target.value })}>
                    <option value="">{S.allRuns}</option>
                    {[...new Set([...runsWithCalls, ...(filter.run ? [Number(filter.run)] : [])])].sort((a, b) => b - a).map((r) => (
                      <option key={r} value={String(r)}>{S.runOption(r, formatTime(feed.runs.find((x) => x.id === r)?.startedAt ?? ""))}</option>
                    ))}
                  </select>
                )}
              </div>

              <div className="baylist" ref={bay} onScroll={onScroll} data-selected={id !== null}>
              {waiting.map((w) => (
                <div key={w.id} className="strip waiting" data-testid="waiting-strip">
                  <span className="holder h-W" aria-hidden="true">…</span>
                  <span className="o"><b>{w.operation ?? `${w.method} ${w.path}`}</b></span>
                  <span className="st">{S.waiting}</span>
                </div>
              ))}
              {currentEmpty && <p className="listnote" data-testid="run-empty-note">{S.noCallsRecorded}</p>}
              {visible.length === 0 ? (
                <div className="nomatch" data-testid="no-match">
                  <p>{filter.text.trim() ? S.noCallsMatch(filter.text.trim()) : S.noCallsMatchFilters}</p>
                  <p className="on">{[filter.failedOnly && S.failedChip, filter.region, filter.service && (services.find(([s]) => s === filter.service)?.[1] ?? filter.service), filter.run && S.runOption(Number(filter.run), formatTime(feed.runs.find((r) => String(r.id) === filter.run)?.startedAt ?? ""))].filter(Boolean).join(" · ")}</p>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setFilter(NO_FILTER);
                      searchRef.current?.focus();
                    }}
                  >
                    {S.clearFilter}
                  </button>
                </div>
              ) : (
                <StripList ids={visible.map((c) => c.id)} selectedId={id}>
                  {(tabbableId) =>
                    rows.map((row) =>
                      row.type === "call" ? (
                        <Strip key={row.key} call={row.call} selected={row.call.id === id} tabbable={row.call.id === tabbableId} onOpen={openCall} />
                      ) : row.type === "marker" ? (
                        <div key={row.key} className="markerstrip" data-testid="marker-strip">
                          <b>{S.markerWord}</b> {S.markerStrip(formatTime(row.marker.at))}
                        </div>
                      ) : (
                        <h2 key={row.key} className="runhead">
                          {row.current ? S.runHeadingCurrent(formatTime(row.run.startedAt)) : S.runHeadingEarlier(formatTime(row.run.startedAt), row.lastAt ? formatTime(row.lastAt) : "")}
                        </h2>
                      ),
                    )
                  }
                </StripList>
              )}

              {filtering && feed.more && <p className="listnote">{S.filteringRead(feed.calls.length)}</p>}
              {feed.more && (
                <p>
                  <button type="button" className="btn" onClick={() => void readMore()}>{S.readMore(feed.calls.length)}</button>
                </p>
              )}
              {feed.limitReached && feed.total >= CALL_LIMIT && <p className="listnote" data-testid="limit-note">{S.callLimitNote}</p>}
              {feed.headersOnly && <p className="listnote" data-testid="headers-only-note">{S.headersOnlyNote}</p>}
              {feed.refusedFromBrowser && feed.refusedFromBrowser.count > 0 && feed.refusedFromBrowser.lastAt && (
                <p className="listnote">{S.refusedFromBrowser(feed.refusedFromBrowser.count, formatTime(feed.refusedFromBrowser.lastAt))}</p>
              )}
              <p className="listnote">
                {S.missingCall} <Link to="/setup/gateway">{S.setUpGateway}</Link>.
              </p>
              </div>
            </section>

            <div
              className="divider"
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label={S.resizeList}
              aria-valuemin={MIN_WIDTH}
              aria-valuemax={Math.min(MAX_WIDTH, cap)}
              aria-valuenow={effective}
              onKeyDown={onDividerKey}
              onPointerDown={onDividerDown}
              onPointerMove={onDividerMove}
              onPointerUp={onDividerUp}
              onPointerCancel={onDividerUp}
              data-testid="divider"
            />

            {id === null ? (
              <aside className="detail" aria-label={S.callDetail}>
                <p className="empty">{S.selectCall}</p>
              </aside>
            ) : (
              <CallDetailPane
                state={detail.state}
                reveal={reveal}
                wide={wide}
                headingRef={headingRef}
                onEscape={escapeToStrip}
                onBack={() => (returnToStrip.current = id)}
              />
            )}
            {wide && id !== null && (
              <EvidencePane state={detail.state} reveal={reveal} onEscape={escapeToStrip} />
            )}
          </div>
        )
      )}

      <dialog ref={dialog} role="alertdialog" aria-labelledby="clear-title" aria-describedby="clear-text" onCancel={() => setConfirming(false)} onClose={() => setConfirming(false)}>
        <div className="dlg">
          <h2 id="clear-title">{S.clearDialogTitle}</h2>
          <p id="clear-text" className="muted">{S.clearDialogText}</p>
          {clearFailed && <p className="copy-failed" role="alert">{S.clearFailed}</p>}
          <div className="row">
            <button type="button" className="btn" ref={cancelButton} onClick={closeConfirm}>{S.cancel}</button>
            <button type="button" className="btn" onClick={() => void doClear()}>{S.clear}</button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
