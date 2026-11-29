// "Not implemented in 1.0.509" labels are learned at runtime (decision of 2026-11-26, issue #10): the labels describe
// Emulator 1.0.509, but the Emulator that runs may be newer. What a Call answered, for a labelled operation, tells
// whether the label holds in this run.
//  - 501 NotImplemented confirms the label for the run.
//  - Any 2xx marks it "Label may be out of date".
//  - A 4xx proves nothing: stubs with pre-checks also answer 400 or 404.
import type { ImplementationLabel } from "./models.js";

export type LabelEvidence = "confirmed" | "contradicted";

/** One operation's evidence in a run. `service` is the service slug. */
export type LabelEvidenceEntry = { service: string; operation: string; evidence: LabelEvidence };

/** GET /api/labels: the evidence of the current Emulator Run. */
export type LabelEvidenceResponse = { run: number; operations: LabelEvidenceEntry[] };

export const labelKey = (service: string, operation: string): string => `${service}/${operation}`;

/** What one answered Call says about its operation's label, or undefined when it says nothing. */
export function observeLabel(call: { status: number; errorCode?: string }): LabelEvidence | undefined {
  if (call.status >= 200 && call.status < 300) return "contradicted";
  if (call.status === 501 && call.errorCode === "NotImplemented") return "confirmed";
  return undefined;
}

/**
 * What a page adds to an operation's label, given the label from the Service Model index and the run's evidence.
 * Only operations labelled "not-implemented" get a note.
 */
export function labelNote(label: ImplementationLabel, evidence: LabelEvidence | undefined): "out-of-date" | "confirmed" | undefined {
  if (label !== "not-implemented" || evidence === undefined) return undefined;
  return evidence === "contradicted" ? "out-of-date" : "confirmed";
}
