import { useEffect, useState } from "react";
import type { RunResponse } from "../shared/calls";
import type { LabelEvidence, LabelEvidenceResponse } from "../shared/labelEvidence";
import { labelKey } from "../shared/labelEvidence";
import { getJson, usePolling } from "./polling";

/** The current Emulator Run at a glance, read now and while the page is open. `null` until the first answer. */
export function useRunOverview(): { run: RunResponse | null; failed: boolean } {
  const [run, setRun] = useState<RunResponse | null>(null);
  const [failed, setFailed] = useState(false);
  usePolling(async () => {
    try {
      setRun(await getJson<RunResponse>("/api/run"));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  });
  return { run, failed };
}

/**
 * What this run's Calls showed about "Not implemented" labels: a 501 confirms one, a 2xx makes it "out of date".
 * Returns a lookup by service slug and operation name. Read when the page opens, and again when `refreshKey` changes.
 */
export function useLabelEvidence(refreshKey?: unknown): (service: string, operation: string) => LabelEvidence | undefined {
  const [evidence, setEvidence] = useState<Map<string, LabelEvidence>>(new Map());
  useEffect(() => {
    let live = true;
    getJson<LabelEvidenceResponse>("/api/labels").then(
      (r) => live && setEvidence(new Map(r.operations.map((o) => [labelKey(o.service, o.operation), o.evidence]))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [refreshKey]);
  return (service, operation) => evidence.get(labelKey(service, operation));
}
