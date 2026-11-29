// The Verdict rules (GLOSSARY: Verdict; decisions.md: the Emulator Gap rule). Pure, so the server applies them to the
// recorded facts and tests read them without a browser. A successful Call has no Verdict.

export type VerdictKind = "request-rejected" | "emulator-gap" | "unclear";

/**
 * Why the Call got its Verdict; the UI turns it into the sentence from the copy deck.
 * - `declared`: the operation's model defines this error (Request Rejected)
 * - `declared-server`: the model declares the error, but as a server fault (DynamoDB InternalServerError), so it is not a refused request
 * - `not-implemented`, `unknown-service`, `invalid-action`: the Emulator Gap rule (501, UnknownService 404, InvalidAction for a modelled operation)
 * - `undeclared`: the operation is known, and its model does not define this error
 * - `unreadable`: the operation is known, but no error code could be read from the response
 * - `signature`: the Emulator refused the signature (the Gateway may have changed what was signed)
 * - `unidentified`: the Console could not tell which operation this was
 * - `no-answer`, `aborted`: no response to read (the Emulator did not answer, or the caller left first)
 */
export type VerdictReason = "declared" | "declared-server" | "not-implemented" | "unknown-service" | "invalid-action" | "undeclared" | "unreadable" | "signature" | "unidentified" | "no-answer" | "aborted";

export type Verdict = { kind: VerdictKind; reason: VerdictReason };

/** The recorded facts a Verdict is drawn from. */
export type VerdictFacts = {
  status: number;
  error?: "emulator-unreachable" | "client-aborted";
  errorCode?: string;
  declared?: boolean;
  declaredFault?: "client" | "server";
  emulatorGap?: boolean;
  operation?: string;
};

const SIGNATURE_ERRORS = new Set(["SignatureDoesNotMatch", "InvalidSignatureException", "IncompleteSignature", "InvalidClientTokenId", "UnrecognizedClientException", "AuthFailure"]);

const bare = (code: string | undefined) => code?.split(":")[0]?.split("#").pop();

/** Whether a Call failed: no answer, an error status, or an error code on the wire. */
export function isFailed(facts: VerdictFacts): boolean {
  return facts.error !== undefined || facts.status === 0 || facts.status >= 400 || facts.errorCode !== undefined;
}

/** The Verdict for a recorded Call, or undefined when the Call succeeded. */
export function verdictOf(facts: VerdictFacts): Verdict | undefined {
  if (!isFailed(facts)) return undefined;
  if (facts.error === "client-aborted") return { kind: "unclear", reason: "aborted" };
  if (facts.error !== undefined || facts.status === 0) return { kind: "unclear", reason: "no-answer" };
  const code = bare(facts.errorCode);
  if (facts.emulatorGap) {
    return { kind: "emulator-gap", reason: code === "UnknownService" ? "unknown-service" : code === "InvalidAction" ? "invalid-action" : "not-implemented" };
  }
  if (code && SIGNATURE_ERRORS.has(code)) return { kind: "unclear", reason: "signature" };
  if (facts.operation === undefined) return { kind: "unclear", reason: "unidentified" };
  if (facts.declared === true && facts.declaredFault === "server") return { kind: "unclear", reason: "declared-server" };
  if (facts.declared === true) return { kind: "request-rejected", reason: "declared" };
  if (facts.declared === false) return { kind: "unclear", reason: "undeclared" };
  return { kind: "unclear", reason: "unreadable" };
}
