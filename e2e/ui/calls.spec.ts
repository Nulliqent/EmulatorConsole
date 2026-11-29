import { readFileSync } from "node:fs";
import path from "node:path";
import { DeleteBucketMetadataTableConfigurationCommand, GetBucketMetadataTableConfigurationCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { CreateQueueCommand, GetQueueUrlCommand, ListQueuesCommand, SQSClient } from "@aws-sdk/client-sqs";
import { GetSessionTokenCommand, STSClient } from "@aws-sdk/client-sts";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { CallsResponse } from "../../src/shared/calls.js";
import type { LabelEvidenceResponse } from "../../src/shared/labelEvidence.js";
import { BASE, consoleSees } from "./console.js";
import { restartEmulator } from "./emulator.js";

// Real SDK Calls through the e2e Gateway, read in the Console's own pages. The keys are the Emulator's own, read
// from its credentials file, and the Region is the one the Gateway page tells the Developer to use.
const GATEWAY = "http://127.0.0.1:19300";
const RUN_DIR = path.resolve(import.meta.dirname, "..", "..", ".aws", "e2e", "19297");
const REGION = "us-east-1";

function keys() {
  const lines = readFileSync(path.join(RUN_DIR, "emulator_credentials"), "utf8").split("\n");
  const pairs = lines.map((l) => /^\s*([\w.-]+)\s*=\s*(\S+)\s*$/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => [m[1]!, m[2]!] as const);
  const find = (re: RegExp) => pairs.find(([k]) => re.test(k))?.[1];
  return { accessKeyId: find(/key_?id/i) ?? pairs[0]![1], secretAccessKey: find(/secret/i) ?? pairs[1]![1] };
}
const common = () => ({ region: REGION, endpoint: GATEWAY, credentials: keys(), maxAttempts: 1 });
const sqs = () => new SQSClient(common());
const s3 = () => new S3Client({ ...common(), forcePathStyle: true });
const sts = () => new STSClient(common());

const post = (request: APIRequestContext, p: string) => request.post(`${BASE}${p}`, { headers: { origin: BASE, "x-console": "1" } });
const listCalls = async (request: APIRequestContext) => ((await (await request.get(`${BASE}/api/calls?limit=500`)).json()) as CallsResponse).calls;
const settle = (request: APIRequestContext, n: number) => expect.poll(async () => (await listCalls(request)).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(n);
const rejects = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e);

async function axeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  return results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

/**
 * An operation the Emulator answers 501 for. The "Not implemented" labels describe Emulator 1.0.509 and the image
 * builds the latest LTS, where stubs get implemented, so this probes a short list and uses the first that is still a
 * stub. With none, the tests that need a Gap say so and skip that part.
 */
const GAP_CANDIDATES = [
  { name: "GetBucketMetadataTableConfiguration", send: (bucket: string) => s3().send(new GetBucketMetadataTableConfigurationCommand({ Bucket: bucket })) },
  { name: "DeleteBucketMetadataTableConfiguration", send: (bucket: string) => s3().send(new DeleteBucketMetadataTableConfigurationCommand({ Bucket: bucket })) },
];
let gap: (typeof GAP_CANDIDATES)[number] | undefined;
async function findGap() {
  for (const c of GAP_CANDIDATES) {
    const err = (await rejects(c.send(`probe-${Date.now()}`))) as { $metadata?: { httpStatusCode?: number } } | undefined;
    if (err?.$metadata?.httpStatusCode === 501) return c;
  }
  return undefined;
}
const noGap = () => test.info().annotations.push({ type: "gap", description: "No probed stub-labelled operation answers 501 on this Emulator: the Emulator Gap checks were skipped." });

/** Clears the Calls and sends one of each kind through the Gateway: succeeded, Request Rejected, Emulator Gap, Unclear. */
async function seed(request: APIRequestContext) {
  expect((await post(request, "/api/calls/clear")).status()).toBe(200);
  const name = `calls-${Date.now()}`;
  await sqs().send(new CreateQueueCommand({ QueueName: name }));
  for (let i = 0; i < 14; i++) await sqs().send(new ListQueuesCommand({}));
  // Request Rejected: the queue is missing, an error SQS declares for GetQueueUrl.
  expect(await rejects(sqs().send(new GetQueueUrlCommand({ QueueName: `${name}-missing` })))).toBeTruthy();
  // Emulator Gap: this S3 operation is a stub on the running Emulator and answers 501.
  if (gap) expect(await rejects(gap.send(`${name}-bucket`))).toBeTruthy();
  // Unclear: S3 answers NoSuchBucket for GetObject, which the model does not declare for it.
  expect(await rejects(s3().send(new GetObjectCommand({ Bucket: `${name}-nobucket`, Key: "k" })))).toBeTruthy();
  // Hidden values: the response carries a secret key.
  await sts().send(new GetSessionTokenCommand({}));
  await settle(request, gap ? 19 : 18);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  await consoleSees(request, true);
  gap = await findGap();
  await seed(request);
});

