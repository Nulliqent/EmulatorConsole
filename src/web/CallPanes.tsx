import { useMemo, useState, type KeyboardEvent, type Ref } from "react";
import type { CallBody, CallDetail } from "../shared/calls";
import { Breakable } from "./Breakable";
import { actionsOf, bodyNote, errorMessage, holderOf, HOLDER_TEXT, messageText, operationLabel, requestFirstLine, responseExcerpt, statusLine, verdictName, whyOf } from "./callView";
import { CopyButton } from "./CopyButton";
import { formatTime } from "./format";
import { Link } from "./router";
import { S } from "./strings";
import type { DetailState } from "./callsFeed";

type Reveal = { showing: boolean; show: () => void; hide: () => void; failed: boolean };

/** Request and response as evidence: first line, headers, body, with a Copy for each and the notes for a body not shown. */
export function Evidence({ call, reveal }: { call: CallDetail; reveal: Reveal }) {
  const [nowrap, setNowrap] = useState(false);
  // The text is built once per Call, not at every draw: a body is parsed and pretty-printed here.
  const requestText = useMemo(() => messageText(requestFirstLine(call), call.request), [call]);
  const responseText = useMemo(() => messageText(call.status === 0 ? S.noAnswer : statusLine(call.status), call.response), [call]);
  // What "Show" would put back: hidden values, and bodies the Console could not check. When every hidden thing is a
  // withheld body, the line says that, instead of counting values that were never found.
  const withheld = [call.request.body, call.response.body].filter((b) => b.kind === "withheld").length;
  const onlyWithheld = call.hidden > 0 && call.hidden <= withheld;
  return (
    <div className="ev-wrap">
      <div className="ev-tools">
        {call.hidden > 0 ? (
          <p className="hidden-row" data-testid="hidden-row">
            <b>{onlyWithheld ? S.bodyWithheld : S.hiddenShow}</b>
            {reveal.showing ? (
              <button type="button" className="btn" onClick={reveal.hide}>{S.hideHidden}</button>
            ) : (
              <button type="button" className="btn" onClick={reveal.show}>{S.showHidden}</button>
            )}
            {reveal.failed && <span className="copy-failed" role="alert">{S.revealFailed}</span>}
          </p>
        ) : (
          <span />
        )}
        <label>
          <input type="checkbox" checked={nowrap} onChange={(e) => setNowrap(e.target.checked)} /> {S.dontWrap}
        </label>
      </div>
      <Message title={S.requestLabel} copyLabel={S.copyRequest} text={requestText} body={call.request.body} nowrap={nowrap} skipWithheldNote={onlyWithheld} />
      <Message title={S.responseLabel} copyLabel={S.copyResponse} text={responseText} body={call.response.body} nowrap={nowrap} skipWithheldNote={onlyWithheld} />
    </div>
  );
}

function Message({ title, copyLabel, text, body, nowrap, skipWithheldNote }: { title: string; copyLabel: string; text: string; body: CallBody; nowrap: boolean; skipWithheldNote: boolean }) {
  const note = skipWithheldNote && body.kind === "withheld" ? undefined : bodyNote(body);
  return (
    <div className="ev" data-testid={`ev-${title.toLowerCase()}`}>
      <div className="ev-head">
        <h3>{title}</h3>
        <CopyButton text={text} label={S.copy} ariaLabel={copyLabel} className="btn ghost" />
      </div>
      <pre className={`code${nowrap ? " nowrap" : ""}`} tabIndex={0} role="region" aria-label={S.bodyOf(title)}>{text}</pre>
      {note && (
        <p className="body-note">
          <span>{note}</span>
          {body.kind === "binary" && body.contentType && <span>{S.contentType(body.contentType)}</span>}
          {body.kind === "binary" && body.base64 && <CopyButton text={body.base64} label={S.copyBase64} className="btn" />}
        </p>
      )}
    </div>
  );
}

type DetailProps = {
  state: DetailState;
  reveal: Reveal;
  /** The solid evidence pane is showing beside the detail, so the detail leaves the full evidence out. */
  wide: boolean;
  headingRef: Ref<HTMLHeadingElement>;
  onEscape: () => void;
  onBack: () => void;
};

/** Escape in a pane of the Call returns to the Call's strip (keyboard map), unless a dialog has it. */
function escapeKey(e: KeyboardEvent, onEscape: () => void) {
  if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
  e.preventDefault();
  onEscape();
}

