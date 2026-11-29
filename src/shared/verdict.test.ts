import { describe, expect, it } from "vitest";
import { labelNote, observeLabel } from "./labelEvidence.js";
import { isFailed, verdictOf } from "./verdict.js";

describe("verdictOf", () => {
  it("gives a successful Call no Verdict", () => {
    expect(verdictOf({ status: 200, operation: "PutItem" })).toBeUndefined();
    expect(verdictOf({ status: 204 })).toBeUndefined();
    expect(verdictOf({ status: 301 })).toBeUndefined();
  });

  it("is Request Rejected for an error the operation declares", () => {
    expect(verdictOf({ status: 400, operation: "GetQueueUrl", errorCode: "AWS.SimpleQueueService.NonExistentQueue", declared: true, emulatorGap: false })).toEqual({ kind: "request-rejected", reason: "declared" });
  });

  it("is an Emulator Gap for 501, UnknownService and InvalidAction for a modelled operation", () => {
    expect(verdictOf({ status: 501, operation: "X", errorCode: "NotImplemented", emulatorGap: true })).toEqual({ kind: "emulator-gap", reason: "not-implemented" });
    expect(verdictOf({ status: 404, errorCode: "UnknownService", emulatorGap: true })).toEqual({ kind: "emulator-gap", reason: "unknown-service" });
    expect(verdictOf({ status: 400, operation: "X", errorCode: "InvalidAction", emulatorGap: true })).toEqual({ kind: "emulator-gap", reason: "invalid-action" });
  });

  it("takes the Gap even when the operation could not be identified (a bare 501)", () => {
    expect(verdictOf({ status: 501, emulatorGap: true })).toEqual({ kind: "emulator-gap", reason: "not-implemented" });
  });

  it("is Unclear for an error the model does not declare", () => {
    expect(verdictOf({ status: 500, operation: "PutRule", errorCode: "InternalFailure", declared: false, emulatorGap: false })).toEqual({ kind: "unclear", reason: "undeclared" });
    expect(verdictOf({ status: 400, operation: "PutRule", errorCode: "ValidationError", declared: false })).toEqual({ kind: "unclear", reason: "undeclared" });
  });

  it("is Unclear when the response has no readable error code", () => {
    expect(verdictOf({ status: 500, operation: "PutRule" })).toEqual({ kind: "unclear", reason: "unreadable" });
  });

  it("is Unclear when the operation is not identified, whatever the code", () => {
    expect(verdictOf({ status: 404, errorCode: "ResourceNotFoundException", declared: undefined })).toEqual({ kind: "unclear", reason: "unidentified" });
    expect(verdictOf({ status: 403 })).toEqual({ kind: "unclear", reason: "unidentified" });
  });

  it("is Unclear for a signature failure, with its own reason", () => {
    expect(verdictOf({ status: 403, operation: "ListBuckets", errorCode: "SignatureDoesNotMatch", declared: false })).toEqual({ kind: "unclear", reason: "signature" });
  });

  it("is Unclear when nothing answered", () => {
    expect(verdictOf({ status: 0, error: "emulator-unreachable" })).toEqual({ kind: "unclear", reason: "no-answer" });
    expect(verdictOf({ status: 0, error: "client-aborted" })).toEqual({ kind: "unclear", reason: "aborted" });
    expect(verdictOf({ status: 0 })).toEqual({ kind: "unclear", reason: "no-answer" });
  });

  it("counts an error code on a redirect as a failure", () => {
    expect(isFailed({ status: 301, errorCode: "PermanentRedirect" })).toBe(true);
    expect(isFailed({ status: 200 })).toBe(false);
  });
});

describe("the runtime label rule", () => {
  it("a 501 NotImplemented confirms, any 2xx contradicts, a 4xx proves nothing", () => {
    expect(observeLabel({ status: 501, errorCode: "NotImplemented" })).toBe("confirmed");
    expect(observeLabel({ status: 200 })).toBe("contradicted");
    expect(observeLabel({ status: 204 })).toBe("contradicted");
    expect(observeLabel({ status: 400, errorCode: "ValidationException" })).toBeUndefined();
    expect(observeLabel({ status: 404, errorCode: "ResourceNotFoundException" })).toBeUndefined();
    expect(observeLabel({ status: 501, errorCode: "SomethingElse" })).toBeUndefined();
    expect(observeLabel({ status: 500, errorCode: "NotImplemented" })).toBeUndefined();
  });

  it("only a not-implemented label gets a note", () => {
    expect(labelNote("not-implemented", "contradicted")).toBe("out-of-date");
    expect(labelNote("not-implemented", "confirmed")).toBe("confirmed");
    expect(labelNote("not-implemented", undefined)).toBeUndefined();
    expect(labelNote("implemented", "contradicted")).toBeUndefined();
    expect(labelNote("not-in-emulator", "confirmed")).toBeUndefined();
  });
});