test("each Verdict kind appears for a real Call, and the Console computed it", async ({ request }) => {
  const calls = await listCalls(request);
  const by = (op: string) => calls.find((c) => c.operation === op);
  expect(by("GetQueueUrl")?.verdict).toEqual({ kind: "request-rejected", reason: "declared" });
  if (gap) expect(by(gap.name)?.verdict).toEqual({ kind: "emulator-gap", reason: "not-implemented" });
  else noGap();
  expect(by("GetObject")?.verdict?.kind).toBe("unclear");
  expect(by("ListQueues")?.verdict).toBeUndefined();
  // The 501 confirmed the operation's "Not implemented" label for this run.
  const labels = (await (await request.get(`${BASE}/api/labels`)).json()) as LabelEvidenceResponse;
  if (gap) expect(labels.operations).toContainEqual({ service: "s3", operation: gap.name, evidence: "confirmed" });
  // Only operations the index labels "not implemented" are listed: a 2xx for ListQueues says nothing about a label.
  expect(labels.operations.find((o) => o.operation === "ListQueues")).toBeUndefined();
});

test("a failed SDK call is found, read and given a Verdict from Current run in two clicks", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Current run" })).toBeVisible();
  const strip = page.getByRole("link", { name: /^Request Rejected, GetQueueUrl, 400 / });
  await expect(strip).toBeVisible();
  await strip.click(); // click 1: the Call, in the Calls place
  await expect(page).toHaveURL(/\/calls\/\d+$/);
  const verdict = page.getByTestId("verdict");
  await expect(verdict).toContainText("Request Rejected");
  await expect(verdict).toContainText("SQS defines this error for GetQueueUrl");
  await expect(verdict).toContainText("The Console can't tell whether AWS would refuse it too.");
  await expect(page.getByTestId("call-heading")).toContainText("400");
  // The services and Failed Calls on Current run are real too.
  await page.goto("/run");
  await expect(page.getByRole("heading", { name: "Services seen in Calls" })).toBeVisible();
  await expect(page.getByRole("link", { name: "SQS" })).toBeVisible();
});

test("every Verdict reads in its own words, and strip names begin with the Verdict", async ({ page }) => {
  await page.goto("/calls");
  const gapStrip = gap ? page.getByRole("link", { name: new RegExp(`^Emulator Gap, ${gap.name}, 501 NotImplemented, `) }) : undefined;
  if (gapStrip) await expect(gapStrip).toBeVisible();
  else noGap();
  await expect(page.getByRole("link", { name: /^Request Rejected, GetQueueUrl, 400 / })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Unclear, GetObject, 404 NoSuchBucket, / })).toBeVisible();
  await expect(page.getByRole("link", { name: /^OK, ListQueues, 200, / }).first()).toBeVisible();
  // No strip's name starts with anything but a Verdict or OK.
  const names = await page.locator("a.strip").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
  expect(names.length).toBeGreaterThan(10);
  for (const n of names) expect(n).toMatch(/^(OK|Request Rejected|Emulator Gap|Unclear), /);

  if (gapStrip) {
    await gapStrip.click();
    await expect(page.getByTestId("verdict")).toContainText("The Emulator answered 501: it hasn't implemented this operation. Changing the request won't help.");
  }
  await page.getByRole("link", { name: /^Unclear, GetObject/ }).click();
  await expect(page.getByTestId("verdict")).toContainText("Unclear");
  await expect(page.getByTestId("verdict")).toContainText("could come from the Emulator or from something in the request");
});

