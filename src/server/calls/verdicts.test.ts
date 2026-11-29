import { describe, expect, it } from "vitest";
import type { CallDetail } from "../../shared/calls.js";
import { CallStore } from "./store.js";

type Over = Partial<Omit<CallDetail, "id" | "run" | "verdict">>;
const call = (over: Over = {}) => ({
  startedAt: "2026-11-26T10:00:00.000Z", durationMs: 1, method: "POST", path: "/", query: "", status: 200, hidden: 0,
  request: { headers: [] as [string, string][], body: { kind: "none" as const, size: 0 } },
  response: { headers: [] as [string, string][], body: { kind: "none" as const, size: 0 } },
  ...over,
});
const sqs = { sdkId: "SQS", slug: "sqs" };

describe("the store gives each failed Call its Verdict", () => {
  it("sets it on the summary and the Call, and leaves successes without one", () => {
    const store = new CallStore();
    const ok = store.add({ call: call({ service: sqs, operation: "SendMessage" }) });
    const bad = store.add({ call: call({ service: sqs, operation: "GetQueueUrl", status: 400, errorCode: "AWS.SimpleQueueService.NonExistentQueue", declared: true, emulatorGap: false }) });
    expect(ok.verdict).toBeUndefined();
    expect(bad.verdict).toEqual({ kind: "request-rejected", reason: "declared" });
    expect(store.get(bad.id)?.verdict).toEqual({ kind: "request-rejected", reason: "declared" });
    expect(store.list().calls.map((c) => c.verdict?.kind)).toEqual(["request-rejected", undefined]);
  });

  it("counts failed Calls, per run when asked", () => {
    const store = new CallStore();
    store.add({ call: call({ status: 500 }) });
    store.add({ call: call() });
    store.startRun("2026-11-26T11:00:00.000Z");
    store.add({ call: call({ status: 501, errorCode: "NotImplemented", emulatorGap: true }) });
    expect(store.list().failed).toBe(2);
    expect(store.list({ run: 1 }).failed).toBe(1);
    expect(store.list({ limit: 1 }).failed).toBe(2);
  });
});

describe("the runtime label rule", () => {
  it("501 NotImplemented confirms, a 2xx contradicts for good, a 4xx proves nothing", () => {
    const store = new CallStore();
    const stub = { service: { sdkId: "RDS", slug: "rds" }, operation: "DescribeDBProxyEndpoints" };
    store.add({ call: call({ ...stub, status: 400, errorCode: "ValidationError" }) });
    expect(store.labelEvidence().operations).toEqual([]);
    store.add({ call: call({ ...stub, status: 501, errorCode: "NotImplemented", emulatorGap: true }) });
    expect(store.labelEvidenceFor("rds", "DescribeDBProxyEndpoints")).toBe("confirmed");
    store.add({ call: call({ ...stub, status: 200 }) });
    expect(store.labelEvidenceFor("rds", "DescribeDBProxyEndpoints")).toBe("contradicted");
    store.add({ call: call({ ...stub, status: 501, errorCode: "NotImplemented", emulatorGap: true }) });
    expect(store.labelEvidenceFor("rds", "DescribeDBProxyEndpoints")).toBe("contradicted");
  });

  it("belongs to the run: it survives Clear Calls and does not carry into the next run", () => {
    const store = new CallStore();
    store.add({ call: call({ service: sqs, operation: "PurgeQueue", status: 501, errorCode: "NotImplemented", emulatorGap: true }) });
    store.clear();
    expect(store.labelEvidence()).toEqual({ run: 1, operations: [{ service: "sqs", operation: "PurgeQueue", evidence: "confirmed" }] });
    store.startRun("2026-11-26T11:00:00.000Z");
    expect(store.labelEvidence()).toEqual({ run: 2, operations: [] });
  });

  it("ignores Calls the Console could not identify", () => {
    const store = new CallStore();
    store.add({ call: call({ status: 200 }) });
    expect(store.labelEvidence().operations).toEqual([]);
  });
});

describe("the run overview", () => {
  it("lists failed Calls, services seen and earlier runs", () => {
    const store = new CallStore();
    store.add({ call: call({ service: sqs, operation: "GetQueueUrl", startedAt: "2026-11-26T10:00:01.000Z", status: 400, errorCode: "X", declared: true }) });
    store.startRun("2026-11-26T11:00:00.000Z");
    store.add({ call: call({ service: sqs, operation: "SendMessage", startedAt: "2026-11-26T11:00:02.000Z", region: "us-east-1" }) });
    store.add({ call: call({ service: { sdkId: "S3", slug: "s3" }, operation: "PutObject", startedAt: "2026-11-26T11:00:03.000Z", status: 500 }) });
    const o = store.overview();
    expect(o.run.id).toBe(2);
    expect([o.calls, o.failed]).toEqual([2, 1]);
    expect(o.failedCalls.map((c) => c.operation)).toEqual(["PutObject"]);
    expect(o.services.map((s) => s.slug)).toEqual(["s3", "sqs"]);
    expect(o.earlier.map((e) => [e.run.id, e.calls, e.failed, e.lastAt])).toEqual([[1, 1, 1, "2026-11-26T10:00:01.000Z"]]);
  });
});
