// D1210: with a sidebar of its own BB reads Escape as «Back to app», from a field too, and skips a key somebody has taken
// (`defaultPrevented`). So Escape in our field only leaves the field, and outside one it does not leave the page while
// something typed is still unfinished.
import { useEffect, type ReactNode } from "react";

/** Where text is typed; a box or a button is not. */
const TYPED = 'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"])';
const OURS = "[data-imperium-keys]";

interface Key {
  readonly key: string;
  readonly target: EventTarget | null;
  preventDefault(): void;
  stopPropagation(): void;
}

/**
 * Escape in a field only leaves the field: what is typed stays, no window closes, BB does not go back. In a window the
 * focus stays on the window, so the next Escape is the window's.
 */
export function leaveField(event: Key, fields: string = TYPED): boolean {
  const field = event.key === "Escape" && event.target instanceof HTMLElement && event.target.matches(fields) ? event.target : null;
  if (field === null) return false;
  event.preventDefault();
  event.stopPropagation();
  const around = field.closest<HTMLElement>('[role="dialog"]');
  if (around === null) field.blur();
  else around.focus();
  return true;
}

/** Fields somebody typed into. A search is a filter of what is shown, not a form. */
const typed = new Set<HTMLInputElement | HTMLTextAreaElement>();

/** A form still on the page with something typed; an accepted one is read only. */
function unfinished(): boolean {
  for (const field of typed) if (!field.isConnected) typed.delete(field);
  return [...typed].some((field) => !field.readOnly && !field.disabled && field.value.trim() !== "");
}

function onInput(event: Event): void {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
  if (field.matches(TYPED) && field.type !== "search" && field.closest(OURS) !== null) typed.add(field);
}

/** After every handler of the page's own and before BB's, which listens above the document. */
function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
  const ours = event.target instanceof Element && event.target.closest(OURS) !== null;
  if (ours && leaveField(event, `${TYPED}, select`)) return;
  if (unfinished()) event.preventDefault();
}

let trees = 0;
function hold(): () => void {
  if (trees++ === 0) {
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("input", onInput, true);
  }
  return () => {
    if (--trees > 0) return;
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("input", onInput, true);
    typed.clear();
  };
}

/** Round each tree BB mounts apart; the wrapper has no box of its own. */
export function EscapeScope({ children }: { readonly children: ReactNode }) {
  useEffect(hold, []);
  return <div data-imperium-keys="" style={{ display: "contents" }}>{children}</div>;
}