test("at 1,440 px the response's status line and error body are visible beside the Verdict without scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/calls");
  await page.getByRole("link", { name: /^Request Rejected, GetQueueUrl/ }).click();
  const verdict = page.getByTestId("verdict");
  const status = page.getByTestId("status-line");
  const body = page.getByTestId("error-body");
  await expect(verdict).toBeVisible();
  await expect(status).toContainText("400");
  const v = (await verdict.boundingBox())!;
  const s = (await status.boundingBox())!;
  const b = (await body.boundingBox())!;
  for (const box of [v, s, b]) expect(box.y + box.height).toBeLessThanOrEqual(900);
  expect(s.x).toBeGreaterThanOrEqual(v.x + v.width - 1); // beside it, not below
  expect(s.y).toBeLessThan(v.y + v.height); // level with it
  expect(b.x).toBeGreaterThanOrEqual(v.x + v.width - 1);
  await expect(body).toContainText("QueueDoesNotExist");
});

test("arrow keys move between strips, Enter opens one, and Escape returns from the detail to its strip", async ({ page }) => {
  await page.goto("/calls");
  const strips = page.locator("a.strip");
  await strips.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(strips.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(strips.nth(2)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(strips.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(strips.last()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(strips.first()).toBeFocused();

  await page.keyboard.press("ArrowDown");
  const second = strips.nth(1);
  const id = await second.getAttribute("data-call-id");
  await page.keyboard.press("Enter"); // opens: focus goes to the detail's heading
  await expect(page).toHaveURL(new RegExp(`/calls/${id}$`));
  await expect(page.getByTestId("call-heading")).toBeFocused();
  await page.keyboard.press("Escape"); // back to the strip
  await expect(page.locator(`a.strip[data-call-id="${id}"]`)).toBeFocused();
  await expect(page.locator(`a.strip[data-call-id="${id}"]`)).toHaveAttribute("aria-current", "true");
});

test("a filter that matches nothing says so and offers Clear filter", async ({ page, request }) => {
  await page.goto("/calls");
  await expect(page.locator("a.strip").first()).toBeVisible();
  const all = await page.locator("a.strip").count();
  await page.getByRole("searchbox", { name: "Filter Calls" }).fill("putitem-nothing");
  await expect(page.getByTestId("no-match")).toContainText('No Calls match "putitem-nothing".');
  await expect(page.locator("a.strip")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filter" }).click();
  await expect(page.getByRole("searchbox", { name: "Filter Calls" })).toBeFocused();
  await expect(page.locator("a.strip")).toHaveCount(all);
  // Failed shows its count and keeps only failed Calls.
  const failed = page.getByRole("button", { name: /^Failed/ });
  const failedN = (await listCalls(request)).filter((c) => c.verdict).length;
  await expect(page.getByTestId("failed-count")).toHaveText(String(failedN));
  await failed.click();
  await expect(failed).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("a.strip")).toHaveCount(failedN);
  await failed.click();
  // Region and service filters.
  await page.getByRole("combobox", { name: "Filter by service" }).selectOption({ label: "STS" });
  await expect(page.locator("a.strip")).toHaveCount(1);
  await page.getByRole("combobox", { name: "Filter by service" }).selectOption({ label: "All services" });
  await page.getByRole("combobox", { name: "Filter by Region" }).selectOption(REGION);
  await expect(page.locator("a.strip")).toHaveCount(all);
});

test("new Calls arrive without moving the selected strip", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/calls");
  const target = page.getByRole("link", { name: /^Request Rejected, GetQueueUrl/ });
  await target.click();
  const id = await target.getAttribute("data-call-id");
  const before = (await target.boundingBox())!;
  await expect(page.locator("a.strip").first()).toBeVisible();
  const count = await page.locator("a.strip").count();
  for (let i = 0; i < 3; i++) await sqs().send(new ListQueuesCommand({}));
  await expect(page.locator("a.strip")).toHaveCount(count + 3, { timeout: 15_000 });
  const after = (await page.locator(`a.strip[data-call-id="${id}"]`).boundingBox())!;
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
  await expect(page).toHaveURL(new RegExp(`/calls/${id}$`));
  await expect(page.getByTestId("verdict")).toContainText("Request Rejected");
  // The Calls that arrived above the view are one action away.
  await expect(page.getByTestId("new-calls")).toHaveText("3 new Calls");
  await page.getByTestId("new-calls").click();
  await expect(page.getByTestId("new-calls")).toHaveCount(0);
  void request;
});

test("Show reveals a hidden value for that Call only", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/calls");
  await page.getByRole("link", { name: /^OK, GetSessionToken/ }).click();
  const row = page.getByTestId("hidden-row");
  await expect(row).toContainText("Hidden");
  const response = page.getByTestId("ev-response").locator("pre");
  await expect(response).toContainText("Hidden");
  const hiddenText = await response.innerText();
  await row.getByRole("button", { name: "Show" }).click();
  await expect(row.getByRole("button", { name: "Hide" })).toBeVisible();
  const shownText = await response.innerText();
  expect(shownText).not.toBe(hiddenText);
  expect(shownText).not.toMatch(/SecretAccessKey[^\n]*Hidden/);
  await row.getByRole("button", { name: "Hide" }).click();
  await expect(response).toHaveText(hiddenText);
  // Opening another Call hides again.
  await row.getByRole("button", { name: "Show" }).click();
  await expect(response).not.toHaveText(hiddenText);
  await page.getByRole("link", { name: /^OK, ListQueues/ }).first().click();
  await page.getByRole("link", { name: /^OK, GetSessionToken/ }).click();
  await expect(page.getByTestId("ev-response").locator("pre")).toHaveText(hiddenText);
});

test("a Show that answers late never reveals one Call's values on another Call's page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/calls/reveal", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.goto("/calls");
  await page.getByRole("link", { name: /^OK, GetSessionToken/ }).click();
  await expect(page.getByTestId("hidden-row")).toBeVisible();
  await page.getByTestId("hidden-row").getByRole("button", { name: "Show" }).click();
  await page.getByRole("link", { name: /^OK, ListQueues/ }).first().click(); // another Call opens before the reply
  await expect(page.getByTestId("call-heading")).toContainText("ListQueues");
  await page.waitForTimeout(2500);
  await expect(page.getByTestId("hidden-row")).toHaveCount(0);
  await expect(page.getByTestId("ev-response").locator("pre")).not.toContainText("SecretAccessKey");
  await expect(page.getByTestId("call-heading")).toContainText("ListQueues");
  await page.unroute("**/api/calls/reveal");
});

test("the divider resizes the list by keyboard and by pointer", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/calls");
  const divider = page.getByRole("separator", { name: "Resize Calls list" });
  await divider.focus();
  await page.keyboard.press("Enter");
  await expect(divider).toHaveAttribute("aria-valuenow", "460");
  await page.keyboard.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "476");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "412");
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "320"); // never below the minimum
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 205, box.y + 100, { steps: 5 });
  await page.mouse.up();
  const now = Number(await divider.getAttribute("aria-valuenow"));
  expect(now).toBeGreaterThan(450);
  await page.reload();
  await expect(page.getByRole("separator", { name: "Resize Calls list" })).toHaveAttribute("aria-valuenow", String(now)); // kept in this browser
  await page.getByRole("separator", { name: "Resize Calls list" }).focus();
  await page.keyboard.press("Enter");
});

