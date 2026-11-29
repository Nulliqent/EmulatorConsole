import { useEffect, useRef } from "react";

/** The Console's own reads (Calls, the run) are cheap and local, so a page reads them this often while it is open. */
export const LIVE_POLL_MS = 2000;

/** The Console's JSON, or a thrown error carrying the status. */
export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

/** A POST the Console accepts from its own page (the server refuses one without X-Console). */
export async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-console": "1" },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

/**
 * Runs `read` now and every `ms` while the tab is visible (not at all while it is hidden; once when it is shown
 * again). A read that is still out is not started a second time. `read` may change between renders.
 */
export function usePolling(read: () => Promise<void>, ms = LIVE_POLL_MS): void {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    let live = true;
    let busy = false;
    let id: number | undefined;
    const tick = async () => {
      if (busy || !live) return;
      busy = true;
      try {
        await latest.current();
      } finally {
        busy = false;
      }
    };
    const start = () => {
      if (id === undefined && !document.hidden) id = window.setInterval(() => void tick(), ms);
    };
    const stop = () => {
      window.clearInterval(id);
      id = undefined;
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        void tick();
        start();
      }
    };
    void tick();
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      live = false;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms]);
}
