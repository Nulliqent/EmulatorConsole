import type { MarkerPoint } from "./callView";

/**
 * The Markers of this run, for the Marker strips between Calls and the Latest Marker on Current run. Markers arrive
 * with ticket #13; until then there are none, and #13 replaces this body (the pages already draw what it returns).
 */
export function useMarkers(): MarkerPoint[] {
  return [];
}
