import { Fragment } from "react";
import { nameParts } from "./callView";

/** A name that may break only where a capital follows a lower-case letter (BatchGetItem: Batch, Get, Item). */
export function Breakable({ text }: { text: string }) {
  return (
    <>
      {nameParts(text).map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </>
  );
}