/**
 * The Call detail: status and error, the message, the Verdict with its sentence and actions, the start of the
 * response beside them, then the request and response (unless the evidence pane shows them).
 */
export function CallDetailPane({ state, reveal, wide, headingRef, onEscape, onBack }: DetailProps) {
  const onKeyDown = (e: KeyboardEvent) => escapeKey(e, onEscape);
  return (
    <aside className="detail" aria-label={S.callDetail} onKeyDown={onKeyDown}>
      <Link to="/calls" className="btn ghost back" onClick={onBack}>{S.backToCalls}</Link>
      {state.status === "loading" && <p className="muted" role="status">{S.callsReading}</p>}
      {state.status === "gone" && (
        <>
          <h2 className="err ok" tabIndex={-1} ref={headingRef}>{S.callGoneTitle}</h2>
          <p className="muted">{S.callGone}</p>
        </>
      )}
      {state.status === "error" && (
        <>
          <h2 className="err ok" tabIndex={-1} ref={headingRef}>{S.callReadFailedTitle}</h2>
          <p className="muted">{S.callReadFailed}</p>
        </>
      )}
      {state.status === "ready" && <Ready call={state.call} reveal={reveal} wide={wide} headingRef={headingRef} />}
    </aside>
  );
}

function Ready({ call, reveal, wide, headingRef }: { call: CallDetail; reveal: Reveal; wide: boolean; headingRef: Ref<HTMLHeadingElement> }) {
  const failed = call.verdict !== undefined;
  const holder = holderOf(call);
  const message = useMemo(() => errorMessage(call), [call]);
  const actions = actionsOf(call);
  const why = whyOf(call);
  const excerpt = useMemo(() => responseExcerpt(call), [call]);
  const where = [call.operation ?? S.unidentifiedOperation, call.service?.sdkId, call.region, formatTime(call.startedAt), S.durationMs(call.durationMs)].filter(Boolean).join(" · ");
  const heading = call.status === 0 || call.error ? S.noAnswer : failed ? `${call.status} ${call.errorCode ?? statusLine(call.status).replace(/^\d+ ?/, "")}`.trim() : `${call.status} ${operationLabel(call)}`;
  return (
    <>
      <p className="meta">{where}</p>
      <h2 className={`err${failed ? "" : " ok"}`} tabIndex={-1} ref={headingRef} data-testid="call-heading"><Breakable text={heading} /></h2>
      {failed && call.status !== 0 && <p className="msg" data-testid="call-message">{message ?? S.noMessage}</p>}
      <div className="verdict-row">
        <div>
          {failed ? (
            <div className="verdict" data-testid="verdict" data-kind={call.verdict!.kind}>
              <span className={`holder h-${holder}`} aria-hidden="true">{HOLDER_TEXT[holder]}</span>
              <div>
                <b>{verdictName(call)}</b>
                <p>{why}</p>
              </div>
            </div>
          ) : (
            <p className="muted">{S.succeeded}</p>
          )}
          {actions.length > 0 && (
            <div className="acts">
              {actions.map((a) => (
                <Link key={a.label} to={a.to} className="btn">{a.label}</Link>
              ))}
            </div>
          )}
          {!failed && call.service && (
            <div className="acts">
              <Link to={`/services/${encodeURIComponent(call.service.slug)}`} className="btn">{S.showService(call.service.sdkId)}</Link>
            </div>
          )}
        </div>
        <div className="resp-start" data-testid="resp-start">
          <h3>{S.responseStartLabel}</h3>
          <p className="statusline" data-testid="status-line">{call.status === 0 ? S.noAnswer : statusLine(call.status)}</p>
          {excerpt !== undefined ? <pre className="code" tabIndex={0} role="region" aria-label={S.responseStartLabel} data-testid="error-body">{excerpt}</pre> : <p className="body-note">{bodyNote(call.response.body)}</p>}
        </div>
      </div>
      {!wide && <Evidence call={call} reveal={reveal} />}
    </>
  );
}

/** The solid evidence pane, at 1,700 px and wider. */
export function EvidencePane({ state, reveal, onEscape }: { state: DetailState; reveal: Reveal; onEscape: () => void }) {
  return (
    <section className="evidence" aria-label={S.requestAndResponse} onKeyDown={(e) => escapeKey(e, onEscape)}>
      {state.status === "ready" ? <Evidence call={state.call} reveal={reveal} /> : <p className="muted">{state.status === "loading" ? S.callsReading : ""}</p>}
    </section>
  );
}
