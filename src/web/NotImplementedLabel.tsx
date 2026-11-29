import type { ImplementationLabel } from "../shared/models";
import { labelNote, type LabelEvidence } from "../shared/labelEvidence";
import { S } from "./strings";

/**
 * The note a page adds after an operation's "Not implemented in {version}" label, learned from this run's Calls:
 * "Label may be out of date" after a 2xx, "Confirmed in this run" after a 501. Nothing for any other label, or when
 * the run's Calls showed nothing.
 *
 * How a page uses it (Find, Services, Operations): call `useLabelEvidence()` once for the page, and put `LabelNote`
 * beside each label with the operation's `implementation` from the Service Model index and
 * `evidence(serviceSlug, operationName)`. `LabelNote` only displays; it does not fetch.
 */
export function LabelNote({ label, evidence }: { label: ImplementationLabel; evidence: LabelEvidence | undefined }) {
  const note = labelNote(label, evidence);
  if (!note) return null;
  return (
    <span className="label-note" data-note={note}>
      {note === "out-of-date" ? S.labelOutOfDate : S.labelConfirmed}
    </span>
  );
}
