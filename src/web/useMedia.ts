import { useSyncExternalStore } from "react";

/** Whether a media query matches now, and re-renders when it changes. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** The solid evidence pane shows beside the detail from this width (prototype: 1,700 px). */
export const WIDE = "(min-width: 1700px)";
/** Below this width the detail replaces the list (one pane at a time). */
export const NARROW = "(max-width: 1099px)";
