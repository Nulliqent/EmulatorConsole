import { describe, expect, it } from "vitest";
import type { CallSummary } from "../shared/calls";
import { mergeNewer, mergeOlder, mustRestart } from "./callsMerge";

const call = (id: number): CallSummary => ({ id, run: 1, startedAt: "2026-11-26T10:00:00.000Z", durationMs: 1, method: "POST", path: "/", query: "", status: 200, hidden: 0 });
const ids = (cs: CallSummary[]) => cs.map((c) => c.id);

describe("mergeNewer", () => {
  it("puts new Calls in front, newest first", () => {
    const r = mergeNewer([call(3), call(2)], { calls: [call(5), call(4)], oldestId: 2 });
    expect(ids(r.calls)).toEqual([5, 4, 3, 2]);
    expect(ids(r.added)).toEqual([5, 4]);
    expect(r.changed).toBe(true);
  });

  it("keeps a Call read twice once", () => {
    const r = mergeNewer([call(3), call(2)], { calls: [call(4), call(3)], oldestId: 2 });
    expect(ids(r.calls)).toEqual([4, 3, 2]);
    expect(ids(r.added)).toEqual([4]);
  });

  it("returns the same array when nothing is new, so nothing is drawn again", () => {
    const held = [call(3), call(2)];
    const r = mergeNewer(held, { calls: [], oldestId: 2 });
    expect(r.calls).toBe(held);
    expect(r.changed).toBe(false);
    expect(mergeNewer(held, { calls: [call(3)], oldestId: 2 }).calls).toBe(held);
  });

  it("leaves a gap in ids alone (Calls recorded out of order are still in order of id)", () => {
    const r = mergeNewer([call(10), call(2)], { calls: [call(20), call(15)], oldestId: 2 });
    expect(ids(r.calls)).toEqual([20, 15, 10, 2]);
  });

  it("drops Calls the Console removed", () => {
    const r = mergeNewer([call(5), call(4), call(3)], { calls: [call(6)], oldestId: 4 });
    expect(ids(r.calls)).toEqual([6, 5, 4]);
    // Even with nothing new, a drop is a change.
    const s = mergeNewer([call(5), call(4), call(3)], { calls: [], oldestId: 5 });
    expect(ids(s.calls)).toEqual([5]);
    expect(s.changed).toBe(true);
  });

  it("keeps only the newest `limit`", () => {
    const r = mergeNewer([call(3), call(2), call(1)], { calls: [call(5), call(4)], oldestId: 1 }, 3);
    expect(ids(r.calls)).toEqual([5, 4, 3]);
  });
});

describe("mergeOlder", () => {
  it("appends without duplicates and within the limit", () => {
    expect(ids(mergeOlder([call(5), call(4)], [call(4), call(3), call(2)]))).toEqual([5, 4, 3, 2]);
    expect(ids(mergeOlder([call(5), call(4)], [call(3), call(2)], 3))).toEqual([5, 4, 3]);
  });
});

describe("mustRestart", () => {
  it("is true when the Console restarted or the Calls were cleared since the last read", () => {
    const known = { instance: "a", clears: 0 };
    expect(mustRestart(known, { instance: "a", clears: 0 })).toBe(false);
    expect(mustRestart(known, { instance: "b", clears: 0 })).toBe(true);
    expect(mustRestart(known, { instance: "a", clears: 1 })).toBe(true);
    expect(mustRestart(null, { instance: "a", clears: 1 })).toBe(false);
  });
});
