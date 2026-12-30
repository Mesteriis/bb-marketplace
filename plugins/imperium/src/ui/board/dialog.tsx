// The window of the card actions (P4-05): a form or the choice of an assignee. It is a panel in the flow, as the
// board has no layer over the page (P4-04) and the binding dialog of P4-03 is the same. Escape closes it and Tab goes
// round it while the focus is in it, also when the focused control is gone (P4-06).
import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { leaveField } from "../shell/escape.tsx";

const CONTROLS = "input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), summary, [tabindex=\"0\"]";

/**
 * A window in a hidden area of a narrow panel is not on screen: it takes no keys and keeps what was typed. A focus on
 * the page outside the window keeps its keys; a lost one is still the window's.
 */
const takesKey = (frame: HTMLElement, target: EventTarget | null): boolean =>
  frame.closest("[inert], [hidden]") === null && (target === document.body || frame.contains(target as Node));

function useWindowKeys(dialog: RefObject<HTMLDivElement | null>, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Tab" && event.key !== "F6") return;
      if (!takesKey(dialog.current!, event.target) || leaveField(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") return close.current();
      const controls = Array.from(dialog.current!.querySelectorAll<HTMLElement>(CONTROLS));
      const at = controls.indexOf(document.activeElement as HTMLElement);
      const step = event.key === "F6" ? 0 : event.shiftKey ? -1 : 1;
      controls[at === -1 ? 0 : (at + step + controls.length) % controls.length]?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [dialog]);
}

/** The look of the windows of the plugin; a popup of BB brings its own frame and takes only this. */
export const WINDOW_STYLE = `
[data-part="window"] { margin: 6px 0; }
[data-part="window"] [role="dialog"] { box-sizing: border-box; max-width: 420px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--background); color: var(--foreground); font-size: 13px; overflow-wrap: anywhere; text-align: left; }
[data-part="window"] h4 { margin: 0 0 8px; font-size: 14px; }
[data-part="window"] h4 small { font-size: 11px; font-weight: 400; color: var(--muted-foreground); }
[data-part="window"] [data-part="field"] { display: flex; flex-direction: column; gap: 2px; margin-bottom: 8px; }
[data-part="window"] fieldset { margin: 0 0 8px; padding: 0; border: 0; min-width: 0; max-width: none; }
[data-part="window"] fieldset label { display: flex; align-items: baseline; gap: 6px; padding: 3px 0; }
[data-part="window"] textarea, [data-part="window"] input:not([type="radio"]), [data-part="window"] select { box-sizing: border-box; width: 100%; min-height: 28px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 3px 8px; }
[data-part="window"] button { min-height: 28px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 3px 12px; }
[data-part="window"] summary { cursor:pointer; margin:8px 0; }
[data-part="window"] button[data-primary] { background:var(--primary); color:var(--primary-foreground); font-weight:600; padding:7px 14px; border-radius:8px; }
[data-part="window"] button[aria-disabled="true"] { opacity: 0.5; }
[data-part="window"] [data-part="actions"] { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 8px; }
[data-part="window"] pre { white-space: pre-wrap; }
[data-part="window"] :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: 1px; }
`;

export function DialogFrame({ title, onClose, children }: {
  readonly title: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const heading = useId();
  useEffect(() => {
    const frame = dialog.current!;
    const control = frame.querySelector<HTMLElement>('input, textarea, select, [data-part="cancel"]');
    control?.focus({ preventScroll: !!frame.closest('dialog[data-part="decision"]') });
  }, []);
  useWindowKeys(dialog, onClose);
  return (
    <div data-part="window">
      <style>{WINDOW_STYLE}</style>
      <div ref={dialog} role="dialog" aria-labelledby={heading} tabIndex={-1}>
        <h4 id={heading}>{title}</h4>
        {children}
      </div>
    </div>
  );
}
