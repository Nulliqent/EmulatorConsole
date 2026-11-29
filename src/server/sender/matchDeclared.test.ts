import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { verdictOf } from "../../shared/verdict.js";
import { ModelIndex, type ServiceModelFile } from "../model-index/index.js";
import { matchDeclaredError } from "./classify.js";

let ddb: ServiceModelFile;
let s3: ServiceModelFile;
let sqs: ServiceModelFile;
beforeAll(async () => {
  const index = await ModelIndex.load(path.resolve(import.meta.dirname, "..", "..", "..", "data", "model-index"));
  ddb = (await index.detail("DynamoDB"))!;
  s3 = (await index.detail("S3"))!;
  sqs = (await index.detail("SQS"))!;
});

describe("matchDeclaredError", () => {
  it("reports the declared error's fault: a client error is a refusal, a server error is not", () => {
    expect(matchDeclaredError(ddb, "PutItem", 400, ["ConditionalCheckFailedException"])).toEqual({ fault: "client", by: "name" });
    expect(matchDeclaredError(ddb, "PutItem", 500, ["InternalServerError"])).toEqual({ fault: "server", by: "name" });
    expect(matchDeclaredError(sqs, "GetQueueUrl", 400, ["AWS.SimpleQueueService.NonExistentQueue"])?.fault).toBe("client");
    expect(matchDeclaredError(ddb, "PutItem", 400, ["NotAThing"])).toBeUndefined();
  });

  it("a declared server error is Unclear, not Request Rejected", () => {
    const m = matchDeclaredError(ddb, "PutItem", 500, ["InternalServerError"])!;
    expect(verdictOf({ status: 500, operation: "PutItem", errorCode: "InternalServerError", declared: true, declaredFault: m.fault })).toEqual({ kind: "unclear", reason: "declared-server" });
    const c = matchDeclaredError(ddb, "PutItem", 400, ["ConditionalCheckFailedException"])!;
    expect(verdictOf({ status: 400, operation: "PutItem", errorCode: "ConditionalCheckFailedException", declared: true, declaredFault: c.fault })?.kind).toBe("request-rejected");
  });

  it("matches a body-less error by its status (S3 HeadObject 404 is NotFound)", () => {
    expect(matchDeclaredError(s3, "HeadObject", 404, [undefined])).toEqual({ fault: "client", by: "status" });
    expect(matchDeclaredError(s3, "HeadObject", 418, [undefined])).toBeUndefined();
    // With a name to read, the name decides, not the status.
    expect(matchDeclaredError(s3, "HeadObject", 404, ["SomethingElse"])).toBeUndefined();
  });
});
