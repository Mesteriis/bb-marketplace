// The order of a printed document (review of small slice 2, finding 3): the text checks find every fragment and each
// after the one before it, as the document reads — whatever the layout wrapped (labels and values of one row are on one
// line of the extracted text, a long label or description goes on to the next).
import assert from "node:assert/strict";

const flat = (lines: readonly string[] | string) => (typeof lines === "string" ? lines : lines.join(" ")).replace(/\s+/gu, " ");

/** Every fragment is in the text, each after the end of the previous one. */
export function inOrder(lines: readonly string[] | string, fragments: readonly string[]) {
  const text = flat(lines);
  let from = 0;
  let previous = "начала документа";
  for (const fragment of fragments) {
    const at = text.indexOf(fragment, from);
    assert.ok(at >= 0, text.includes(fragment) ? `«${fragment}» стоит не после «${previous}»` : `нет «${fragment}»`);
    from = at + fragment.length;
    previous = fragment;
  }
}

/** A fragment found anywhere in the document. */
export const shown = (lines: readonly string[] | string, fragment: string) => flat(lines).includes(fragment);
