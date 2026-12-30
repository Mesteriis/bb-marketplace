// BB hides its sidebar in a compact window; this is the query BB itself asks (T1555).
import { useSyncExternalStore } from "react";

const QUERY = "(max-width: 767px)";

/** Undefined where the browser cannot be asked: that is not a compact window. */
const media = (): MediaQueryList | undefined => (typeof matchMedia === "function" ? matchMedia(QUERY) : undefined);

function subscribe(change: () => void): () => void {
  const asked = media();
  asked?.addEventListener("change", change);
  return () => asked?.removeEventListener("change", change);
}

export const useCompactViewport = (): boolean => useSyncExternalStore(subscribe, () => media()?.matches ?? false, () => false);
