import type { MessageNotification } from "../../core/contract.ts";

// Hands the clicked notification from the overlay to the Telegram panel of the same document.
type Target = { connectionId: string; notice: MessageNotification } | undefined;
let target: Target;
const listeners = new Set<() => void>();

export const messageTarget = {
  get: () => target,
  set(next: Target) {
    target = next;
    listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