test("the evidence pane is solid beside the detail at 1,700 px", async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto("/calls");
  await page.getByRole("link", { name: /^Request Rejected, GetQueueUrl/ }).click();
  const pane = page.getByRole("region", { name: "Request and response" });
  await expect(pane).toBeVisible();
  await expect(pane).toContainText("Request");
  await expect(pane.getByRole("button", { name: "Copy request" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Copy response" })).toBeVisible();
  const detail = page.getByRole("complementary", { name: "Call detail" });
  await expect(detail.getByRole("region", { name: "Request body" })).toHaveCount(0); // not drawn twice
  expect(await axeViolations(page)).toEqual([]);
});

for (const scheme of ["light", "dark"] as const) {
  test(`no axe violations on Calls, a Call and Current run, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/run");
    await expect(page.getByRole("heading", { level: 1, name: "Current run" })).toBeVisible();
    await expect(page.locator("a.strip").first()).toBeVisible();
    expect(await axeViolations(page), "/run").toEqual([]);
    await page.goto("/calls");
    await expect(page.locator("a.strip").first()).toBeVisible();
    expect(await axeViolations(page), "/calls").toEqual([]);
    for (const name of [/^Request Rejected, GetQueueUrl/, /^Emulator Gap, /, /^Unclear, GetObject/, /^OK, GetSessionToken/]) {
      await page.getByRole("link", { name }).first().click();
      await expect(page.getByTestId("call-heading")).toBeVisible();
      expect(await axeViolations(page), String(name)).toEqual([]);
    }
  });
}

test("Calls reflow to one column at 320 px, with the detail replacing the list", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const flat = async () => {
    const o = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, body: document.body.scrollWidth - document.body.clientWidth }));
    expect(o.doc).toBeLessThanOrEqual(0);
    expect(o.body).toBeLessThanOrEqual(0);
  };
  await page.goto("/calls");
  await expect(page.locator("a.strip").first()).toBeVisible();
  await flat();
  expect(await axeViolations(page), "list").toEqual([]);
  await page.getByRole("link", { name: /^Request Rejected, GetQueueUrl/ }).click();
  await expect(page.getByTestId("verdict")).toBeVisible();
  await expect(page.locator("a.strip").first()).toBeHidden(); // the detail replaces the list
  await flat();
  expect(await axeViolations(page), "detail").toEqual([]);
  // Escape (or Back) returns to the list with focus on the strip.
  const id = (await page.getByTestId("verdict").evaluate(() => location.pathname)).split("/").pop();
  await page.getByTestId("call-heading").focus();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/calls$/);
  await expect(page.locator(`a.strip[data-call-id="${id}"]`)).toBeFocused();
  await page.goto("/run");
  await flat();
  expect(await axeViolations(page), "/run").toEqual([]);
});

test("Clear Calls asks first: Cancel is focused, Escape cancels, Clear removes every Call", async ({ page, request }) => {
  await page.goto("/calls");
  const open = page.getByRole("button", { name: "Clear Calls" });
  await open.click();
  const dialog = page.getByRole("alertdialog", { name: "Clear all Calls?" });
  await expect(dialog).toContainText("The Console keeps no other copy.");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Clear", exact: true })).not.toHaveClass(/primary/);
  await page.keyboard.press("Enter"); // Enter on the focused Cancel: nothing is cleared
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  expect((await listCalls(request)).length).toBeGreaterThan(10);
  await open.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect((await listCalls(request)).length).toBeGreaterThan(10);
  await open.click();
  await dialog.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByTestId("calls-empty")).toContainText("No Calls recorded in this run.");
  await expect(page.getByRole("heading", { name: "No Calls recorded in this run." })).toBeFocused();
  await expect(page.getByRole("link", { name: "Set up the Gateway" })).toBeVisible();
  expect(await listCalls(request)).toEqual([]);
});

test("Current run with no Calls says so, and offers the Gateway and Services", async ({ page }) => {
  await page.goto("/run");
  await expect(page.getByTestId("run-empty")).toContainText("No Calls recorded in this run.");
  await expect(page.getByRole("link", { name: "Set up the Gateway" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Services" })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test("after an Emulator restart the earlier run's Calls are kept, grouped by run", async ({ page, request }) => {
  await seed(request);
  restartEmulator();
  await consoleSees(request, false, 30_000).catch(() => undefined);
  await consoleSees(request, true);
  await expect.poll(async () => (await (await request.get(`${BASE}/api/health`)).json()).emulator.restartedAt, { timeout: 60_000 }).not.toBeNull();
  await page.goto("/run");
  await expect(page.getByTestId("run-empty")).toContainText("No Calls recorded in this run.");
  await expect(page.getByTestId("earlier-runs")).toContainText("Earlier run");
  await expect(page.getByTestId("earlier-runs")).toContainText("Ended with the run");
  await page.getByRole("link", { name: "Show its Calls" }).click();
  await expect(page).toHaveURL(/\/calls$/);
  await expect(page.getByRole("heading", { level: 2, name: /^Earlier run · first seen / })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Request Rejected, GetQueueUrl/ })).toBeVisible();
  // "Show its Calls" showed that run alone. A Call in the new run lands above, under its own heading, once all runs show.
  await sqs().send(new ListQueuesCommand({}));
  await expect(page.getByRole("combobox", { name: "Filter by run" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("combobox", { name: "Filter by run" }).selectOption({ label: "All runs" });
  await expect(page.getByRole("heading", { level: 2, name: /^This run · first seen / })).toBeVisible({ timeout: 15_000 });
  // The new run's labels start again.
  const labels = (await (await request.get(`${BASE}/api/labels`)).json()) as LabelEvidenceResponse;
  expect(labels.operations).toEqual([]);
});
