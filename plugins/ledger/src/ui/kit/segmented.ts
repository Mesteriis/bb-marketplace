import { createElement as h, type KeyboardEvent } from "react";

export interface SegmentedOption { id: string; label: string }

/** One choice of a few, all in sight: a radio group. Arrows move the choice and the focus with it. */
export function Segmented({ label, options, value, onChange }: {
  label: string; options: readonly SegmentedOption[]; value: string; onChange(id: string): void;
}) {
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const index = (options.findIndex(option => option.id === value) + step + options.length) % options.length;
    onChange(options[index].id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[index]?.focus();
  }
  return h("div", { role: "radiogroup", "aria-label": label, className: "ledger-segmented", onKeyDown: move },
    options.map(option => h("button", {
      key: option.id, type: "button", role: "radio", "aria-checked": option.id === value,
      tabIndex: option.id === value ? 0 : -1, onClick: () => onChange(option.id),
    }, option.label)));
}
