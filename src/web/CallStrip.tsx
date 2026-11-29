import { memo, useState, type KeyboardEvent, type ReactNode } from "react";
import type { CallSummary } from "../shared/calls";
import { Breakable } from "./Breakable";
import { holderOf, HOLDER_TEXT, operationLabel, stripName } from "./callView";
import { formatTime } from "./format";
import { Link } from "./router";
import { S } from "./strings";

type StripProps = {
  call: CallSummary;
  selected: boolean;
  /** The one strip in the list that is a Tab stop (roving tabindex). */
  tabbable: boolean;
  onOpen?: (call: CallSummary) => void;
};

/**
 * One Call as a strip: a link to the Call, named by its Verdict first, then the operation, status and time (the
 * visible holder letter and columns are hidden from screen readers so the name is read once, in that order).
 */
export const Strip = memo(function Strip({ call, selected, tabbable, onOpen }: StripProps) {
  const failed = call.verdict !== undefined;
  const holder = holderOf(call);
  return (
    <Link
      to={`/calls/${call.id}`}
      className="strip"
      aria-label={stripName(call)}
      aria-current={selected ? "true" : undefined}
      tabIndex={tabbable ? 0 : -1}
      data-call-id={call.id}
      data-verdict={call.verdict?.kind ?? "ok"}
      onClick={() => onOpen?.(call)}
    >
      <span className={`holder h-${holder}`} aria-hidden="true">{HOLDER_TEXT[holder]}</span>
      <span className="t" aria-hidden="true">{formatTime(call.startedAt)}</span>
      <span className="o" aria-hidden="true">
        <b><Breakable text={operationLabel(call)} /></b>
        <small>{[call.service?.sdkId, call.region].filter(Boolean).join(" · ") || " "}</small>
      </span>
      <span className="st" aria-hidden="true">
        {call.status === 0 ? S.noStatus : call.status}
        <small>{failed ? <Breakable text={call.errorCode ?? (call.status === 0 ? S.noAnswer : "")} /> : null}{"\u00a0"}</small>
      </span>
      <span className="d" aria-hidden="true">{S.durationMs(call.durationMs)}</span>
    </Link>
  );
});

/**
 * A list of strips with a roving tabindex: one Tab stop (the selected strip, or the first), arrow keys move between
 * strips, Home and End go to the ends (keyboard map; accessibility finding "table rows aren't keyboard targets").
 * `children` receives which Call is the Tab stop.
 */
export function StripList({ ids, selectedId, children, ...rest }: { ids: number[]; selectedId: number | null; children: (tabbableId: number | null) => ReactNode; className?: string }) {
  const [roving, setRoving] = useState<number | null>(null);
  const tabbableId = roving !== null && ids.includes(roving) ? roving : selectedId !== null && ids.includes(selectedId) ? selectedId : (ids[0] ?? null);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const strips = [...e.currentTarget.querySelectorAll<HTMLAnchorElement>("a.strip")];
    const at = strips.indexOf(document.activeElement as HTMLAnchorElement);
    if (at < 0) return;
    e.preventDefault();
    const to = e.key === "Home" ? 0 : e.key === "End" ? strips.length - 1 : Math.max(0, Math.min(strips.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)));
    const target = strips[to]!;
    setRoving(Number(target.dataset.callId));
    target.focus();
    target.scrollIntoView({ block: "nearest" });
  };

  return (
    // The strips are links; this wrapper only carries the arrow keys for them.
    <div className={rest.className ?? "strips"} onKeyDown={onKeyDown}>
      {children(tabbableId)}
    </div>
  );
}
